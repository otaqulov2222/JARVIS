/**
 * Centralized language configuration & profiles for J.A.R.V.I.S.
 * Default language: Uzbek Latin (`uz-Latn`).
 */

export const SUPPORTED_LANGUAGES = Object.freeze(['uz-Latn', 'uz-Cyrl', 'en', 'auto'])

export const LANGUAGE_LABELS = Object.freeze({
  'uz-Latn': "O'zbekcha (Lotin)",
  'uz-Cyrl': 'Ўзбекча (Кирилл)',
  en: 'English',
  auto: 'Auto',
})

export const SPEECH_LANG_TAGS = Object.freeze({
  'uz-Latn': 'uz-UZ',
  'uz-Cyrl': 'uz-UZ',
  en: 'en-GB',
  ru: 'ru-RU',
  auto: 'uz-UZ',
})

const bool = (v, fallback = false) => {
  if (typeof v === 'boolean') return v
  const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
  if (s === '') return fallback
  if (['true', '1', 'yes', 'on'].includes(s)) return true
  if (['false', '0', 'no', 'off'].includes(s)) return false
  return fallback
}

const str = (v) => {
  const s = typeof v === 'string' ? v.trim() : ''
  return s === '' ? undefined : s
}

export function normalizeLanguageCode(code, fallback = 'uz-Latn') {
  const raw = String(code ?? '').trim().toLowerCase()
  if (!raw) return fallback
  if (raw === 'uz' || raw === 'uz-latn' || raw === 'uz_latn' || raw === 'uz-uz' || raw === 'latin') return 'uz-Latn'
  if (raw === 'uz-cyrl' || raw === 'uz_cyrl' || raw === 'cyrillic' || raw === 'kirill') return 'uz-Cyrl'
  if (raw === 'en' || raw === 'en-gb' || raw === 'en-us' || raw === 'english') return 'en'
  if (raw === 'auto') return 'auto'
  return fallback
}

export function loadLanguageConfig(env = process.env) {
  const defaultLanguage = normalizeLanguageCode(env.JARVIS_DEFAULT_LANGUAGE, 'uz-Latn')
  const uiLanguage = normalizeLanguageCode(env.JARVIS_UI_LANGUAGE, defaultLanguage)
  const rawInput = String(env.JARVIS_INPUT_LANGUAGE ?? 'auto').trim().toLowerCase()
  const inputLanguage = ['uz', 'ru', 'en', 'auto'].includes(rawInput) ? rawInput : 'auto'
  const outputLanguage = normalizeLanguageCode(env.JARVIS_OUTPUT_LANGUAGE, defaultLanguage)
  const allowLanguageSwitch = bool(env.JARVIS_ALLOW_LANGUAGE_SWITCH, true)

  return {
    uiLanguage,
    inputLanguage,
    defaultLanguage,
    outputLanguage: outputLanguage === 'auto' ? defaultLanguage : outputLanguage,
    outputMode: outputLanguage === 'auto' ? 'mirror' : 'fixed',
    allowLanguageSwitch,
    stt: {
      localModelCandidate: str(env.LOCAL_STT_MODEL) ?? 'navai-uz/whisper-base-uzbek',
      localModelAlt: 'navai-uz/whisper-medium-uzbek',
      // Phase 2.2.13: GigaAM-Multilingual-v2 stays DISABLED by default behind feature flags.
      provider: ['whisper', 'gigaam'].includes(String(env.JARVIS_STT_PROVIDER ?? 'whisper').trim().toLowerCase())
        ? String(env.JARVIS_STT_PROVIDER ?? 'whisper').trim().toLowerCase()
        : 'whisper',
      gigaamEnabled: bool(env.JARVIS_GIGAAM_ENABLED, false),
      gigaamShadowMode: bool(env.JARVIS_GIGAAM_SHADOW_MODE, false),
      // Never force Uzbek decoding when inputLanguage is 'auto' (Phase 2.2.11).
      forceLanguage: inputLanguage === 'auto' ? null : inputLanguage,
      inputLanguage,
      task: 'transcribe',
      groqEnabled: bool(env.GROQ_STT_ENABLED, false),
      groqModel: str(env.GROQ_STT_MODEL) ?? 'whisper-large-v3',
      groqEndpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
      elevenlabsModel: str(env.ELEVENLABS_STT_MODEL) ?? 'scribe_v1',
      maxDurationSec: Math.min(60, Math.max(3, Number(env.JARVIS_STT_MAX_SEC) || 20)),
      sampleRateHz: 16000,
      channels: 1,
      persistAudio: false, // Privacy invariant: never keep raw recordings by default
    },
    tts: {
      localModelCandidate: 'Gapiring Edge v2',
      localModelRepo: 'islomov/gapi-uz-gapiring-v2',
      preferredVoice: str(env.JARVIS_TTS_VOICE) ?? 'm1', // male ('m1') or female ('f1')
      preferredSpeed: Math.min(1.5, Math.max(0.7, Number(env.JARVIS_TTS_SPEED) || 1.0)),
      elevenlabsVoiceId: str(env.ELEVENLABS_VOICE_ID) ?? str(env.JARVIS_VOICE_ID) ?? null,
      elevenlabsModelId: str(env.ELEVENLABS_MODEL_ID) ?? 'eleven_flash_v2_5',
    },
  }
}

export function toPublicLanguageConfig(cfg) {
  return {
    uiLanguage: cfg.uiLanguage ?? cfg.defaultLanguage,
    inputLanguage: cfg.inputLanguage ?? cfg.stt?.inputLanguage ?? 'auto',
    defaultLanguage: cfg.defaultLanguage,
    outputLanguage: cfg.outputLanguage,
    outputMode: cfg.outputMode ?? 'fixed',
    allowLanguageSwitch: cfg.allowLanguageSwitch,
    supported: SUPPORTED_LANGUAGES,
    labels: LANGUAGE_LABELS,
    speechLangTag: SPEECH_LANG_TAGS[cfg.outputLanguage] ?? 'uz-UZ',
  }
}
