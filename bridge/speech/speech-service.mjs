/**
 * Uzbek-first Speech Service (STT + TTS diagnostics, adapters, caching).
 *
 * Security & privacy invariants:
 *   - NEVER auto-downloads large local models.
 *   - Groq Whisper cloud fallback uses the TRANSCRIPTION endpoint
 *     (https://api.groq.com/openai/v1/audio/transcriptions) with `language=uz`
 *     and stays DISABLED by default (`GROQ_STT_ENABLED=false`).
 *   - ElevenLabs remains strictly optional.
 *   - Never silently switches to English recognition when Uzbek STT is missing.
 *   - Keeps audio strictly in memory; never persists private recordings by default.
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import {
  DEFAULT_GAPIRING_MODEL_DIR,
  DEFAULT_TTS_RUNTIME_DIR,
  GapiringEdgeTts,
  checkGapiringAvailability,
} from './gapiring-tts.mjs'
import {
  DEFAULT_VENV_PYTHON,
  DEFAULT_WHISPER_MODEL_DIR,
  LocalWhisperStt,
  checkLocalWhisperAvailability,
} from './local-whisper-stt.mjs'
import {
  DEFAULT_GIGAAM_MODEL_DIR,
  DEFAULT_GIGAAM_PYTHON,
  DEFAULT_SHADOW_LOG_PATH,
  GIGAAM_MODEL_ID,
  LocalGigaamStt,
  PINNED_GIGAAM_SHA,
  checkGigaamAvailability,
} from './gigaam-stt.mjs'
import {
  ALLOWED_AUDIO_MIMES,
  MAX_STT_BYTES,
  detectContainerKind,
  makeAudioError,
  normalizeMime,
  validateWavBuffer,
} from './wav-validator.mjs'
import { validateTranscriptQuality } from './transcript-validator.mjs'
import { toSpokenUzbek } from '../language/uzbek-tts-lexicon.mjs'

export const GROQ_TRANSCRIPTION_URL = 'https://api.groq.com/openai/v1/audio/transcriptions'
export const DEFAULT_UZBEK_STT_PROMPT =
  "Salom Jarvis. Assalomu alaykum, boshliq. Sani kim yaratdi? Telegram, YouTube, Gmail, Chrome, Edge, Cursor, PowerShell, VaksinaMed, Firdavs, Toshkent, Samarqand, ob-havo, yangiliklar, valyuta kursi, ovozni balandroq qil, ovozni pasaytir, ovozsiz qil, to'xtat, davom ettir."

/** Fast pure-Node PCM16 WAV energy check (< 1 ms) so dead silence is NEVER uploaded to cloud STT. */
export function measurePcmWavQuick(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) return null
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return null
  let pos = 12
  let sr = 16000
  let ch = 1
  let bps = 16
  let dataStart = -1
  let dataSize = 0
  while (pos + 8 <= buffer.length) {
    const id = buffer.toString('ascii', pos, pos + 4)
    const size = buffer.readUInt32LE(pos + 4)
    if (id === 'fmt ' && pos + 24 <= buffer.length) {
      ch = buffer.readUInt16LE(pos + 10) || 1
      sr = buffer.readUInt32LE(pos + 12) || 16000
      bps = buffer.readUInt16LE(pos + 22) || 16
    } else if (id === 'data') {
      dataStart = pos + 8
      dataSize = Math.min(size, buffer.length - dataStart)
      break
    }
    pos += 8 + size + (size % 2)
  }
  if (dataStart < 0 || bps !== 16 || dataSize < 2) return null
  const samples = Math.floor(dataSize / 2)
  let peak = 0
  let sumSq = 0
  for (let i = 0; i < samples; i++) {
    const s = buffer.readInt16LE(dataStart + i * 2) / 32768
    const a = Math.abs(s)
    if (a > peak) peak = a
    sumSq += s * s
  }
  const rms = Math.sqrt(sumSq / samples)
  const durationSec = Number((samples / Math.max(1, sr * ch)).toFixed(3))
  const isSilent = peak < 0.02 || rms < 0.004
  return {
    sampleRateHz: sr,
    origChannels: ch,
    durationSec,
    peak: Number(peak.toFixed(4)),
    rms: Number(rms.toFixed(4)),
    verdict: isSilent ? 'no_speech' : 'ok',
    reason: isSilent ? `Audio energy below speech threshold (rms=${rms.toFixed(4)}, peak=${peak.toFixed(4)}).` : null,
  }
}

/** Simple bounded in-memory LRU cache for safe TTS audio reuse. */
export class AudioCache {
  constructor({ maxEntries = 64, maxBytes = 16 * 1024 * 1024 } = {}) {
    this.maxEntries = maxEntries
    this.maxBytes = maxBytes
    this.map = new Map()
    this.totalBytes = 0
  }

  get(key) {
    if (!this.map.has(key)) return null
    const val = this.map.get(key)
    this.map.delete(key)
    this.map.set(key, val)
    return val
  }

