/**
 * Node.js client for the isolated, audited local GigaAM-Multilingual-v2 STT worker
 * (`bridge/speech/gigaam_worker.py`).
 *
 * Security & privacy invariants:
 *   - Disabled by default (`JARVIS_GIGAAM_ENABLED=false`).
 *   - Uses ONLY the dedicated CPython 3.12 virtualenv on C:
 *     (C:\Users\VAKSINA\.jarvis\venv-gigaam\Scripts\python.exe).
 *   - Uses ONLY pinned revision SHA c21483b5e185ff32f6fb2e2c801f92f4e7fbfee8 (`rnnt`).
 *   - Runs strictly offline in memory over stdin/stdout JSON-lines (ZERO audio written to disk).
 *   - Supports timeout, AbortSignal cancellation, clean restart, and memory cleanup.
 *   - Shadow comparison log writes metadata/transcripts ONLY (never audio bytes).
 */

import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { detectLanguage } from '../language/language-detection.mjs'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
export const PINNED_GIGAAM_SHA = 'c21483b5e185ff32f6fb2e2c801f92f4e7fbfee8'
export const GIGAAM_MODEL_ID = 'ai-sage/GigaAM-Multilingual-v2'
export const DEFAULT_GIGAAM_PYTHON = join(homedir(), '.jarvis', 'venv-gigaam', 'Scripts', 'python.exe')
export const DEFAULT_GIGAAM_MODEL_DIR = join(homedir(), '.jarvis', 'models', 'gigaam-v2')
export const DEFAULT_GIGAAM_WORKER_SCRIPT = resolve(MODULE_DIR, 'gigaam_worker.py')
export const DEFAULT_SHADOW_LOG_PATH = join(homedir(), '.jarvis', 'voice-benchmark', 'shadow-comparisons.jsonl')

const REQUIRED_GIGAAM_FILES = [
  'config.json',
  'model.safetensors',
  'vad.safetensors',
  'modeling_gigaam.py',
  'raw_tokenizer.model',
  'e2e_tokenizer.model',
]

export function checkGigaamAvailability({
  pythonPath = DEFAULT_GIGAAM_PYTHON,
  modelDir = DEFAULT_GIGAAM_MODEL_DIR,
  workerScript = DEFAULT_GIGAAM_WORKER_SCRIPT,
} = {}) {
  const pythonReady = existsSync(pythonPath)
  const workerReady = existsSync(workerScript)
  const missingFiles = REQUIRED_GIGAAM_FILES.filter((f) => !existsSync(join(modelDir, f)))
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
    model: GIGAAM_MODEL_ID,
    revision: 'rnnt',
    commitSha: PINNED_GIGAAM_SHA,
    language: 'auto',
    task: 'transcribe',
    device: 'cpu',
  }
}

export class LocalGigaamStt {
  constructor({
    pythonPath = DEFAULT_GIGAAM_PYTHON,
    modelDir = DEFAULT_GIGAAM_MODEL_DIR,
    workerScript = DEFAULT_GIGAAM_WORKER_SCRIPT,
    shadowLogPath = DEFAULT_SHADOW_LOG_PATH,
    spawnImpl = spawn,
  } = {}) {
    this.pythonPath = pythonPath
    this.modelDir = modelDir
    this.workerScript = workerScript
    this.shadowLogPath = shadowLogPath
    this._spawn = spawnImpl
    this._proc = null
    this._readyPromise = null
    this._seq = 0
    this._pending = new Map()
    this._buf = ''
    this.loadMs = null
    this.lastMemory = null
    this.restartCount = 0
    this.running = false
    this.logWriteFailures = 0
    this.lastLogError = null
  }

  getAvailability() {
    return checkGigaamAvailability({
      pythonPath: this.pythonPath,
      modelDir: this.modelDir,
      workerScript: this.workerScript,
    })
  }

  getHealth() {
    return {
      ...this.getAvailability(),
      workerWarm: Boolean(this._proc && this.running),
      loadMs: this.loadMs,
      lastMemory: this.lastMemory,
      restartCount: this.restartCount,
      pendingRequests: this._pending.size,
      shadowLogPath: this.shadowLogPath,
      logWriteFailures: this.logWriteFailures,
      lastLogError: this.lastLogError,
    }
  }

