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

    const pcm = new Float32Array(totalSamples)
    let off = 0
    for (const c of chunks) {
      pcm.set(c, off)
      off += c.length
    }
    const wavBytes = mod.wav(pcm, 24000)
    const wavBuffer = Buffer.from(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength)
    parentPort.postMessage({
      type: 'done',
      id,
      voice: safeVoice,
      samples: totalSamples,
      durationSec: Number((totalSamples / 24000).toFixed(3)),
      latencyMs: Date.now() - t0,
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
