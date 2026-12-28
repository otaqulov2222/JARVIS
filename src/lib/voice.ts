import { BRIDGE_HTTP_URL } from '../config'
import { getFilteredMic, getMic, releaseMic } from './audio'
import { speakingNow, speakingSince } from './tts'
import { startVad, type Vad } from './vad'
import { caps, healthSnapshot } from './capabilities'
import { useStore } from '../store'
import { speechTagForLanguage, uiStrings } from './i18n'
import { convertBlobToPcmWav } from './wav-encoder'

/**
 * The voice loop.
 *
 * One recogniser, running for the life of the page. It is never torn down for
 * a turn, and that single fact is most of what separates this from a kiosk:
 * the microphone is still open while JARVIS is talking, so you can cut him off
 * the way you would cut off a person.
 *
 * The obvious design — one recogniser hunting for the wake word, a second one
 * capturing the command, stopping the first to start the second because the
 * browser only hands out one at a time — is what this replaces. It works, but
 * nothing is listening during an answer, so barge-in is impossible, and every
 * restart leaves a quarter-second of deafness that eats whole wake words.
 *
 * Keeping the mic open costs one thing: JARVIS hears himself through the
 * speakers. That is handled here in text rather than in acoustics — see
 * `isEcho` — because the browser gives SpeechRecognition its own capture and
 * won't let us put a canceller in front of it.
 */

export type VoiceMode =
  /** Powered down. Only his name matters. */
  | 'wake'
  /** He is expecting you to speak. Everything is a command. */
  | 'command'
  /** He is thinking or talking. Anything you say is an interruption. */
  | 'guard'
  /** Something is playing that must not be transcribed at all. */
  | 'deaf'

export type VoiceHandlers = {
  /** Read fresh on every result, so the app never has to re-subscribe. */
  mode: () => VoiceMode
  /** When true (direct mic session), wake-word gating is completely bypassed. */
  bypassWake?: () => boolean
  /** Selected audio input deviceId (empty string = browser default). */
  deviceId?: string
  /** Optional AbortSignal to cancel in-flight STT fetches immediately on stop. */
  signal?: AbortSignal
  /** Lifecycle hooks for the central VoiceSessionController. */
  onRecordingStart?: () => void
  onRecordingEnd?: () => void
  onTranscribing?: () => void
  onTranscriptRejected?: (uzMessage: string, status: string) => void
  /** Fired on his name, from a partial — waiting for endpointing feels slow.
   *  `trailing` is whatever followed it, so "Jarvis, what's the weather" is
   *  one breath rather than two turns. */
  onWake: (trailing: string) => void
  /** The user has genuinely started talking. This is the barge-in trigger. */
  onSpeechStart: () => void
  /** Live transcript, for the caption under the reactor. */
  onPartial: (text: string) => void
  /** A complete, endpointed utterance. */
  onUtterance: (text: string) => void
  /** The recogniser is unusable. Distinct from the user saying nothing. */
  onError: (message: string) => void
}

export type Voice = {
  stop: () => void
  /** True while a recogniser is actually running. */
  live: () => boolean
}

// ---------------------------------------------------------------------------
// Endpointing
// ---------------------------------------------------------------------------

/** One utterance often produces several partials containing his name. */
const WAKE_DEBOUNCE = 1500

/**
 * His name, and the only wake phrase.
 *
 * The optional prefix is genuinely optional: addressing him by name alone is
 * correct, and during an answer "Jarvis" on its own is the natural way to cut
 * in. The negative lookahead keeps possessives ("Jarvis's job") from waking him.
 *
 * The alternates are not padding. "Jarvis" is not in a general dictation
 * model's high-frequency vocabulary, and Chrome routinely returns Travis,
 * Jervis, Jarvys or Java's for a perfectly clear utterance — every one of which
 * used to be silently discarded, so the wake word "just didn't work" with no
 * indication why. Better a rare false wake than a name that does not answer.
 */
