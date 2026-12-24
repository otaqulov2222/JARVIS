/**
 * Node.js client for the isolated, audited local Python Uzbek STT worker
 * (`bridge/speech/whisper_worker.py`).
 *
 * Security & privacy invariants:
 *   - Spawns ONLY the real CPython 3.12 virtualenv executable on C:
 *     (C:\Users\VAKSINA\.jarvis\venv-voice\Scripts\python.exe).
 *   - Runs ONLY the static local script `whisper_worker.py` (no arbitrary code).
 *   - Forces offline mode (`HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`).
 *   - Streams audio strictly in memory over stdin/stdout JSON-lines (never writes
 *     user audio to disk, never logs audio payloads).
 *   - Supports timeout and AbortSignal cancellation.
 */

import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_VENV_PYTHON = join(homedir(), '.jarvis', 'venv-voice', 'Scripts', 'python.exe')
export const DEFAULT_WHISPER_MODEL_DIR = join(homedir(), '.jarvis', 'models', 'whisper-base-uzbek')
export const DEFAULT_WORKER_SCRIPT = resolve(MODULE_DIR, 'whisper_worker.py')

const REQUIRED_WHISPER_FILES = ['config.json', 'model.safetensors', 'preprocessor_config.json', 'tokenizer_config.json']

function modelLabelFromDir(modelDir) {
  const b = basename(modelDir)
  if (b === 'whisper-base-uzbek' || b === 'whisper-small-uzbek' || b === 'whisper-medium-uzbek') {
    return `navai-uz/${b}`
  }
  return b || 'local-whisper'
}

export function checkLocalWhisperAvailability({
  pythonPath = DEFAULT_VENV_PYTHON,
  modelDir = DEFAULT_WHISPER_MODEL_DIR,
  workerScript = DEFAULT_WORKER_SCRIPT,
} = {}) {
  const pythonReady = existsSync(pythonPath)
  const workerReady = existsSync(workerScript)
  const missingFiles = REQUIRED_WHISPER_FILES.filter((f) => !existsSync(join(modelDir, f)))
  const modelReady = missingFiles.length === 0
  return {
    pythonPath,
    modelDir,
    workerScript,
    pythonReady,
    workerReady,
    modelReady,
    missingFiles,
    ready: pythonReady && workerReady && modelReady,
    model: modelLabelFromDir(modelDir),
    language: 'auto',
    task: 'transcribe',
    device: 'cpu',
  }
}

export class LocalWhisperStt {
  constructor({
    pythonPath = DEFAULT_VENV_PYTHON,
    modelDir = DEFAULT_WHISPER_MODEL_DIR,
    workerScript = DEFAULT_WORKER_SCRIPT,
  } = {}) {
    this.pythonPath = pythonPath
    this.modelDir = modelDir
    this.workerScript = workerScript
    this._proc = null
    this._readyPromise = null
    this._seq = 0
    this._pending = new Map()
    this._buf = ''
    this.loadMs = null
  }

  getAvailability() {
    return checkLocalWhisperAvailability({
      pythonPath: this.pythonPath,
      modelDir: this.modelDir,
      workerScript: this.workerScript,
    })
  }

