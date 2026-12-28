import {
  env,
  USE_ELEVENLABS,
  BACKEND,
  TTS_ENGINE,
  KOKORO_VOICE,
  BRIDGE_HTTP_URL,
} from '../config'
import * as kokoro from './kokoro'
import { caps } from './capabilities'
import { useStore } from '../store'
import { speechTagForLanguage } from './i18n'
import { verbalizeUzbekNumbers } from './uzbek-numbers'

/**
 * Speech output.
 *
 * The browser's own speechSynthesis is the default because it is by far the
 * fastest thing available: it runs on-device, so there is no request, no
 * generation wait and no download — speech starts on the next frame. A cloud
 * voice sounds better but costs a few hundred milliseconds per sentence, and in
 * conversation that gap is much more noticeable than the timbre.
 *
 * Either way, text is cut at sentence boundaries as it streams in and spoken a
 * sentence at a time, so JARVIS starts talking while Claude is still writing.
 *
 * The queue is an explicit array with a single pump rather than a promise
 * chain. A chain cannot be cut: cancelling mid-sentence left the chain's tail
 * unresolved forever, which wedged the whole assistant. An array can simply be
 * emptied.
 */

type Speaker = {
  /** Feed streamed text in. Complete sentences are spoken as they appear. */
  push: (delta: string) => void
  /** Speak a phrase ahead of anything still queued. Used for filler like
   *  "Working on it, sir" while a tool runs. */
  say: (text: string) => void
  /** No more text coming — flush the remainder and resolve when audio ends. */
  end: () => Promise<void>
  /** Cut it off mid-sentence (barge-in). Always settles `end()`. */
  cancel: () => void
  /** 0..1 output loudness for the visualiser. */
  level: () => number
}

// ---------------------------------------------------------------------------
// What he is saying right now
// ---------------------------------------------------------------------------

let speaking = ''
let recent = ''
let recentUntil = 0

/** Recognition lags the speakers by a few hundred milliseconds, so a sentence
 *  keeps arriving at the microphone well after it has finished playing. */
const ECHO_TAIL_MS = 1800

/**
 * Why you cannot hear him.
 *
 * Published on `window.__tts`. Speech has exactly four ways to fail silently —
 * the engine never started, the OS voice errored, every line was cancelled by
 * a barge-in, or nothing was ever queued — and from outside the page they are
 * indistinguishable. This tells them apart at a glance.
 */
export const diag = {
  engine: 'system' as 'system' | 'kokoro' | 'elevenlabs' | 'gapiring-edge-v2',
  /** Utterances handed to an engine — the OS voice or an audio element. */
  spoken: 0,
  /**
   * Of those, how many actually began producing sound.
   *
   * Counted for EVERY engine, which it did not used to be: this was incremented
   * only in speakNative's onstart, so on the ElevenLabs path — the good path,
   * the one a configured machine actually uses — it stayed at zero forever.
   * The diagnostics panel reads this to decide whether he is audible at all, so
   * a working cloud voice reported "no sound produced", and the T self-test
   * raised that as an error on screen. The verdict has to be about sound, not
   * about which code path produced it.
   */
  started: 0,
  /** Genuine engine failures, excluding deliberate cancels. */
  failures: 0,
  /** Last SpeechSynthesis error code, e.g. 'synthesis-failed'. */
  lastError: '',
  /** Set once the OS voice has proved unusable; the cloud voice takes over. */
  nativeBroken: false,
  /** Sentences rescued by the bridge's ElevenLabs proxy. */
  rescued: 0,
  voice: '',
  lastText: '',
  uzbekVoiceAvailable: false,
  voiceNote: '',
  lastLatencyMs: 0,
  activePlaybackId: 0,
  activeTaskId: '',
  activeMessageId: '',
  cancelledPlaybacks: 0,
  duplicateSuppressed: 0,
}

// ---------------------------------------------------------------------------
// Centralized Singleton Audio Playback Manager
// Guarantees at most ONE voice/audio stream plays at any moment across the app.
// ---------------------------------------------------------------------------
let activeSpeakerCancel: (() => void) | null = null
let activePlaybackSeq = 0
const playedMessageIds = new Set<string>()
const MAX_PLAYED_IDS = 128

export function stopAllSpeaking(): void {
  if (activeSpeakerCancel) {
    const cancel = activeSpeakerCancel
    activeSpeakerCancel = null
    diag.cancelledPlaybacks++
    cancel()
  }
  if (typeof speechSynthesis !== 'undefined') {
    try {
      speechSynthesis.cancel()
      speechSynthesis.resume()
    } catch {
      /* noop */
    }
  }
  diag.activePlaybackId = 0
  diag.activeTaskId = ''
  diag.activeMessageId = ''
}

function registerPlayback(cancelFn: () => void, taskId = '', messageId = ''): number {
  if (activeSpeakerCancel) {
    const prev = activeSpeakerCancel
    activeSpeakerCancel = null
    diag.cancelledPlaybacks++
    prev()
  }
  const id = ++activePlaybackSeq
  activeSpeakerCancel = cancelFn
  diag.activePlaybackId = id
  diag.activeTaskId = taskId
  diag.activeMessageId = messageId
  return id
}

function claimMessageId(messageId?: string): boolean {
  if (!messageId) return true
  if (playedMessageIds.has(messageId)) {
    diag.duplicateSuppressed++
    return false
  }
  playedMessageIds.add(messageId)
  if (playedMessageIds.size > MAX_PLAYED_IDS) {
    const first = playedMessageIds.values().next().value
    if (first) playedMessageIds.delete(first)
  }
  return true
}

if (typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__tts = diag
}

/**
 * Once the OS voice has failed, stop asking it.
 *
 * A broken system voice is not a transient condition — it fails identically on
 * every sentence — so retrying it per line would make the whole answer stutter
 * through the same dead path. After the first real failure everything routes to
 * the bridge's speech proxy instead, which holds an ElevenLabs key already.
 */