const WAKE =
  /(?:^|\s)(?:assalomu\s+alaykum|assalomu\s+aleykum|salom|hey|hi|ok|okay|yo|хей|эй|салом)?[\s,]*(?:jarvis|jarvys|jervis|jarvis's|jarviz|jarvirus|janriy\s+aytsa|janriy|travis|jarviss|java's|jarv|жарвис|жарвиз|жарвирус)(?!'s)(?:\b|$|[\s,.:;!?-])/i

/** Everything after the wake phrase, which is usually the actual command. */
function afterWake(text: string): string {
  const m = WAKE.exec(text)
  if (!m) return ''
  return text
    .slice(m.index + m[0].length)
    .replace(/^[\s,.:;!?-]+/, '')
    .trim()
}

// ---------------------------------------------------------------------------
// Assembling one utterance out of several segments
// ---------------------------------------------------------------------------

/**
 * Why this exists.
 *
 * The voice-activity detector is an energy gate, and energy is a fact about the
 * room rather than about the sentence. It ends a segment after a fixed quiet
 * gap, so "what's the weather in — " *pause* " — London" is two segments, two
 * transcripts and, before this, two turns: the first one asking the model a
 * truncated question, the second arriving as a bare noun with no question left
 * to attach it to. People pause. They pause to think of the word, to look at
 * something, mid-list, before the important part. An assistant that treats the
 * first gap as the end of the thought is one you have to talk to carefully, and
 * having to talk carefully is the whole failure.
 *
 * So the segment is no longer the turn. Transcripts accumulate here, and the
 * turn fires only when the text looks finished AND the room has gone quiet.
 *
 * Crucially this costs nothing in the common case. A complete sentence with no
 * one speaking fires immediately — `holdFor` returns 0 — so the latency of an
 * ordinary question is exactly what it was. The waiting only happens when there
 * is a reason to wait.
 */

/**
 * Ending on one of these means the sentence is not over, whatever the silence
 * says. Function words only: they are closed-class, so the list is complete in
 * a way a content-word list could never be, and none of them is a plausible
 * last word of a real request.
 */
const CONTINUES =
  /(?:^|\s)(and|or|but|so|because|since|if|when|while|that|which|who|whose|to|of|in|on|at|by|for|with|from|about|into|onto|over|under|between|through|the|a|an|my|your|his|her|its|our|their|is|are|was|were|be|been|do|does|did|have|has|had|can|could|would|should|will|shall|might|must|like|than|then|as|very|really|just|some|any|all|both|either|neither|va|yoki|lekin|ammo|chunki|agar|bilan|uchun|keyin|ham|ва|ёки|лекин|аммо|чунки|агар|билан|учун)$/i

/** Trailing punctuation a transcriber emits mid-thought. */
const TRAILS = /[,;:–—-]$/

/**
 * A barge-in this soon after he starts a sentence is him, not you.
 *
 * Echo cancellation and the raised guard threshold stop most of his playback
 * reaching the detector, but the attack of the very first syllable is the
 * loudest, least-cancelled thing in the whole answer — it arrives before the
 * canceller has adapted to it. Without this, a long answer could interrupt
 * itself on its own first word, which reads as JARVIS refusing to speak.
 *
 * Kept short deliberately. This is the one window where a genuine interruption
 * is also least likely: the user has not yet heard enough to want to stop him.
 */
const SELF_GUARD_MS = 350

/**
 * A quiet gap this long with a finished-looking sentence ends the turn.
 *
 * Small on purpose: by the time a transcript reaches the assembler the detector
 * has already sat through SILENCE_MS of quiet and the transcriber has taken its
 * own few hundred milliseconds, so roughly a second of real silence has passed
 * already. All this window has to catch is someone drawing breath to add one
 * more clause. Making it generous here is what would make every ordinary
 * question feel slow.
 */
const SETTLE_MS = 250
/** ...and this long when the sentence is plainly unfinished. */
const CONTINUE_MS = 1600
/**
 * Nothing is held longer than this in total. A ceiling rather than a timer:
 * without it, someone who ends every clause on "and" could hold a turn open
 * for ever, and the assistant would look like it had stopped listening.
 */
const MAX_HOLD_MS = 6000

/**
 * How long to keep waiting, given what has been said so far.
 * 0 means "this is a complete thought, send it now".
 */
function holdFor(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return CONTINUE_MS
  // An explicit terminator is the speaker telling us they are done.
  if (/[.!?]$/.test(text)) return 0
  if (TRAILS.test(text.trim())) return CONTINUE_MS
  if (CONTINUES.test(words[words.length - 1])) return CONTINUE_MS
  // One or two words is usually the start of something, not the whole of it —
  // except for the short commands that genuinely are complete.
  if (words.length <= 2 && !OVERRIDE.test(text)) return CONTINUE_MS
  return SETTLE_MS
}

type Assembler = {
  /** Add a transcript. `active` is true if the user is audibly still going. */
  feed: (text: string, active: boolean) => void
  /** Send whatever is held right now, if anything. */
  flush: () => void
  /** Throw away whatever is held — used when he stands down. */
  cancel: () => void
  held: () => string
}

function makeAssembler(h: {
  emit: (text: string) => void
  partial: (text: string) => void
}): Assembler {
  let held = ''
  let timer: ReturnType<typeof setTimeout> | null = null
  let firstAt = 0

  const clear = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }

  const fire = () => {
    clear()
    const text = held.trim()
    held = ''
    firstAt = 0
    if (text) h.emit(text)
  }

  return {
    feed(text, active) {
      if (!text.trim()) return
      held = `${held} ${text}`.replace(/\s+/g, ' ').trim()
      if (!firstAt) firstAt = Date.now()
      // The caption shows the whole thought as it assembles, not just the
      // fragment that happened to arrive last.
      h.partial(held)
      diag.holding = held
      clear()

      // Already talking again. Decide nothing now — the next transcript is
      // part of this same sentence and will bring more of it.
      if (active) {
        timer = setTimeout(fire, MAX_HOLD_MS)
        return
      }

      const wait = Math.min(
        holdFor(held),
        Math.max(0, MAX_HOLD_MS - (Date.now() - firstAt)),
      )
      diag.waitedMs = wait
      if (wait === 0) {
        fire()
        return
      }
      timer = setTimeout(fire, wait)
    },
    flush: fire,
    cancel() {
      clear()
      held = ''
      firstAt = 0
      diag.holding = ''
    },
    held: () => held,
  }
}

// ---------------------------------------------------------------------------
// Hearing himself
// ---------------------------------------------------------------------------

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\u2018\u2019\u02BB\u02BC\u0060]/g, "'")
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * Short words that must always cut through, even when they collide with what
 * he happens to be saying. Includes Uzbek, Russian, and English stop triggers.
 */
const OVERRIDE =
  /(?:^|\s)(stop|wait|jarvis|cancel|enough|quiet|hold on|shut up|never ?mind|forget it|no|to'xta|to'xtat|bas|jim|uxla|тўхта|тўхтат|жим|бас|жарвис|стоп|тихо)(?:\b|$|[\s,.:;!?-])/i

/**
 * Words too common to be evidence of anything.
 *
 * This set is the difference between a usable filter and an infuriating one.
 * "What about the second one?" is a perfectly ordinary follow-up, and every
 * word in it is likely to appear somewhere in the answer it follows — so a
 * naive bag-of-words match suppresses the user's real question as an echo.
 * Only distinctive words count as proof he is hearing himself.
 */
const STOP = new Set(
  ('a an the and or but so of to in on at by for with from is are was were be ' +
    'it its this that these those i you he she we they me him her them my your ' +
    'our their what which who how why when where do does did can could would ' +
    'should will shall not no yes if then than as about into over under out up ' +
    'down one two three first second third now here there just very really got ' +
    'get have has had say said tell me okay ok well right').split(' '),
)

