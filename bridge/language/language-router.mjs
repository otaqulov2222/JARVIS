/**
 * Layered Uzbek Language Router & Intent Classifier (Phase 2.2.3).
 *
 * Immutable pipeline:
 *   RAW TRANSCRIPT (preserved verbatim!)
 *     -> language detection
 *     -> script normalization
 *     -> orthographic normalization
 *     -> context-aware entity resolution
 *     -> intent classification
 *     -> structured parameter extraction
 *     -> confidence & ambiguity check
 */

import { detectLanguage } from './language-detection.mjs'
import { normalizeLanguageCode } from './language-profile.mjs'
import { normalizeUzbekText } from './uzbek-normalizer.mjs'
import { resolveEntities } from './entity-resolver.mjs'
import { extractParameters } from './slot-extractor.mjs'

/** Detect explicit user request to switch output language. */
export function detectLanguageSwitchRequest(text) {
  const s = String(text ?? '').toLowerCase()
  if (/(inglizcha|ingliz tilida|speak english|reply in english|in english|на английском)/.test(s)) {
    return 'en'
  }
  if (/(kirillcha|kirillda|кириллча|кириллда|кирилл ёзувида)/.test(s)) {
    return 'uz-Cyrl'
  }
  if (/(ruscha|rus tilida|по-русски|на русском|speak russian|in russian)/.test(s)) {
    return 'ru'
  }
  if (/(o['’`ʻ]zbekcha|lotincha|lotinda|ўзбекча|лотинча|speak uzbek|in uzbek|на узбекском)/.test(s)) {
    return 'uz-Latn'
  }
  return null
}

/**
 * Stable internal intent classification across Uzbek Latin, Uzbek Cyrillic,
 * Russian-mixed, English-mixed, and English instructions.
 */
export function detectMultilingualIntent(text) {
  const norm = normalizeUzbekText(text, { transliterateCyrillic: true })
  const lower = norm.searchText.toLowerCase()
  const rawLower = String(text ?? '').toLowerCase()
  const both = `${lower} ${rawLower}`

  if (/\b(to'xta|to'xtat|bas|jim|uxla|jim bo'l|stop|cancel|quiet|hold on|стоп|тихо)\b/i.test(both)) {
    return 'stop_speaking'
  }
  // Recognize pure greetings as 'greeting' rather than arbitrary tasks.
  const strippedGreeting = lower
    .replace(/\b(assalomu\s+alaykum|assalomu\s+aleykum|salom|hey|hi|hello|jarvis|jarviz|жарвис|салом|ассалому\s+алайкум)\b/gi, '')
    .replace(/[\s,.!?'"`ʻ’\-]+/g, '')
  if (strippedGreeting.length === 0 && /(assalomu|salom|hey|hi|hello|jarvis|жарвис|салом)/i.test(both)) {
    return 'greeting'
  }
  // Capability / self-description / owner questions (spelling-tolerant Uzbek + RU + EN) — NEVER trigger computer tools!
  if (/(n[i]?m[ae]?l[ae]r?\s+qil[ae]?\s*ol[ae]s[ae]n|n[i]?m[ae]?l[ae]r?\s+qila\s*olish\w*|nima\s+qil[ae]?\s*ol[ae]s[ae]n|qanday\s+imkoniyat|imkoniyatlaring|nimalarni\s+bilasan|sen\s+kimsan|o'zing\s+haqingda|egang\s+kim|egasi\s+kim|dasturching\s+kim|seni\s+kim\s+yarat|men\s+kimman|mening\s+ismim\s+kim|what\s+can\s+you\s+do|your\s+capabilities|who\s+are\s+you|who\s+(?:is\s+your\s+)?owner|who\s+owns\s+you|who\s+created\s+you|who\s+made\s+you|кто\s+ты|кто\s+твой\s+владелец|кто\s+тебя\s+создал|что\s+ты\s+умеешь|какие\s+возможности)/i.test(both)) {
    return 'capability_query'
  }
  // Natural thanks / polite acknowledgement
  if (/^\s*(?:katta\s+)?(?:rahmat|raxmat|tashakkur|barakalla|спасибо|благодарю|thanks|thank\s+you)[\s!.?,]*$/iu.test(rawLower)) {
    return 'thanks'
  }
  // Explicit conversation memory recall (BEFORE generic conversation!)
  if (/(oldingi\s+(?:gapim|savolim)|oxirgi\s+(?:gapim|savolim)|avvalgi\s+(?:gapim|savolim)|nima\s+dedim|nimani\s+aytgan\s+edim|nimani\s+so'radim|savolim\s+nima\s+edi|esla\b|esingdami|yodingdami|what\s+did\s+i\s+(just\s+)?(?:say|ask)|remember\s+what\s+i|previous\s+(?:message|question)|что\s+я\s+сказал|предыдущее\s+сообщение|вспомни)/i.test(both)) {
    return 'memory_recall'
  }
  // Explicit follow-up / continuation / explanation cues
  if (/(?:(?:^|[^\p{L}])(?:davom\s+et(?=$|[^\p{L}])|batafsilroq|shuni\s+tushuntir|buni\s+tushuntir|continue(?=$|[^\p{L}])|go\s+on(?=$|[^\p{L}])|explain\s+that|продолжи(?=$|[^\p{L}])|подробнее)|javobni\s+qisqaroq|qisqaroq\s+(?:ber|yoz|ayt|tushuntir)|qisqa\s+qilib\s+(?:ber|yoz|ayt)|nima\s+uchun\s+(?:bu|bunday|shunday)\s+javob|nega\s+(?:bunday|shunday)\s+(?:javob|deding)|shorter\s+answer|why\s+did\s+you\s+(?:say|choose))/iu.test(both)) {
    return 'followup'
  }
  if (/(bufer|clipboard|nusxa|copied|paste|копирован|буфер)/i.test(both)) {
    return 'clipboard'
  }
  // Telegram direct messaging & Saved Messages intent (BEFORE open_resource!)
  if (
    /(telegram|телеграм|saved\s+messages|saqlangan\s+xabar|o'zimga|o'zimning\s+xabar|избранное|сақланган\s+хабар|ўзимга|ўзимнинг\s+хабар|kontakt\w*|контакт\w*)/i.test(both) &&
    /(yoz|yubor|jo'nat|jonat|xabar|ayt|deb\s+yoz|deb\s+yubor|напиши|отправь|сообщение|ёз|юбор|хабар|saved\s+messages|saqlangan|deb\b|деб\b)/i.test(both)
  ) {
    return 'telegram_send'
  }
  // Check explicit screenshot/vision actions before generic "holat"
  if (/(skrinshot|screenshot|skrin\s*ol|kamera|kamerani|camera|ekranni\s*ko'r|ekranning|экрандаги|ekran\s+holati|ekranda\s+nima|покажи|pokaji|камера|ekran.*ko'rsat)/i.test(both)) {
    return 'vision'
  }
  if (/(?:\b(xotira|xotirasini|xotirasi|cpu|ram|memory|system|tizim|tizimi|os|windows|uptime|battery|batareya|holat|holatini|spec|specs|pamyat|sistema|protsessor|prover)\b|(?:^|[^\p{L}])(память|памяти|оперативной|оперативная|система|процессор|проверь)(?=$|[^\p{L}])|(?:xotira|cpu|ram|memory|tizim|batareya|powershell|povershel|windows).*tekshir|operativ\s+xotira)/iu.test(both)) {
    // Prefer vision when combined explicitly with screen or git branch check
    if (/(ekran|screen|window|oyna)/i.test(lower) && /(ro'yxat|list|ko'rsat|show)/i.test(lower)) return 'vision'
    if (/(antigravity|cursor|loyiha|project)/i.test(lower) && /(och|open|top|find)/i.test(lower)) return 'file_lookup'
    if (/(git|branch|api|proxy|cache)/i.test(lower) && !/\b(xotira|cpu|ram|tizim|memory)\b/i.test(lower)) return 'conversation'
    return 'system_inspect'
  }
  if (/\b(pdf|docx?|xlsx?|fayl|fayllar|fayllarni|faylni|papka|papkani|papkasidan|papkasidagi|hisobot|hisobotini|ish\s*stoli|ish\s*stolimdagi|desktop|loyiha|loyihamni|loyihasini|top|qidir|o'qi|o'qib|config|workspace|folder|file|files|read|search|find|файл|файлы|fayli|fayly|папка|найди|naydi)\b/i.test(lower)) {
    return 'file_lookup'
  }
  if (/(rang|rangi|rangini|rangga|qizil|ko'k|yashil|reaktor|mavzu|mavzuni|tozala|theme|color|colour|red|blue|green|reactor|reset|clear)/i.test(lower)) {
    return 'ui_control'
  }
  if (/(ko'rsat|show|watch|look|qara)/i.test(lower)) {
    return 'vision'
  }
  if (/(?:\b(och|ochib|ochgin|oching|yarat|yaratib|boshla|ishga\s*tushir|open|launch|start|create|run|открой|otkroy|запусти|zapusti|создай|sozday)\b|ishga\s*tushir)/i.test(lower)) {
    return 'open_resource'
  }
  return 'conversation'
}

/**
 * Assess confidence & ambiguity without ever executing an unsafe guess.
 */
function assessAmbiguity({ rawTranscript, intent, extractedParameters, resolvedEntities }) {
  const words = String(rawTranscript ?? '').trim().split(/\s+/).filter(Boolean)
  const appEntities = resolvedEntities.filter((e) => e.kind === 'app' || e.kind === 'web_app')
  const hasPronounOnly = /\b(shuni|buni|uni|haligi|u\s+narsa|that|this|it)\b/i.test(rawTranscript)

  // Telegram messaging ambiguity checks — NEVER invent recipient or message!
  if (intent === 'telegram_send') {
    if (extractedParameters.isGroupOrBulk) {
      return {
        confidence: 0.9,
        ambiguityStatus: 'bulk_blocked',
        clarificationQuestion: "Xavfsizlik siyosati bo‘yicha guruh yoki ommaviy xabar yuborish avtomatik bajarilmaydi. Aniq bitta kontakt nomini ayting.",
      }
    }
    if (!extractedParameters.contact && !extractedParameters.isSelfChat) {
      return {
        confidence: 0.45,
        ambiguityStatus: 'missing_recipient',
        clarificationQuestion: "Telegram xabarini kimga yuboray? Aniq kontakt nomini ayting.",
      }
    }
    if (!extractedParameters.message) {
      const target = extractedParameters.isSelfChat ? 'Saqlangan xabarlarga' : `${extractedParameters.contact}ga`
      return {
        confidence: 0.48,
        ambiguityStatus: 'missing_message',
        clarificationQuestion: `${target} nima deb yozay?`,
      }
    }
    return {
      confidence: 0.95,
      ambiguityStatus: 'clear',
      clarificationQuestion: null,
    }
  }
  // Ambiguous open/file request with pronoun and no concrete target
  if ((intent === 'open_resource' || intent === 'file_lookup') && hasPronounOnly && !extractedParameters.app && !extractedParameters.fileName && !extractedParameters.project && !extractedParameters.fileType) {
    return {
      confidence: 0.42,
      ambiguityStatus: 'ambiguous_target',
      clarificationQuestion: "Qaysi dastur yoki faylni nazarda tutyapsiz? Aniq nomini ayting.",
    }
  }
  // Multiple competing apps in a single open command
  if (intent === 'open_resource' && appEntities.length > 2) {
    return {
      confidence: 0.55,
      ambiguityStatus: 'multiple_targets',
      clarificationQuestion: `Bir nechta dastur aytildi (${appEntities.map((a) => a.canonical).join(', ')}). Qaysi birini ochay?`,
    }
  }
  // Ultra-short utterance without command entity
  if (words.length <= 2 && intent === 'open_resource' && !extractedParameters.app && !extractedParameters.url) {
    return {
      confidence: 0.48,
      ambiguityStatus: 'missing_parameter',
      clarificationQuestion: "Nimani ochishimni xohlaysiz?",
    }
  }
  const hasContextualRepair = resolvedEntities.some((e) => e.contextualRepair)
  return {
    confidence: hasContextualRepair ? 0.84 : 0.92,
    ambiguityStatus: 'clear',
    clarificationQuestion: null,
  }
}

/**
 * Full layered Uzbek turn resolution preserving `rawTranscript` immutably.
 */
export function resolveLanguageTurn({
  userText,
  preferredLanguage = 'uz-Latn',
  defaultLanguage = 'uz-Latn',
  allowLanguageSwitch = true,
  detectedSpeechLanguage = null,
}) {
  const rawTranscript = String(userText ?? '')
  const normalized = normalizeUzbekText(rawTranscript, { transliterateCyrillic: true })
  const detection = detectLanguage(normalized.normalized)
  const { resolvedEntities, repairedTranscript } = resolveEntities(
    normalized.normalized,
    normalized.searchText,
  )
  const explicitSwitch = allowLanguageSwitch ? detectLanguageSwitchRequest(repairedTranscript) : null
  const pref = normalizeLanguageCode(preferredLanguage, defaultLanguage)

  const effectiveDetected =
    detectedSpeechLanguage && ['uz', 'ru', 'en'].includes(String(detectedSpeechLanguage).toLowerCase())
      ? String(detectedSpeechLanguage).toLowerCase()
      : detection.language

  let outputLanguage = pref
  if (explicitSwitch) {
    outputLanguage = explicitSwitch
  } else if (pref === 'auto') {
    if (effectiveDetected === 'en') outputLanguage = 'en'
    else if (effectiveDetected === 'ru') outputLanguage = 'ru'
    else if (detection.language === 'uz-Cyrl') outputLanguage = 'uz-Cyrl'
    else outputLanguage = defaultLanguage === 'auto' ? 'uz-Latn' : defaultLanguage
  }

  const intent = detectMultilingualIntent(repairedTranscript)
  // Pass rawTranscript into slot extraction so exact user-supplied message text
  // (after a colon or quotes) is NEVER altered by orthographic normalization!
  const extractedParameters = extractParameters(rawTranscript, resolvedEntities)
  const ambiguity = assessAmbiguity({
    rawTranscript,
    intent,
    extractedParameters,
    resolvedEntities,
  })

  return {
    rawTranscript,
    normalizedTranscript: repairedTranscript,
    normalizedText: repairedTranscript, // backward compatibility alias
    searchText: normalized.searchText,
    variantsApplied: normalized.variantsApplied,
    preservedEntities: normalized.preservedEntities,
    resolvedEntities,
    extractedParameters,
    confidence: ambiguity.confidence,
    ambiguityStatus: ambiguity.ambiguityStatus,
    clarificationQuestion: ambiguity.clarificationQuestion,
    detection: {
      ...detection,
      detectedSpeechLanguage: detectedSpeechLanguage ?? null,
    },
    outputLanguage,
    explicitSwitch,
    intent,
  }
}
