/**
 * Non-blocking Local Uzbek TTS adapter for Gapiring Edge v2 (Phase 2.2.4).
 *
 * Executes all onnxruntime-web WASM synthesis inside an isolated Node.js
 * `worker_threads` Worker loaded strictly from:
 *   C:\Users\VAKSINA\.jarvis\tts-runtime\node_modules\gapiring\src\index.js
 *
 * Guarantees:
 *   - Bridge HTTP/WebSocket event loop is NEVER blocked by WASM synthesis.
 *   - Hard cancellation via `worker.terminate()` interrupts active generation.
 *   - Safe lazy respawn after termination or worker crash (zero orphans).
 *   - Serialized request queue prevents overlapping/duplicate audio races.
 *   - Preserves `m1`/`f1` voices, `role`, `manner`, `pace`, and 24 kHz mono WAV.
 *   - Honestly reports `buffered-wav` vs `worker-chunked-pcm` streaming modes.
 */

import { cpus } from 'node:os'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { Worker } from 'node:worker_threads'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_TTS_RUNTIME_DIR = join(homedir(), '.jarvis', 'tts-runtime')
export const DEFAULT_GAPIRING_MODEL_DIR = join(homedir(), '.jarvis', 'models', 'gapiring-edge-v2')
export const DEFAULT_GAPIRING_WORKER = resolve(MODULE_DIR, 'gapiring-worker.mjs')
export const GAPIRING_SAMPLE_RATE = 24000

const REQUIRED_EDGE_FILES = [
  'bundle.json',
  'tokenizer.json',
  'text_conditioner_int8.onnx',
  'flow_lm_flow_int8.onnx',
  'flow_lm_main_int8.onnx',
  'mimi_decoder_int8.onnx',
  'voices/f1.bin',
  'voices/m1.bin',
]

export function checkGapiringAvailability({
  runtimeDir = DEFAULT_TTS_RUNTIME_DIR,
  modelDir = DEFAULT_GAPIRING_MODEL_DIR,
} = {}) {
  const entry = join(runtimeDir, 'node_modules', 'gapiring', 'src', 'index.js')
  const packageInstalled = existsSync(entry)
  const missingFiles = REQUIRED_EDGE_FILES.filter((f) => !existsSync(join(modelDir, f)))
  const modelReady = missingFiles.length === 0
  return {
    runtimeDir,
    entryPath: entry,
    modelDir,
    packageInstalled,
    modelReady,
    missingFiles,
    ready: packageInstalled && modelReady,
    voices: ['m1', 'f1'],
    sampleRateHz: GAPIRING_SAMPLE_RATE,
    streamingSupport: 'worker-chunked-pcm',
    bufferedFormat: 'audio/wav (24 kHz, 16-bit mono PCM)',
  }
}

export class GapiringEdgeTts {
  constructor({
    runtimeDir = DEFAULT_TTS_RUNTIME_DIR,
    modelDir = DEFAULT_GAPIRING_MODEL_DIR,
    workerScript = DEFAULT_GAPIRING_WORKER,
    threads = Math.max(2, Math.min(4, Math.floor((cpus()?.length || 4) / 2) || 2)),
    timeoutMs = 30_000,
  } = {}) {
    this.runtimeDir = runtimeDir
    this.modelDir = modelDir
    this.workerScript = workerScript
    this.threads = threads
    this.timeoutMs = timeoutMs
    this._worker = null
    this._workerReady = null
    this._seq = 0
    this._activeId = null
    this._activeCancel = null
    this._chain = Promise.resolve()
    this.loadMs = null
    this.spawnCount = 0
    this.terminateCount = 0
  }

  getAvailability() {
    return checkGapiringAvailability({ runtimeDir: this.runtimeDir, modelDir: this.modelDir })
  }