/**
 * Is this the microphone hearing the speakers?
 *
 * Compared as bags of words rather than by string distance: the recogniser
 * mangles its own playback badly enough that a substring match rarely holds,
 * but the *words* survive.
 */
function isEcho(heard: string, spoken: string): boolean {
  if (!spoken) return false
  if (OVERRIDE.test(heard)) return false

  const all = norm(heard).split(' ').filter(Boolean)
  if (!all.length) return true

  const mine = new Set(norm(spoken).split(' '))
  const content = all.filter((w) => !STOP.has(w))

  // Nothing distinctive was said at all, so there is no strong evidence either
  // way. Demand a total match before discarding it — the cost of dropping a
  // real question is much higher than the cost of one stray echo getting in.
  if (content.length < 2) {
    if (all.length < 2) return false
    return all.every((w) => mine.has(w))
  }

  let hits = 0
  for (const w of content) if (mine.has(w)) hits++
  return hits / content.length >= 0.6
}

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

/**
 * Live state of the voice loop, published on `window.__voice`.
 *
 * When someone says the wake word and nothing happens there are only a handful
 * of possible causes — the recogniser never started, it started and died, it is
 * running but hearing silence, or it is hearing you and transcribing the name
 * as something else. From outside the page those are indistinguishable, which
 * makes the failure impossible to report and impossible to fix. This tells them
 * apart in one glance.
 */
export const diag = {
  /** Which input engine is running: 'elevenlabs' (VAD+Scribe) or 'browser'. */
  engine: 'browser',
  /** Whether the microphone pipeline is live. */
  running: false,
  /** Speech segments captured since load. */
  sessions: 0,
  /** The most recent transcript, whatever the mode. */
  heard: '',
  heardAt: 0,
  /** Last failure — a transcription error, or a capture error. */
  lastError: '',
  /** Times the wake word matched. */
  wakes: 0,
  /** Current mode, as the app last reported it. */
  mode: '',
  /** Why the last transcript was ignored — '' when it was accepted. */
  dropped: '',
  /** Transcripts accepted and passed to the app. */
  accepted: 0,
  /** Text assembled but not yet sent, because the thought looks unfinished. */
  holding: '',
  /** How long the assembler decided to wait before sending, in ms. */
  waitedMs: 0,
  /** Barge-ins suppressed because he had only just started the sentence. */
  selfGuarded: 0,
  /** Transcription failures (network, or the bridge speech proxy). */
  restarts: 0,
  /** Milliseconds the last transcription round-trip took. */
  idleMs: 0,
  /** Active speech language tag (e.g. 'uz-UZ'). */
  lang: 'uz-UZ',
  /** Last STT round-trip latency in ms. */
  lastLatencyMs: 0,
  /** Stage-by-stage live microphone pipeline telemetry (zero secrets). */
  pipeline: {
    stage: 'idle',
    rawMime: '',
    rawBytes: 0,
    rawDurationMs: 0,
    wavBytes: 0,
    wavDurationSec: 0,
    sampleRateHz: 0,
    channels: 1,
    httpStatus: 0,
    sttProvider: '',
    sttModel: '',
    sttLatencyMs: 0,
    transcript: '',
    wakeMatched: null as boolean | null,
    qualityStatus: '',
    qualityReason: '',
    avgLogProb: null as number | null,
    speechDurationSec: 0,
    rms: 0,
    lastError: '',
  },
}

/** Record why a transcript went nowhere. Silence always has a reason; this is
 *  the difference between debugging it and speculating about it. */
function drop(why: string) {
  diag.dropped = why
}

if (typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__voice = diag
}

/**
 * Pick the voice engine and start it.
 *
 * Two engines, chosen by what the bridge reported at boot (see capabilities.ts):
 *   - ElevenLabs available -> local voice-activity detection for instant
 *     barge-in, and ElevenLabs Scribe for the words. The reliable path.
 *   - nothing configured -> the browser's own SpeechRecognition, so a student
 *     with no keys still has a working assistant. Less robust, but free and
 *     zero-setup, and guarded by a heartbeat so its silent death is recovered.
 *
 * The microphone is opened once here so a denied permission is reported loudly
 * rather than surfacing later as an unexplained deafness, whichever engine runs.
 */
export async function startVoice(h: VoiceHandlers): Promise<Voice> {
  const errs = uiStrings(useStore.getState().language).errors
  try {
    await getMic(h.deviceId || undefined)
    diag.pipeline.stage = 'mic_open'
    diag.pipeline.lastError = ''
  } catch (err) {
    diag.lastError = 'mic'
    diag.pipeline.stage = 'error'
    diag.pipeline.lastError = err instanceof Error ? err.message : String(err)
    h.onError(
      err instanceof DOMException && err.name === 'NotAllowedError'
        ? errs.micDenied
        : errs.micMissing,
    )
    return { stop: () => {}, live: () => false }
  }
  const sttProv = healthSnapshot().speech?.stt?.provider
  diag.engine = caps().stt ? (sttProv || 'local-whisper') : 'browser'
  return caps().stt ? startElevenVoice(h) : startBrowserVoice(h)
}

