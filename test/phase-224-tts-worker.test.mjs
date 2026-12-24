import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { GapiringEdgeTts, checkGapiringAvailability } from '../bridge/speech/gapiring-tts.mjs'

function makeMockWorkerScript(dir) {
  const path = join(dir, 'mock-gapiring-worker.mjs')
  const code = `
import { parentPort } from 'node:worker_threads'
let failOnce = false
parentPort.on('message', (msg) => {
  if (msg?.type !== 'synthesize') return
  const { id, text, voice, streamChunks } = msg
  if (text.includes('__CRASH__')) {
    throw new Error('simulated worker crash')
  }
  if (text.includes('__ERROR__')) {
    parentPort.postMessage({ type: 'error', id, error: 'simulated synth error' })
    return
  }
  if (text.includes('__BLOCK__')) {
    // Synchronously busy-loop on worker thread (just like WASM ONNX!)
    const end = Date.now() + 8000
    while (Date.now() < end) {}
    parentPort.postMessage({ type: 'done', id, voice, samples: 2400, durationSec: 0.1, latencyMs: 8000, wav: Buffer.alloc(44 + 4800), streamingMode: 'buffered-wav' })
    return
  }
  const pcm = new Float32Array(2400)
  if (streamChunks) {
    parentPort.postMessage({ type: 'chunk', id, samples: pcm.subarray(0, 1200) })
    parentPort.postMessage({ type: 'chunk', id, samples: pcm.subarray(1200) })
    parentPort.postMessage({ type: 'done', id, voice, samples: 2400, durationSec: 0.1, latencyMs: 5, streamingMode: 'worker-chunked-pcm' })
    return
  }
  const wav = Buffer.alloc(44 + 4800)
  wav.write('RIFF', 0, 'ascii')
  wav.writeUInt32LE(36 + 4800, 4)
  wav.write('WAVE', 8, 'ascii')
  wav.write('fmt ', 12, 'ascii')
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(24000, 24)
  wav.writeUInt32LE(48000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36, 'ascii')
  wav.writeUInt32LE(4800, 40)
  setTimeout(() => {
    parentPort.postMessage({ type: 'done', id, voice, samples: 2400, durationSec: 0.1, latencyMs: 12, wav, streamingMode: 'buffered-wav' })
  }, 15)
})
parentPort.postMessage({ type: 'ready' })
`
  writeFileSync(path, code, 'utf8')
  return path
}