  _spawnWorker() {
    const avail = this.getAvailability()
    if (!avail.packageInstalled) {
      throw new Error(`Gapiring package not found in isolated runtime: ${avail.entryPath}`)
    }
    if (!avail.modelReady) {
      throw new Error(`Gapiring Edge v2 model files missing (${avail.missingFiles.join(', ')}) in ${this.modelDir}`)
    }
    const worker = new Worker(this.workerScript, {
      workerData: {
        runtimeDir: this.runtimeDir,
        modelDir: this.modelDir,
        threads: this.threads,
      },
    })
    this.spawnCount++
    this._worker = worker
    this._workerReady = new Promise((resolveReady, rejectReady) => {
      const onMsg = (m) => {
        if (m?.type === 'ready') {
          worker.off('message', onMsg)
          resolveReady(worker)
        } else if (m?.type === 'loaded') {
          this.loadMs = m.loadMs ?? this.loadMs
        }
      }
      worker.on('message', onMsg)
      worker.once('error', (err) => {
        if (this._worker === worker) {
          this._worker = null
          this._workerReady = null
        }
        rejectReady(err)
      })
      worker.once('exit', () => {
        if (this._worker === worker) {
          this._worker = null
          this._workerReady = null
        }
      })
    })
    return this._workerReady
  }

  async _getWorker() {
    if (this._worker && this._workerReady) return this._workerReady
    return this._spawnWorker()
  }

  /** Pre-load the ONNX/WASM sessions inside the isolated worker (non-blocking). */
  async prewarm() {
    const worker = await this._getWorker()
    return new Promise((resolveWarm) => {
      const timer = setTimeout(() => {
        worker.off('message', onMsg)
        resolveWarm({ warmed: false, reason: 'timeout' })
      }, 20_000)
      const onMsg = (m) => {
        if (m?.type === 'warmed' || m?.type === 'loaded') {
          this.loadMs = m.loadMs ?? this.loadMs
          if (m?.type === 'warmed') {
            clearTimeout(timer)
            worker.off('message', onMsg)
            resolveWarm({ warmed: true, loadMs: this.loadMs, error: m.error ?? null })
          }
        }
      }
      worker.on('message', onMsg)
      worker.postMessage({ type: 'warmup' })
    })
  }

  async _terminateActiveWorker() {
    const w = this._worker
    this._worker = null
    this._workerReady = null
    if (!w) return
    this.terminateCount++
    try {
      await w.terminate()
    } catch {
      /* already exited */
    }
  }

  /** Cancel the active synthesis immediately (safe when idle or already finished). */
  stop() {
    if (this._activeCancel) {
      const cancel = this._activeCancel
      this._activeCancel = null
      cancel()
    }
  }