/** VAD + ElevenLabs Scribe. */
async function startElevenVoice(h: VoiceHandlers): Promise<Voice> {
  let lastWake = 0
  let vad: Vad | null = null

  /**
   * Segments waiting for the transcriber, oldest first.
   *
   * This was a boolean — `if (transcribing) return` — and that single line was
   * the worst bug in the pause story. Segments arrive faster than Scribe
   * answers whenever someone speaks in bursts, which is exactly what pausing
   * mid-sentence looks like, so the second half of the thought was not merely
   * mis-timed, it was silently discarded. Queue instead: nothing a person says
   * out loud gets thrown away because the network was busy.
   *
   * Order is preserved because the drain is single-flight, which matters —
   * "London" arriving before "what's the weather in" is worse than either.
   */
  const pendingAudio: Array<{ blob: Blob; ms: number }> = []
  let draining = false

  /**
   * Transcripts become turns here rather than one-per-segment.
   * See makeAssembler for why.
   */
  const assemble = makeAssembler({
    emit: (text) => {
      diag.dropped = ''
      diag.accepted++
      diag.holding = ''
      h.onUtterance(text)
    },
    partial: (text) => h.onPartial(text),
  })

  /**
   * Send one captured segment to the bridge and act on the words.
   *
   * The mode is re-read here, not at capture time, because a barge-in flips the
   * machine from 'guard' to 'listening' between the segment starting and its
   * transcript arriving — and the transcript belongs to the mode the user is in
   * now, not the one they interrupted.
   */
  const transcribe = async (blob: Blob, rawDurationMs = 0) => {
    const mode = h.mode()
    if (mode === 'deaf') return
    const t0 = performance.now()
    const uiLang = useStore.getState().language
    const langTag = speechTagForLanguage(uiLang)
    const errs = uiStrings(uiLang).errors
    diag.lang = langTag
    diag.pipeline.stage = 'vad_ended'
    diag.pipeline.rawMime = blob.type || 'unknown'
    diag.pipeline.rawBytes = blob.size
    diag.pipeline.rawDurationMs = Math.round(rawDurationMs)
    diag.pipeline.lastError = ''
    try {
      // Phase 2.2.1: Decode MediaRecorder WebM/Opus strictly in browser memory
      // into valid 16 kHz mono 16-bit PCM WAV so local Whisper receives RIFF/WAVE.
      const { wavBlob, durationSec, sampleRateHz } = await convertBlobToPcmWav(blob)
      diag.pipeline.stage = 'wav_encoded'
      diag.pipeline.wavBytes = wavBlob.size
      diag.pipeline.wavDurationSec = durationSec
      diag.pipeline.sampleRateHz = sampleRateHz
      diag.pipeline.channels = 1

      diag.pipeline.stage = 'stt_posted'
      h.onTranscribing?.()
      const res = await fetch(`${BRIDGE_HTTP_URL}/stt`, {
        method: 'POST',
        headers: {
          'content-type': 'audio/wav',
          // Phase 2.2.11: UI language must NEVER force ASR decoding to Uzbek.
          // Send 'auto' so Russian, English, Uzbek, and mixed speech are detected per utterance.
          'x-jarvis-lang': 'auto',
        },
        body: wavBlob,
        signal: h.signal,
      })
      diag.idleMs = Math.round(performance.now() - t0)
      diag.lastLatencyMs = diag.idleMs
      diag.pipeline.httpStatus = res.status
      if (!res.ok) {
        const body = await res.json().catch(() => ({} as { error?: string; code?: string }))
        diag.restarts++
        diag.lastError = `stt ${res.status}${body.code ? `:${body.code}` : ''}`
        diag.pipeline.stage = 'error'
        diag.pipeline.lastError = body.error || `HTTP ${res.status}`
        drop(body.error ? `STT xatosi: ${body.error}` : `STT xatosi (${res.status})`)
        h.onError(`${errs.sttFailed} (${body.code || res.status})`)
        return
      }
      const data = (await res.json()) as {
        text?: string
        provider?: string
        model?: string
        latencyMs?: number
        accepted?: boolean
        qualityStatus?: string
        qualityReason?: string | null
        uzMessage?: string | null
        avgLogProb?: number | null
        audioQuality?: { speechDurationSec?: number; rms?: number; verdict?: string } | null
      }
      if (h.signal?.aborted) {
        diag.pipeline.stage = 'cancelled'
        return
      }
      const said = stripStraySttPunct(data.text ?? '')
      diag.lastError = ''
      diag.pipeline.stage = 'stt_responded'
      diag.pipeline.sttProvider = data.provider ?? ''
      diag.pipeline.sttModel = data.model ?? ''
      diag.pipeline.sttLatencyMs = data.latencyMs ?? diag.idleMs
      diag.pipeline.transcript = said
      diag.pipeline.qualityStatus = data.qualityStatus ?? (said ? 'ok' : 'no_speech')
      diag.pipeline.qualityReason = data.qualityReason ?? ''
      diag.pipeline.avgLogProb = typeof data.avgLogProb === 'number' ? data.avgLogProb : null
      diag.pipeline.speechDurationSec = data.audioQuality?.speechDurationSec ?? 0
      diag.pipeline.rms = data.audioQuality?.rms ?? 0

      // Strict STT -> AI gate: NEVER forward silence, clipped noise, or hallucinated text!
      if (data.accepted === false || !said) {
        diag.pipeline.wakeMatched = null
        diag.pipeline.stage = data.qualityStatus === 'no_speech' ? 'no_speech' : 'rejected_quality'
        const reason = data.qualityReason || 'segmentda tushunarli nutq topilmadi'
        const uzMsg = data.uzMessage || "Gapingizni aniq tushunmadim. Iltimos, qayta ayting."
        drop(reason)
        h.onTranscriptRejected?.(uzMsg, data.qualityStatus ?? 'uncertain')
        if (mode === 'command' || h.bypassWake?.()) {
          h.onError(uzMsg)
        }
        return
      }

      if (isEcho(said, speakingNow())) {
        drop('o‘z ovozining aks-sadosi')
        return
      }

      diag.heard = said
      diag.heardAt = Date.now()

      if (mode === 'wake' && !h.bypassWake?.()) {
        if (WAKE.test(said) && Date.now() - lastWake > WAKE_DEBOUNCE) {
          lastWake = Date.now()
          diag.wakes++
          diag.dropped = ''
          diag.accepted++
          diag.pipeline.stage = 'wake_matched'
          diag.pipeline.wakeMatched = true
          h.onWake(afterWake(said))
        } else {
          diag.pipeline.stage = 'wake_rejected'
          diag.pipeline.wakeMatched = false
          drop(`eshitildi: "${said.slice(-40)}" — uyg‘otish so‘zi yo‘q`)
        }
        return
      }

      diag.pipeline.stage = 'forwarded_to_ai'
      diag.pipeline.wakeMatched = true
      assemble.feed(said, vad?.meter().speaking ?? false)
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        diag.pipeline.stage = 'cancelled'
        return
      }
      const msg = err instanceof Error ? err.message : String(err)
      diag.restarts++
      diag.lastError = msg
      diag.pipeline.stage = 'error'
      diag.pipeline.lastError = msg
      drop(`audio xatosi: ${msg}`)
      h.onError(`${errs.sttFailed} ${msg}`)
    }
  }

  /** One transcription at a time, in the order the segments were spoken. */
  const drain = async () => {
    if (draining) return
    draining = true
    try {
      while (pendingAudio.length) {
        const next = pendingAudio.shift()!
        await transcribe(next.blob, next.ms)
      }
    } finally {
      draining = false
    }
  }

  vad = await startVad({
    onStart: () => {
      const mode = h.mode()
      diag.mode = mode
      diag.sessions++
      diag.pipeline.stage = 'vad_started'
      h.onRecordingStart?.()
      if (mode === 'deaf') return
      // Standing down mid-thought throws the thought away with it. Otherwise
      // held text would surface as the opening of the *next* conversation.
      if (mode === 'wake') assemble.cancel()
      // The barge-in. In guard mode the user has started talking over him, and
      // because the guard threshold is high this is a real interruption rather
      // than leaked playback — so cut him off now, do not wait for the words.
      if (mode === 'guard') {
        const since = speakingSince()
        if (since && Date.now() - since < SELF_GUARD_MS) {
          diag.selfGuarded++
          return
        }
        h.onSpeechStart()
      }
    },
    onEnd: (blob, ms) => {
      h.onRecordingEnd?.()
      pendingAudio.push({ blob, ms })
      void drain()
    },
    onDurationLimit: (ms) => {
      const msg = `Yozuv ${(ms / 1000).toFixed(1)}s da to'xtatildi (maksimal chegara 18s) — qisqaroq buyruq ayting.`
      diag.dropped = msg
      diag.pipeline.stage = 'duration_limit'
      if (h.mode() === 'command') h.onError(msg)
    },
    onLevel: (v) => {
      // Only paint the live level while actually listening for a command, so a
      // dormant reactor stays calm and does not twitch at every room noise.
      const mode = h.mode()
      if (mode !== 'command') return
      // Never over the assembled text. This used to run unconditionally and
      // overwrote a half-built sentence with an ellipsis sixty times a second,
      // so a pause looked like the interface had forgotten what you just said.
      if (assemble.held()) return
      h.onPartial(v > 0.04 ? '…' : '')
    },
    onError: (message) => {
      diag.lastError = 'capture'
      diag.running = false
      h.onError(message)
    },
  })
  diag.running = vad.live()

  // Raise the trigger bar exactly while he speaks. The mode is polled rather
  // than pushed because nothing in the app pushes phase changes here, and a
  // 200ms lag on the echo gate is imperceptible.
  const guardPoll = setInterval(() => {
    const mode = h.mode()
    vad?.setGuard(mode === 'guard')
    // He has stood down — by Escape, by the idle timeout, or by dropping back
    // to the wake word. Anything half-said belonged to a conversation that is
    // over, and letting the hold expire later would open the next one with a
    // fragment of the last.
    if ((mode === 'wake' || mode === 'deaf') && assemble.held()) assemble.cancel()
  }, 200)

  return {
    stop: () => {
      clearInterval(guardPoll)
      assemble.cancel()
      vad?.stop()
      diag.running = false
    },
    live: () => vad?.live() ?? false,
  }
}