let nativeBroken = false

let speakingAt = 0

/** When the current sentence started, or 0 if nothing is being spoken. The
 *  voice loop uses this to refuse to interrupt him in his own first syllable. */
export function speakingSince(): number {
  return speaking ? speakingAt : 0
}

function setSpeaking(text: string) {
  if (text) {
    speaking = text
    speakingAt = Date.now()
    return
  }
  if (speaking) {
    recent = speaking
    recentUntil = Date.now() + ECHO_TAIL_MS
  }
  speaking = ''
}

/**
 * What the microphone is likely to be hearing from the speakers right now.
 *
 * The voice loop reads this to recognise itself: the mic stays open while he
 * talks, so it hears every word he says and would otherwise treat his own
 * answer as a barge-in. Includes a short tail of the previous sentence,
 * because the gap between two sentences is exactly when the echo of the first
 * one lands. See `isEcho` in voice.ts.
 */
export function speakingNow(): string {
  const tail = Date.now() < recentUntil ? recent : ''
  return `${speaking} ${tail}`.trim()
}

// ---------------------------------------------------------------------------
// Sentence boundaries
// ---------------------------------------------------------------------------

/** Sentence end, allowing a closing quote or bracket — curly ones included,
 *  since models emit typographic punctuation far more often than ASCII. */
