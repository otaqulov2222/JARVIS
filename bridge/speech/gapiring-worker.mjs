/**
 * Isolated Node.js worker_threads host for Gapiring Edge v2 (Phase 2.2.4).
 *
 * Keeps all synchronous onnxruntime-web WASM synthesis OFF the Bridge event
 * loop so HTTP/WebSocket handling remains responsive and hard cancellation via
 * `worker.terminate()` interrupts synthesis instantaneously with zero orphans.
 */

import { parentPort, workerData } from 'node:worker_threads'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const runtimeDir = workerData.runtimeDir
const modelDir = workerData.modelDir
const threads = Math.max(1, Math.min(4, Number(workerData.threads) || 2))
const entryPath = join(runtimeDir, 'node_modules', 'gapiring', 'src', 'index.js')

let mod = null
let engine = null

/**
 * Broadcast-safe speech loudness normalization for Gapiring Edge v2 Float32 PCM.
 *
 * Raw Gapiring output has healthy peaks (-0.6 to -4 dBFS) but a high crest
 * factor (15-19 dB, RMS around -19 to -20 dBFS), which sounds ~4-6 dB quieter
 * than Telegram voice messages or YouTube. This raises active speech RMS toward
 * -13 dBFS (capped at +6 dB makeup gain) and applies a smooth tanh soft-limiter
 * capped below -0.8 dBFS (0.912) so clipping is strictly 0.
 *
 * Applied right before mod.wav() so AudioCache and fresh /tts responses are
 * byte-for-byte identical.
 */
function normalizeSpeechPcm(pcm) {
  const n = pcm.length
  if (!n) {
    return { pcm, stats: { rawPeakDb: -99, rawRmsDb: -99, outPeakDb: -99, outRmsDb: -99, gainDb: 0, clipped: 0 } }
  }
  let rawPeak = 0
  let rawSumSq = 0
  let activeSumSq = 0
  let activeCount = 0
  for (let i = 0; i < n; i++) {
    const s = pcm[i]
    const a = Math.abs(s)
    if (a > rawPeak) rawPeak = a
    rawSumSq += s * s
    if (a > 0.01) {
      activeSumSq += s * s
      activeCount++
    }
  }
  const rawRms = Math.sqrt(rawSumSq / n)
  const rawActiveRms = activeCount > 0 ? Math.sqrt(activeSumSq / activeCount) : rawRms

  // Never boost silence or near-empty noise.
  if (rawPeak < 0.005 || rawActiveRms < 0.002) {
    const peakDb = +(20 * Math.log10(Math.max(1e-9, rawPeak))).toFixed(2)
    const rmsDb = +(20 * Math.log10(Math.max(1e-9, rawRms))).toFixed(2)
    return { pcm, stats: { rawPeakDb: peakDb, rawRmsDb: rmsDb, outPeakDb: peakDb, outRmsDb: rmsDb, gainDb: 0, clipped: 0 } }
  }

  const TARGET_ACTIVE_RMS = 0.224 // ~ -13.0 dBFS
  const MAX_GAIN = 2.0            // max +6.0 dB makeup gain
  const KNEE = 0.62               // soft-compression knee
  const CEILING = 0.912           // ~ -0.8 dBFS strict ceiling
  const HEADROOM = CEILING - KNEE // 0.292

  const gain = Math.min(MAX_GAIN, Math.max(1.0, TARGET_ACTIVE_RMS / rawActiveRms))
  const out = new Float32Array(n)
  let outPeak = 0
  let outSumSq = 0
  let clipped = 0

  for (let i = 0; i < n; i++) {
    let x = pcm[i] * gain
    const ax = Math.abs(x)
    if (ax > KNEE) {
      const sign = x < 0 ? -1 : 1
      x = sign * (KNEE + HEADROOM * Math.tanh((ax - KNEE) / HEADROOM))
    }
    if (x > CEILING) x = CEILING
    else if (x < -CEILING) x = -CEILING
    if (Math.abs(x) >= 0.9999) clipped++
    out[i] = x
    const oa = Math.abs(x)
    if (oa > outPeak) outPeak = oa
    outSumSq += x * x
  }

  const outRms = Math.sqrt(outSumSq / n)
  return {
    pcm: out,
    stats: {
      rawPeakDb: +(20 * Math.log10(Math.max(1e-9, rawPeak))).toFixed(2),
      rawRmsDb: +(20 * Math.log10(Math.max(1e-9, rawRms))).toFixed(2),
      outPeakDb: +(20 * Math.log10(Math.max(1e-9, outPeak))).toFixed(2),
      outRmsDb: +(20 * Math.log10(Math.max(1e-9, outRms))).toFixed(2),
      gainDb: +(20 * Math.log10(gain)).toFixed(2),
      clipped,
    },
  }
}

async function ensureLoaded() {
  if (engine) return engine
  const t0 = Date.now()
  mod = await import(pathToFileURL(entryPath).href)
  engine = await mod.Gapiring.load({
    model: 'edge',
    base: modelDir,
    threads,
  })
  parentPort.postMessage({ type: 'loaded', loadMs: Date.now() - t0 })
  return engine
}

parentPort.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') return
  if (msg.type === 'shutdown') {
    process.exit(0)
  }
  if (msg.type === 'warmup') {
    try {
      await ensureLoaded()
      parentPort.postMessage({ type: 'warmed', loadMs: null })
    } catch (err) {
      parentPort.postMessage({ type: 'warmed', error: err?.message ?? String(err) })
    }
    return
  }
  if (msg.type !== 'synthesize') return

  const { id, text, voice = 'm1', role = 'assistant_formal', manner = 'neutral', pace, streamChunks = false } = msg
  const t0 = Date.now()
  try {
    const tts = await ensureLoaded()
    const safeVoice = voice === 'f1' ? 'f1' : 'm1'
    const chunks = []
    let totalSamples = 0
    for await (const chunk of tts.stream(String(text ?? ''), {
      voice: safeVoice,
      role,
      manner,
      ...(pace === 'slow' || pace === 'fast' ? { pace } : {}),
    })) {
      const copy = new Float32Array(chunk)
      totalSamples += copy.length
      if (streamChunks) {
        parentPort.postMessage({ type: 'chunk', id, samples: copy })
      } else {
        chunks.push(copy)
      }
    }

    if (streamChunks) {
      parentPort.postMessage({
        type: 'done',
        id,
        voice: safeVoice,
        samples: totalSamples,
        durationSec: Number((totalSamples / 24000).toFixed(3)),
        latencyMs: Date.now() - t0,
        streamingMode: 'worker-chunked-pcm',
      })
      return
    }

    const rawPcm = new Float32Array(totalSamples)
    let off = 0
    for (const c of chunks) {
      rawPcm.set(c, off)
      off += c.length
    }
    const { pcm, stats: audioStats } = normalizeSpeechPcm(rawPcm)
    const wavBytes = mod.wav(pcm, 24000)
    const wavBuffer = Buffer.from(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength)
    parentPort.postMessage({
      type: 'done',
      id,
      voice: safeVoice,
      samples: totalSamples,
      durationSec: Number((totalSamples / 24000).toFixed(3)),
      latencyMs: Date.now() - t0,
      audioStats,
      wav: wavBuffer,
      streamingMode: 'buffered-wav',
    })
  } catch (err) {
    parentPort.postMessage({
      type: 'error',
      id,
      error: err?.message ?? String(err),
    })
  }
})

parentPort.postMessage({ type: 'ready' })