export type PttCapture = {
  /** Stop recording, immediately release the mic, transcribe & execute captured speech. */
  stopAndSubmit: () => Promise<void>
  /** Abort capture and release mic without transcribing. */
  cancel: () => void
}

function stripStraySttPunct(text: string): string {
  return String(text ?? '')
    .replace(/[«»„“”]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,;:!?]+(?=\S)/, '')
    .trim()
}
function pickPttMime(): string {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ]
  for (const m of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) return m
  }
  return ''
}

/**
 * Push-to-Talk (Hold-to-Talk) capture with dynamic SNR-based voice isolation.
 *   - Starts recording immediately on press from the live hardware mic stream
 *     (zero VAD start delay, zero risk of suspended AudioContext silence).
 *   - On release, IMMEDIATELY stops & releases the OS microphone, applies
 *     `isolateDominantVoice()` in memory (90 Hz high-pass, soft SNR downward
 *     expander for distant chatter, safe peak normalization), encodes 16 kHz WAV,
 *     transcribes via local Whisper (`auto`), and executes right away.
 */
export async function startPttCapture(h: {
  deviceId?: string
  signal?: AbortSignal
  onPartial?: (text: string) => void
  onTranscribing?: () => void
  onTranscriptRejected?: (uzMessage: string, status: string) => void
  onUtterance: (text: string) => void
  onError: (message: string) => void
}): Promise<PttCapture> {
  const uiLang = useStore.getState().language
  const errs = uiStrings(uiLang).errors
  const stream = await getFilteredMic(h.deviceId || undefined)

  if (typeof MediaRecorder === 'undefined') {
    releaseMic()
    h.onError(errs.noRecorder)
    return { stopAndSubmit: async () => {}, cancel: () => {} }
  }

  // Single-pipeline Push-to-Talk:
  // When the local Bridge STT (GigaAM-Multilingual-v2) is ready, DO NOT run Chrome's
  // SpeechRecognition in parallel — dual capture caused WO Mic contention, late starts
  // ("dasturini"), clipped endings ("telegram dasturini"), and gibberish ("das jura no").
  // Keep SpeechRecognition strictly as a keyless fallback when Bridge STT is unavailable.
  const useBridgeStt = Boolean(caps().stt)
  const SrCtor =
    !useBridgeStt && typeof window !== 'undefined'
      ? ((window as unknown as { SpeechRecognition?: any; webkitSpeechRecognition?: any }).SpeechRecognition ??
         (window as unknown as { webkitSpeechRecognition?: any }).webkitSpeechRecognition)
      : null
  let sr: any = null
  let srFinal = ''
  let srInterim = ''
  let srFailed = false
  let srEnded = false
  let srStartedAt = 0
  let srEndWaiter: (() => void) | null = null
  const pressStartedAt = Date.now()
  if (SrCtor) {
    try {
      sr = new SrCtor()
      sr.lang = speechTagForLanguage(uiLang)
      sr.continuous = true
      sr.interimResults = true
      sr.maxAlternatives = 1
      sr.onstart = () => {
        if (!srStartedAt) srStartedAt = Date.now()
      }
      sr.onresult = (ev: any) => {
        let f = ''
        let intr = ''
        for (let i = 0; i < ev.results.length; i++) {
          const r = ev.results[i]
          const txt = String(r?.[0]?.transcript ?? '')
          if (r.isFinal) f += `${txt} `
          else intr += `${txt} `
        }
        srFinal = f.replace(/\s+/g, ' ').trim()
        srInterim = intr.replace(/\s+/g, ' ').trim()
        const combined = `${srFinal} ${srInterim}`.replace(/\s+/g, ' ').trim()
        if (combined) h.onPartial?.(combined)
      }
      sr.onerror = (ev: any) => {
        const code = String(ev?.error ?? '')
        if (code && code !== 'no-speech' && code !== 'aborted') srFailed = true
      }
      sr.onend = () => {
        srEnded = true
        if (srEndWaiter) {
          const w = srEndWaiter
          srEndWaiter = null
          w()
        }
      }
      sr.start()
    } catch {
      sr = null
      srFailed = true
    }
  }

  const mime = pickPttMime()
  const parts: Blob[] = []
  let recorder: MediaRecorder | null = null
  const startedAt = Date.now()
  let cancelled = false
  let finished = false

  try {
    recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
  } catch {
    recorder = new MediaRecorder(stream)
  }
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size) parts.push(e.data)
  }
  recorder.start(50)
  diag.running = true
  diag.pipeline.stage = 'ptt_recording'
  diag.pipeline.lastError = ''

  // Hard 20s wall-clock cap so a stuck key can never overflow the 30s WAV decoder.
  const hardCap = setTimeout(() => {
    if (!finished && !cancelled) void stopAndSubmit()
  }, 20_000)

  const cleanupRecorder = () => {
    clearTimeout(hardCap)
    diag.running = false
    releaseMic()
  }

  const stopAndSubmit = async () => {
    if (finished || cancelled) return
    finished = true
    const rec = recorder
    recorder = null
    const rawDurationMs = Math.max(0, Date.now() - startedAt)

    // Stop SpeechRecognition & MediaRecorder IN PARALLEL *BEFORE* calling releaseMic()!
    // Killing the hardware track before `sr.stop()` truncated final words like "och"!
    const recPromise = new Promise<Blob>((resolveBlob) => {
      if (!rec) {
        resolveBlob(new Blob([], { type: mime || 'audio/webm' }))
        return
      }
      const type = rec.mimeType || mime || 'audio/webm'
      if (rec.state === 'inactive') {
        resolveBlob(new Blob(parts, { type }))
        return
      }
      const fallback = setTimeout(() => resolveBlob(new Blob(parts, { type })), 600)
      rec.onstop = () => {
        clearTimeout(fallback)
        resolveBlob(new Blob(parts, { type }))
      }
      try {
        rec.stop()
      } catch {
        clearTimeout(fallback)
        resolveBlob(new Blob(parts, { type }))
      }
    })

    // Give Google uz-UZ SpeechRecognition up to 1100 ms to emit its final word cleanly.
    const srPromise = (sr && !srEnded && !srFailed)
      ? new Promise<void>((resolveSr) => {
          const timer = setTimeout(() => {
            srEndWaiter = null
            resolveSr()
          }, 1100)
          srEndWaiter = () => {
            clearTimeout(timer)
            resolveSr()
          }
          try { sr.stop() } catch { clearTimeout(timer); srEndWaiter = null; resolveSr() }
        })
      : Promise.resolve().then(() => {
          if (sr) { try { sr.abort() } catch { /* noop */ } }
        })

    const [blob] = await Promise.all([recPromise, srPromise])

    // Turn OS microphone indicator OFF immediately once BOTH capture legs finish!
    cleanupRecorder()
    parts.length = 0

    const srText = stripStraySttPunct(`${srFinal} ${srInterim}`)
    const srConnectDelayMs = srStartedAt ? Math.max(0, srStartedAt - pressStartedAt) : 9999
    const srWords = srText.split(/\s+/).filter(Boolean)
    const srLooksTruncated = Boolean(srText) && (srConnectDelayMs > 450 || (srWords.length === 1 && rawDurationMs >= 1150))
    sr = null

    // Ignore accidental ultra-short taps cleanly without error spam.
    if (rawDurationMs < 200 || (blob.size < 300 && !srText)) {
      diag.pipeline.stage = 'ptt_too_short'
      return
    }

    // Fast path: complete Google uz-UZ SpeechRecognition transcript (started on time & not truncated).
    if (!srFailed && srText && !srLooksTruncated && /[A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ0-9]{2,}/.test(srText)) {
      diag.heard = srText
      diag.heardAt = Date.now()
      diag.accepted++
      diag.dropped = ''
      diag.pipeline.stage = 'forwarded_to_ai'
      diag.pipeline.sttProvider = 'browser-speech-uz'
      diag.pipeline.sttModel = speechTagForLanguage(uiLang)
      diag.pipeline.sttLatencyMs = 0
      diag.pipeline.transcript = srText
      diag.pipeline.qualityStatus = 'ok'
      h.onUtterance(srText)
      return
    }

    if (!caps().stt) {
      if (srText) {
        h.onUtterance(srText)
        return
      }
      h.onError(errs.sttFailed)
      return
    }

    const t0 = performance.now()
    diag.pipeline.stage = 'vad_ended'
    diag.pipeline.rawMime = blob.type || 'unknown'
    diag.pipeline.rawBytes = blob.size
    diag.pipeline.rawDurationMs = Math.round(rawDurationMs)
    // Show instant feedback right when the user releases the mic!
    h.onTranscribing?.()
    try {
      const { wavBlob, durationSec, sampleRateHz } = await convertBlobToPcmWav(blob, { signal: h.signal })
      diag.pipeline.stage = 'wav_encoded'
      diag.pipeline.wavBytes = wavBlob.size
      diag.pipeline.wavDurationSec = durationSec
      diag.pipeline.sampleRateHz = sampleRateHz
      diag.pipeline.channels = 1
      diag.pipeline.stage = 'stt_posted'

      const gigaamReqLang = uiLang.startsWith('ru') ? 'ru' : uiLang.startsWith('en') ? 'en' : 'uz'
      const res = await fetch(`${BRIDGE_HTTP_URL}/stt`, {
        method: 'POST',
        headers: {
          'content-type': 'audio/wav',
          'x-jarvis-lang': gigaamReqLang,
        },
        body: wavBlob,
        signal: h.signal,
      })
      diag.idleMs = Math.round(performance.now() - t0)
      diag.lastLatencyMs = diag.idleMs
      diag.pipeline.httpStatus = res.status
      if (!res.ok) {
        const body = await res.json().catch(() => ({} as { error?: string; code?: string }))
        diag.lastError = `stt ${res.status}${body.code ? `:${body.code}` : ''}`
        diag.pipeline.stage = 'error'
        diag.pipeline.lastError = body.error || `HTTP ${res.status}`
        h.onError(`${errs.sttFailed} (${body.code || res.status})`)
        return
      }
      const data = (await res.json()) as {
        text?: string
        provider?: string
        model?: string
        latencyMs?: number
        accepted?: boolean
        qualityStatus?: string
        qualityReason?: string | null
        uzMessage?: string | null
        avgLogProb?: number | null
        audioQuality?: { speechDurationSec?: number; rms?: number } | null
      }
      if (cancelled || h.signal?.aborted) return
      const rawSaid = stripStraySttPunct(data.text ?? '')
      const whisperWords = rawSaid.split(/\s+/).filter(Boolean)
      const useSrFallback = !rawSaid || data.accepted === false || (srText && srWords.length > whisperWords.length)
      const said = (useSrFallback && srText ? srText : rawSaid).trim()
      diag.pipeline.stage = 'stt_responded'
      diag.pipeline.sttProvider = data.provider ?? ''
      diag.pipeline.sttModel = data.model ?? ''
      diag.pipeline.sttLatencyMs = data.latencyMs ?? diag.idleMs
      diag.pipeline.transcript = said
      diag.pipeline.qualityStatus = data.qualityStatus ?? (said ? 'ok' : 'no_speech')
      diag.pipeline.qualityReason = data.qualityReason ?? ''
      diag.pipeline.avgLogProb = typeof data.avgLogProb === 'number' ? data.avgLogProb : null
      diag.pipeline.speechDurationSec = data.audioQuality?.speechDurationSec ?? 0
      diag.pipeline.rms = data.audioQuality?.rms ?? 0

      if ((data.accepted === false && !srText) || !said) {
        diag.pipeline.stage = data.qualityStatus === 'no_speech' ? 'no_speech' : 'rejected_quality'
        const uzMsg = data.uzMessage || "Gapingizni aniq tushunmadim. Iltimos, qayta ayting."
        h.onTranscriptRejected?.(uzMsg, data.qualityStatus ?? 'uncertain')
        h.onError(uzMsg)
        return
      }
      diag.heard = said
      diag.heardAt = Date.now()
      diag.accepted++
      diag.dropped = ''
      diag.pipeline.stage = 'forwarded_to_ai'
      h.onUtterance(said)
    } catch (err) {
      if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) return
      const msg = err instanceof Error ? err.message : String(err)
      diag.lastError = msg
      diag.pipeline.stage = 'error'
      diag.pipeline.lastError = msg
      h.onError(`${errs.sttFailed} ${msg}`)
    }
  }

  const cancel = () => {
    if (cancelled) return
    cancelled = true
    finished = true
    if (sr) {
      try { sr.abort() } catch { /* noop */ }
      sr = null
    }
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.ondataavailable = null
        recorder.onstop = null
        recorder.stop()
      } catch {
        /* ignore */
      }
    }
    recorder = null
    parts.length = 0
    cleanupRecorder()
  }

  return { stopAndSubmit, cancel }
}