  set(key, buffer, contentType = 'audio/mpeg') {
    if (!buffer || buffer.length > this.maxBytes) return false
    if (this.map.has(key)) {
      const old = this.map.get(key)
      this.totalBytes -= old.buffer.length
      this.map.delete(key)
    }
    while ((this.map.size >= this.maxEntries || this.totalBytes + buffer.length > this.maxBytes) && this.map.size > 0) {
      const firstKey = this.map.keys().next().value
      const old = this.map.get(firstKey)
      this.totalBytes -= old.buffer.length
      this.map.delete(firstKey)
    }
    const entry = { buffer, contentType, cachedAt: Date.now() }
    this.map.set(key, entry)
    this.totalBytes += buffer.length
    return true
  }

  stats() {
    return { entries: this.map.size, bytes: this.totalBytes, maxEntries: this.maxEntries }
  }
}

export class SpeechService {
  constructor({
    languageConfig,
    projectRoot = process.cwd(),
    groqApiKey = null,
    elevenlabsApiKey = null,
    fetchImpl = fetch,
    ttsRuntimeDir = DEFAULT_TTS_RUNTIME_DIR,
    gapiringModelDir = DEFAULT_GAPIRING_MODEL_DIR,
    whisperPythonPath = DEFAULT_VENV_PYTHON,
    whisperModelDir = DEFAULT_WHISPER_MODEL_DIR,
    gigaamPythonPath = DEFAULT_GIGAAM_PYTHON,
    gigaamModelDir = DEFAULT_GIGAAM_MODEL_DIR,
    gigaamShadowLogPath = DEFAULT_SHADOW_LOG_PATH,
    gigaamSttImpl = null,
    preferredTtsProvider = process.env.JARVIS_TTS_PROVIDER || 'gapiring-edge-v2',
    ttsFallbackToLocal = true,
  }) {
    this.cfg = languageConfig
    this.projectRoot = projectRoot
    this.groqApiKey = groqApiKey || null
    this.elevenlabsApiKey = elevenlabsApiKey || null
    this.fetch = fetchImpl
    this.preferredTtsProvider = preferredTtsProvider
    this.ttsFallbackToLocal = Boolean(ttsFallbackToLocal)
    this.ttsRuntimeDir = ttsRuntimeDir
    this.gapiringModelDir = gapiringModelDir
    this.whisperPythonPath = whisperPythonPath
    this.whisperModelDir = whisperModelDir
    this.gigaamPythonPath = gigaamPythonPath
    this.gigaamModelDir = gigaamModelDir
    this.localTts = new GapiringEdgeTts({
      runtimeDir: ttsRuntimeDir,
      modelDir: gapiringModelDir,
    })
    this.localStt = new LocalWhisperStt({
      pythonPath: whisperPythonPath,
      modelDir: whisperModelDir,
    })
    this.gigaamStt =
      gigaamSttImpl ??
      new LocalGigaamStt({
        pythonPath: gigaamPythonPath,
        modelDir: gigaamModelDir,
        shadowLogPath: gigaamShadowLogPath,
      })
    this.ttsCache = new AudioCache()
    this._shadowInFlight = null
    this._shadowAbort = null
    this._shadowQueue = []
    this._shadowDraining = false
    this._shadowSeq = 0
    this.metrics = {
      sttRequests: 0,
      sttSuccesses: 0,
      sttErrors: 0,
      lastSttLatencyMs: null,
      lastSttProvider: null,
      lastSttError: null,
      shadowRuns: 0,
      shadowSuccesses: 0,
      shadowCancelled: 0,
      shadowTimeouts: 0,
      shadowDropped: 0,
      shadowErrors: 0,
      lastShadowLatencyMs: null,
      lastShadowError: null,
      lastShadowCancellationReason: null,
      lastShadowComparison: null,
      ttsRequests: 0,
      ttsSuccesses: 0,
      ttsCacheHits: 0,
      lastTtsLatencyMs: null,
      lastTtsProvider: null,
      lastTtsError: null,
    }
  }

  _hasNodePkg(pkgName) {
    return existsSync(join(this.projectRoot, 'node_modules', ...pkgName.split('/')))
  }

  _hasHfCachedModel(repoId) {
    const slug = `models--${repoId.replace(/\//g, '--')}`
    const roots = [
      process.env.HF_HOME ? join(process.env.HF_HOME, 'hub') : null,
      join(homedir(), '.cache', 'huggingface', 'hub'),
    ].filter(Boolean)
    return roots.some((r) => existsSync(join(r, slug)))
  }

