/**
 * Uzbek TTS Pronunciation Lexicon & Spoken-Text Sanitizer.
 *
 * Strictly separates visual UI text / internal debug metadata from spoken output:
 *   - UI keeps original spelling (`JARVIS`, `YouTube`, `80%`, status badges).
 *   - TTS receives ONLY clean, natural Uzbek prose with zero tool names,
 *     zero verification tokens, zero PID/HWND, zero JSON, and zero stack traces.
 */

import { verbalizeUzbekNumbers } from './uzbek-numbers.mjs'

const INTERNAL_STATUS_TOKENS_RE =
  /\b(?:PLAYBACK_VERIFIED|PLAYING_VERIFIED|VIDEO_PLAYING|BROWSER_AUDIO_ENABLED|AUDIO_SESSION_ACTIVE|AUDIO_SESSION_VOLUME|AUDIO_SIGNAL_DETECTED|AUDIO_OUTPUT_UNVERIFIED|AUDIO_OUTPUT_VERIFIED|PAUSED_VERIFIED|MUTED_VERIFIED|UNMUTED_VERIFIED|VOLUME_VERIFIED|STOPPING_PLAYBACK|PLAYBACK_STOPPED|CLOSING_TAB|TAB_CLOSED|BROWSER_CLOSED|PARTIAL_SUCCESS|NO_ACTIVE_MEDIA_TARGET|PLAY_BLOCKED|PLAYER_OPENED|PLAYER_READY|PLAYER_WAITING|DELIVERED_VERIFIED|WINDOW_READY|PROCESS_RUNNING|NEEDS_CLARIFICATION|NEEDS_PERMISSION|BROWSER_AUDIO_SESSION_NOT_FOUND|volume_readback_mismatch|browser_disconnected)\b/gi

const INTERNAL_TOOL_TOKENS_RE =
  /\b(?:browser_media_control|browser_close|browser_status|browser_tabs|browser_read_page|browser\s+media\s+control|youtube_search_and_play|youtube_stop_playback|open_approved_app|open_approved_url|telegram_send_message|telegram_prepare_message|system_info|app_state|read_clipboard|win_[a-z_]+|workspace_[a-z_]+)\b/gi

/** Normalize Uzbek apostrophe variants to ASCII `'` for consistent Gapiring Edge v2 synthesis. */
export function normalizeTtsApostrophes(text) {
  return String(text ?? '').replace(/[‘’ʻʼ`ʹ]/g, "'")
}

/**
 * Convert UI/assistant text into clean, natural Uzbek `spokenText` safe for TTS.
 * Returns `''` if the input is purely JSON, stack trace, or internal metadata.
 */
export function toSpokenUzbek(input, { outputLanguage = 'uz-Latn' } = {}) {
  let s = String(input ?? '').trim()
  if (!s) return ''

  // Reject pure JSON payloads or raw tool-call XML completely.
  if (/^\s*[\[{][\s\S]*[\]}]\s*$/.test(s)) return ''
  if (/<\s*\/?\s*tool_call\b|<\s*function\s*=|<\s*parameter\s*=/i.test(s)) return ''

  // Strip fenced code blocks, stack traces, URLs, Windows/Unix file paths, PID/HWND, and raw JSON.
  s = s
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*at\s+\S+.*$/gm, ' ')
    .replace(/^\s*Sources?:.*$/gim, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/[^\s)]+/gi, ' ')
    .replace(/[A-Za-z]:\\[^\s,;)]+/g, ' ')
    .replace(/\b(?:PID|HWND)\s*[:=]?\s*\d+/gi, ' ')
    .replace(/\([+\-]?\d+(?:\.\d+)?s\)/g, ' ')
    .replace(/\{[^{}]*"[a-zA-Z0-9_]+"[^{}]*:[\s\S]*?\}/g, ' ')

  // Strip internal verification tokens, tool names, and technical parentheses BEFORE removing underscores!
  s = s
    .replace(/\([^)]*(?:VERIFIED|WINDOW_READY|TAB_CLOSED|BROWSER_CLOSED|PARTIAL_SUCCESS|PLAY_BLOCKED|PLAYER_OPENED|PLAYER_READY|NO_ACTIVE_MEDIA_TARGET|browser_media_control|browser_close|chiqish:|brauzer sessiyasi:|code\s+\d+|PID|HWND)[^)]*\)/gi, ' ')
    .replace(INTERNAL_STATUS_TOKENS_RE, ' ')
    .replace(INTERNAL_TOOL_TOKENS_RE, ' ')
    .replace(/[*_`#>]+/g, ' ')
    .replace(/\(\s*[,;:\s]*\)/g, ' ')

  // Normalize Uzbek apostrophes for clean Gapiring pronunciation.
  s = normalizeTtsApostrophes(s)

  if (outputLanguage !== 'en') {
    // Uzbek TTS pronunciation lexicon (UI text stays unchanged!).
    s = s
      .replace(/\bJ\.A\.R\.V\.I\.S\.?\b/gi, 'Jarvis')
      .replace(/\bJARVIS(?=(?:man|ning|ga|ni|da|dan|im|dek|siz)?\b)/gi, 'Jarvis')
      .replace(/\bYouTube\b/gi, 'Yutub')
      .replace(/\bVaksinaMed\b/gi, 'Vaksina Med')
      .replace(/\bTelegram\b/gi, 'Telegram')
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
      .replace(/\bJARVIS\b/g, 'Jarvis')
      .replace(/\b(\d+)\s*%/g, '$1 percent')
  }

  // Turn dashes & prose colons into natural brief breaths so Gapiring reads smoothly.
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

  // Do not synthesize punctuation-only leftovers.
  if (!/[\p{L}\p{N}]/u.test(s)) return ''
  return s
}