  async ensureStarted({ timeoutMs = 45_000 } = {}) {
    if (this._proc && this._readyPromise) return this._readyPromise
    const avail = this.getAvailability()
    if (!avail.ready) {
      throw new Error(
        `Local Whisper unavailable (pythonReady=${avail.pythonReady}, workerReady=${avail.workerReady}, missing=${avail.missingFiles.join(',')}).`,
      )
    }

    this._readyPromise = new Promise((resolveReady, rejectReady) => {
      const env = {
        ...process.env,
        HF_HOME: join(homedir(), '.jarvis', 'models', 'hf'),
        HF_HUB_OFFLINE: '1',
        TRANSFORMERS_OFFLINE: '1',
        JARVIS_WHISPER_MODEL_DIR: this.modelDir,
        PYTHONIOENCODING: 'utf-8',
      }
      const proc = spawn(this.pythonPath, ['-u', this.workerScript], {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      this._proc = proc
      this._buf = ''
      let settled = false
      let stderrTail = ''

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          this.stop()
          rejectReady(new Error(`Whisper worker startup timed out after ${timeoutMs}ms.`))
        }
      }, timeoutMs)

      proc.stderr.on('data', (d) => {
        stderrTail = (stderrTail + d.toString('utf8')).slice(-1000)
      })

      proc.stdout.on('data', (chunk) => {
        this._buf += chunk.toString('utf8')
        let nl
        while ((nl = this._buf.indexOf('\n')) >= 0) {
          const line = this._buf.slice(0, nl).trim()
          this._buf = this._buf.slice(nl + 1)
          if (!line) continue
          let msg
          try {
            msg = JSON.parse(line)
          } catch {
            continue
          }
          if (msg.event === 'ready') {
            if (!settled) {
              settled = true
              clearTimeout(timer)
              this.loadMs = msg.loadMs ?? null
              resolveReady(msg)
            }
            continue
          }
          if (msg.event === 'error' && !settled) {
            settled = true
            clearTimeout(timer)
            rejectReady(new Error(msg.error || 'Whisper worker failed to start.'))
            continue
          }
          if (msg.id != null && this._pending.has(msg.id)) {
            const p = this._pending.get(msg.id)
            this._pending.delete(msg.id)
            clearTimeout(p.timer)
            if (msg.ok) p.resolve(msg)
            else p.reject(new Error(msg.error || 'Whisper transcription failed.'))
          }
        }
      })

      proc.on('error', (err) => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          rejectReady(err)
        }
        this._failAll(err)
        this._proc = null
        this._readyPromise = null
      })

      proc.on('close', (code) => {
        clearTimeout(timer)
        const err = new Error(`Whisper worker exited (code=${code}). ${stderrTail.trim().slice(0, 200)}`)
        if (!settled) {
          settled = true
          rejectReady(err)
        }
        this._failAll(err)
        this._proc = null
        this._readyPromise = null
      })
    })

    return this._readyPromise
  }

  _failAll(err) {
    for (const p of this._pending.values()) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this._pending.clear()
  }

  async _send(payload, { timeoutMs = 30_000, signal = null } = {}) {
    await this.ensureStarted()
    if (signal?.aborted) {
      const err = new Error('STT cancelled.')
      err.code = 'cancelled'
      throw err
    }
    const id = ++this._seq
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        if (this._pending.has(id)) {
          this._pending.delete(id)
          rejectReq(new Error(`Whisper worker timed out after ${timeoutMs}ms.`))
        }
      }, timeoutMs)

      const onAbort = () => {
        if (this._pending.has(id)) {
          this._pending.delete(id)
          clearTimeout(timer)
          // Stop active CPU inference immediately by terminating the worker.
          this.stop()
          const err = new Error('STT cancelled.')
          err.code = 'cancelled'
          rejectReq(err)
        }
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true })

      this._pending.set(id, {
        timer,
        resolve: (v) => {
          if (signal) signal.removeEventListener('abort', onAbort)
          resolveReq(v)
        },
        reject: (e) => {
          if (signal) signal.removeEventListener('abort', onAbort)
          rejectReq(e)
        },
      })

      this._proc.stdin.write(JSON.stringify({ id, ...payload }) + '\n')
    })
  }

  async transcribeWav(wavBuffer, { language = null, timeoutMs = 45_000, signal = null } = {}) {
    const reqLang = ['uz', 'ru', 'en'].includes(String(language ?? '').toLowerCase())
      ? String(language).toLowerCase()
      : null
    if (!wavBuffer || wavBuffer.length === 0) {
      return {
        text: '',
        language: reqLang ?? 'unknown',
        detectedLanguage: null,
        languageConfidence: null,
        languageMode: reqLang ? 'forced' : 'auto',
        task: 'transcribe',
        durationSec: 0,
        latencyMs: 0,
        provider: 'local-whisper',
      }
    }
    return this._send(
      { op: 'transcribe', wavBase64: Buffer.from(wavBuffer).toString('base64'), language: reqLang },
      { timeoutMs, signal },
    )
  }

  stop() {
    if (this._proc) {
      try {
        this._proc.kill()
      } catch {
        /* ignore */
      }
      this._proc = null
      this._readyPromise = null
    }
    this._failAll(new Error('Whisper worker stopped.'))
  }
}