  getStatus() {
    const localWhisper = checkLocalWhisperAvailability({
      pythonPath: this.whisperPythonPath,
      modelDir: this.whisperModelDir,
    })
    const localGigaam =
      typeof this.gigaamStt?.getHealth === 'function'
        ? this.gigaamStt.getHealth()
        : checkGigaamAvailability({
            pythonPath: this.gigaamPythonPath,
            modelDir: this.gigaamModelDir,
          })
    const gigaamEnabled = Boolean(this.cfg.stt.gigaamEnabled)
    const gigaamShadowMode = Boolean(this.cfg.stt.gigaamShadowMode)
    const configuredSttProvider = this.cfg.stt.provider ?? 'whisper'
    const gigaamActive = gigaamEnabled && configuredSttProvider === 'gigaam' && Boolean(localGigaam.ready)
    const localGapiring = checkGapiringAvailability({
      runtimeDir: this.ttsRuntimeDir,
      modelDir: this.gapiringModelDir,
    })
    const transformersJs = this._hasNodePkg('@huggingface/transformers')
    const baseWhisperCached = localWhisper.modelReady || this._hasHfCachedModel('navai-uz/whisper-base-uzbek')
    const medWhisperCached = this._hasHfCachedModel('navai-uz/whisper-medium-uzbek')
    const localSttReady = localWhisper.ready || gigaamActive
    const groqSttReady = Boolean(this.cfg.stt.groqEnabled && this.groqApiKey)
    const elevenSttReady = Boolean(this.elevenlabsApiKey)

    const gapiringInstalled = localGapiring.packageInstalled || this._hasNodePkg('gapiring')
    const gapiringCached = localGapiring.modelReady
    const localTtsReady = localGapiring.ready
    const elevenTtsReady = Boolean(this.elevenlabsApiKey)

    let activeSttProvider = 'browser'
    let activeSttModel = 'SpeechRecognition (uz-UZ)'
    let sttBlocker = null
    if (gigaamActive) {
      activeSttProvider = 'local-gigaam'
      activeSttModel = GIGAAM_MODEL_ID
    } else if (groqSttReady) {
      activeSttProvider = 'groq-whisper'
      activeSttModel = this.cfg.stt.groqModel
    } else if (localWhisper.ready) {
      activeSttProvider = 'local-whisper'
      activeSttModel = localWhisper.model || 'navai-uz/whisper-base-uzbek'
    } else if (elevenSttReady) {
      activeSttProvider = 'elevenlabs'
      activeSttModel = this.cfg.stt.elevenlabsModel
    } else {
      sttBlocker =
        'Local Uzbek Whisper (navai-uz/whisper-base-uzbek) not ready ' +
        `(python=${localWhisper.pythonReady}, model=${localWhisper.modelReady}); ` +
        'Groq Whisper fallback disabled (GROQ_STT_ENABLED=false); ElevenLabs key not set. ' +
        'Using browser SpeechRecognition with uz-UZ (do not silently fall back to English).'
    }

    let activeTtsProvider = 'browser'
    let activeTtsModel = 'speechSynthesis (uz-UZ check)'
    let ttsBlocker = null
    if (localTtsReady) {
      activeTtsProvider = 'gapiring-edge-v2'
      activeTtsModel = 'islomov/gapi-uz-gapiring-v2'
    } else if (elevenTtsReady) {
      activeTtsProvider = 'elevenlabs'
      activeTtsModel = this.cfg.tts.elevenlabsModelId
    } else {
      ttsBlocker =
        'Local Gapiring Edge v2 not ready ' +
        `(package=${localGapiring.packageInstalled}, model=${localGapiring.modelReady}); ` +
        'ElevenLabs not configured. Falling back to browser speechSynthesis only if an Uzbek voice is actually installed.'
    }

    return {
      stt: {
        provider: activeSttProvider,
        model: activeSttModel,
        inputLanguage: this.cfg.stt.inputLanguage ?? 'auto',
        language: this.cfg.stt.forceLanguage ?? 'auto',
        task: this.cfg.stt.task,
        sampleRateHz: this.cfg.stt.sampleRateHz,
        channels: this.cfg.stt.channels,
        persistAudio: false,
        localReady: localSttReady,
        localRuntimePresent: localWhisper.pythonReady || transformersJs,
        localWorker: localWhisper,
        gigaam: {
          enabled: gigaamEnabled,
          shadowMode: gigaamShadowMode,
          activeAsProduction: gigaamActive,
          configuredProvider: configuredSttProvider,
          commitSha: PINNED_GIGAAM_SHA,
          ...localGigaam,
          shadowMetrics: {
            runs: this.metrics.shadowRuns,
            successes: this.metrics.shadowSuccesses,
            cancelled: this.metrics.shadowCancelled,
            timeouts: this.metrics.shadowTimeouts,
            dropped: this.metrics.shadowDropped,
            errors: this.metrics.shadowErrors,
            queued: this._shadowQueue.length,
            lastLatencyMs: this.metrics.lastShadowLatencyMs,
            lastError: this.metrics.lastShadowError,
            lastCancellationReason: this.metrics.lastShadowCancellationReason,
            lastComparison: this.metrics.lastShadowComparison,
          },
        },
        localCandidates: {
          'navai-uz/whisper-base-uzbek': { cached: baseWhisperCached, params: '~74M', license: 'Apache-2.0', format: 'safetensors' },
          'navai-uz/whisper-medium-uzbek': { cached: medWhisperCached, params: '~769M', license: 'Apache-2.0', format: 'safetensors' },
        },
        groqFallback: {
          enabled: Boolean(this.cfg.stt.groqEnabled),
          configured: Boolean(this.groqApiKey),
          ready: groqSttReady,
          model: this.cfg.stt.groqModel,
          endpoint: GROQ_TRANSCRIPTION_URL,
          mode: 'transcriptions',
        },
        elevenlabsReady: elevenSttReady,
        blocker: sttBlocker,
      },
      tts: {
        provider: activeTtsProvider,
        preferredProvider: this.preferredTtsProvider,
        fallbackToLocalUzbek: this.ttsFallbackToLocal,
        model: activeTtsModel,
        preferredVoice: this.cfg.tts.preferredVoice,
        preferredSpeed: this.cfg.tts.preferredSpeed,
        localReady: localTtsReady,
        gapiringInstalled,
        gapiringCached,
        isolatedRuntime: localGapiring,
        localCandidate: {
          name: 'Gapiring Edge v2',
          repo: 'islomov/gapi-uz-gapiring-v2',
          params: '~110M',
          approxSizeMb: 113,
          sampleRateHz: 24000,
          voices: ['f1', 'm1'],
        },
        elevenlabsReady: elevenTtsReady,
        elevenlabsModel: this.cfg.tts.elevenlabsModelId,
        cache: this.ttsCache.stats(),
        blocker: ttsBlocker,
      },
      metrics: { ...this.metrics },
    }
  }