  async ensureStarted({ timeoutMs = 90_000 } = {}) {
    if (this._proc && this._readyPromise) return this._readyPromise
    const avail = this.getAvailability()
    if (!avail.ready) {
      throw new Error(
        `Local GigaAM unavailable (pythonReady=${avail.pythonReady}, workerReady=${avail.workerReady}, missing=${avail.missingFiles.join(',')}).`,
      )
    }

    this._readyPromise = new Promise((resolveReady, rejectReady) => {
      const env = {
        ...process.env,
        HF_HOME: join(homedir(), '.jarvis', 'models', 'hf-gigaam'),
        HF_HUB_OFFLINE: '1',
        TRANSFORMERS_OFFLINE: '1',
        TMP: join(homedir(), '.jarvis', 'tmp', 'gigaam'),
        TEMP: join(homedir(), '.jarvis', 'tmp', 'gigaam'),
        JARVIS_GIGAAM_MODEL_DIR: this.modelDir,
        PYTHONIOENCODING: 'utf-8',
      }
      const proc = this._spawn(this.pythonPath, ['-u', this.workerScript], {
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
          rejectReady(new Error(`GigaAM worker startup timed out after ${timeoutMs}ms.`))
        }
      }, timeoutMs)

      proc.stderr?.on('data', (d) => {
        stderrTail = (stderrTail + d.toString('utf8')).slice(-1000)
      })

      proc.stdout?.on('data', (chunk) => {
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
              this.running = true
              this.loadMs = msg.loadMs ?? null
              this.lastMemory = msg.memory ?? null
              resolveReady(msg)
            }
            continue
          }
          if (msg.event === 'error' && !settled) {
            settled = true
            clearTimeout(timer)
            rejectReady(new Error(msg.error || 'GigaAM worker failed to start.'))
            continue
          }
          if (msg.id != null && this._pending.has(msg.id)) {
            const p = this._pending.get(msg.id)
            this._pending.delete(msg.id)
            clearTimeout(p.timer)
            if (msg.memory) this.lastMemory = msg.memory
            if (msg.ok) p.resolve(msg)
            else p.reject(new Error(msg.error || 'GigaAM transcription failed.'))
          }
        }
      })

      proc.on('error', (err) => {
        clearTimeout(timer)
        this.running = false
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
        this.running = false
        const err = new Error(`GigaAM worker exited (code=${code}). ${stderrTail.trim().slice(0, 200)}`)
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
          // Recycle worker on hang so subsequent commands stay responsive.
          this.restart()
          const err = new Error(`GigaAM worker timed out after ${timeoutMs}ms.`)
          err.code = 'timeout'
          err.reason = 'worker_timeout'
          rejectReq(err)
        }
      }, timeoutMs)

      const onAbort = () => {
        if (this._pending.has(id)) {
          this._pending.delete(id)
          clearTimeout(timer)
          this.stop()
          const err = new Error('STT cancelled.')
          err.code = 'cancelled'
          err.reason = String(signal?.reason ?? 'explicit_cancel')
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

  async transcribeWav(wavBuffer, { language = 'auto', timeoutMs = 45_000, signal = null } = {}) {
    const reqLang = ['uz', 'ru', 'en', 'auto'].includes(String(language ?? 'auto').toLowerCase())
      ? String(language ?? 'auto').toLowerCase()
      : 'auto'
    if (!wavBuffer || wavBuffer.length === 0) {
      return {
        text: '',
        rawText: '',
        e2eText: '',
        language: 'unknown',
        detectedLanguage: null,
        languageConfidence: null,
        languageMode: reqLang,
        task: 'transcribe',
        durationSec: 0,
        latencyMs: 0,
        provider: 'local-gigaam',
        model: GIGAAM_MODEL_ID,
        commitSha: PINNED_GIGAAM_SHA,
      }
    }
    const res = await this._send(
      { op: 'transcribe', wavBase64: Buffer.from(wavBuffer).toString('base64'), language: reqLang },
      { timeoutMs, signal },
    )
    const scriptDet = res.text ? detectLanguage(res.text) : null
    return {
      ...res,
      // Preserve Whisper-compatible contract fields; keep acoustic detectedLanguage honest (null)
      // while exposing text-derived script classification distinctly.
      language: scriptDet?.language ?? (reqLang === 'auto' ? 'unknown' : reqLang),
      scriptDetectedLanguage: scriptDet?.language ?? null,
      scriptDetectedMixed: Boolean(scriptDet?.mixed),
      commitSha: PINNED_GIGAAM_SHA,
    }
  }

  /** Persist metadata/transcript comparison locally (NEVER raw audio or WAV bytes). */
  recordShadowComparison(entry) {
    try {
      mkdirSync(dirname(this.shadowLogPath), { recursive: true })
      const safe = {
        at: new Date().toISOString(),
        correlationId: entry.correlationId ?? null,
        sourceType: entry.sourceType ?? 'unknown',
        terminalStatus: entry.terminalStatus ?? (entry.shadowError ? 'error' : 'success'),
        cancellationReason: entry.cancellationReason ?? null,
        enqueuedAt: entry.enqueuedAt ?? null,
        startedAt: entry.startedAt ?? null,
        completedAt: entry.completedAt ?? new Date().toISOString(),
        durationSec: entry.durationSec ?? null,
        primaryProvider: entry.primaryProvider ?? 'local-whisper',
        primaryModel: entry.primaryModel ?? 'navai-uz/whisper-base-uzbek',
        primaryText: String(entry.primaryText ?? ''),
        primaryLatencyMs: entry.primaryLatencyMs ?? null,
        primaryAccepted: entry.primaryAccepted ?? null,
        shadowProvider: 'local-gigaam',
        shadowModel: GIGAAM_MODEL_ID,
        shadowCommitSha: PINNED_GIGAAM_SHA,
        shadowText: entry.shadowText != null ? String(entry.shadowText) : null,
        shadowRawText: entry.shadowRawText != null ? String(entry.shadowRawText) : null,
        shadowScriptLang: entry.shadowScriptLang ?? null,
        shadowLatencyMs: entry.shadowLatencyMs ?? null,
        shadowRtf: entry.shadowRtf ?? null,
        shadowMemory: entry.shadowMemory ?? null,
        shadowError: entry.shadowError ? String(entry.shadowError).slice(0, 200) : null,
      }
      appendFileSync(this.shadowLogPath, JSON.stringify(safe) + '\n', { encoding: 'utf8', flush: true })
      this.lastLogError = null
      return safe
    } catch (err) {
      this.logWriteFailures++
      this.lastLogError = err?.message ?? String(err)
      console.warn(`[jarvis] shadow log write failed (${this.shadowLogPath}): ${this.lastLogError}`)
      return null
    }
  }

  restart() {
    this.restartCount++
    this.stop()
  }

  stop() {
    if (this._proc) {
      try {
        this._proc.stdin?.write(JSON.stringify({ id: ++this._seq, op: 'shutdown' }) + '\n')
      } catch {
        /* ignore */
      }
      try {
        this._proc.kill()
      } catch {
        /* ignore */
      }
      this._proc = null
      this._readyPromise = null
      this.running = false
    }
    this._failAll(new Error('GigaAM worker stopped.'))
  }
}
