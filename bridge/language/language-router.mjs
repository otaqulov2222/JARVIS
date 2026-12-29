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

  // Browser/YouTube close & combined stop+close (BEFORE media_play, open_resource & stop_speaking!)
  const hasYtOrBrowser = /(youtube|ютуб|brauzer\w*|browser\w*|браузер\w*)/i.test(both)
  const hasMediaNoun = /(musiqa\w*|qo'shiq\w*|qo'shig'\w*|ashula\w*|klip\w*|video\w*|youtube|ютуб|трек|песн\w*|музык\w*|music|song|track)/i.test(both)
  const hasCloseVerb = /(yop\w*|ёп\w*|close|закр\w*)/i.test(both)
  const hasWindowWord = /(oyna\w*|tab\w*|вкладк\w*|окн\w*)/i.test(both)
  const hasMutePhrase = /ovozini\s+(?:o'chir|yoq)/i.test(both)

  // Browser preference commands ("Brauzer sifatida Google Chrome'dan foydalan, Edge'dan emas")
  if (
    /(brauzer\w*|browser\w*|браузер\w*)/i.test(both) &&
    /(google\s+chrome|chrome|хром|microsoft\s+edge|\bedge\b|эдж)/i.test(both) &&
    /(foydalan|ishlat|tanla|asosiy|default|prefer|use|использ|выбер)/i.test(both)
  ) {
    return 'set_browser_preference'
  }
  // Telegram message edit ("salom xabarini salomlar deb o'zgartir", "uzgartir", "xabarni tahrirla")
  if (
    /(xabar\w*|сообщени\w*|message)/i.test(both) &&
    /(tahrir\w*|[ou]['ʼʻ’`]?zgartir\w*|ozgartir\w*|uzgartir\w*|измени\w*|отредактир\w*|edit)/i.test(both)
  ) {
    return 'telegram_edit'
  }
  // Telegram message deletion (separate from app close & plain send — covers "ikkala tomon uchun o'chir" AND "salom xabarini o'chir"!)
  if (
    (
      /(ikkala\s+tomon|ikki\s+tomon|for\s+everyone|у\s+всех|для\s+обоих|для\s+всех|faqat\s+o['ʼʻ’`]?zim\s+uchun|for\s+me)/i.test(both) ||
      /(xabar\w*|сообщени\w*|message|yurakcha|❤️)/i.test(both)
    ) &&
    /(o['ʼʻ’`]?chir\w*|ochir\w*|удалить|удали|delete)/i.test(both)
  ) {
    return 'telegram_delete'
  }
  // New-window follow-up ("men yangisini och dedim", "yangisini och", "yangi oyna och") — NEVER close_app!
  if (/(yangisini\s+och|yangi\s+(?:oyna|oynasi)\w*\s+och|boshqasini\s+och|open\s+a?\s*new\s+(?:one|window))/i.test(both)) {
    return 'open_resource'
  }
  // Close JARVIS-opened window or full-exit last active app ("men yangisini yop", "dasturni toliq yop", "butunlay yop")
  if (
    /(yangisini\s+yop|hozir\s+ochgan\s+(?:oyna|dastur)\w*\s+yop|close\s+the\s+new\s+one)/i.test(both) ||
    (!hasYtOrBrowser && /(?:dasturni|ilovani|traydan\s+ham)?\s*(?:to['ʼʻ’`]?liq|toliq|butunlay|to['ʼʻ’`]?ligicha)\s*(?:yop\w*|ёп\w*|chiq\w*)/i.test(both)) ||
    (!hasYtOrBrowser && /^\s*(?:dasturni|ilovani|uni|shuni)\s+(?:yop\w*|ёп\w*|close)\s*[.!?]*$/iu.test(rawLower))
  ) {
    return 'close_app'
  }
  // Graceful installed desktop app close ("telegramni yop", "cursorni yop", "телеграмни ёп")
  if (
    !hasYtOrBrowser &&
    !/(yangi|yangisini|och\b|открой|open)/i.test(both) &&
    /(telegram\w*|телеграм\w*|cursor\w*|курсор\w*|notepad\w*|calculator\w*|excel\w*|word\w*|antigravity\w*|powershell\w*)/i.test(both) &&
    /(?:^|[^\p{L}])(yop\w*|ёп\w*|close|закр\w*)(?=$|[^\p{L}])/iu.test(both)
  ) {
    return 'close_app'
  }

  if (
    (hasYtOrBrowser && hasCloseVerb) ||
    (hasMediaNoun && hasWindowWord && hasCloseVerb)
  ) {
    return 'close_browser'
  }
  // Explicit pause intent (separate from stop_media and close_browser; includes STT variants like "pauze", "bas qil", "to'xtatib tur")
  if (/(?:^|[^\p{L}])(pauz[ae]|pauzaga|pause|пауз[аеу]|to['ʼʻ’`]?xtatib\s+tur|тўхтатиб\s+тур|bas\s+qil|бас\s+қил)(?=$|[^\p{L}])/iu.test(both)) {
    return 'pause_media'
  }
  // Explicit stop-media intent ("musiqani to'xtat", "musiqani o'chir", "qo'shiqni to'xtat", "videoni to'xtat")
  if (
    !hasMutePhrase &&
    hasMediaNoun &&
    !/(ovozsiz|овозсиз|ovozli|овозли)/i.test(both) &&
    /(to'xtat\w*|to'xta\b|o'chir\w*|bas\b|stop\b|turn\s+off|выключ\w*|останов\w*|тўхтат\w*|ўчир\w*)/i.test(both)
  ) {
    return 'stop_media'
  }
  // Mute / Unmute commands (strictly separate from set_volume(0)!)
  if (
    /(ovozsiz\s+(?:holatdan\s+chiqar|qilma)|ovozini\s+(?:qaytar|yoq)|ovozni\s+(?:qaytar|yoq)|ovozli\s+qil|овозсиз\s+ҳолатдан\s+чиқар|овозини\s+(?:қайтар|ёқ)|овозни\s+(?:қайтар|ёқ)|овозли\s+қил|unmute)/i.test(both) ||
    /(ovozsiz(?:\s+qil)?|ovozi?ni\s+o'chir(?:\w*|\s+qo'y)?|овозсиз(?:\s+қил)?|овози?ни\s+ўчир\w*|без\s+звука|\bmute\b)/i.test(both)
  ) {
    return 'media_control'
  }
  // Short replay/resume commands ("davom ettir", "yana qo'y", "qayta qo'y", "yana boshla", "qo'yib yubor")
  if (/(?:^|[^\p{L}])((?:yana|qayta)\s+(?:qo['ʼʻ’`]?y|qoy|boshla)|qo['ʼʻ’`]?yib\s+yubor|davom\s+ettir|resume|(?:қайта|яна)\s+(?:қўй|бошла)|қўйиб\s+юбор|давом\s+эттир)(?=$|[^\p{L}])/iu.test(both)) {
    return 'media_control'
  }
  // Bare / explicit absolute percentage & max/min volume commands ("100% qil", "80 foiz qil", "80 ga qo'y", "maksimum", "minimal qil")
  if (
    /(?:^|[^\p{L}\d])(\d{1,3})\s*(?:%|foiz\w*|фоиз\w*)?\s*(?:ga)?\s*(?:qil\w*|qo['ʼʻ’`]?y\w*|qoy\w*|ko['ʼʻ’`]?tar\w*|kotar\w*|oshir\w*|pasay\w*|tushir\w*|қил\w*|қўй\w*|кўтар\w*|ошир\w*|пасай\w*|тушир\w*)(?=$|[^\p{L}])/iu.test(both) ||
    /(?:^|[^\p{L}])(maksimum\w*|minimum\w*|minimal\w*|максимум\w*|минимум\w*|минимал\w*)(?=$|[^\p{L}])/iu.test(both)
  ) {
    return 'media_control'
  }

  // YouTube / media search, playback & follow-up control (BEFORE open_resource & generic stop!)
  if (
    /(youtube|ютуб|musiqa\w*|qo'shiq\w*|qo'shig'\w*|ashula\w*|klip\w*|трек|песн\w*|музык\w*)/i.test(both) &&
    /(?:^|[^\p{L}])(qo'y\w*|qoy\w*|qo|yoq\w*|ijro\w*|tingla\w*|qidir\w*|och\w*|top\w*|play|search|включи\w*|поставь|найди|қўй\w*|ёқ\w*|ижро|қидир\w*|оч\w*)(?=$|[^\p{L}])/iu.test(both)
  ) {
    if (/(keyingi|next|следующ|кейинги)/i.test(both)) return 'media_control'
    if (/(endi\s+shu|shu\s+musiqa|birinchi\s+video|play\s+tugma|ovozini|ovozni|pauz[ae]|davom\s+ettir|шу\s+мусиқа|биринчи\s+видео)/i.test(both)) {
      return 'media_control'
    }
    return 'media_play'
  }
  if (
    /(play\s+tugma\w*|ovozi?ni\s+(?:\d{1,3}\s*(?:%|foiz\w*|фоиз\w*)|baland\w*|ko'tar\w*|kotar\w*|oshir\w*|pasay\w*|kamay\w*|maksimum\w*|minimum\w*|o'chir\w*|yoq\w*|qaytar\w*)|\b(?:balandroq|pasaytir|kamaytir|баландроқ|пасайтир)\b|\d{1,3}\s*(?:%|foiz\w*|фоиз\w*)\s*(?:ga)?\s*(?:ko'tar\w*|kotar\w*|oshir\w*|pasay\w*|tushir\w*|qil\w*|qo'y\w*|qoy\w*)\s*(?:ovozi?ni)?|birinchi\s+video\w*\s+(?:qo'y|och|play)|keyingi\s+(?:qo'shiq\w*|video\w*|musiqa\w*)|davom\s+ettir|pauz[ae]|pause|resume|volume\s+(?:up|down|\d{1,3})|mute|unmute|следующ\w*\s+песн)/i.test(both)
  ) {
    return 'media_control'
  }
  // Historical "On This Day" query ("bugun qanday kun sifatida tarixga kirgan", "tarixda qanday kun sifatida qolgan?", "tarixda bugun", "on this day")
  if (/(?:tarixga\s+kir\w*|tarixga\s+kr\w*|tarixda\s+(?:bugun|qol\w*|qanday\s+kun\w*|nima\w*\s+(?:bo['ʼʻ’`]?lgan|yuz\s+bergan|sodir)|yuz\s+bergan)|kun\s+sifatida\s+(?:qol\w*|kir\w*|muhrlan\w*)|bugun\s+tarixda|on\s+this\s+day|today\s+in\s+history|в\s+этот\s+день\s+в\s+истории|история\s+сегодняшнего\s+дня|тарихда\s+(?:бугун|қол\w*|қандай\s+кун\w*|нима\w*))/i.test(both)) {
    return 'on_this_day_query'
  }
  // Real-time local clock / date query (BEFORE stop_speaking so "soat nechi boldi" NEVER triggers "To'xtatdim."!)
  // Exclude general advice questions like "soat nechida uxlash kerak?"!
  const isAdviceAboutTime = /(?:soat\s+nech(?:i|chi|a)da\s+\p{L}+.*(?:kerak|yaxshi|mumkin|bo['ʼʻ’`]?ladi)|qachon\s+uxlash)/iu.test(both)
  if (
    !isAdviceAboutTime &&
    /(?:soat\s+nech(?:i|chi|a|chiga)|vaqt\s+nech\w*|hozir\s+(?:soat\s+(?:nech|qancha)|qaysi\s+(?:oy|yil|kun))|vaqtni\s+(?:ayt|et)|(?:bugun|ertaga|kecha)\s+(?:qaysi\s+(?:sana|kun|oy)|nechanchi|haftaning\s+qaysi)|qaysi\s+(?:oy|kun|yil|sana)\s+(?:hozir|bugun|ertaga)|bugungi\s+sana\s+(?:n[i]?ma|qaysi)|what\s+time\s+is\s+it|what(?:'s|\s+is)\s+today(?:'s)?\s+date|current\s+time|который\s+час|сколько\s+времени|какое\s+сегодня\s+число|какой\s+сегодня\s+день|ҳозир\s+соат\s+неч|соат\s+неч)/i.test(both) &&
    !/(yangi\s+(?:word|file|fayl)|bugungi\s+sana\s+nomi\s+bilan|xabar\w*|kontakt\w*)/i.test(both)
  ) {
    return 'time_date_query'
  }
  // Stop speaking: NEVER hijack natural Uzbek questions/sentences containing "bo'ldi" ("soat nechi boldi", "nima boldi", "tayyor boldimi")!
  const stopWord = "(?:bo['ʼʻ’`]?ldi|boldi|bas|jim(?:\\s+bo['ʼʻ’`]?l)?|uxla|to['ʼʻ’`]?xta|toxta|tuxta|tuhta|gapirma|ovoz|stop|cancel|quiet|hold\\s+on|стоп|тихо|бўлди|булди)"
  const isBareStopPhrase = new RegExp(
    `^\\s*(?:(?:hey|ok|xo['ʼʻ’\`]?p|mayli|jarvis|jarviz|жарвис)[,:\\s]+)*${stopWord}(?:[,\\s]+(?:${stopWord}|jarvis|jarviz|жарвис)){0,2}[\\s!.,]*$`,
    'iu',
  ).test(rawLower)
  const hasExplicitStopCmd = /(?:^|[^\p{L}])(to['ʼʻ’`]?xtat\w*|toxtat\w*|tuxtat\w*|tuhtat\w*|jim\s+bo['ʼʻ’`]?l|gapirma|stop\s+(?:speaking|talking)|cancel\s+task|тўхтат\w*|тухтат\w*)(?=$|[^\p{L}])/iu.test(both)
  if (isBareStopPhrase || hasExplicitStopCmd) {
    return 'stop_speaking'
  }
  // Separate bare wake-word ("Jarvis", "Hey Jarvis", "Жарвис") from real greetings ("Salom", "Assalomu alaykum")
  // so repeated wake calls do NOT reply with a full greeting every time.
  const strippedWake = lower
    .replace(/\b(hey|ok|okay|yo|хей|эй|jar\s+vis|jarvis|jarviz|jarvys|jervis|javis|djarvis|jarbis|charlis|жарвис|жарвиз|джарвис)\b/gi, '')
    .replace(/[\s,.!?'"`ʻʼ’\-]+/g, '')
  if (strippedWake.length === 0 && /(jar\s+vis|jarvis|jarviz|jarvys|jervis|javis|djarvis|jarbis|charlis|жарвис|жарвиз|джарвис)/i.test(both) && !/(salom|assalomu|hello|hi|привет|салом|ассалому)/i.test(both)) {
    return 'wake_word'
  }
  // Wellbeing / small-talk ("Qalaysan?", "Qandaysiz?", "Ishlar qalay?") — zero LLM typo risk ("Yaximan"!)
  if (/^\s*(?:jarvis[,\s]*)?(?:qalaysan|qandaysan|qandaysiz|ishlar\s+qalay|ahvoling\s+qanday|tinchmisan|қалайсан|қандайсан|қандайсиз)[\s!?.]*$/iu.test(rawLower)) {
    return 'wellbeing'
  }
  // Recognize pure greetings as 'greeting' rather than arbitrary tasks.
  // Include common Whisper-Uzbek acoustic variants of "Jarvis" ONLY inside a pure greeting
  // (so football phrases like "Milan derbisi" are NEVER hijacked!).
  const strippedGreeting = lower
    .replace(/\b(assalomu\s+alaykum|assalomu\s+aleykum|salom|hey|hi|hello|jar\s+vis|jarvis|jarviz|javis|djarvis|jarbis|charlis|derbisi|жарвис|джарвис|салом|ассалому\s+алайкум)\b/gi, '')
    .replace(/[\s,.!?'"`ʻ’\-]+/g, '')
  if (strippedGreeting.length === 0 && /(assalomu|salom|hey|hi|hello|jarvis|жарвис|джарвис|салом)/i.test(both)) {
    return 'greeting'
  }
  // Capability / self-description / owner questions (spelling-tolerant & colloquial Uzbek + RU + EN) — NEVER trigger computer tools or web search!
  if (/(n[i]?m[ae]?l[ae]r?\s+qil[ae]?\s*ol[ae]s[ae]n|n[i]?m[ae]?l[ae]r?\s+qila\s*olish\w*|nima\s+qil[ae]?\s*ol[ae]s[ae]n|qanday\s+imkoniyat|imkoniyatlaring|nimalarni\s+bilasan|s[ae]n\s+kimsan|o'zing\s+haqingda|egang\s+kim|egasi\s+kim|s[ae]n(?:i|ing)?\s+eg(?:a|ang|asi)\s+kim|dasturching\s+kim|yaratuvching\s+kim|s[ae]n(?:i|ing)?\s+(?:dasturchi|yaratuvchi)\w*\s+kim|s[ae]n(?:i|ga|dan)?\s+kim\s+(?:yarat|yasad|tuzd|qurd)|kim\s+s[ae]n(?:i)?\s+(?:yarat|yasad|tuzd|qurd)|m[ae]n\s+kimman|m[ae]n(?:i|ing)?\s+ismim\s+kim|what\s+can\s+you\s+do|your\s+capabilities|who\s+are\s+you|who\s+(?:is\s+your\s+)?owner|who\s+owns\s+you|who\s+created\s+you|who\s+made\s+you|кто\s+ты|кто\s+твой\s+владелец|кто\s+тебя\s+создал|что\s+ты\s+умеешь|какие\s+возможности)/i.test(both)) {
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
  // Explicit follow-up / continuation / depth / style cues
  if (/(?:(?:^|[^\p{L}])(?:davom\s+et(?=$|[^\p{L}])|batafsilroq|to['ʼʻ’`]?liqroq|toliqroq|kengroq|chuqurroq|shuni\s+tushuntir|buni\s+tushuntir|oddiy\s+tilda|sodda\s+tilda|tushunarli\s+qilib|ro['ʼʻ’`]?yxat\s+qilib|asosiy\s+nuqta\w*|continue(?=$|[^\p{L}])|go\s+on(?=$|[^\p{L}])|explain\s+that|more\s+detail|продолжи(?=$|[^\p{L}])|подробнее)|javobni\s+qisqaroq|qisqaroq\s+(?:ber|yoz|ayt|tushuntir)|qisqa\s+qilib\s+(?:ber|yoz|ayt)|nima\s+uchun\s+(?:bu|bunday|shunday)\s+javob|nega\s+(?:bunday|shunday)\s+(?:javob|deding)|shorter\s+answer|why\s+did\s+you\s+(?:say|choose))/iu.test(both)) {
    return 'followup'
  }
  if (/(bufer|clipboard|nusxa|copied|paste|копирован|буфер)/i.test(both)) {
    return 'clipboard'
  }
  // Explicit PowerShell diagnostic or custom command execution (leaves "yangi powershell och" untouched for open_resource!)
  const isPurePsWindow = /^\s*(?:yangi\s+)?powershell(?:ni)?\s+(?:och\w*|yop\w*|ishga\s+tushir\w*)[\s!.]*$/i.test(rawLower)
  const hasExplicitPsCmd =
    !isPurePsWindow &&
    (
      /^\s*(?:powershell|ps)\s*:\s*\S+/i.test(rawLower) ||
      /^\s*(?:yangi\s+)?powershell(?:da|dan)?\s+(?:test-netconnection|get-\w+|ipconfig|ping|nslookup|hostname|whoami|dir\b|ls\b|netstat|systeminfo|node\b|npm\b|git\b|python\b|echo\b|write-output|measure-object|resolve-dnsname|tracert|["'“”`])/i.test(rawLower) ||
      /^\s*(?:test-netconnection|get-netadapter|get-netipaddress|get-volume|ipconfig|nslookup)\b/i.test(rawLower)
    )
  if (hasExplicitPsCmd) {
    return 'powershell_exec_query'
  }
  // Live internet speed / connectivity check (ping, download, upload Mbps via Cloudflare) — BEFORE system_inspect / LLM!
  const hasSpeedtestCue = /(?:(?:internet|net|wi[- ]?fi|tarmoq|интернет|вай[- ]?фай|сеть)\w*\s+(?:tezlig\w*|tezlik\w*|скорост\w*|speed|api(?:ni|si)?|ip(?:ni|si)?|ulanish\w*|holat\w*|ishlay\w*|tekshir\w*)|(?:tezlig\w*|tezlik\w*|ulanish\w*)\s+(?:internet|wi[- ]?fi|tarmoq)\w*|internet(?:ni|ning)?\s+tekshir\w*|tarmoqni\s+tekshir\w*|\bspeed\s*test\b|\bспидтест\b|\bping\s+(?:qancha|necha|nechi|tekshir\w*|o['ʼʻ’`]?lcha\w*)|\bpingni\s+(?:o['ʼʻ’`]?lcha\w*|tekshir\w*|bilib\s+ber)|\b(?:internet|wi[- ]?fi)\s+necha\s+(?:megabit|mbps|mb))/i.test(both)
  if (hasSpeedtestCue) {
    return 'speedtest_query'
  }
  // Gmail read / report, mark-read & email send / reply intents (strictly requires Gmail/email/pochta/xat cue — NEVER hijacks Telegram!).
  const hasEmailCue = /(?:g-?mail\w*|e-?mail\w*|pochta\w*|почт\w*|гмейл|имейл|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i.test(both)
  const hasTelegramWord = /(?:telegram\w*|телеграм\w*)/i.test(both)
  if (!hasTelegramWord && /(?:o['ʼʻ’`]?qilgan|oqilgan|прочитан\w*|mark\s+(?:all\s+)?as\s+read)/i.test(both) && /(?:belgila\w*|qil\w*|помет\w*|отмет\w*|mark|hammasi|barcha|xat\w*|gmail|pochta|email)/i.test(both)) {
    return 'gmail_mark_read_query'
  }
  if (hasEmailCue && !hasTelegramWord) {
    const hasEmailSendVerb = /(?:yoz\w*|yubor\w*|jo['ʼʻ’`]?nat\w*|javob\s+(?:ber|yoz|qaytar)|напиши|отправь|ответь|\bsend\b|\breply\b|\bwrite\b)/i.test(both)
    const hasEmailReadVerb = /(?:tekshir\w*|o['ʼʻ’`]?qi\w*|ko['ʼʻ’`]?r\w*|hisobot\w*|nima(?:lar)?\s+(?:bor|kelgan|xabar|yangilik)|qanday\s+(?:xabar|xat|yangilik)|o['ʼʻ’`]?qilmagan|yangi\s+(?:xat|xabar)|kuzat\w*|проверь|почта|непрочитан|unread|check|inbox|report|summary)/i.test(both)
    if (hasEmailSendVerb && !hasEmailReadVerb) {
      return 'gmail_send_query'
    }
    if (hasEmailSendVerb && /@|deb\s+(?:yoz|yubor|jo['ʼʻ’`]?nat)|javob\s+(?:yoz|qaytar|ber)|:\s*\S/i.test(both)) {
      return 'gmail_send_query'
    }
    return 'gmail_read_query'
  }
  // Live reply to last read Gmail email ("oxirgi xatga javob yoz: ...")
  if (!hasTelegramWord && /(?:oxirgi|bu|shu|o['ʼʻ’`]?sha)\s+(?:xat|email|pochta)\w*ga\s+javob\s+(?:yoz|ber|qaytar)/i.test(both)) {
    return 'gmail_send_query'
  }
  // Live currency exchange rates & conversion via official Central Bank of Uzbekistan (CBU.uz) — BEFORE news_search!
  const hasCurrencyCue = /(?:(?:dollar|usd|yevro|eur|rubl|rub|funt|gbp|yuan|tenge|lira|valyuta)\w*\s+kurs\w*|kurs\s+valyut\w*|kursi\s+(?:qancha|necha|nechi)|\bvalyuta\s+kurs\w*|\b\d+(?:[.,]\d+)?\s*(?:dollar|usd|yevro|eur|rubl|rub|funt|gbp)\w*\s+(?:necha|nechi|qancha)\s+so['ʼʻ’`]?m|курс\s+(?:доллар|евро|рубл|валют)|(?:usd|eur|rub)\s+(?:to\s+)?uzs|exchange\s+rate)/i.test(both)
  const isCurrencyNews = /(yangilik\w*|yengilik\w*|xabar\w*|новости)/i.test(both)
  if (hasCurrencyCue && !isCurrencyNews) {
    return 'currency_query'
  }
  // Live football scores, fixtures, club schedules & standings (APL/EPL, La Liga, Liverpool, Arsenal, Real Madrid, ...)
  const hasFootballLeague = /(?:\b(?:apl|epl)\b|angliya\s+prem[yi]?er|prem[yi]?er[\s-]*liga|premier\s+league|la\s*liga|bundesliga|seriya?\s*a|serie\s*a|liga\s*1|ligue\s*1|chempionlar\s+liga|\bechl\b|\bucl\b|yevropa\s+liga|апл|премьер[\s-]*лиг|ла\s*лиг|бундеслиг)/i.test(both)
  const hasFootballTeam = /(?:liverp[ou]{1,2}l|\barsenal|man(?:chester)?\s*(?:siti|city|yunayted|united|utd)|chels[ei]|totten[hx]em|tottenham|aston\s*villa|nyukasl|newcastle|brayton|brighton|everton|\blids\b|leeds|kristal\s*pelas|crystal\s*palace|brentford|real\s*madrid|barselona|barcelona|atletiko|atletico|bavariya|bayern|borussiya|dortmund|yuventus|juventus|\bmilan\b|\binter\b|napoli|\bpsj\b|\bpsg\b|ливерпул|арсенал|челси|тоттенхэм|барселон|реал\s*мадрид|бавари|ювентус)/i.test(both)
  const hasFootballMatchCue = /(o['ʼʻ’`]?yin\w*|oyin\w*|match\w*|uchrashuv\w*|jadval\w*|hisob\w*|natija\w*|tur\b|o['ʼʻ’`]?rin\w*|keyingi\s+o|qachon\s+o['ʼʻ’`]?yna|kim\s+o['ʼʻ’`]?yna|игра|матч|таблиц|счёт|счет|games?|matches?|fixtures?|scores?|standings?|next\s+match)/i.test(both)
  if ((hasFootballLeague || hasFootballTeam) && hasFootballMatchCue) {
    return 'football_query'
  }
  // Live weather intent (BEFORE telegram_send / file_lookup / LLM — covers typos like "ov havo", "obhavo", "havo qanday JArvis", "samarqandda issiqmi"!)
  const hasWeatherCue = /(?:ob\s*-?\s*havo\w*|ov\s*-?\s*havo\w*|obhavo\w*|havo\s+(?:qanday|qanaqa|harorat\w*|holat\w*|ma['ʼʻ’`]?lumot\w*|iliq|sovuq|issiq)|harorat\w*|yomg['ʼʻ’`]?ir\s+yog['ʼʻ’`]?adimi|qor\s+yog['ʼʻ’`]?adimi|soyabon\w*|\b(?:issiqmi|sovuqmi|iliqmi|salqinmi|yomg['ʼʻ’`]?irmi|qormi|shamolmi)\b|об[- ]?ҳаво\w*|обҳаво\w*|ҳаво\s+қандай|ҳарорат\w*|погод\w*|pogod\w*|прогноз\s+погод|\bweather\b|\bforecast\b)/i.test(both)
  const hasWeatherNegation = /(kontakt\w*|deb\s+yoz|yubor\w*|telegram\w*)/i.test(both)
  if (hasWeatherCue && !hasWeatherNegation) {
    return 'weather_query'
  }
  // Live web news / RSS search (BEFORE telegram_send so "eng so'nggi xabarlar" / "google orqali" / "futbol buyicha yangiliklar" / "siyosat xabarlari" NEVER routes to Telegram!)
  const explicitlyNotTelegram = /(telegram\w*dan\s+emas|не\s+(?:из|с)\s+телеграм|not\s+(?:from\s+)?telegram)/i.test(both)
  const hasGoogleOrNewsSource = /(google\s+orqali|googledan|гугл|bbc\b|kun\.?uz|gazeta\.?uz|sports\.?uz|internetdan|веб|online|онлайн)/i.test(both)
  const hasNewsPhrase = /(eng\s+so['ʼʻ’`]?ng(?:gi|i)\s+(?:xabar\w*|yangilik\w*|yengilik\w*)|so['ʼʻ’`]?ng(?:gi|i)\s+(?:xabar\w*|yangilik\w*|yengilik\w*)|dolzarb\s+(?:xabar\w*|yangilik\w*)|(?:eng\s+)?muhim\s+(?:xabar\w*|yangilik\w*)|asosiy\s+(?:xabar\w*|yangilik\w*)|top\s*\d+\s*(?:ta)?\s*(?:xabar\w*|yangilik\w*)|bugungi\s+(?:yangilik\w*|yengilik\w*)|dunyo(?:da)?\s+(?:yangilik\w*|nimalar\s+bo['ʼʻ’`]?lyapti|nima\s+gap)|(?:o['ʼʻ’`]?zbekiston|ozbekiston|uzbekiston)(?:da)?\s+nima\s+(?:gap|yangilik)|(?:yangilik\w*|yengilik\w*|yangilila\w*)|(?:siyosat|iqtisod\w*|sport|futbol|fudbol|avto|jahon|dunyo|tibbiyot|ta['ʼʻ’`]?lim|texnolog\w*|moliya|biznes|dollar|turkiya|amerika|rossiya|xitoy|it|ai)\s+xabarlar\w*|latest\s+news|top\s+\d*\s*news|breaking\s+news|свежие\s+новости|последние\s+новости|топ\s*\d*\s*новост|\bновости\b)/i.test(both)
  const hasTelegramSendVerb = /(kontakt\w*|deb\s+yoz|yubor\w*|jo['ʼʻ’`]?nat\w*|saved\s+messages|saqlangan\s+xabar|избранное)/i.test(both)
  const isOrdinalNewsFollowup = /(?:(?:^|[^\d])[1-6]\s*[-–]?\s*(?:chi|inchi)\s+(?:yangilik|xabar|maqola)|(?:birinchi|ikkinchi|uchinchi|to['ʼʻ’`]?rtinchi|beshinchi|oxirgi)\s+(?:yangilik|xabar|maqola))/iu.test(both)
  if (isOrdinalNewsFollowup && !hasTelegramSendVerb) {
    return 'followup'
  }
  if ((explicitlyNotTelegram && (hasGoogleOrNewsSource || /xabar|yangilik|news|новост/i.test(both))) || (hasNewsPhrase && !hasTelegramSendVerb)) {
    return 'news_search'
  }
  // New document creation & opening ("yangi word file och", "ishchi stolda bugungi sana nomi bilan yangi file och", "desktopga saqla")
  const hasDocNoun = /\b(word|docx?|txt|markdown|md|csv|hujjat\w*|document\w*|file|fayl\w*|файлы?|документ\w*)\b/i.test(both)
  const hasCreateOrNewOpenVerb = /(?:yangi\s+(?:word|docx?|txt|md|csv|hujjat\w*|file|fayl\w*)|bugungi\s+sana\s+nomi\s+bilan|desktopga\s+saqla|ishchi\s+stolga\s+saqla|create\s+(?:a\s+)?new\s+(?:word|doc|file|document)|new\s+word\s+(?:file|doc|document)|новый\s+(?:word|файл|документ))/i.test(both)
  const hasDocPlaceOrAction = /(yarat\w*|och\w*|saqla\w*|create|open|save|создай|открой|сохрани)/i.test(both)
  if (
    hasCreateOrNewOpenVerb ||
    (hasDocNoun && /\byangi\b|\bnew\b|новый/i.test(both) && hasDocPlaceOrAction)
  ) {
    return 'create_document'
  }
  // Telegram incoming/unread message questions — NEVER misroute questions ("hech kim yozmadimi??", "xabar yozganlar borimi") as telegram_send!
  const hasExplicitSendVerb = /(?:deb\s+(?:yoz|yubor|jo['ʼʻ’`]?nat)|(?:yubor|jo['ʼʻ’`]?nat)(?:ing|gin)?\b|yozib\s+yubor)/i.test(both)
  const isIncomingTelegramQuestion =
    /(?:yozmadimi|yozdimi|yozibdimi|yozganmi|yozganlar\s+bor\w*|yozishgan\w*|keldimi|kelmadimi|kelganmi|kelganlar\s+bor\w*|o['ʼʻ’`]?qilmagan|kiruvchi|kim\s+yoz\w*|kimdan\s+xabar|xabar(?:lar)?\s+(?:bormi|borimi|kel\w*)|hech\s+kim.{0,24}yoz|birorta.{0,24}yoz|biron\s+odam.{0,24}yoz|не\s+писал|кто\s+писал|непрочитан|did\s+anyone\s+(?:message|write|text)|any\s+unread|any\s+new\s+messages)/i.test(both)
  if (
    !hasExplicitSendVerb &&
    isIncomingTelegramQuestion &&
    /(?:telegram\w*|телеграм\w*|odam|kishi|kim|xabar|message|yozmadimi|yozdimi|yozibdimi|yozganlar|o['ʼʻ’`]?qilmagan)/i.test(both)
  ) {
    return 'telegram_inbox_check'
  }
  // Telegram voice / video call intent ("saydirasulov kontaktiga video qongiroq qil", "Kozim aka sherikga qo'ng'iroq qil", "позвони по видео ...")
  const hasCallNounOrVerb = /(?:video\s*(?:qo['ʼʻ’`]?ng['ʼʻ’`]?iroq|qong['ʼʻ’`]?iroq|call|aloqa)|ovozli\s*(?:qo['ʼʻ’`]?ng['ʼʻ’`]?iroq|qong['ʼʻ’`]?iroq|call)|audio\s*(?:qo['ʼʻ’`]?ng['ʼʻ’`]?iroq|qong['ʼʻ’`]?iroq|call)|(?:qo['ʼʻ’`]?ng['ʼʻ’`]?iroq|qong['ʼʻ’`]?iroq)\s+(?:qil\w*|boshla\w*|yubor\w*|och\w*|ber\w*)|видео\s*(?:звон\w*|қўнғироқ\w*)|(?:^|[^\p{L}])позвони(?:ть)?(?=$|[^\p{L}])|video\s*call)/iu.test(both)
  const isIncomingCallQuestion = /(?:qo['ʼʻ’`]?ng['ʼʻ’`]?iroq\s+(?:keldimi|kelmadimi|bo['ʼʻ’`]?ldimi)|kim\s+qo['ʼʻ’`]?ng['ʼʻ’`]?iroq|кто\s+звонил)/i.test(both)
  if (hasCallNounOrVerb && !isIncomingCallQuestion && !/(deb\s+yoz|deb\s+yubor|tahrir\w*|o['ʼʻ’`]?chir\w*)/i.test(both)) {
    return 'telegram_call_query'
  }
  // Open a Telegram chat / channel / Saved Messages ("saralangan xabarlar kanali och", "saqlangan xabarlarni och", "qolda qidirib tanla")
  const hasOpenChatVerb = /(?:^|[^\p{L}])(och\w*|qidirib\s+(?:tanla|och)|o['ʼʻ’`]?zing\s+(?:qidir|och|top)|tanla\w*|открой|open)(?=$|[^\p{L}])/iu.test(both)
  const hasChatOrSavedNoun = /(?:saralangan\s+xabar\w*|saqlangan\s+xabar\w*|saved\s+messages|избранное|kanal\w*|chat\w*|guruh\w*|qolda\s+qidirib\s+tanla|qo['ʼʻ’`]?lda\s+qidirib\s+tanla)/i.test(both)
  if (
    hasOpenChatVerb &&
    hasChatOrSavedNoun &&
    !/(yubor\w*|deb\s+yoz|o['ʼʻ’`]?chir\w*|tahrir\w*|send|delete|edit|yop\w*)/i.test(both)
  ) {
    return 'telegram_open_chat_query'
  }
  // Telegram direct messaging & Saved Messages intent (BEFORE open_resource!)
  // Also recognize natural "<contact>ga <message> deb yoz/yubor" (excluding non-person nouns like "daftarga"/"faylga").
  const hasBareDebYoz = /^\s*(?!(?:daftar|qog['ʼʻ’`]?oz|doska|fayl|file|hujjat|ishchi|papka|sayt|kod|xotira|dastur|brauzer)\w*ga\b)[A-Za-zА-Яа-яЎўҚқҒғҲҳ0-9_.-]+ga\s+.+\s+deb\s+(?:yoz|yubor|jo['ʼʻ’`]?nat|ayt)/iu.test(rawLower)
  if (
    hasBareDebYoz ||
    (
      /(telegram|телеграм|saved\s+messages|saqlangan\s+xabar|o'zimga|o'zimning\s+xabar|избранное|сақланган\s+хабар|ўзимга|ўзимнинг\s+хабар|kontakt\w*|контакт\w*|unga\b|унга\b|(?:shu|o'sha|avvalgi|oldingi|oxirgi)\s+odam\w*|(?:шу|ўша|аввалги|олдинги|охирги)\s+одам\w*)/i.test(both) &&
      /(yoz|yubor|jo'nat|jonat|xabar|ayt|deb\s+yoz|deb\s+yubor|напиши|отправь|сообщение|ёз|юбор|хабар|saved\s+messages|saqlangan|deb\b|деб\b)/i.test(both)
    )
  ) {
    return 'telegram_send'
  }
  // Check explicit screenshot/vision actions before generic "holat"
  if (/(skrinshot|screenshot|skrin\s*ol|kamera|kamerani|camera|ekranni\s*ko'r|ekranning|экрандаги|ekran\s+holati|ekranda\s+nima|покажи|pokaji|камера|ekran.*ko'rsat)/i.test(both)) {
    return 'vision'
  }
  const isGeneralHardwareQuestion = /(eng\s+(?:kuchli|yaxshi|zo['ʼʻ’`]?r|tez)|qaysi\s+(?:yaxshi|kuchli|zo['ʼʻ’`]?r|ram|cpu|gpu|biri)|tavsiya|farqi\s+nima|solishtir|\bvs\b|best\s+(?:ram|cpu|gpu)|which\s+(?:ram|cpu|gpu)|какая\s+лучш|самая\s+мощн)/i.test(both)
  const isNonPcSystem = /(?:crm|erp|biznes|ta['ʼʻ’`]?lim|moliya|iqtisod|soliq|sog['ʼʻ’`]?liq|tibbiyot|boshqaruv|bank|transport|dastur|ichki\s+ishlar|ekolog|elektr|suv)\s+tizim\w*/i.test(both)
  if (
    !isGeneralHardwareQuestion &&
    !isNonPcSystem &&
    /(?:\b(xotira|xotirasini|xotirasi|cpu|ram|memory|system|tizim|tizimi|os|windows|uptime|battery|batareya|spec|specs|pamyat|sistema|protsessor|prover)\b|\b(?:kompyut(?:er|yer)|kampyut(?:er|yer)|komp|noutbuk|nootbuk|pc|tizim|windows|xotira|batareya)\w*\s+(?:holat|xolat)\w*|(?:^|[^\p{L}])(память|памяти|оперативной|оперативная|система|процессор|проверь)(?=$|[^\p{L}])|(?:xotira|cpu|ram|memory|tizim|batareya|powershell|povershel|windows|kompyut(?:er|yer)|kampyut(?:er|yer)).*tekshir|operativ\s+xotira)/iu.test(both)
  ) {
    // Prefer vision when combined explicitly with screen or git branch check
    if (/(ekran|screen|window|oyna)/i.test(lower) && /(ro'yxat|list|ko'rsat|show)/i.test(lower)) return 'vision'
    if (/(antigravity|cursor|loyiha|project)/i.test(lower) && /(och|open|top|find)/i.test(lower)) return 'file_lookup'
    if (/(git|branch|api|proxy|cache)/i.test(lower) && !/\b(xotira|cpu|ram|tizim|memory)\b/i.test(lower)) return 'conversation'
    return 'system_inspect'
  }
  if (/\b(pdf|docx?|xlsx?|fayl|fayllar|fayllarni|faylni|papka|papkani|papkasidan|papkasidagi|hisobot|hisobotini|ish\s*stoli|ish\s*stolimdagi|desktop|loyiha|loyihamni|loyihasini|top|qidir|o'qi|o'qib|config|workspace|folder|file|files|read|search|find|файл|файлы|fayli|fayly|папка|найди|naydi)\b/i.test(lower)) {
    return 'file_lookup'
  }
  // UI theme / reactor color / HUD clear commands — NEVER hijack everyday prose like "qizil olma", "ko'k choy", "yashil chiroq"!
  const hasUiContext = /(reaktor|reactor|orb|mavzu|theme|fon|hud|interfeys|rang\w*|color|colour|сброс|очист)/i.test(both)
  const hasBareColorCmd = /^\s*(?:jarvis[,\s]*)?(?:qizil|ko['ʼʻ’`]?k|yashil|red|blue|green)(?:ga|roq)?\s*(?:qil\w*|o['ʼʻ’`]?tkaz\w*|almashtir\w*)?[\s!.]*$/iu.test(rawLower)
  if (
    hasBareColorCmd ||
    (hasUiContext && /(qizil|ko['ʼʻ’`]?k|yashil|rang\w*|theme|color|colour|red|blue|green|reaktor|reactor|tozala|reset|clear)/i.test(both)) ||
    /^\s*(?:jarvis[,\s]*)?(?:suhbatni\s+|ekranni\s+)?(?:tozala|reset|clear)[\s!.]*$/iu.test(rawLower)
  ) {
    return 'ui_control'
  }
  if (/(ekranni\s*ko['ʼʻ’`]?rsat|skrin\w*\s*ko['ʼʻ’`]?rsat|\b(?:show\s+screen|watch\s+screen|look\s+at\s+(?:the\s+)?screen)\b)/i.test(both)) {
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
  } else if (
    allowLanguageSwitch &&
    !detection.mixed &&
    detection.uzbekScore === 0 &&
    (detection.language === 'en' || detection.language === 'ru') &&
    detection.confidence >= 0.72
  ) {
    // Automatically respond in English or Russian when the user clearly writes/speaks pure EN/RU.
    // Uzbek and Uzbek-mixed turns (uz-en, uz-ru) ALWAYS remain Uzbek-primary.
    outputLanguage = detection.language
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