  async _runJob({ text, voice = 'm1', role = 'assistant_formal', manner = 'neutral', pace, signal = null, streamChunks = false, onChunk = null }) {
    const clean = String(text ?? '').trim()
    if (!clean) throw new Error('Empty text for TTS.')
    if (signal?.aborted) {
      const err = new Error('TTS synthesis cancelled.')
      err.code = 'cancelled'
      throw err
    }

    const safeVoice = voice === 'f1' ? 'f1' : 'm1'
    const worker = await this._getWorker()
    if (signal?.aborted) {
      const err = new Error('TTS synthesis cancelled.')
      err.code = 'cancelled'
      throw err
    }

    const id = ++this._seq
    this._activeId = id

    return new Promise((resolveJob, rejectJob) => {
      let settled = false
      const cleanup = () => {
        clearTimeout(timer)
        worker.off('message', onMessage)
        worker.off('error', onError)
        worker.off('exit', onExit)
        if (signal) signal.removeEventListener('abort', onAbort)
        if (this._activeId === id) {
          this._activeId = null
          this._activeCancel = null
        }
      }

      const failCancelled = () => {
        if (settled) return
        settled = true
        cleanup()
        void this._terminateActiveWorker()
        const err = new Error('TTS synthesis cancelled.')
        err.code = 'cancelled'
        rejectJob(err)
      }

      const onAbort = () => failCancelled()
      this._activeCancel = failCancelled

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        void this._terminateActiveWorker()
        const err = new Error(`TTS synthesis timed out after ${this.timeoutMs}ms.`)
        err.code = 'timed_out'
        rejectJob(err)
      }, this.timeoutMs)

      const onMessage = (msg) => {
        if (settled) return
        if (msg?.type === 'loaded') {
          this.loadMs = msg.loadMs ?? this.loadMs
          return
        }
        if (msg?.id !== id) return
        if (msg.type === 'chunk') {
          onChunk?.(msg.samples)
        } else if (msg.type === 'done') {
          settled = true
          cleanup()
          resolveJob(msg)
        } else if (msg.type === 'error') {
          settled = true
          cleanup()
          rejectJob(new Error(msg.error || 'Gapiring worker synthesis failed.'))
        }
      }

      const onError = (err) => {
        if (settled) return
        settled = true
        cleanup()
        rejectJob(err)
      }

      const onExit = (code) => {
        if (settled) return
        settled = true
        cleanup()
        rejectJob(new Error(`Gapiring worker exited unexpectedly (code=${code}).`))
      }

      worker.on('message', onMessage)
      worker.once('error', onError)
      worker.once('exit', onExit)
      if (signal) signal.addEventListener('abort', onAbort, { once: true })

      worker.postMessage({
        type: 'synthesize',
        id,
        text: clean,
        voice: safeVoice,
        role,
        manner,
        ...(pace === 'slow' || pace === 'fast' ? { pace } : {}),
        streamChunks,
      })
    })
  }

  /** Serialized non-blocking WAV generation (24 kHz 16-bit mono PCM). */
  synthesizeWav(text, options = {}) {
    const clean = String(text ?? '').trim()
    if (!clean) return Promise.reject(new Error('Empty text for TTS.'))
    const task = this._chain.then(
      async () => {
        const res = await this._runJob({ ...options, text: clean, streamChunks: false })
        return {
          buffer: Buffer.from(res.wav),
          contentType: 'audio/wav',
          streamingMode: 'buffered-wav',
          sampleRateHz: GAPIRING_SAMPLE_RATE,
          channels: 1,
          bitDepth: 16,
          samples: res.samples,
          durationSec: res.durationSec,
          latencyMs: res.latencyMs,
          voice: res.voice,
          provider: 'gapiring-edge-v2',
          model: 'islomov/gapi-uz-gapiring-v2',
        }
      },
      async () => {
        const res = await this._runJob({ ...options, text: clean, streamChunks: false })
        return {
          buffer: Buffer.from(res.wav),
          contentType: 'audio/wav',
          streamingMode: 'buffered-wav',
          sampleRateHz: GAPIRING_SAMPLE_RATE,
          channels: 1,
          bitDepth: 16,
          samples: res.samples,
          durationSec: res.durationSec,
          latencyMs: res.latencyMs,
          voice: res.voice,
          provider: 'gapiring-edge-v2',
          model: 'islomov/gapi-uz-gapiring-v2',
        }
      },
    )
    this._chain = task.then(() => undefined, () => undefined)
    return task
  }

  /** Genuine incremental chunked PCM streaming off the main event loop. */
  async *synthesizeStream(text, options = {}) {
    const queue = []
    let waiter = null
    let finished = false
    let jobErr = null

    const wake = () => {
      if (waiter) {
        const w = waiter
        waiter = null
        w()
      }
    }

    const job = this._chain.then(
      () =>
        this._runJob({
          ...options,
          text,
          streamChunks: true,
          onChunk: (samples) => {
            queue.push(samples)
            wake()
          },
        }),
      () =>
        this._runJob({
          ...options,
          text,
          streamChunks: true,
          onChunk: (samples) => {
            queue.push(samples)
            wake()
          },
        }),
    )
    this._chain = job.then(() => undefined, () => undefined)
    job
      .then(() => {
        finished = true
        wake()
      })
      .catch((err) => {
        jobErr = err
        finished = true
        wake()
      })

    while (!finished || queue.length > 0) {
      if (queue.length > 0) {
        yield queue.shift()
        continue
      }
      await new Promise((r) => {
        waiter = r
      })
    }
    if (jobErr) throw jobErr
  }

  async shutdown() {
    this.stop()
    await this._terminateActiveWorker()
  }
}