const SENTENCE_END = /([.!?]["'')\]”’]?\s)|(\n\n)/

/** Full stops that are not sentence ends. Cutting on these puts an audible
 *  gap inside "Mr. Stark" and reads as a stutter. */
const ABBREVIATION =
  /(?:^|\s)(mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|approx|inc|ltd|co|no|vol|fig|dept|est|min|max|hr|hrs|a\.m|p\.m|u\.s|u\.k|no|\d{1,2})\.$/i

/**
 * Nobody punctuates forever, but a model occasionally writes a long clause
 * with no terminator at all — and while it does, nothing is spoken. Past this
 * many characters, cut at the last word boundary and start talking.
 */
const MAX_UNSPOKEN = 220

// ---------------------------------------------------------------------------
// Voice selection
// ---------------------------------------------------------------------------

const VOICE_PREF_KEY = 'jarvis.voice'

/**
 * Rank installed voices by how close they are to the character: a British
 * male, low and level, not a novelty voice.
 *
 * The big win on macOS is the Enhanced/Premium variant of Daniel. The stock
 * "Daniel" is a compact voice from a decade ago and sounds it; the Enhanced
 * download is free (System Settings → Accessibility → Spoken Content → System
 * Voice → Manage Voices) and once installed it appears here automatically.
 */
function score(v: SpeechSynthesisVoice): number {
  const n = v.name.toLowerCase()
  let s = 0

  // The macOS British male, and the closest thing to the character available
  // without leaving the machine.
  if (n.startsWith('daniel')) s += 100
  else if (n.includes('google uk english male')) s += 85
  else if (/\b(oliver|arthur|jamie|malcolm)\b/.test(n)) s += 80
  // Newer macOS en-GB male voices — casual, but serviceable.
  else if (/\b(reed|rocko|eddy)\b/.test(n)) s += 40

  // Higher-quality variants of whatever matched above.
  if (n.includes('george') || n.includes('ryan') || n.includes('david') || n.includes('mark')) s += 55
  if (n.includes('premium')) s += 30
  else if (n.includes('enhanced')) s += 20

  if (/en[-_]gb/i.test(v.lang)) s += 25
  else if (/^en/i.test(v.lang)) s += 5

  // Voices that clearly aren't a butler.
  if (/grandma|grandpa|bubbles|jester|bells|boing|whisper|zarvox|superstar|trinoids|wobble|bahh|organ|cellos|bad news|good news/.test(n)) {
    s -= 200
  }
  // Female-presenting names across the English sets.
  if (/\b(flo|sandy|shelley|kate|serena|fiona|moira|karen|tessa|samantha|zoe|allison|ava|susan)\b/.test(n)) {
    s -= 60
  }

  return s
}

/** Only voices that scored on a name match, not merely on being English —
 *  otherwise the picker cycles through a dozen US novelty voices. */
const USABLE = 40

function activeLangTag(): string {
  try {
    return speechTagForLanguage(useStore.getState().language)
  } catch {
    return 'uz-UZ'
  }
}

const UZ_UTTERANCE_RE = /(?:[oOgG]['‘’ʻʼ`]|\b(?:boshliq|yaxshi|yaxshiman|rahmat|arzimaydi|uchun|bilan|emas|kerak|salom|bugun|ertaga|kecha|qanday|nima|qaysi|haqida|yoki|yo'q|menga|sizga|xatlar?|pochta|so'm|daraja|xotira|holati|tayyor|tekshir\w*|tasdiq\w*|yubor\w*|ochil\w*|yopil\w*|o'chiril\w*|o'qil\w*|eshitaman|yordam|qila\s+olaman)\b)/i
const EN_UTTERANCE_RE = /\b(?:the|is|are|am|i'm|you|your|my|we|hello|hi|hey|boss|sir|listening|how|what|why|where|when|who|can|could|would|will|should|ready|help|assist|monitoring|system|task|tasks|please|thank|thanks|welcome|good|morning|night|sorry|have|has|not|with|from|for|and|or|this|that|here|there|done|failed|error|speak|talking|tell|yes|no|doing|check|email|weather|time|today|tomorrow|playing|paused|muted|closed|opened|sent|deleted|created|working|running)\b/i

/** Detect the actual spoken language of an utterance so English/Russian responses use native voices instead of Uzbek TTS! */
export function detectUtteranceLang(text: string): 'uz' | 'en' | 'ru' {
  const s = String(text ?? '').trim()
  if (!s) return activeLangTag().startsWith('en') ? 'en' : activeLangTag().startsWith('ru') ? 'ru' : 'uz'
  const cyr = (s.match(/[А-Яа-яЁёЎўҚқҒғҲҳ]/g) ?? []).length
  const lat = (s.match(/[A-Za-z]/g) ?? []).length
  if (cyr > 0 && cyr >= lat && !/[ўқғҳЎҚҒҲ]/.test(s)) return 'ru'
  if (UZ_UTTERANCE_RE.test(s)) return 'uz'
  const enHits = s.toLowerCase().match(new RegExp(EN_UTTERANCE_RE.source, 'gi')) ?? []
  if (enHits.length >= 2 || (enHits.length === 1 && s.split(/\s+/).length <= 3)) return 'en'
  if (activeLangTag().startsWith('en')) return 'en'
  if (activeLangTag().startsWith('ru')) return 'ru'
  return 'uz'
}

export function hasInstalledUzbekVoice(): boolean {
  if (typeof speechSynthesis === 'undefined') return false
  return speechSynthesis.getVoices().some((v) => /^uz/i.test(v.lang))
}

/** Best-first list of usable voices — prioritizes actual Uzbek voices when Uzbek is active. */
export function candidateVoices(): SpeechSynthesisVoice[] {
  const all = speechSynthesis.getVoices()
  const wantUz = activeLangTag().startsWith('uz')
  if (wantUz) {
    const uzVoices = all.filter((v) => /^uz/i.test(v.lang))
    diag.uzbekVoiceAvailable = uzVoices.length > 0
    diag.voiceNote = uzVoices.length > 0 ? `${uzVoices.length} Uzbek voice(s) installed` : 'No Uzbek browser voice installed'
    if (uzVoices.length > 0) return uzVoices
    // Do NOT claim an English voice supports Uzbek.
    return []
  }
  return all
    .filter((v) => /^en/i.test(v.lang))
    .map((v) => ({ v, s: score(v) }))
    .filter((x) => x.s >= USABLE)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.v)
}

let cachedVoice: SpeechSynthesisVoice | null | undefined

function pickVoice(targetLang?: 'uz' | 'en' | 'ru'): SpeechSynthesisVoice | null {
  const all = speechSynthesis.getVoices()
  if (!all.length) return null // not loaded yet — try again next utterance
  const want = targetLang ?? (activeLangTag().startsWith('en') ? 'en' : activeLangTag().startsWith('ru') ? 'ru' : 'uz')
  const uzVoices = all.filter((v) => /^uz/i.test(v.lang))
  diag.uzbekVoiceAvailable = uzVoices.length > 0
  diag.voiceNote = uzVoices.length > 0 ? `${uzVoices.length} Uzbek voice(s) installed` : 'No Uzbek browser voice installed'

  if (want === 'uz') {
    // Only pick a genuinely Uzbek voice; never silently mislabel English as Uzbek.
    return uzVoices[0] ?? null
  }
  if (want === 'ru') {
    const ruVoices = all.filter((v) => /^ru/i.test(v.lang))
    const bestRu = ruVoices.find((v) => /pavel|dmitry|google/i.test(v.name)) ?? ruVoices[0] ?? null
    return bestRu
  }
  if (cachedVoice !== undefined && /^en/i.test(cachedVoice?.lang ?? '')) return cachedVoice

  // Honour an explicit choice made with the voice picker.
  const saved = localStorage.getItem(VOICE_PREF_KEY)
  if (saved) {
    const hit = all.find((v) => v.name === saved && /^en/i.test(v.lang))
    if (hit) return (cachedVoice = hit)
  }

  const enRanked = all
    .filter((v) => /^en/i.test(v.lang))
    .map((v) => ({ v, s: score(v) }))
    .sort((a, b) => b.s - a.s)
  cachedVoice = enRanked[0]?.v ?? null
  return cachedVoice
}

/** What the HUD should show. Reports the engine actually in use rather than
 *  always naming a speechSynthesis voice that a cloud or neural engine has
 *  quietly replaced. */
export function currentVoiceName(): string {
  if (caps().tts && !USE_ELEVENLABS) return 'gapiring-edge-v2 (m1)'
  if (USE_ELEVENLABS) return 'ElevenLabs'
  if (TTS_ENGINE === 'kokoro' && !kokoro.isUnavailable()) {
    return KOKORO_VOICE.replace(/^bm_/, '')
  }
  return pickVoice()?.name ?? 'default'
}

/** Step to the next candidate — lets you audition voices on your own machine
 *  rather than trusting a ranking to be right about how they sound. */
export function cycleVoice(): string {
  const list = candidateVoices()
  if (!list.length) return 'default'
  const now = pickVoice()
  const i = list.findIndex((v) => v.name === now?.name)
  const next = list[(i + 1) % list.length]
  localStorage.setItem(VOICE_PREF_KEY, next.name)
  cachedVoice = next
  return next.name
}

// Voices load asynchronously in Chrome; the first call usually returns nothing.
if (typeof speechSynthesis !== 'undefined') {
  speechSynthesis.addEventListener('voiceschanged', () => {
    cachedVoice = undefined
    pickVoice()
  })
  pickVoice()
}

// ---------------------------------------------------------------------------
// Shared output analyser
// ---------------------------------------------------------------------------

/**
 * One AudioContext for every sentence ever spoken.
 *
 * Blink caps a document at roughly six concurrent hardware contexts. Building
 * one per sentence and never closing it meant the visualiser died partway
 * through the first long answer, silently, because the constructor throw was
 * caught and ignored.
 */
let outCtx: AudioContext | null = null

function outputContext(): AudioContext | null {
  try {
    if (!outCtx) outCtx = new AudioContext()
    if (outCtx.state === 'suspended') void outCtx.resume()
    return outCtx
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------

/**
 * Nudge the delivery toward JARVIS's cadence.
 *
 * speechSynthesis ignores SSML, so punctuation is the only prosody control
 * available — the engine pauses on commas and full stops. Making sure the
 * vocative "sir" is always set off by a comma buys the small beat before it
 * that does most of the characterisation.
 */
const INTERNAL_TTS_TOKENS_RE =
  /\b(?:PLAYBACK_VERIFIED|PLAYING_VERIFIED|VIDEO_PLAYING|BROWSER_AUDIO_ENABLED|AUDIO_SESSION_ACTIVE|AUDIO_SESSION_VOLUME|AUDIO_SIGNAL_DETECTED|AUDIO_OUTPUT_UNVERIFIED|AUDIO_OUTPUT_VERIFIED|PAUSED_VERIFIED|MUTED_VERIFIED|UNMUTED_VERIFIED|VOLUME_VERIFIED|STOPPING_PLAYBACK|PLAYBACK_STOPPED|CLOSING_TAB|TAB_CLOSED|BROWSER_CLOSED|PARTIAL_SUCCESS|NO_ACTIVE_MEDIA_TARGET|PLAY_BLOCKED|PLAYER_OPENED|PLAYER_READY|PLAYER_WAITING|DELIVERED_VERIFIED|WINDOW_READY|PROCESS_RUNNING|NEEDS_CLARIFICATION|NEEDS_PERMISSION|BROWSER_AUDIO_SESSION_NOT_FOUND|volume_readback_mismatch|browser_disconnected)\b/gi

const INTERNAL_TTS_TOOL_RE =
  /\b(?:browser_media_control|browser_close|browser_status|browser_tabs|browser_read_page|browser\s+media\s+control|youtube_search_and_play|youtube_stop_playback|open_approved_app|open_approved_url|telegram_send_message|telegram_prepare_message|system_info|app_state|read_clipboard|win_[a-z_]+|workspace_[a-z_]+)\b/gi

function shape(text: string): string {
  const raw = String(text ?? '').trim()
  if (!raw) return ''
  // Never read pure JSON objects/arrays or raw <tool_call> XML aloud.
  if (/^\s*[\[{][\s\S]*[\]}]\s*$/.test(raw)) return ''
  if (/<\s*\/?\s*tool_call\b|<\s*function\s*=|<\s*parameter\s*=/i.test(raw)) return ''

  let s = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*at\s+\S+.*$/gm, ' ')
    .replace(/^\s*Sources?:.*$/gim, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/[^\s]*[^\s.,;:!?)\]]/g, '')
    .replace(/[A-Za-z]:\\[^\s,;)]+/g, ' ')
    .replace(/\b(?:PID|HWND)\s*[:=]?\s*\d+/gi, ' ')
    .replace(/\([+\-]?\d+(?:\.\d+)?s\)/g, ' ')
    // Strip internal status/tool tokens BEFORE removing underscores!
    .replace(/\([^)]*(?:VERIFIED|WINDOW_READY|TAB_CLOSED|BROWSER_CLOSED|PARTIAL_SUCCESS|PLAY_BLOCKED|PLAYER_OPENED|PLAYER_READY|NO_ACTIVE_MEDIA_TARGET|browser_media_control|browser_close|chiqish:|brauzer sessiyasi:|code\s+\d+|PID|HWND)[^)]*\)/gi, ' ')
    .replace(INTERNAL_TTS_TOKENS_RE, ' ')
    .replace(INTERNAL_TTS_TOOL_RE, ' ')
    .replace(/[*_`#>]+/g, ' ')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\(\s*[,;:\s]*\)/g, ' ')
    // Normalize Uzbek apostrophes for consistent Gapiring Edge v2 pronunciation.
    .replace(/[‘’ʻʼ`ʹ]/g, "'")

  const isUz = detectUtteranceLang(s) === 'uz'
  if (isUz) {
    s = s
      .replace(/\bJ\.A\.R\.V\.I\.S\.?\b/gi, 'Jarvis')
      .replace(/\bJARVIS(?=(?:man|ning|ga|ni|da|dan|im|dek|siz)?\b)/gi, 'Jarvis')
      .replace(/\bYouTube\b/gi, 'Yutub')
      .replace(/\bVaksinaMed\b/gi, 'Vaksina Med')
      .replace(/\bGoogle\s+Chrome\b/gi, 'Gugl Xrom')
      .replace(/\bChrome\b/gi, 'Xrom')
      .replace(/\bGmail\b/gi, 'Jimeyl')
      .replace(/\bWi-?Fi\b/gi, 'Vay-fay')
      .replace(/\bCursor\b/gi, 'Kursor')
      .replace(/\bPowerShell\b/gi, 'Pauer Shell')
      .replace(/\bChatGPT\b/gi, 'Chat Ji-Pi-Ti')
      .replace(/\bAI\b/g, 'Ey-Ay')
      .replace(/\bIT\b/g, 'Ay-Ti')
      .replace(/\bUSB\b/g, 'Yu-Es-Bi')
      .replace(/\bPDF\b/g, 'Pi-Di-Ef')
      .replace(/\bVPN\b/g, 'Vi-Pi-En')
      .replace(/\bSMS\b/g, 'Es-Em-Es')
      .replace(/\bURL\b/g, 'Yu-Ar-El')
    s = verbalizeUzbekNumbers(s)
  } else {
    s = s
      .replace(/\bJ\.A\.R\.V\.I\.S\.?\b/gi, 'Jarvis')
      .replace(/([^,\s])\s+(sir)(\s*[.,!?;:]|\s*$)/gi, '$1, $2$3')
  }

  s = s
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/\s+-\s+/g, ', ')
    .replace(/[«»“”"]/g, ' ')
    .replace(/:\s+/g, ', ')
    .replace(/,\s*,+/g, ',')
    .replace(/\s+([.,!?;:])/g, '$1')
    .replace(/[,:;]\s*([.!?])/g, '$1')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim()

  return /[a-zA-Z0-9\u0400-\u04FF]/.test(s) ? s : ''
}

type Item = {
  text: string
  lang: 'uz' | 'en' | 'ru'
  kind?: 'filler' | 'response'
  /** Generation starts one sentence ahead, not all at once. */
  audio?: Promise<string | null> | null
}

export type SpeakerOptions = {
  taskId?: string
  messageId?: string
}

export function createSpeaker(opts: SpeakerOptions = {}): Speaker {
  const taskId = opts.taskId ?? `task_${Date.now().toString(36)}`
  const messageId = opts.messageId ?? ''
  const isDuplicate = messageId ? !claimMessageId(messageId) : false

  const queue: Item[] = []
  let buffer = ''
  let cancelled = isDuplicate
  let outLevel = 0
  let pumping = false

  let currentAudio: HTMLAudioElement | null = null
  const activeStreamSources = new Set<AudioBufferSourceNode>()
  const inFlightAborts = new Set<AbortController>()
  let nativeInFlight = false
  let drained: Array<() => void> = []

  const cancelSelf = () => {
    if (cancelled) return
    cancelled = true
    buffer = ''
    queue.length = 0
    setSpeaking('')
    if (activeSpeakerCancel === cancelSelf) {
      activeSpeakerCancel = null
      diag.activePlaybackId = 0
      diag.activeTaskId = ''
      diag.activeMessageId = ''
    }
    if (nativeInFlight) {
      nativeInFlight = false
      try {
        speechSynthesis.cancel()
        speechSynthesis.resume()
      } catch {
        /* noop */
      }
    }
    for (const ac of inFlightAborts) {
      try { ac.abort() } catch { /* noop */ }
    }
    inFlightAborts.clear()
    for (const node of activeStreamSources) {
      try { node.stop() } catch { /* noop */ }
      try { node.disconnect() } catch { /* noop */ }
    }
    activeStreamSources.clear()
    if (currentAudio) {
      try {
        currentAudio.onplaying = null
        currentAudio.onended = null
        currentAudio.onerror = null
        currentAudio.onpause = null
        currentAudio.pause()
        currentAudio.src = ''
      } catch {
        /* noop */
      }
      currentAudio = null
    }
    outLevel = 0
    settleDrained()
  }

  // Singleton guarantee: ANY new non-duplicate speaker immediately stops prior playback!
  const playbackId = isDuplicate ? 0 : registerPlayback(cancelSelf, taskId, messageId)
  const isStale = () => cancelled || (playbackId !== 0 && diag.activePlaybackId !== playbackId)

  const settleDrained = () => {
    const waiting = drained
    drained = []
    for (const r of waiting) r()
  }

  const enqueue = (sentence: string, priority = false, kind: 'filler' | 'response' = 'response') => {
    if (isStale()) return
    const text = shape(sentence)
    if (!text) return
    const lang = detectUtteranceLang(text)

    // Never let a tool filler overlap with or delay the real final answer.
    if (kind === 'response') {
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].kind === 'filler') queue.splice(i, 1)
      }
    }

    const item: Item = { text, lang, kind }
    if (priority) {
      queue.unshift(item)
    } else {
      queue.push(item)
    }
    void pump()
  }

  /** null means "no audio pipeline, use the system voice directly". */
  function synthesise(text: string, lang: 'uz' | 'en' | 'ru'): Promise<string | null> | null {
    // CRITICAL: Never route English or Russian sentences into Uzbek Gapiring Edge v2!
    // Use native browser EN/RU voice (or Kokoro for EN) so multilingual speech sounds natural.
    if (lang === 'en' || lang === 'ru') {
      if (lang === 'en' && TTS_ENGINE === 'kokoro' && !kokoro.isUnavailable()) {
        diag.engine = 'kokoro'
        return kokoro.speak(text).catch(() => null)
      }
      if (USE_ELEVENLABS) {
        diag.engine = 'elevenlabs'
        const ac = new AbortController()
        inFlightAborts.add(ac)
        return fetchCloudAudio(text, { signal: ac.signal })
          .catch(() => null)
          .finally(() => {
            inFlightAborts.delete(ac)
          })
      }
      diag.engine = 'system'
      return null
    }
    if (USE_ELEVENLABS || caps().tts || nativeBroken) {
      diag.engine = caps().tts && !USE_ELEVENLABS ? 'gapiring-edge-v2' : 'elevenlabs'
      const ac = new AbortController()
      inFlightAborts.add(ac)
      return fetchCloudAudio(text, { signal: ac.signal })
        .catch(() => null)
        .finally(() => {
          inFlightAborts.delete(ac)
        })
    }
    if (TTS_ENGINE === 'kokoro' && !kokoro.isUnavailable()) {
      diag.engine = 'kokoro'
      return kokoro.speak(text).catch(() => null)
    }
    diag.engine = 'system'
    return null
  }

  /** Start generating an item's audio if it hasn't begun.
   *  For Uzbek local Gapiring streaming (`POST /tts/stream`), synthesis starts
   *  inside `speakOne` directly so we hit ~94 ms TTFA without duplicate POSTs. */
  const useLocalGapiringStream = (lang: 'uz' | 'en' | 'ru') =>
    lang === 'uz' && BACKEND === 'bridge' && caps().tts && !USE_ELEVENLABS

  const prime = (item: Item | undefined) => {
    if (!item || item.audio !== undefined) return
    if (useLocalGapiringStream(item.lang)) {
      item.audio = null
      return
    }
    item.audio = synthesise(item.text, item.lang)
  }

  /** Stream raw 24 kHz f32le PCM chunks from Bridge `/tts/stream` and schedule them
   *  immediately on Web Audio (or play instant cached WAV if server hit AudioCache). */
  async function streamAndPlayUzbek(text: string): Promise<boolean> {
    const t0 = performance.now()
    const ac = new AbortController()
    inFlightAborts.add(ac)
    let raf = 0
    try {
      const res = await fetch(`${BRIDGE_HTTP_URL}/tts/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: ac.signal,
      })
      if (isStale()) return true
      if (!res.ok) return false

      const providerHdr = res.headers.get('x-jarvis-tts-provider')
      if (providerHdr) diag.engine = providerHdr as typeof diag.engine
      const ct = (res.headers.get('content-type') || '').toLowerCase()

      // Instant AudioCache hit -> decode & play cached WAV directly (~0 ms synth!).
      if (ct.includes('audio/wav') || ct.includes('audio/mpeg')) {
        diag.lastLatencyMs = Math.round(performance.now() - t0)
        const blobUrl = URL.createObjectURL(await res.blob())
        if (isStale()) {
          URL.revokeObjectURL(blobUrl)
          return true
        }
        await playUrl(blobUrl, text)
        return true
      }

      if (!res.body) return false
      const ctx = outputContext()
      if (!ctx) return false
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {})
      }

      const sampleRate = Number(res.headers.get('x-jarvis-sample-rate') || '24000') || 24000
      const gain = ctx.createGain()
      // Match normalizeSpeechPcm loudness (+4.3 dB) cleanly with limiter below 0 dBFS.
      gain.gain.value = 1.65
      const limiter = ctx.createDynamicsCompressor()
      limiter.threshold.value = -3.0
      limiter.knee.value = 6.0
      limiter.ratio.value = 12.0
      limiter.attack.value = 0.003
      limiter.release.value = 0.08
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 256
      gain.connect(limiter)
      limiter.connect(analyser)
      analyser.connect(ctx.destination)

      const bins = new Uint8Array(analyser.frequencyBinCount)
      const tick = () => {
        if (isStale()) return
        analyser.getByteFrequencyData(bins as Uint8Array<ArrayBuffer>)
        let sum = 0
        for (let i = 2; i < bins.length; i++) sum += bins[i]
        outLevel = Math.min(1, (sum / (bins.length - 2) / 255) * 3.5)
        raf = requestAnimationFrame(tick)
      }

      diag.spoken++
      diag.lastText = text.slice(0, 60)
      diag.voice = 'gapiring-edge-v2 (m1)'

      const reader = res.body.getReader()
      let carry = new Uint8Array(0)
      let nextStart = 0
      let startedAny = false
      let lastEndWait: Promise<void> = Promise.resolve()

      for (;;) {
        if (isStale()) {
          void reader.cancel().catch(() => {})
          break
        }
        const { value, done } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue

        let merged: Uint8Array
        if (carry.byteLength > 0) {
          merged = new Uint8Array(carry.byteLength + value.byteLength)
          merged.set(carry, 0)
          merged.set(value, carry.byteLength)
        } else {
          merged = value
        }
        const usableBytes = merged.byteLength - (merged.byteLength % 4)
        carry = merged.slice(usableBytes)
        if (usableBytes < 4) continue

        const aligned = merged.buffer.slice(merged.byteOffset, merged.byteOffset + usableBytes) as ArrayBuffer
        const f32 = new Float32Array(aligned)
        if (f32.length === 0) continue

        const buf = ctx.createBuffer(1, f32.length, sampleRate)
        buf.copyToChannel(f32, 0)
        const node = ctx.createBufferSource()
        node.buffer = buf
        node.connect(gain)
        activeStreamSources.add(node)

        const now = ctx.currentTime
        if (!startedAny) {
          startedAny = true
          diag.started++
          diag.lastError = ''
          diag.lastLatencyMs = Math.round(performance.now() - t0)
          nextStart = now + 0.025
          tick()
        } else if (nextStart < now) {
          nextStart = now + 0.01
        }
        const startAt = nextStart
        nextStart = startAt + buf.duration
        lastEndWait = new Promise<void>((resolveEnded) => {
          node.onended = () => {
            activeStreamSources.delete(node)
            try { node.disconnect() } catch { /* noop */ }
            resolveEnded()
          }
        })
        node.start(startAt)
      }

      if (!startedAny) return false
      if (!isStale()) await lastEndWait
      try { gain.disconnect(); limiter.disconnect(); analyser.disconnect() } catch { /* noop */ }
      return true
    } catch {
      if (isStale()) return true
      return false
    } finally {
      cancelAnimationFrame(raf)
      inFlightAborts.delete(ac)
      outLevel = 0.12
    }
  }

  async function pump(): Promise<void> {
    if (pumping) return
    pumping = true
    try {
      for (;;) {
        if (cancelled) break
        const item = queue.shift()
        if (!item) break

        prime(item)
        // Exactly one sentence ahead. Priming the whole queue fires every
        // request at once — four parallel cloud POSTs, or four concurrent
        // generations against a single ONNX session.
        prime(queue[0])

        await speakOne(item)
      }
    } finally {
      pumping = false
      if (cancelled || !queue.length) settleDrained()
    }
  }

  async function speakOne(item: Item): Promise<void> {
    if (cancelled) return
    setSpeaking(item.text)
    try {
      if (useLocalGapiringStream(item.lang)) {
        const streamed = await streamAndPlayUzbek(item.text)
        if (streamed || isStale()) return
        // Fall back seamlessly to buffered /tts if streaming endpoint failed.
        const fallbackUrl = await fetchCloudAudio(item.text).catch(() => null)
        if (fallbackUrl && !isStale()) {
          await playUrl(fallbackUrl, item.text)
          return
        }
      }
      const url = item.audio ? await item.audio : null
      if (cancelled) return
      // A failed generation is not a failed turn — drop to the system voice.
      if (url) {
        await playUrl(url, item.text)
        return
      }

      const isUzbek = item.lang === 'uz'
      if (isUzbek && !diag.uzbekVoiceAvailable) {
        const msg = "Mahalliy o'zbekcha TTS ishlamadi. Inglizcha brauzer ovoziga o'tilmadi."
        diag.failures++
        diag.lastError = msg
        console.warn('[jarvis]', msg)
        return
      }
      const spoke = await speakNative(item.text, item.lang)
      if (spoke || cancelled) return

      // The OS voice produced no sound. That is not recoverable by retrying it,
      // so latch it off and rescue this sentence through the bridge's speech
      // proxy — which already holds an ElevenLabs key borrowed from the MCP
      // config. Losing the better timbre is a far smaller failure than a
      // assistant that answers in silence.
      if (!nativeBroken) {
        nativeBroken = true
        diag.nativeBroken = true
        diag.engine = 'elevenlabs'
        console.warn('[jarvis] system voice is not producing sound — using the bridge speech proxy from here on')
      }
      const rescue = await fetchCloudAudio(item.text).catch(() => null)
      if (rescue && !cancelled) {
        diag.rescued++
        await playUrl(rescue, item.text)
      }
    } finally {
      if (speaking === item.text) setSpeaking('')
    }
  }

  const speakNative = (text: string, targetLang?: 'uz' | 'en' | 'ru') =>
    new Promise<boolean>((resolve) => {
      // Chrome's speechSynthesis wedges after cancel().
      //
      // This is the single most likely reason a whole session goes silent. The
      // engine is a global singleton, `cancel()` can leave its queue in a state
      // where every subsequent speak() is accepted and then never spoken — no
      // error, no events, just silence for the rest of the page's life. Barge-in
      // calls cancel() constantly now that the microphone stays open, so what
      // used to be a rare quirk became the common case.
      //
      // resume() is the documented un-wedge. It is a no-op when nothing is
      // paused, so it is safe to fire before every utterance.
      speechSynthesis.resume()

      const u = new SpeechSynthesisUtterance(text)
      const voice = pickVoice(targetLang)
      const langTag = targetLang === 'en' ? 'en-GB' : targetLang === 'ru' ? 'ru-RU' : activeLangTag()
      if (voice) u.voice = voice
      u.lang = voice?.lang ?? langTag
      // Deliberate, and deliberately invariant — the character's pace does not
      // change with stakes, and that steadiness is most of the effect. This
      // lands around 130 wpm, below the median for film dialogue.
      u.rate = 0.92
      // Mid-baritone, and *not* pushed lower for gravitas. The voice is
      // clarity-weighted rather than chest-weighted; dropping it further reads
      // as a film-trailer voiceover, which is the wrong character entirely.
      u.pitch = 0.95

      // speechSynthesis exposes no amplitude, so drive the reactor from a
      // synthetic envelope. It only has to look like speech, not match it.
      let raf = 0
      let t = 0
      const tick = () => {
        t += 0.08
        outLevel =
          0.35 +
          Math.abs(Math.sin(t * 2.1)) * 0.3 +
          Math.abs(Math.sin(t * 5.7)) * 0.2
        raf = requestAnimationFrame(tick)
      }
      tick()

      let done = false
      let started = false
      let watchdog: ReturnType<typeof setTimeout> | null = null
      let keepalive: ReturnType<typeof setInterval> | null = null

      const finish = () => {
        if (done) return
        done = true
        nativeInFlight = false
        if (watchdog) clearTimeout(watchdog)
        if (keepalive) clearInterval(keepalive)
        cancelAnimationFrame(raf)
        // Held rather than zeroed, so the orb doesn't collapse in the gap
        // between two sentences of the same answer.
        outLevel = 0.12
        // The whole point of the boolean: `true` only if sound actually began.
        resolve(started)
      }

      u.onstart = () => {
        started = true
        diag.started++
        diag.lastError = ''
        if (watchdog) clearTimeout(watchdog)
        // Chrome stops speaking after roughly fifteen seconds unless the engine
        // is nudged. A pause/resume pair is the standard keepalive and is
        // inaudible; without it long answers cut off mid-sentence.
        keepalive = setInterval(() => {
          if (done) return
          speechSynthesis.pause()
          speechSynthesis.resume()
        }, 5000)
      }
      u.onend = finish
      // Swallowing this was a mistake. When the OS voice fails there is no
      // other signal at all — no exception, no silence you can detect from
      // code — so an unlogged onerror turns a broken voice into an unexplained
      // quiet app, which is exactly the bug that took three attempts to find.
      u.onerror = (e) => {
        const code = String((e as SpeechSynthesisErrorEvent).error ?? 'unknown')
        diag.lastError = code
        // 'interrupted' and 'canceled' are us, cancelling deliberately on a
        // barge-in. Everything else means the engine could not speak.
        if (code !== 'interrupted' && code !== 'canceled') {
          diag.failures++
          console.error(`[jarvis] speech failed (${code}) on voice "${u.voice?.name ?? 'default'}"`)
        }
        finish()
      }

      // If `start` never arrives the engine has swallowed the utterance, and
      // nothing else will ever tell us — no error fires. Un-wedge and try once
      // more; if that also goes nowhere, resolve rather than hang, because a
      // silent sentence is recoverable and a stuck queue is not.
      watchdog = setTimeout(() => {
        if (done || started) return
        console.warn('[jarvis] speech did not start — un-wedging the engine')
        speechSynthesis.cancel()
        speechSynthesis.resume()
        try {
          speechSynthesis.speak(u)
        } catch {
          finish()
          return
        }
        watchdog = setTimeout(() => {
          if (done || started) return
          console.error('[jarvis] speech engine is not responding — switching to the cloud voice')
          diag.failures++
          diag.lastError = diag.lastError || 'no-start'
          finish()
        }, 1500)
      }, 700)
      diag.spoken++
      diag.lastText = text.slice(0, 60)
      diag.voice = u.voice?.name ?? 'default'
      nativeInFlight = true
      speechSynthesis.speak(u)
    })

  const playUrl = (url: string, text: string) =>
    new Promise<void>((resolve) => {
      const audio = new Audio(url)
      currentAudio = audio
      // The generated path is an engine speaking just as much as the OS voice
      // is, so it keeps the same books. `spoken` counts the hand-off, `started`
      // is only incremented once the element reports it is actually playing —
      // see the onplaying handler below.
      diag.spoken++
      diag.lastText = text.slice(0, 60)
      diag.voice = diag.engine === 'kokoro' ? KOKORO_VOICE : diag.engine === 'gapiring-edge-v2' ? 'gapiring-edge-v2 (m1)' : 'ElevenLabs'

      let read: (() => number) | null = null
      const ctx = outputContext()
      if (ctx) {
        try {
          const analyser = ctx.createAnalyser()
          analyser.fftSize = 256
          ctx.createMediaElementSource(audio).connect(analyser)
          analyser.connect(ctx.destination)
          const bins = new Uint8Array(analyser.frequencyBinCount)
          read = () => {
            analyser.getByteFrequencyData(bins as Uint8Array<ArrayBuffer>)
            let sum = 0
            for (let i = 2; i < bins.length; i++) sum += bins[i]
            return Math.min(1, (sum / (bins.length - 2) / 255) * 3.5)
          }
        } catch {
          /* the analyser is a nice-to-have */
        }
      }

      let raf = 0
      const tick = () => {
        outLevel = read ? read() : 0.4
        raf = requestAnimationFrame(tick)
      }
      tick()

      let done = false
      const finish = () => {
        if (done) return
        done = true
        cancelAnimationFrame(raf)
        outLevel = 0.12
        URL.revokeObjectURL(url)
        if (currentAudio === audio) currentAudio = null
        resolve()
      }
      // Sound is genuinely coming out. This is the cloud/neural counterpart of
      // SpeechSynthesisUtterance.onstart, and it is what makes the diagnostics
      // verdict — and the T self-test — tell the truth on the premium path.
      audio.onplaying = () => {
        if (isStale()) {
          audio.pause()
          return
        }
        diag.started++
        diag.lastError = ''
      }
      audio.onended = finish
      audio.onerror = () => {
        // A decode or network failure on a blob we already hold is rare, but
        // silent when it happens: the sentence simply never plays and the queue
        // moves on. Count it rather than letting it look like nothing was said.
        diag.failures++
        diag.lastError = 'audio-element'
        finish()
      }
      // The one that matters for barge-in: cancel() pauses the element, and a
      // paused element never fires `ended`. Without this the promise never
      // settles and every await behind it hangs for the life of the page.
      audio.onpause = finish
      void audio.play().catch((err) => {
        diag.failures++
        diag.lastError = String((err as Error)?.name ?? 'play-rejected')
        finish()
      })
    })

  return {
    say(text) {
      enqueue(text, true, 'filler')
    },
    push(delta) {
      if (isStale()) return
      // Cancel any currently playing filler before the real answer starts talking.
      if (currentAudio && queue.length === 0 && buffer.length === 0) {
        /* let active final sentence complete naturally if already speaking response */
      }
      buffer += delta

      // Drain every complete sentence sitting in the buffer.
      for (;;) {
        const m = SENTENCE_END.exec(buffer)
        if (!m) break
        const cut = m.index + m[0].length
        const candidate = buffer.slice(0, cut)
        // "Mr. Stark" is not two sentences. Leave the text in the buffer and
        // wait for a boundary that actually ends something.
        if (ABBREVIATION.test(candidate.trimEnd())) {
          const rest = buffer.slice(cut)
          if (!SENTENCE_END.test(rest)) break
          // Re-scan from after this false boundary by folding it forward.
          const next = SENTENCE_END.exec(rest)!
          const wider = cut + next.index + next[0].length
          enqueue(buffer.slice(0, wider))
          buffer = buffer.slice(wider)
          continue
        }
        enqueue(candidate)
        buffer = buffer.slice(cut)
      }

      // Unpunctuated prose would otherwise sit here silently until the answer
      // ended, defeating the whole point of streaming.
      if (buffer.length > MAX_UNSPOKEN) {
        const cut = buffer.lastIndexOf(' ', MAX_UNSPOKEN)
        if (cut > 40) {
          enqueue(buffer.slice(0, cut))
          buffer = buffer.slice(cut)
        }
      }
    },
    async end() {
      if (buffer.trim()) {
        enqueue(buffer)
        buffer = ''
      }
      if (cancelled) return
      if (!pumping && !queue.length) return
      await new Promise<void>((resolve) => drained.push(resolve))
    },
    cancel: cancelSelf,
    level: () => outLevel,
  }
}

type CloudTtsOpts = {
  voice?: 'm1' | 'f1'
  role?: string
  manner?: string
  pace?: 'slow' | 'fast'
  signal?: AbortSignal
}

/** Sends text (+ voice/role/manner/pace & AbortSignal) to local Bridge /tts first. */
async function fetchCloudAudio(text: string, opts: CloudTtsOpts = {}): Promise<string | null> {
  const t0 = performance.now()
  if (BACKEND === 'bridge') {
    try {
      const res = await fetch(`${BRIDGE_HTTP_URL}/tts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text,
          ...(opts.voice ? { voice: opts.voice } : {}),
          ...(opts.role ? { role: opts.role } : {}),
          ...(opts.manner ? { manner: opts.manner } : {}),
          ...(opts.pace ? { pace: opts.pace } : {}),
        }),
        signal: opts.signal,
      })
      diag.lastLatencyMs = Math.round(performance.now() - t0)
      const providerHdr = res.headers.get('x-jarvis-tts-provider')
      if (providerHdr) diag.engine = providerHdr as typeof diag.engine
      if (res.ok) return URL.createObjectURL(await res.blob())
    } catch {
      /* fall through */
    }
  }

  // Strictly FREE_ONLY unless ElevenLabs is explicitly enabled by configuration.
  if (USE_ELEVENLABS && env.elevenKey) {
    try {
      const res = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${env.elevenVoiceId}/stream` +
          `?output_format=mp3_22050_32&optimize_streaming_latency=3`,
        {
          method: 'POST',
          headers: {
            'xi-api-key': env.elevenKey,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            text,
            model_id: 'eleven_flash_v2_5',
            voice_settings: {
              stability: 0.4,
              similarity_boost: 0.75,
              speed: 1.05,
            },
          }),
        },
      )
      if (res.ok) return URL.createObjectURL(await res.blob())
    } catch {
      /* fall through */
    }
  }

  return null
}