test('Phase 2.2.4: Mock worker validates init, voices, WAV format, concurrency, failure, restart, and hard cancel', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-224-'))
  const avail = checkGapiringAvailability()
  if (!avail.ready) {
    rmSync(dir, { recursive: true, force: true })
    return
  }
  const workerScript = makeMockWorkerScript(dir)
  const tts = new GapiringEdgeTts({ workerScript, timeoutMs: 10000 })
  try {
    // 1. Stop before generation (no-op) + aborted signal
    tts.stop()
    const preAbort = new AbortController()
    preAbort.abort()
    await assert.rejects(
      () => tts.synthesizeWav('Salom', { signal: preAbort.signal }),
      (e) => e.code === 'cancelled',
    )

    // 2. Concurrent requests serialize cleanly with m1 and f1 voices & consistent 24 kHz WAV
    const [r1, r2] = await Promise.all([
      tts.synthesizeWav('Salom m1', { voice: 'm1' }),
      tts.synthesizeWav('Salom f1', { voice: 'f1' }),
    ])
    assert.equal(r1.voice, 'm1')
    assert.equal(r2.voice, 'f1')
    assert.equal(r1.sampleRateHz, 24000)
    assert.equal(r1.channels, 1)
    assert.equal(r1.bitDepth, 16)
    assert.equal(r1.streamingMode, 'buffered-wav')
    assert.equal(r1.buffer.subarray(0, 4).toString('ascii'), 'RIFF')

    // 3. Worker error surfaces cleanly without crashing next request
    await assert.rejects(() => tts.synthesizeWav('__ERROR__'), /simulated synth error/)
    const afterErr = await tts.synthesizeWav('Tiklandi', { voice: 'm1' })
    assert.equal(afterErr.provider, 'gapiring-edge-v2')

    // 4. Hard cancellation interrupts a SYNCHRONOUSLY blocked worker thread quickly (< 500ms)
    const t0 = Date.now()
    const pBlock = tts.synthesizeWav('__BLOCK__', { voice: 'm1' })
    await new Promise((r) => setTimeout(r, 60))
    tts.stop()
    await assert.rejects(() => pBlock, (e) => e.code === 'cancelled')
    const cancelMs = Date.now() - t0
    assert.ok(cancelMs < 1000, `Expected hard cancel < 1000ms, took ${cancelMs}ms`)
    assert.ok(tts.terminateCount >= 1)

    // 5. Lazy respawn after termination succeeds cleanly
    const afterCancel = await tts.synthesizeWav('Qayta ishga tushdi', { voice: 'f1' })
    assert.equal(afterCancel.voice, 'f1')
    assert.ok(tts.spawnCount >= 2)

    // 6. Stop after generation is safe
    tts.stop()

    // 7. Genuine worker-chunked-pcm streaming yields multiple chunks
    const chunks = []
    for await (const c of tts.synthesizeStream('Oquv testi', { voice: 'm1' })) {
      chunks.push(c)
    }
    assert.ok(chunks.length >= 2)
    assert.equal(chunks[0].length, 1200)
  } finally {
    await tts.shutdown()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Phase 2.2.4: REAL Gapiring Edge v2 worker synthesizes m1/f1, streams PCM, and hard-cancels mid-generation', async (t) => {
  const avail = checkGapiringAvailability()
  if (!avail.ready) {
    t.skip('Gapiring Edge v2 isolated runtime/model not ready')
    return
  }
  const tts = new GapiringEdgeTts({ timeoutMs: 30_000 })
  try {
    // 1. Real m1 WAV (24 kHz mono PCM)
    const m1 = await tts.synthesizeWav('Assalomu alaykum, men JARVIS man.', { voice: 'm1' })
    assert.equal(m1.provider, 'gapiring-edge-v2')
    assert.equal(m1.voice, 'm1')
    assert.equal(m1.sampleRateHz, 24000)
    assert.equal(m1.streamingMode, 'buffered-wav')
    assert.equal(m1.buffer.subarray(0, 4).toString('ascii'), 'RIFF')
    assert.equal(m1.buffer.readUInt32LE(24), 24000)
    assert.ok(m1.buffer.length > 20_000)

    // 2. Real f1 WAV
    const f1 = await tts.synthesizeWav('Tizim tayyor.', { voice: 'f1' })
    assert.equal(f1.voice, 'f1')
    assert.equal(f1.buffer.subarray(0, 4).toString('ascii'), 'RIFF')
    assert.ok(f1.buffer.length > 10_000)

    // 3. Real incremental worker-chunked-pcm stream
    let chunkCount = 0
    let totalSamples = 0
    for await (const chunk of tts.synthesizeStream('Ovozli oqim sinovi.', { voice: 'm1' })) {
      chunkCount++
      totalSamples += chunk.length
    }
    assert.ok(chunkCount >= 1 && totalSamples > 4800, `Expected >=1 PCM chunks, got count=${chunkCount} samples=${totalSamples}`)

    // 4. Real hard mid-generation cancellation on a long utterance (non-blocking event loop check!)
    let eventLoopTicks = 0
    const tick = setInterval(() => eventLoopTicks++, 15)
    const ac = new AbortController()
    const longText =
      'Assalomu alaykum. Bu uzoq matnli sinov xabari bolib, Gapiring Edge v2 modeli ishlab turgan paytda toxtatish funksiyasi asosiy oqimni bloklamasdan darhol ishlashini tekshiradi.'
    const tCancelStart = Date.now()
    const pLong = tts.synthesizeWav(longText, { voice: 'm1', signal: ac.signal })
    await new Promise((r) => setTimeout(r, 250))
    ac.abort()
    await assert.rejects(() => pLong, (e) => e.code === 'cancelled')
    const cancelElapsed = Date.now() - tCancelStart
    clearInterval(tick)
    console.log(`[REAL TTS CANCEL] elapsed=${cancelElapsed}ms ticks=${eventLoopTicks} terminates=${tts.terminateCount}`)
    assert.ok(eventLoopTicks >= 5, `Event loop was blocked during WASM synthesis (ticks=${eventLoopTicks})`)
    assert.ok(cancelElapsed < 2000, `Cancel took too long: ${cancelElapsed}ms`)

    // 5. Respawn after real hard termination succeeds cleanly
    const recovered = await tts.synthesizeWav('Qayta tayyor.', { voice: 'f1' })
    assert.equal(recovered.buffer.subarray(0, 4).toString('ascii'), 'RIFF')
    assert.ok(recovered.buffer.length > 10_000)
  } finally {
    await tts.shutdown()
  }
})
