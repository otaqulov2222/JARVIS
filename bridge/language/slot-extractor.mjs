/**
 * Structured Uzbek parameter / slot extractor (Phase 2.2.3).
 *
 * Extracts language-independent tool arguments from natural Uzbek (Latin &
 * Cyrillic), Russian-mixed, and English-mixed instructions.
 */

export const REFERENTIAL_RECIPIENT_RE = /(?:^|[\s,])((?:yana\s+)?(?:shu|o['’`ʻ]?sha)\s+(?:kontakt\w*|odam\w*)|(?:xuddi|aynan)\s+shu\s+(?:kontakt\w*|odam\w*)|(?:avvalgi|oldingi|oxirgi)\s+(?:kontakt\w*|odam\w*)|unga(?:\s+yana)?|(?:яна\s+)?(?:шу|ўша)\s+(?:контакт\w*|одам\w*)|(?:худди|айнан)\s+шу\s+(?:контакт\w*|одам\w*)|(?:аввалги|олдинги|охирги)\s+(?:контакт\w*|одам\w*)|унга(?:\s+яна)?)(?=$|[\s,.!?])/iu

const SELF_CHAT_CONTACT_RE = /(saved\s+messages|saqlangan\s+xabar(?:lar(?:im)?|larga|ga)?|o['’`ʻ]?zimga|o['’`ʻ]?zimning\s+xabar(?:larim)?|izbrannoe|избранное|сақланган\s+хабар(?:лар(?:им)?|ларга|га)?|ўзимга|ўзимнинг\s+хабар(?:ларим)?)/i

/**
 * Parse a short bare recipient reply when a Telegram pending clarification is active
 * (e.g. "Kozim aka SHERIK ga", "Kozim aka SHERIK", "o'zimga", "yana shu kontaktga", "bekor qil").
 */
export function extractBareRecipientReply(text) {
  const raw = String(text ?? '').trim()
  if (!raw || raw.length > 100) return null
  if (/[?؟]/.test(raw)) return null
  const lower = raw.toLowerCase()
  if (/^\s*(?:bekor\s+qil|bekor|yo['’`ʻ]?q|to['’`ʻ]?xtat|kerak\s+emas|cancel|stop|nevermind|отмена|нет)[\s.!]*$/iu.test(lower)) {
    return { cancelled: true }
  }
  if (/(hammaga|barchaga|guruhga|kanalga|barcha\s+kontakt|group|channel|broadcast|всем|групп|канал)/i.test(lower)) {
    return { isBulk: true }
  }
  if (SELF_CHAT_CONTACT_RE.test(raw)) {
    return { contact: 'Saved Messages', isSelfChat: true }
  }
  if (REFERENTIAL_RECIPIENT_RE.test(raw) && raw.split(/\s+/).length <= 4) {
    return { useLastRecipient: true }
  }
  // Reject obvious unrelated commands/questions OR full new send/edit/delete directives
  // so a fresh command like "saidrasulov kontaktiga alo deb yoz" is NEVER stuffed into `contact`!
  if (/\b(ram|cpu|xotira|memory|ob-havo|weather|nima|nimalar|qanday|qancha|necha|och\b|yarat|top\b|fayl|loyiha|salom\s+jarvis|kim\b|kimsan|rahmat|deb\s+yoz|deb\s+yubor|deb\s+jo['’`ʻ]?nat|yubor\b|yoz\b|jo['’`ʻ]?nat\b|tahrirla\b|o['’`ʻ]?chir\b)\b/i.test(lower)) {
    return null
  }
  let cleaned = raw
    .replace(/^(?:(?:endi|hozir|keyin|bo['’`ʻ]?ldi|boldi|xo['’`ʻ]?p|xop|yaxshi|ajoyib|iltimos|mayli|ana|mana|keling|qara|shundan\s+keyin)\s+)+/iu, '')
    .replace(/^(?:telegram(?:['’`ʻ]?(?:da|dan|ga|ni))?\s+(?:dasturi\w*\s+|ilovasi\w*\s+|orqali\s+)?|jarvis[,:\s]+)/i, '')
    .replace(/^(?:(?:yana\s+)?(?:shu|o['’`ʻ]?sha)|xuddi\s+shu|aynan\s+shu)\s+/i, '')
    .replace(/\s+(?:kontaktini\s+(?:nazarda\s+tutdim|aytdim|demoqchi\s+edim)|ni\s+(?:nazarda\s+tutdim|aytdim|demoqchi\s+edim)|(?:kontaktiga|kontaktinga|kontaktini|kontaktni|контактга|контактыга|контактни)\s*(?:nazarda\s+tutdim|aytdim|demoqchi\s+edim|yozmoqchi\s+edim|yubormoqchi\s+edim)?|ga\s+(?:yozmoqchi\s+edim|yubormoqchi\s+edim)|ga|га|uchun|учун)[\s.!]*$/iu, '')
    .replace(/(?:['’`ʻ]?(?:ga|ni)|га|ни)[\s.!]*$/iu, '')
    .replace(/[\s.!]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned || cleaned.length < 2) return null
  const words = cleaned.split(/\s+/)
  if (words.length > 5) return null
  return { contact: cleaned, isSelfChat: false }
}

export function extractParameters(text, resolvedEntities = []) {
  const s = String(text ?? '')
  const lower = s.toLowerCase()
  const params = {}

  const appEnt = resolvedEntities.find((e) => e.kind === 'app' || e.kind === 'web_app')
  if (appEnt) params.app = appEnt.canonical

  const projectEnt = resolvedEntities.find((e) => e.kind === 'project')
  if (projectEnt) params.project = projectEnt.canonical
  else {
    const projMatch = /(?:loyiha|project)\s+([A-Za-z0-9_-]{3,})/i.exec(s)
    if (projMatch) params.project = projMatch[1]
  }

  // Folder / root detection
  if (/(ish\s*stoli|ish\s*stolimdagi|desktop|рабочий\s*стол|иш\s*стол)/i.test(lower)) {
    params.folder = 'desktop'
  } else if (/(hujjatlar|documents|документ|ҳужжатлар)/i.test(lower)) {
    params.folder = 'documents'
  } else if (/(yuklamalar|downloads|загрузки)/i.test(lower)) {
    params.folder = 'downloads'
  } else if (/(workspace|ishchi\s*papka)/i.test(lower)) {
    params.folder = 'workspace'
  }

  // File extension / type
  const extMatch = /\b(pdf|docx?|xlsx?|pptx?|csv|json|jsonl|png|jpg|jpeg|txt|md|zip|mp3|wav)\b/i.exec(lower)
  if (extMatch) params.fileType = extMatch[1].toLowerCase()

  // Filename (e.g. package.json, report.pdf)
  const fileMatch = /\b([A-Za-z0-9_.-]+\.(?:json|js|mjs|ts|tsx|py|pdf|docx?|xlsx?|csv|txt|md|png|jpg|wav|env))\b/i.exec(s)
  if (fileMatch) params.fileName = fileMatch[1]

  // URL
  const urlMatch = /(https?:\/\/[^\s,;]+)/i.exec(s)
  if (urlMatch) params.url = urlMatch[1]

  // Year / date
  const yearMatch = /\b(20\d{2})\b/.exec(s)
  if (yearMatch) params.year = Number(yearMatch[1])
  const isoDate = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(s)
  if (isoDate) params.date = isoDate[1]

  // Time (e.g. 8:30, 14:15)
  const timeMatch = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(s)
  if (timeMatch) params.time = timeMatch[0]

  // Monetary amount (e.g. 1 500 000 so'm)
  const amtMatch = /(\d{1,3}(?:[ \u00A0]\d{3})+|\d+)\s*(so'm|som|usd|dollar|\$|evro|eur|rubl)/i.exec(s)
  if (amtMatch) {
    params.amount = Number(amtMatch[1].replace(/[ \u00A0]/g, ''))
    params.currency = amtMatch[2].toLowerCase().replace("'", '')
  }

  // Quoted search/query phrase
  const qMatch = /["“]([^"”]{2,80})["”]/.exec(s)
  if (qMatch) params.query = qMatch[1].trim()

  // Contact name hint & EXACT message extraction for Telegram/messaging commands
  const SELF_CHAT_RE = /(saved\s+messages|saqlangan\s+xabar(?:lar(?:im)?|larga|ga)?|o['’`ʻ]?zimga|o['’`ʻ]?zimning\s+xabar(?:larim)?|izbrannoe|избранное|сақланган\s+хабар(?:лар(?:им)?|ларга|га)?|ўзимга|ўзимнинг\s+хабар(?:ларим)?)/i
  const telegramContext = /(telegram|телеграм|saved\s+messages|saqlangan\s+xabar|o['’`ʻ]?zimga|o['’`ʻ]?zimning\s+xabar|избранное|сақланган|ўзимга|kontakt\w*|контакт\w*|xabar|хабар|yoz|ёз|yubor|юбор|jo['’`ʻ]?nat|жўнат|unga|унга|(?:shu|o['’`ʻ]?sha|avvalgi|oldingi|oxirgi)\s+odam\w*|(?:шу|ўша|аввалги|олдинги|охирги)\s+одам\w*)/i.test(s)

  if (telegramContext) {
    // 1. Split directive header vs exact colon-delimited message body FIRST so
    //    words inside the message (like "Telegram orqali") can NEVER pollute contact extraction!
    //    Normalize Turkish dotless `ı` / `ş` / `ç` / `ğ` emitted by Whisper ONLY in headerText
    //    (so "saydırasuluk" never truncates to "sayd" while preserving exact message text!).
    let headerText = s
      .replace(/ı/g, 'i')
      .replace(/İ/g, 'I')
      .replace(/ş/g, 'sh')
      .replace(/Ş/g, 'Sh')
      .replace(/ç/g, 'ch')
      .replace(/Ç/g, 'Ch')
      .replace(/ğ/g, "g'")
      .replace(/Ğ/g, "G'")
    let colonMessage = ''
    const directiveColon = /^(.{3,160}?(?:quyidagi\s+xabarni\s+yubor|quyidagi\s+xabarni\s+yoz|xabarni\s+yubor|xabarni\s+yoz|xabar\s+yubor|xabar\s+yoz|yubor|yoz|jo['’`ʻ]?nat|send|write|message|ёз|юбор|хабар\s+юбор|хабар\s+ёз))\s*:\s*([\s\S]+)$/i.exec(s)
    if (directiveColon) {
      headerText = directiveColon[1].trim()
      colonMessage = directiveColon[2].trim()
    }

    // 2. First-class Saved Messages / self-chat resolution (inspect header ONLY).
    if (SELF_CHAT_RE.test(headerText)) {
      params.contact = 'Saved Messages'
      params.recipientType = 'self'
      params.isSelfChat = true
      params.selfChatAliases = ['Saved Messages', 'Избранное', 'Saqlangan xabarlar']
      if (colonMessage) {
        params.message = colonMessage
      }
    }

    // 3. Extract exact message body (if not already captured from directive colon).
    const skipWords = new Set([
      'och', 'yoz', 'top', 'dasturini', 'yubor', 'telegram', 'telegramni', 'telegramdan',
      'jarvis', 'menga', 'unga', 'bizga', 'sizga', 'xabar', 'xabarni', 'deb', 'orqali',
      'quyidagi', 'bolimiga', "bo'limiga", 'saved', 'messages', 'saqlangan', 'xabarlar',
      'hammaga', 'barchaga', 'guruhga', 'kanalga', 'test', 'funksiyasi', 'ishlayapti',
      'va', 'uchun', 'bilan', 'qil', 'ber', 'yozing', 'yuboring', 'ochib',
      'hech', 'hechkim', 'hechqaysi', 'kim', 'kimdir', 'birorta', 'biror', 'biron', 'odam', 'kishi', 'shaxs', 'boshqa',
      'men', 'sen', 'biz', 'siz', 'ular', 'mening', 'sening', 'uning', 'bizning', 'sizning', 'ozim', "o'zim", 'birov', 'hamma', 'barcha',
    ])

    const tgKontaktVerbMsg = /^(.{2,100}?)\s+(?:k[ao]ntaktig[ae]|kontaktinga|kontakten|контактга|контактыга|контактига|контактен|контактин)\s+(?:xabar\s+)?(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор)\s+["“'‘]?(.+?)["”'’]?\s+(?:deb|деб)[.!?]*$/i.exec(headerText)
    const tgKontaktMsgDeb = /^(.{2,100}?)\s+(?:k[ao]ntaktig[ae]|kontaktinga|kontakten|контактга|контактыга|контактига|контактен|контактин)\s+["“'‘]?(.+?)["”'’]?\s+(?:deb\s+yoz|deviyoz|debyoz|dib\s*yoz|debyubor|deb\s+yubor|deb\s+jo['’`ʻ]?nat|деб\s+ёз|деб\s+юбор|дебёз|дибос|дебос|дибоз|дебоз|(?:deb|деб)\s+(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор))[.!?]*$/i.exec(headerText)
    const tgKontaktColon = /^(.{2,100}?)\s+(?:k[ao]ntaktig[ae]|kontaktinga|kontakten|контактга|контактыга|контактига|контактен|контактин)\s+(?:(?:xabar\s+)?(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор)|дибос|дебос|дибоз|дебоз|дебёз)[.!?]*$/i.exec(headerText)
    const tgQuoted = /(?:^|[\s,])([A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ][A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ'’`ʻ-]*(?:\s+[A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ'’`ʻ-]+){0,3})(?:ga|'ga|га)\s+["“'‘]([^"”'’]{1,300})["”'’]\s*(?:deb|деб)?\s*(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор)/i.exec(headerText)
    const tgDeb = /(?:^|[\s,])([A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ][A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ'’`ʻ-]*(?:\s+[A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ'’`ʻ-]+){0,3})(?:ga|'ga|га)\s+(.{1,240}?)\s+(?:deb\s+yoz|deviyoz|debyoz|dib\s*yoz|debyubor|deb\s+yubor|deb\s+jo['’`ʻ]?nat|деб\s+ёз|деб\s+юбор|дебёз|дибос|дебос|дибоз|дебоз|(?:deb|деб)\s+(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор))/i.exec(headerText)
    const tgDirect = /(?:telegram\w*|телеграм\w*)\s+(?:(?:dasturi\w*|ilovasi\w*|orqali|орқали|app|desktop|ochib|och)\s+)*([A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ][A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ'’`ʻ-]*(?:\s+[A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ'’`ʻ-]+){0,3})(?:ga|'ga|га)\s+(?:xabar\s+|хабар\s+)?(?:yoz|yubor|ёз|юбор)(?:ing|gin)?(?=$|[\s.,!?:;-])\s*[:,-]?\s*(.+)?/i.exec(headerText)

    const cleanContactPrefix = (raw) => {
      let s = String(raw ?? '').trim()
      for (let i = 0; i < 6; i++) {
        const next = s
          .replace(/^(?:(?:endi|hozir|keyin|shundan\s+keyin|bo['’`ʻ]?ldi|boldi|xo['’`ʻ]?p|xop|yaxshi|ajoyib|iltimos|mayli|ana|mana|keling|qara|va|энди|ҳозир|кейин|бўлди|хўп|яхши|илтимос|ва|ну|теперь|сейчас|ладно|давай)[,:\s]+)+/iu, '')
          .replace(/^(?:(?:yana\s+)?(?:shu|o['’`ʻ]?sha)|(?:xuddi\s+shu)|(?:aynan\s+shu)|(?:яна\s+шу|шу|ўша|худди\s+шу|айнан\s+шу))\s+/iu, '')
          .replace(/^(?:jarvis[,:\s]+)+/i, '')
          .replace(/^(?:(?:telegram(?:['’`ʻ]?(?:da|dan|ni|ga))?|телеграм[а-яёўқғҳ]*)\s+)+/i, '')
          .replace(/^(?:(?:dasturi(?:dan|da|ga|ni)?|ilovasi(?:dan|da|ga|ni)?|orqali|app|desktop|ochib|och\s+va|och|орқали|иловаси(?:дан|да|га|ни)?|дастури(?:дан|да|га|ни)?|очиб)[,:\s]+)+/i, '')
          .trim()
        if (next === s) break
        s = next
      }
      return s.replace(/['’`ʻ]$/g, '').replace(/\s+/g, ' ').trim()
    }

    const REF_CONTACT_PLACEHOLDER_RE = /^(?:(?:yana|shu|o['’`ʻ]?sha|xuddi|aynan|avvalgi|oldingi|oxirgi|u|un|unga|яна|шу|ўша|худди|айнан|аввалги|олдинги|охирги|ун|унга)\s+)*(?:odam|kontakt|kishi|shaxs|un|unga|одам|контакт|киши|шахс|ун|унга)$/iu

    if (!params.isSelfChat) {
      const hit = tgKontaktVerbMsg || tgKontaktMsgDeb || tgKontaktColon || tgQuoted || tgDeb || tgDirect
      if (hit) {
        const cand = cleanContactPrefix(hit[1])
        if (cand && REF_CONTACT_PLACEHOLDER_RE.test(cand)) {
          params.useLastRecipient = true
        } else if (cand && !skipWords.has(cand.toLowerCase())) {
          params.contact = cand
        }
        if (!colonMessage) {
          const rawMsg = (hit[2] ?? '').replace(/[\s.!?]+$/g, '').replace(/^["“'‘]|["”'’]$/g, '').trim()
          if (rawMsg && !/^(yoz|yubor|deb|xabar)$/i.test(rawMsg)) params.message = rawMsg
        }
      } else {
        const contactMatch = /(?:telegram(?:['’`ʻ]?(?:da|dan))?|телеграм(?:\w+)?|xabar)\s+(?:(?:dasturi\w*|ilovasi\w*|orqali|och\w*\s+va|ochib)\s+)*([A-ZА-ЯЁЎҚҒҲ][a-zа-яёўқғҳ'’`ʻ-]{1,30})(?:ga|'ga|га)?/i.exec(headerText)
        if (contactMatch) {
          const cand = cleanContactPrefix(contactMatch[1])
          if (cand && REF_CONTACT_PLACEHOLDER_RE.test(cand)) {
            params.useLastRecipient = true
          } else if (cand && !skipWords.has(cand.toLowerCase())) {
            params.contact = cand
          }
        }
      }
    }

    if (colonMessage && !params.message) {
      params.message = colonMessage
    }

    // Referential follow-up recipient detection (ONLY when NO explicit real contact name was extracted!).
    // Examples: "ketdik deb yoz yana shu kontaktga", "unga yana yoz: ketdik", "o'sha odamga yubor"
    if (!params.isSelfChat && !params.contact && REFERENTIAL_RECIPIENT_RE.test(headerText)) {
      params.useLastRecipient = true
      if (!params.message) {
        const refStripped = headerText
          .replace(REFERENTIAL_RECIPIENT_RE, ' ')
          .replace(/\s+/g, ' ')
          .trim()
        const mDebBefore = /^["“'‘]?(.+?)["”'’]?\s+(?:deb|деб)\s+(?:xabar\s+|хабар\s+)?(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор)[.!?]*$/iu.exec(refStripped)
        const mVerbBefore = /^(?:xabar\s+|хабар\s+)?(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор)\s+["“'‘]?(.+?)["”'’]?\s+(?:deb|деб)[.!?]*$/iu.exec(refStripped)
        const mQuotedRef = /["“'‘]([^"”'’]{1,300})["”'’]/.exec(refStripped)
        const rawRefMsg = (mDebBefore?.[1] ?? mVerbBefore?.[1] ?? mQuotedRef?.[1] ?? '')
          .replace(/^[\s,.:;-]+|[\s.!?]+$/g, '')
          .trim()
        if (rawRefMsg && !/^(yoz|yubor|deb|xabar|yana|shu|unga|ёз|юбор|деб|хабар|яна|шу|унга)$/iu.test(rawRefMsg)) {
          params.message = rawRefMsg
        }
      }
    }

    // Fallback: quoted message inside directive header for self-chat without colon
    if (params.isSelfChat && !params.message) {
      const qSelf = /["“'‘]([^"”'’]{1,300})["”'’]\s*(?:deb|деб)?\s*(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор)/i.exec(headerText)
      const debSelf = /(?:saved\s+messages|saqlangan\s+xabar\w*|o['’`ʻ]?zimga|o['’`ʻ]?zimning\s+xabar\w*|избранное|сақланган\s+хабар\w*|ўзимга)\S*\s+(?:bo['’`ʻ]?limiga\s+)?(.{1,240}?)\s+(?:deb|деб)\s+(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор)/i.exec(headerText)
      if (qSelf) params.message = qSelf[1].trim()
      else if (debSelf) params.message = debSelf[1].trim()
    }

    if (!params.isSelfChat && /(hammaga|barchaga|guruhga|kanalga|barcha\s+kontakt|hamma\s+guruh|bulk|broadcast|group|channel|всем|групп|канал)/i.test(headerText.toLowerCase())) {
      params.isGroupOrBulk = true
    }
  }

  // YouTube / media query & control extraction (Latin, Cyrillic, apostrophe [' ‘ ’ ʻ ʼ `] & STT/typo variants)
  const mediaCtx = /(you+t+u+b+e?|yu+tu+b+e?|yotube|ютуб|brauzer\w*|browser\w*|браузер\w*|musiqa\w*|qo['‘’`ʻʼ]?shiq\w*|qo['‘’`ʻʼ]?shig['‘’`ʻʼ]?\w*|ashula\w*|klip\w*|video\w*|oyna\w*|play\s+tugma\w*|ovozi?ni|овози?ни|ovozsiz|овозсиз|ovozli|овозли|balandroq|баландроқ|pasaytir|пасайтир|kamaytir|maksimum|максимум|minimum|минимум|minimal|минимал|volume\s+(?:up|down|\d{1,3})|mute|unmute|keyingi|pauz[ae]|pauzaga|pause|пауз[аеу]|to['‘’`ʻʼ]?xtatib\s+tur|тўхтатиб\s+тур|bas\s+qil|бас\s+қил|davom\s+ettir|давом\s+эттир|resume|(?:yana|qayta)\s+(?:qo['‘’`ʻʼ]?y|qoy|boshla)|(?:яна|қайта)\s+(?:қўй|бошла)|qo['‘’`ʻʼ]?yib\s+yubor|қўйиб\s+юбор|музык\w*|песн\w*|клип|music|song|\b\d{1,3}\s*(?:%|foiz\w*|фоиз\w*)?\s*(?:ga)?\s*(?:qil\w*|qo['‘’`ʻʼ]?y\w*|qoy\w*|ko['‘’`ʻʼ]?tar\w*|kotar\w*|oshir\w*|pasay\w*|tushir\w*|қил\w*|қўй\w*))/iu.test(s)
  if (mediaCtx) {
    const hasCloseVerb = /(yop\w*|ёп\w*|close|закр\w*)/i.test(lower)
    const hasBrowserWord = /(brauzer\w*|browser\w*|браузер\w*)/i.test(lower)
    const hasYtWord = /(you+t+u+b+e?|yu+tu+b+e?|yotube|ютуб)/i.test(lower)
    const hasMediaWord = /(musiqa\w*|qo['‘’`ʻ]?shiq\w*|qo['‘’`ʻ]?shig['‘’`ʻ]?\w*|ashula\w*|klip\w*|video\w*|музык\w*|песн\w*|клип|music|song)/i.test(lower)
    const hasStopVerb = /(to['‘’`ʻ]?xtat\w*|to['‘’`ʻ]?xta\b|o['‘’`ʻ]?chir\w*|pauz[ae]|pause|stop|тўхтат\w*|ўчир\w*|выключ\w*|останов\w*)/i.test(lower)
    const hasMuteWord = /(ovozsiz|овозсиз|ovozi?ni\s+o['‘’`ʻ]?chir|овози?ни\s+ўчир|без\s+звука|\bmute\b)/i.test(lower)
    const hasUnmuteWord = /(ovozsiz\s+(?:holatdan\s+chiqar|qilma)|овозсиз\s+ҳолатдан\s+чиқар|ovozi?ni\s+(?:yoq|qaytar)|овози?ни\s+(?:ёқ|қайтар)|ovozli\s+qil|овозли\s+қил|\bunmute\b)/i.test(lower)
    const hasExplicitVolWord = /(ovozi?ni|овози?ни|volume)/i.test(lower)
    const setVolAfter = /(?:ovozi?ni|овози?ни|volume)\s+(?:(?:\w+)\s+)?(\d{1,3})\s*(?:%|foiz\w*|фоиз\w*)?(?:\s*ga)?/iu.exec(lower)
    const setVolBefore = /(\d{1,3})\s*(?:%|foiz\w*|фоиз\w*)?\s*(?:ga)?\s*(?:ko['‘’`ʻ]?tar\w*|kotar\w*|oshir\w*|pasay\w*|tushir\w*|qil\w*|qo['‘’`ʻ]?y\w*|qoy\w*|chiqar\w*|қил\w*|қўй\w*|кўтар\w*|ошир\w*|пасай\w*|тушир\w*)/iu.exec(lower)
    const setVolMatch = setVolAfter || setVolBefore
    const isMaxVol = /(?:ovozi?ni\s+)?(?:maksimum\w*|максимум\w*|\bmax\b|eng\s+baland\w*|to['‘’`ʻʼ]?liq)/iu.test(lower) && !/(musiqa|video)/i.test(lower)
    const isMinVol = /(?:ovozi?ni\s+)?(?:minimum\w*|minimal\w*|минимум\w*|минимал\w*|\bmin\b|eng\s+past\w*)/iu.test(lower)

    if (hasCloseVerb && (hasYtWord || hasBrowserWord || hasMediaWord)) {
      params.closeTarget = hasBrowserWord && !hasYtWord ? 'browser' : 'youtube'
      if (hasMediaWord || (hasStopVerb && !hasMuteWord)) {
        params.stopAndClose = true
        params.mediaAction = 'pause'
      } else {
        params.stopAndClose = false
      }
    } else if (/(keyingi|next|следующ|кейинги)/i.test(lower)) {
      params.mediaAction = 'next'
    } else if (hasUnmuteWord) {
      params.mediaAction = 'unmute'
    } else if (hasMuteWord) {
      params.mediaAction = 'mute'
    } else if (/(pauz[ae]|pauzaga|pause|пауз[аеу]|to['‘’`ʻʼ]?xtatib\s+tur|тўхтатиб\s+тур|bas\s+qil|бас\s+қил)/iu.test(lower)) {
      params.mediaAction = 'pause'
    } else if (isMaxVol) {
      params.mediaAction = 'set_volume'
      params.mediaValue = 100
      if (!hasExplicitVolWord) params.isBarePercentage = true
    } else if (isMinVol) {
      params.mediaAction = 'set_volume'
      params.mediaValue = 0
      if (!hasExplicitVolWord) params.isBarePercentage = true
    } else if (setVolMatch) {
      params.mediaAction = 'set_volume'
      params.mediaValue = Math.max(0, Math.min(100, Number(setVolMatch[1])))
      if (!hasExplicitVolWord) params.isBarePercentage = true
    } else if (/(ovozi?ni\s+(?:baland\w*|ko['‘’`ʻ]?tar\w*|kotar\w*|oshir\w*)|\bbalandroq\b|\bбаландроқ\b|volume\s*up|громче)/iu.test(lower)) {
      params.mediaAction = 'volume_up'
    } else if (/(ovozi?ni\s+(?:pasay\w*|kamay\w*)|\b(?:pasaytir|kamaytir)\b|\bпасайтир\b|volume\s*down|тише)/iu.test(lower)) {
      params.mediaAction = 'volume_down'
    } else if (hasMediaWord && hasStopVerb) {
      params.mediaAction = 'pause'
    } else if (/(davom\s+ettir|давом\s+эттир|resume|(?:yana|qayta)\s+(?:qo['‘’`ʻʼ]?y|qoy|boshla)|(?:яна|қайта)\s+(?:қўй|бошла)|qo['‘’`ʻʼ]?yib\s+yubor|қўйиб\s+юбор)/iu.test(lower)) {
      params.mediaAction = 'resume'
      params.useLastMedia = true
    } else if (/(play\s+tugma|endi\s+shu\s+musiqa|шу\s+мусиқа)/i.test(lower)) {
      params.mediaAction = 'play'
      params.useLastMedia = true
    } else if (/(birinchi\s+video|1-video|биринчи\s+видео)/i.test(lower)) {
      params.mediaAction = 'pick'
      params.pickIndex = 0
      params.useLastMedia = true
    } else if (/(?:^|[^\p{L}])(qo['‘’`ʻ]?y\w*|qoy\w*|qo|yoq\w*|ijro\w*|tingla\w*|qidir\w*|play|включи|поставь|қўй)(?=$|[^\p{L}])/iu.test(lower)) {
      let mq = s
        .replace(/^(?:jarvis[,:\s]+)?(?:(?:browser|brauzer)(?:dan|da|ni)?\s+)?/i, '')
        .replace(/(?:you+t+u+b+e?|yu+tu+b+e?|yotube|ютуб)\s*(?:['‘’`ʻ]?(?:ni|dan|da|ga)\b)?\s*(?:och\s*va|ochib|och|orqali)?\s*/gi, ' ')
        .replace(/\b(?:va|och|ochib|brauzer\w*|browser\w*|musiqasini|musiqa\w*|qo['‘’`ʻ]?shig['‘’`ʻ]?ini|qo['‘’`ʻ]?shiq\w*|ashula\w*|klip\w*|videoni|video|qo['‘’`ʻ]?y(?:ib\s+ber)?|qoy|qo|yoq(?:ib\s+ber)?|ijro\s+et|tingla|qidir(?:ib\s+ber)?|play|please|iltimos|birinchi|қўй|оч)\b/giu, ' ')
        .replace(/\b([A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ]+)\s+(?:ni|ning)\b/giu, '$1')
        .replace(/\b(?!(?:meni|mani|seni|sani|uni|qani|yani|mini|kuni|tuni|soni)\b)([A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ]{3,})(?:ni|ning)\b/giu, '$1')
        .replace(/["“”'‘’`ʻ]+/g, ' ')
        .replace(/[,.:;!?]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (mq && mq.length >= 2) {
        params.mediaQuery = mq
        params.pickIndex = 0
        params.play = true
      }
    }
  }

  return params
}