  /**
   * Groq Whisper transcription (strictly `/audio/transcriptions`, `language=uz`).
   * Refuses unless `GROQ_STT_ENABLED=true` AND `GROQ_API_KEY` is present.
   */
  async transcribeWithGroq({ buffer, mimeType = 'audio/webm', language = 'uz', signal = null }) {
    if (!this.cfg.stt.groqEnabled) {
      throw new Error('Groq STT disabled (set GROQ_STT_ENABLED=true after verifying account quota/pricing).')
    }
    if (!this.groqApiKey) {
      throw new Error('GROQ_API_KEY not configured for Groq Whisper STT.')
    }
    const ext = mimeType.includes('ogg')
      ? 'ogg'
      : mimeType.includes('mp4') || mimeType.includes('mpeg')
        ? 'mp4'
        : mimeType.includes('wav')
          ? 'wav'
          : 'webm'

    const normLang = String(language ?? 'auto').trim().toLowerCase()
    const explicitLang = ['uz', 'ru', 'en'].includes(normLang) ? normLang : null
    const form = new FormData()
    form.append('model', this.cfg.stt.groqModel)
    if (explicitLang) form.append('language', explicitLang)
    form.append('temperature', '0')
    form.append('prompt', DEFAULT_UZBEK_STT_PROMPT)
    form.append('response_format', 'verbose_json')
    form.append('file', new Blob([buffer], { type: mimeType }), `speech.${ext}`)

    const t0 = Date.now()
    this.metrics.sttRequests++
    try {
      const res = await this.fetch(GROQ_TRANSCRIPTION_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.groqApiKey}` },
        body: form,
        signal: signal ?? AbortSignal.timeout(8_000),
      })
      const latencyMs = Date.now() - t0
      this.metrics.lastSttLatencyMs = latencyMs
      this.metrics.lastSttProvider = 'groq-whisper'
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        this.metrics.sttErrors++
        this.metrics.lastSttError = `HTTP ${res.status}`
        throw new Error(`Groq STT failed (HTTP ${res.status}): ${body.slice(0, 160)}`)
      }
      const data = await res.json()
      this.metrics.sttSuccesses++
      this.metrics.lastSttError = null
      return {
        text: String(data.text ?? '').replace(/[«»„“”]+/g, ' ').replace(/\s+/g, ' ').trim(),
        language: data.language ?? explicitLang ?? 'unknown',
        detectedLanguage: data.language ?? explicitLang ?? null,
        provider: 'groq-whisper',
        model: this.cfg.stt.groqModel,
        latencyMs,
        durationSec: data.duration ?? null,
      }
    } catch (err) {
      this.metrics.sttErrors++
      this.metrics.lastSttError = err?.message ?? String(err)
      throw err
    }
  }

  /**
   * Queue GigaAM shadow execution sequentially (Phase 2.2.15).
   *
   * Guarantees:
   *   - A new Whisper request completing NEVER preemptively aborts an in-flight GigaAM shadow job.
   *   - Every enqueued item records EXACTLY ONE terminal status:
   *     'success' | 'error' | 'timeout' | 'cancelled' (with structured cancellationReason).
   *   - Explicit cancelShadow(reason) / stop() cancels immediately.
   *   - Bounded FIFO queue (max 8) prevents unbounded memory retention of WAV copies.
   */
  _runShadowGigaam({ wavCopy, language = 'auto', primaryResult, sourceType = 'live_mic' }) {
    if (!this.cfg.stt.gigaamShadowMode || !this.gigaamStt) return null
    const avail = this.gigaamStt.getAvailability?.()
    if (avail && !avail.ready) return null

    const correlationId = `sh_${Date.now().toString(36)}_${++this._shadowSeq}`
    const enqueuedAt = new Date().toISOString()

    // Bound queue to 8 pending copies so RAM cannot grow unchecked under bursts.
    if (this._shadowQueue.length >= 8) {
      const oldest = this._shadowQueue.shift()
      this.metrics.shadowDropped++
      this.metrics.lastShadowCancellationReason = 'queue_overflow'
      const saved = this.gigaamStt.recordShadowComparison?.({
        correlationId: oldest.correlationId,
        sourceType: oldest.sourceType,
        terminalStatus: 'cancelled',
        cancellationReason: 'queue_overflow',
        enqueuedAt: oldest.enqueuedAt,
        durationSec: oldest.primaryResult.durationSec ?? null,
        primaryProvider: oldest.primaryResult.provider ?? 'local-whisper',
        primaryModel: oldest.primaryResult.model ?? 'navai-uz/whisper-base-uzbek',
        primaryText: oldest.primaryResult.text ?? '',
        primaryLatencyMs: oldest.primaryResult.latencyMs ?? null,
        primaryAccepted: oldest.primaryResult.accepted ?? null,
        shadowError: 'Shadow queue full (oldest dropped).',
      })
      oldest.resolve(saved)
    }

    this.metrics.shadowRuns++
    let resolveJob
    const jobPromise = new Promise((resolve) => {
      resolveJob = resolve
    })
    this._shadowQueue.push({
      correlationId,
      enqueuedAt,
      wavCopy,
      language: language ?? 'auto',
      primaryResult,
      sourceType,
      resolve: resolveJob,
    })
    this._shadowInFlight = jobPromise
    this._drainShadowQueue()
    return jobPromise
  }

  _drainShadowQueue() {
    if (this._shadowDraining) return
    const next = this._shadowQueue.shift()
    if (!next) return
    this._shadowDraining = true
    const shadowAc = new AbortController()
    this._shadowAbort = shadowAc
    const startedAt = new Date().toISOString()

    void (async () => {
      try {
        const gRes = await this.gigaamStt.transcribeWav(next.wavCopy, {
          language: next.language,
          signal: shadowAc.signal,
        })
        this.metrics.shadowSuccesses++
        this.metrics.lastShadowLatencyMs = gRes.latencyMs ?? null
        this.metrics.lastShadowError = null
        const saved = this.gigaamStt.recordShadowComparison?.({
          correlationId: next.correlationId,
          sourceType: next.sourceType,
          terminalStatus: 'success',
          cancellationReason: null,
          enqueuedAt: next.enqueuedAt,
          startedAt,
          durationSec: gRes.durationSec ?? next.primaryResult.durationSec ?? null,
          primaryProvider: next.primaryResult.provider ?? 'local-whisper',
          primaryModel: next.primaryResult.model ?? 'navai-uz/whisper-base-uzbek',
          primaryText: next.primaryResult.text ?? '',
          primaryLatencyMs: next.primaryResult.latencyMs ?? null,
          primaryAccepted: next.primaryResult.accepted ?? null,
          shadowText: gRes.text ?? '',
          shadowRawText: gRes.rawText ?? '',
          shadowScriptLang: gRes.scriptDetectedLanguage ?? null,
          shadowLatencyMs: gRes.latencyMs ?? null,
          shadowRtf: gRes.rtf ?? null,
          shadowMemory: gRes.memory ?? null,
        })
        this.metrics.lastShadowComparison = saved
        next.resolve(saved)
      } catch (err) {
        const isCancelled = err?.code === 'cancelled' || shadowAc.signal.aborted
        const isTimeout = err?.code === 'timeout' || /timed out/i.test(err?.message ?? '')
        const terminalStatus = isCancelled ? 'cancelled' : isTimeout ? 'timeout' : 'error'
        const cancellationReason = isCancelled
          ? String(err?.reason ?? shadowAc.signal.reason ?? 'explicit_cancel')
          : isTimeout
            ? 'worker_timeout'
            : null
        if (isCancelled) {
          this.metrics.shadowCancelled++
          this.metrics.lastShadowCancellationReason = cancellationReason
        } else if (isTimeout) {
          this.metrics.shadowTimeouts++
        } else {
          this.metrics.shadowErrors++
        }
        this.metrics.lastShadowError = err?.message ?? String(err)
        const saved = this.gigaamStt.recordShadowComparison?.({
          correlationId: next.correlationId,
          sourceType: next.sourceType,
          terminalStatus,
          cancellationReason,
          enqueuedAt: next.enqueuedAt,
          startedAt,
          durationSec: next.primaryResult.durationSec ?? null,
          primaryProvider: next.primaryResult.provider ?? 'local-whisper',
          primaryModel: next.primaryResult.model ?? 'navai-uz/whisper-base-uzbek',
          primaryText: next.primaryResult.text ?? '',
          primaryLatencyMs: next.primaryResult.latencyMs ?? null,
          primaryAccepted: next.primaryResult.accepted ?? null,
          shadowError: this.metrics.lastShadowError,
        })
        this.metrics.lastShadowComparison = saved
        next.resolve(saved)
      } finally {
        if (this._shadowAbort === shadowAc) this._shadowAbort = null
        this._shadowDraining = false
        if (this._shadowQueue.length > 0) this._drainShadowQueue()
      }
    })()
  }

  /** Explicitly cancel active & queued shadow work (e.g. session stop / shutdown). */
  cancelShadow(reason = 'explicit_stop') {
    while (this._shadowQueue.length > 0) {
      const queued = this._shadowQueue.shift()
      this.metrics.shadowCancelled++
      this.metrics.lastShadowCancellationReason = reason
      const saved = this.gigaamStt?.recordShadowComparison?.({
        correlationId: queued.correlationId,
        sourceType: queued.sourceType,
        terminalStatus: 'cancelled',
        cancellationReason: reason,
        enqueuedAt: queued.enqueuedAt,
        durationSec: queued.primaryResult.durationSec ?? null,
        primaryProvider: queued.primaryResult.provider ?? 'local-whisper',
        primaryModel: queued.primaryResult.model ?? 'navai-uz/whisper-base-uzbek',
        primaryText: queued.primaryResult.text ?? '',
        primaryLatencyMs: queued.primaryResult.latencyMs ?? null,
        primaryAccepted: queued.primaryResult.accepted ?? null,
        shadowError: `STT cancelled (${reason}).`,
      })
      queued.resolve(saved)
    }
    if (this._shadowAbort) {
      try { this._shadowAbort.abort(reason) } catch { /* ignore */ }
      this._shadowAbort = null
    }
  }

  async transcribeAudio({ buffer, mimeType = 'audio/webm', requestedLanguage = 'auto', sourceType = 'live_mic', signal = null }) {
    if (signal?.aborted) {
      const err = new Error('STT cancelled.')
      err.code = 'cancelled'
      throw err
    }
    if (!buffer || buffer.length === 0) {
      throw makeAudioError('empty_audio', 'Audio payload is empty.')
    }
    if (buffer.length > MAX_STT_BYTES) {
      throw makeAudioError('oversized_audio', `Audio payload exceeds ${Math.round(MAX_STT_BYTES / 1024 / 1024)} MB limit.`)
    }
    const baseMime = normalizeMime(mimeType)
    if (baseMime && !ALLOWED_AUDIO_MIMES.includes(baseMime)) {
      throw makeAudioError('unsupported_format', `Unsupported audio MIME type "${baseMime}".`)
    }

    const kind = detectContainerKind(buffer, mimeType)
    const rawReqLang = String(requestedLanguage ?? 'auto').trim().toLowerCase()
    const langTag = ['uz', 'ru', 'en'].includes(rawReqLang) ? rawReqLang : 'auto'
    const whisperLang = langTag === 'auto' ? null : langTag
    const status = this.getStatus()

    if (kind === 'unknown') {
      throw makeAudioError('corrupt_audio', `Unrecognized or corrupt audio payload (MIME "${baseMime || 'none'}").`)
    }

    if (kind === 'wav') {
      // Strictly validate RIFF/WAVE header, encoding, sample rate, and duration.
      validateWavBuffer(buffer)

      // GigaAM-Multilingual-v2 production route when enabled (JARVIS_GIGAAM_ENABLED=true AND JARVIS_STT_PROVIDER=gigaam,
      // or auto-selected by bridge/server.mjs when installed locally). Falls back cleanly to local Whisper on error/timeout.
      if (status.stt.gigaam?.activeAsProduction) {
        const t0 = Date.now()
        this.metrics.sttRequests++
        // Pass explicit language conditioning tag ('uz'/'ru'/'en') to GigaAM-v2's FiLM + Late-Fusion
        // layers! Benchmarked on real Uzbek phrases: 'auto' = 23.9% WER (Cyrillic leakage),
        // 'uz' = 7.2% raw / ~3.0% semantic WER with ZERO Cyrillic contamination!
        const defLang = String(this.cfg.defaultLanguage ?? 'uz-Latn')
        const gigaamLang =
          langTag === 'auto'
            ? (/^uz/i.test(defLang) ? 'uz' : /^ru/i.test(defLang) ? 'ru' : /^en/i.test(defLang) ? 'en' : 'auto')
            : langTag
        try {
          const res = await this.gigaamStt.transcribeWav(buffer, { language: gigaamLang, signal })
          const cleanText = String(res.text ?? '').replace(/[«»„“”]+/g, ' ').replace(/\s+/g, ' ').trim()
          const gate = validateTranscriptQuality({
            text: cleanText,
            audioQuality: res.audioQuality ?? null,
            avgLogProb: null,
          })
          this.metrics.sttSuccesses++
          this.metrics.lastSttLatencyMs = res.latencyMs ?? (Date.now() - t0)
          this.metrics.lastSttProvider = 'local-gigaam'
          this.metrics.lastSttError = null
          return {
            ...res,
            text: cleanText,
            accepted: gate.accepted,
            qualityStatus: gate.status,
            qualityReason: gate.reason,
            uzMessage: gate.uzMessage,
          }
        } catch (err) {
          this.metrics.sttErrors++
          this.metrics.lastSttError = err?.message ?? String(err)
          if (signal?.aborted || !status.stt.localWorker?.ready) throw err
          try {
            const fbRes = await this.localStt.transcribeWav(buffer, { language: whisperLang, signal })
            const fbText = String(fbRes.text ?? '').replace(/[«»„“”]+/g, ' ').replace(/\s+/g, ' ').trim()
            const fbGate = validateTranscriptQuality({
              text: fbText,
              audioQuality: fbRes.audioQuality ?? null,
              avgLogProb: typeof fbRes.avgLogProb === 'number' ? fbRes.avgLogProb : null,
            })
            this.metrics.sttSuccesses++
            this.metrics.lastSttLatencyMs = fbRes.latencyMs ?? (Date.now() - t0)
            this.metrics.lastSttProvider = 'local-whisper'
            this.metrics.lastSttError = null
            return {
              ...fbRes,
              text: fbText,
              fallbackFrom: 'local-gigaam',
              accepted: fbGate.accepted,
              qualityStatus: fbGate.status,
              qualityReason: fbGate.reason,
              uzMessage: fbGate.uzMessage,
            }
          } catch (fbErr) {
            this.metrics.sttErrors++
            this.metrics.lastSttError = fbErr?.message ?? String(fbErr)
            throw fbErr
          }
        }
      }

      // High-accuracy fast path: when owner explicitly enables GROQ_STT_ENABLED=true,
      // prefer Groq whisper-large-v3 (~250ms, 1.55B params, Uzbek prompt hint) with
      // local <1ms silence guard and automatic offline fallback to local Whisper!
      if (status.stt.groqFallback?.ready) {
        const quick = measurePcmWavQuick(buffer)
        if (quick && quick.verdict === 'no_speech') {
          const gate = validateTranscriptQuality({ text: '', audioQuality: quick })
          return {
            text: '',
            language: 'unknown',
            detectedLanguage: null,
            provider: 'groq-whisper',
            model: this.cfg.stt.groqModel,
            latencyMs: 1,
            audioQuality: quick,
            accepted: gate.accepted,
            qualityStatus: gate.status,
            qualityReason: gate.reason,
            uzMessage: gate.uzMessage,
          }
        }
        try {
          // Groq whisper-large-v3 can mis-detect short Uzbek clips as Lithuanian/Turkish
          // when `language` is omitted; hint `uz` when defaultLanguage is Uzbek unless caller explicitly chose EN/RU.
          const groqLang = langTag === 'auto' && /^uz/i.test(String(this.cfg.defaultLanguage ?? 'uz-Latn')) ? 'uz' : langTag
          const gRes = await this.transcribeWithGroq({ buffer, mimeType, language: groqLang, signal })
          const gate = validateTranscriptQuality({ text: gRes.text, audioQuality: quick })
          return {
            ...gRes,
            audioQuality: quick,
            accepted: gate.accepted,
            qualityStatus: gate.status,
            qualityReason: gate.reason,
            uzMessage: gate.uzMessage,
          }
        } catch (err) {
          if (signal?.aborted) throw err
          // Graceful offline fallback to local Whisper when Groq fails/times out/rate-limits.
          if (!status.stt.localReady) throw err
        }
      }

      if (status.stt.localReady) {
        const t0 = Date.now()
        this.metrics.sttRequests++
        try {
          const res = await this.localStt.transcribeWav(buffer, { language: whisperLang, signal })
          const gate = validateTranscriptQuality({
            text: res.text,
            audioQuality: res.audioQuality ?? null,
            avgLogProb: typeof res.avgLogProb === 'number' ? res.avgLogProb : null,
          })
          this.metrics.sttSuccesses++
          this.metrics.lastSttLatencyMs = res.latencyMs ?? (Date.now() - t0)
          this.metrics.lastSttProvider = 'local-whisper'
          this.metrics.lastSttError = null
          const primaryResult = {
            ...res,
            accepted: gate.accepted,
            qualityStatus: gate.status,
            qualityReason: gate.reason,
            uzMessage: gate.uzMessage,
          }
          // Non-blocking shadow copy (Whisper Base remains the sole production result!).
          if (this.cfg.stt.gigaamShadowMode && !signal?.aborted) {
            const wavCopy = Buffer.from(buffer)
            this._runShadowGigaam({
              wavCopy,
              language: langTag,
              primaryResult,
              sourceType,
            })
          }
          return primaryResult
        } catch (err) {
          this.metrics.sttErrors++
          this.metrics.lastSttError = err?.message ?? String(err)
          throw err
        }
      }
    } else if (status.stt.localReady) {
      // NEVER silently fall back to cloud STT when local Whisper is active!
      throw makeAudioError(
        'unsupported_format',
        `Local offline Whisper requires 16 kHz PCM WAV (received ${kind}). Decode WebM/Opus in browser memory before posting to /stt.`,
      )
    }

    if (buffer.length < 1200) {
      return { text: '', language: langTag, provider: 'none', latencyMs: 0 }
    }

    if (status.stt.groqFallback.ready) {
      return this.transcribeWithGroq({ buffer, mimeType, language: langTag, signal })
    }

    if (status.stt.elevenlabsReady) {
      const ext = mimeType.includes('ogg')
        ? 'ogg'
        : mimeType.includes('mp4') || mimeType.includes('mpeg')
          ? 'mp4'
          : mimeType.includes('wav')
            ? 'wav'
            : 'webm'
      const form = new FormData()
      form.append('model_id', this.cfg.stt.elevenlabsModel)
      form.append('language_code', langTag)
      form.append('file', new Blob([buffer], { type: mimeType }), `speech.${ext}`)

      const t0 = Date.now()
      this.metrics.sttRequests++
      const res = await this.fetch('https://api.elevenlabs.io/v1/speech-to-text', {
        method: 'POST',
        headers: { 'xi-api-key': this.elevenlabsApiKey },
        body: form,
        signal: signal ?? AbortSignal.timeout(20_000),
      })
      const latencyMs = Date.now() - t0
      this.metrics.lastSttLatencyMs = latencyMs
      this.metrics.lastSttProvider = 'elevenlabs'
      if (!res.ok) {
        this.metrics.sttErrors++
        this.metrics.lastSttError = `HTTP ${res.status}`
        throw new Error(`ElevenLabs STT failed (HTTP ${res.status}).`)
      }
      const data = await res.json()
      this.metrics.sttSuccesses++
      this.metrics.lastSttError = null
      return {
        text: String(data.text ?? '').trim(),
        language: data.language_code ?? langTag,
        provider: 'elevenlabs',
        model: this.cfg.stt.elevenlabsModel,
        latencyMs,
      }
    }

    const err = new Error(status.stt.blocker ?? 'Uzbek STT unavailable.')
    err.code = 'uzbek_stt_unavailable'
    throw err
  }

  async synthesizeSpeech({ text, voice = null, role = 'assistant_formal', manner = 'neutral', pace = null, signal = null }) {
    const clean = toSpokenUzbek(String(text ?? '').trim())
    if (!clean) {
      const err = new Error('No speakable text left after TTS sanitization.')
      err.code = 'empty_spoken_text'
      throw err
    }
    const chosenVoice = voice === 'f1' || voice === 'm1' ? voice : this.cfg.tts.preferredVoice
    const cacheKey = `${chosenVoice}:${role}:${manner}:${pace ?? ''}:${clean}`
    const cached = this.ttsCache.get(cacheKey)
    if (cached) {
      this.metrics.ttsCacheHits++
      this.metrics.lastTtsProvider = 'gapiring-edge-v2'
      return {
        buffer: cached.buffer,
        contentType: cached.contentType,
        provider: 'gapiring-edge-v2',
        model: 'islomov/gapi-uz-gapiring-v2',
        voice: chosenVoice,
        cached: true,
        latencyMs: 0,
      }
    }
    const status = this.getStatus()
    if (!status.tts.localReady) {
      const err = new Error(status.tts.blocker ?? 'Local Uzbek TTS unavailable.')
      err.code = 'uzbek_tts_unavailable'
      throw err
    }
    this.metrics.ttsRequests++
    try {
      const out = await this.localTts.synthesizeWav(clean, {
        voice: chosenVoice,
        role,
        manner,
        ...(pace ? { pace } : {}),
        signal,
      })
      this.metrics.ttsSuccesses++
      this.metrics.lastTtsLatencyMs = out.latencyMs
      this.metrics.lastTtsProvider = 'gapiring-edge-v2'
      this.metrics.lastTtsError = null
      this.ttsCache.set(cacheKey, out.buffer, out.contentType)
      return { ...out, cached: false }
    } catch (err) {
      this.metrics.lastTtsError = err?.message ?? String(err)
      throw err
    }
  }

  /**
   * Non-blocking TTS streaming helper: sanitizes text, serves cached WAV on hit
   * (~0 ms!), otherwise yields real-time 24 kHz f32le PCM chunks (~94 ms TTFA!).
   */
  async prepareStreamSpeech({ text, voice = null, role = 'assistant_formal', manner = 'neutral', pace = null, signal = null }) {
    const clean = toSpokenUzbek(String(text ?? '').trim())
    if (!clean) {
      const err = new Error('No speakable text left after TTS sanitization.')
      err.code = 'empty_spoken_text'
      throw err
    }
    const chosenVoice = voice === 'f1' || voice === 'm1' ? voice : this.cfg.tts.preferredVoice
    const cacheKey = `${chosenVoice}:${role}:${manner}:${pace ?? ''}:${clean}`
    const cached = this.ttsCache.get(cacheKey)
    if (cached) {
      this.metrics.ttsCacheHits++
      this.metrics.lastTtsProvider = 'gapiring-edge-v2'
      return {
        cached: true,
        buffer: cached.buffer,
        contentType: cached.contentType,
        provider: 'gapiring-edge-v2',
        voice: chosenVoice,
        latencyMs: 0,
      }
    }
    const status = this.getStatus()
    if (!status.tts.localReady) {
      const err = new Error(status.tts.blocker ?? 'Local Uzbek TTS unavailable.')
      err.code = 'uzbek_tts_unavailable'
      throw err
    }
    this.metrics.ttsRequests++
    this.metrics.lastTtsProvider = 'gapiring-edge-v2'
    return {
      cached: false,
      provider: 'gapiring-edge-v2',
      voice: chosenVoice,
      cleanText: clean,
      stream: this.localTts.synthesizeStream(clean, {
        voice: chosenVoice,
        role,
        manner,
        ...(pace ? { pace } : {}),
        signal,
      }),
    }
  }

  /** Pre-warm Gapiring Edge v2 worker & cache top common Uzbek short replies. */
  async prewarmTts(phrases = [
    'Eshitaman, boshliq.',
    'Salom, boshliq. Qanday yordam beray?',
    'Yaxshiman, rahmat. Siz-chi, boshliq?',
    'Men Jarvisman. Egam va dasturchim, Firdavs.',
    "To'xtatdim.",
    "Arzimaydi. Yana biror yordam kerak bo'lsa, ayting.",
  ]) {
    const status = this.getStatus()
    if (!status.tts.localReady) return { warmed: false, cached: 0 }
    await this.localTts.prewarm().catch(() => null)
    let cached = 0
    for (const p of phrases) {
      try {
        await this.synthesizeSpeech({ text: p })
        cached++
      } catch {
        /* ignore non-fatal warmup error */
      }
    }
    return { warmed: true, cached, loadMs: this.localTts.loadMs }
  }

  stop() {
    this.cancelShadow('session_shutdown')
    this.localTts.stop()
    this.localStt.stop()
    this.gigaamStt?.stop?.()
  }
}