/* -------------------------------------------------------------------------- */
/* Browser fallback: SpeechRecognition                                        */
/* -------------------------------------------------------------------------- */

/**
 * The keyless path. Uses the browser's own SpeechRecognition for both detection
 * and transcription, so a student who has configured nothing still gets voice.
 *
 * It is the flakier engine — Chrome throttles it and it can go silent with no
 * event to catch — so a heartbeat watches it and forces a fresh session
 * whenever it stops showing signs of life. That single guard is the difference
 * between "the wake word stopped working halfway through the lesson" and an
 * assistant that keeps listening.
 */
function startBrowserVoice(h: VoiceHandlers): Voice {
  const Ctor =
    (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition
  if (!Ctor) {
    h.onError(uiStrings(useStore.getState().language).errors.noSpeechApi)
    return { stop: () => {}, live: () => false }
  }

  let stopped = false
  let running = false
  let rec: any = null
  let settled = ''
  let interim = ''
  let started = false
  let barged = false
  let lastWake = 0
  let lastAlive = Date.now()
  let silenceTimer: ReturnType<typeof setTimeout> | null = null

  /** Same assembly rules as the premium path — a pause is not a full stop. */
  const assemble = makeAssembler({
    emit: (text) => {
      diag.dropped = ''
      diag.accepted++
      diag.holding = ''
      h.onUtterance(text)
    },
    partial: (text) => h.onPartial(text),
  })

  const touch = () => {
    lastAlive = Date.now()
  }

  const clearSilence = () => {
    if (silenceTimer) clearTimeout(silenceTimer)
    silenceTimer = null
  }

  const reset = () => {
    clearSilence()
    settled = ''
    interim = ''
    started = false
    barged = false
  }

  const emit = () => {
    const text = `${settled} ${interim}`.replace(/\s+/g, ' ').trim()
    const mode = h.mode()
    reset()
    if (!text || mode === 'deaf') return
    if (isEcho(text, speakingNow())) {
      drop('echo of his own voice')
      return
    }
    diag.heard = text
    diag.heardAt = Date.now()
    if (mode === 'wake') {
      assemble.cancel()
      if (WAKE.test(text) && Date.now() - lastWake > WAKE_DEBOUNCE) {
        lastWake = Date.now()
        diag.wakes++
        diag.dropped = ''
        diag.accepted++
        h.onWake(afterWake(text))
      } else {
        drop(`heard "${text.slice(-40)}" — not his name`)
      }
      return
    }
    // The recogniser has already endpointed on its own 900ms gap; the assembler
    // decides whether that gap actually ended the thought. `false` because a
    // result only reaches here once the recogniser has gone quiet.
    assemble.feed(text, false)
  }

  const bumpSilence = () => {
    clearSilence()
    // Endpoint on a short quiet gap; the ElevenLabs path tunes this more
    // finely, but a fixed window is plenty for the fallback.
    silenceTimer = setTimeout(emit, 900)
  }

  const onResult = (e: any) => {
    touch()
    const mode = h.mode()
    diag.mode = mode
    if (mode === 'deaf') {
      interim = ''
      return
    }
    let fresh = ''
    interim = ''
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const chunk = e.results[i][0].transcript as string
      if (e.results[i].isFinal) fresh += chunk
      else interim += chunk
    }
    const heard = `${settled}${fresh} ${interim}`.replace(/\s+/g, ' ').trim()
    if (!heard) return
    if (isEcho(`${fresh} ${interim}`, speakingNow())) {
      interim = ''
      return
    }

    if (mode === 'wake') {
      settled += fresh
      if (WAKE.test(heard) && Date.now() - lastWake > WAKE_DEBOUNCE) {
        lastWake = Date.now()
        diag.wakes++
        const trailing = afterWake(heard)
        reset()
        h.onWake(trailing)
      } else if (settled.length > 400) {
        settled = ''
      }
      return
    }

    settled += fresh
    const full = `${settled} ${interim}`.replace(/\s+/g, ' ').trim()
    if (!started || (mode === 'guard' && !barged)) {
      const words = full.split(/\s+/).filter(Boolean).length
      if (mode === 'guard') {
        // An override word cuts through everything below it — "stop" has to
        // work on the first syllable or it is not a stop button.
        if (!OVERRIDE.test(full)) {
          // His own first syllable, same as the premium path. This engine has
          // no energy gate, so without the clock the only defence is the word
          // count below, and a single clear word is exactly what leaks first.
          const since = speakingSince()
          if (since && Date.now() - since < SELF_GUARD_MS) {
            diag.selfGuarded++
            return
          }
          // Two words before this engine believes an interruption. The energy
          // path can be instant because it triggers on loudness the canceller
          // has already had a pass at; here the evidence is a transcript of
          // audio that includes his own playback, and one word of that is not
          // evidence of anything.
          if (words < 2) return
        }
      }
      started = true
      if (mode === 'guard') barged = true
      h.onSpeechStart()
    }
    diag.dropped = ''
    // Show the whole thought, not just the fragment being spoken now — there
    // may be an earlier half of it held by the assembler.
    const carried = assemble.held()
    h.onPartial(carried ? `${carried} ${full}` : full)
    bumpSilence()
  }

  const spin = () => {
    if (stopped || running) return
    rec = new Ctor()
    rec.continuous = true
    rec.interimResults = true
    const langTag = speechTagForLanguage(useStore.getState().language)
    diag.lang = langTag
    rec.lang = langTag
    rec.onstart = () => {
      running = true
      diag.running = true
      diag.sessions++
      touch()
    }
    rec.onresult = onResult
    rec.onerror = (ev: any) => {
      diag.lastError = String(ev.error ?? '')
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        stopped = true
        diag.running = false
        h.onError(uiStrings(useStore.getState().language).errors.micDenied)
      }
    }
    rec.onend = () => {
      running = false
      diag.running = false
      touch()
      rec = null
      if (!stopped) setTimeout(spin, 80)
    }
    try {
      rec.start()
    } catch {
      running = false
      setTimeout(spin, 250)
    }
  }

  spin()

  // The heartbeat. If nothing has been heard from the engine for a while it has
  // gone quiet on us — tear it down and build a fresh one.
  const health = setInterval(() => {
    if (stopped) return
    const idle = Date.now() - lastAlive
    diag.idleMs = idle
    if (idle < 15000) return
    diag.restarts++
    try {
      rec?.abort()
    } catch {
      /* already gone */
    }
    rec = null
    running = false
    diag.running = false
    touch()
    spin()
  }, 5000)

  return {
    stop: () => {
      stopped = true
      clearInterval(health)
      clearSilence()
      assemble.cancel()
      diag.running = false
      try {
        rec?.abort()
      } catch {
        /* noop */
      }
    },
    live: () => running,
  }
}
