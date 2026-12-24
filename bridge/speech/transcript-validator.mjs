/**
 * Strict STT -> AI Orchestrator Transcript & Audio Quality Gate.
 *
 * Security & honesty invariants:
 *   - NEVER fabricates confidence scores (only evaluates real measured metrics).
 *   - NEVER modifies `rawTranscript`.
 *   - Rejects empty/silent/clipped/suspicious/looping Whisper outputs BEFORE
 *     they can reach the AI orchestrator or trigger any tool call.
 */

const HALLUCINATION_PATTERNS = [
  /^(?:o[ʻ’'`]y\s*)+$/i,
  /\b(?:subtitles?|amara\.org|transcribed by|mbc|thank you for watching|please subscribe)\b/i,
  /(?:редактор субтитров|субтитры создавал|подписывайтесь на канал)/i,
  /^[\s.,!?;:–—\-…'"`ʻ’()\[\]]+$/,
]

/** Detect repetitive decoding loops (e.g. "salom salom salom salom"). */
export function hasRepetitionLoop(text) {
  const words = String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'ʻ’]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (words.length < 4) return false

  // Same single word repeated >= 4 times in a row or > 60% of tokens
  const counts = new Map()
  let run = 1
  for (let i = 0; i < words.length; i++) {
    counts.set(words[i], (counts.get(words[i]) ?? 0) + 1)
    if (i > 0 && words[i] === words[i - 1]) {
      run++
      if (run >= 4) return true
    } else {
      run = 1
    }
  }
  const maxFreq = Math.max(...counts.values())
  return maxFreq / words.length > 0.6
}

/**
 * Evaluate audio quality + real Whisper decoding log-prob + hallucination rules.
 *
 * Returns:
 *   {
 *     accepted: boolean,
 *     status: 'ok' | 'no_speech' | 'uncertain' | 'poor_audio',
 *     reason: string | null,
 *     uzMessage: string | null,
 *   }
 */
export function validateTranscriptQuality({
  text,
  audioQuality = null,
  avgLogProb = null,
} = {}) {
  const raw = String(text ?? '').trim()

  // 1. Audio quality checks (real measured waveform metrics only!)
  if (audioQuality && typeof audioQuality === 'object') {
    if (audioQuality.verdict === 'no_speech' || audioQuality.verdict === 'too_quiet') {
      return {
        accepted: false,
        status: 'no_speech',
        reason: audioQuality.reason ?? `Audio RMS too low (${audioQuality.rms ?? 'n/a'}).`,
        uzMessage: "Nutq aniqlanmadi yoki ovoz juda past. Iltimos, mikrofonga yaqinroq qayta ayting.",
      }
    }
    if (audioQuality.verdict === 'too_short') {
      return {
        accepted: false,
        status: 'poor_audio',
        reason: audioQuality.reason ?? 'Speech duration too short.',
        uzMessage: "Ovozli segment juda qisqa. Iltimos, buyruqni aniqroq qayta ayting.",
      }
    }
    if (audioQuality.verdict === 'clipped' && Number(audioQuality.clipRatio) > 0.08) {
      return {
        accepted: false,
        status: 'poor_audio',
        reason: `Severe clipping detected (clipRatio=${audioQuality.clipRatio}).`,
        uzMessage: "Mikrofon ovozi juda baland (buzilgan). Iltimos, sal uzoqroqdan qayta ayting.",
      }
    }
  }

  // 2. Empty text
  if (!raw) {
    return {
      accepted: false,
      status: 'no_speech',
      reason: 'Empty transcript returned by STT.',
      uzMessage: "Nutq aniqlanmadi. Iltimos, buyruqni qayta ayting.",
    }
  }

  // 3. Real Whisper decoding avgLogProb check (only if actually measured!)
  if (typeof avgLogProb === 'number' && Number.isFinite(avgLogProb) && avgLogProb < -1.15) {
    return {
      accepted: false,
      status: 'uncertain',
      reason: `Low Whisper token log-probability (${avgLogProb.toFixed(3)} < -1.15).`,
      uzMessage: "Buyruq aniq eshitilmadi yoki ishonch past. Iltimos, qayta ayting.",
    }
  }

  // 4. Hallucination & repetition loop guards
  for (const re of HALLUCINATION_PATTERNS) {
    if (re.test(raw)) {
      return {
        accepted: false,
        status: 'uncertain',
        reason: 'Known Whisper noise/hallucination pattern detected.',
        uzMessage: "Shovqin yoki noaniq matn aniqlandi. Iltimos, buyruqni qayta ayting.",
      }
    }
  }
  if (hasRepetitionLoop(raw)) {
    return {
      accepted: false,
      status: 'uncertain',
      reason: 'Repetitive decoding loop detected in transcript.',
      uzMessage: "Buyruq tushunilmadi (takrorlangan noaniq matn). Iltimos, qayta ayting.",
    }
  }

  // 5. Suspiciously tiny single-token gibberish (< 2 letters)
  const letters = (raw.match(/\p{L}/gu) ?? []).length
  if (letters < 2) {
    return {
      accepted: false,
      status: 'no_speech',
      reason: 'Transcript contains fewer than 2 letters.',
      uzMessage: "Tushunarli so'z aniqlanmadi. Iltimos, qayta ayting.",
    }
  }

  return {
    accepted: true,
    status: 'ok',
    reason: null,
    uzMessage: null,
  }
}
