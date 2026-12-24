/**
 * Structured Uzbek parameter / slot extractor (Phase 2.2.3).
 *
 * Extracts language-independent tool arguments from natural Uzbek (Latin &
 * Cyrillic), Russian-mixed, and English-mixed instructions.
 */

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
  const telegramContext = /(telegram|телеграм|saved\s+messages|saqlangan\s+xabar|o['’`ʻ]?zimga|o['’`ʻ]?zimning\s+xabar|избранное|сақланган|ўзимга|kontakt\w*|контакт\w*|xabar|хабар|yoz|ёз|yubor|юбор|jo['’`ʻ]?nat|жўнат)/i.test(s)

  if (telegramContext) {
    // 1. Split directive header vs exact colon-delimited message body FIRST so
    //    words inside the message (like "Telegram orqali") can NEVER pollute contact extraction!
    let headerText = s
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
    ])

    const tgKontaktVerbMsg = /^(.{2,80}?)\s+(?:kontaktiga|kontaktinga|контактга|контактыга)\s+(?:xabar\s+)?(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор)\s+["“'‘]?(.+?)["”'’]?\s+(?:deb|деб)[.!?]*$/i.exec(headerText)
    const tgKontaktMsgDeb = /^(.{2,80}?)\s+(?:kontaktiga|kontaktinga|контактга|контактыга)\s+["“'‘]?(.+?)["”'’]?\s+(?:deb|деб)\s+(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор)[.!?]*$/i.exec(headerText)
    const tgKontaktColon = /^(.{2,80}?)\s+(?:kontaktiga|kontaktinga|контактга|контактыга)\s+(?:xabar\s+)?(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор)\s*$/i.exec(headerText)
    const tgQuoted = /([A-ZА-ЯЁЎҚҒҲ][a-zа-яёўқғҳ'’`ʻ-]{1,30})(?:ga|'ga|га)\s+["“'‘]([^"”'’]{1,300})["”'’]\s*(?:deb|деб)?\s*(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор)/i.exec(headerText)
    const tgDeb = /([A-ZА-ЯЁЎҚҒҲ][a-zа-яёўқғҳ'’`ʻ-]{1,30})(?:ga|'ga|га)\s+(.{1,240}?)\s+(?:deb|деб)\s+(?:yoz|yubor|jo['’`ʻ]?nat|ёз|юбор)/i.exec(headerText)
    const tgDirect = /(?:telegram\w*|телеграм\w*)\s+(?:orqali\s+|орқали\s+)?([A-ZА-ЯЁЎҚҒҲ][a-zа-яёўқғҳ'’`ʻ-]{1,30})(?:ga|'ga|га)\s+(?:xabar\s+|хабар\s+)?(?:yoz|yubor|ёз|юбор)\s*[:,-]?\s*(.+)?/i.exec(headerText)

    if (!params.isSelfChat) {
      const hit = tgKontaktVerbMsg || tgKontaktMsgDeb || tgKontaktColon || tgQuoted || tgDeb || tgDirect
      if (hit) {
        const cand = hit[1]
          .replace(/^(?:telegram(?:'da|da|dan|'dan|ni|ga)?\s+(?:orqali\s+)?|jarvis[, ]+)/i, '')
          .replace(/['’`ʻ]$/g, '')
          .trim()
        if (cand && !skipWords.has(cand.toLowerCase())) params.contact = cand
        if (!colonMessage) {
          const rawMsg = (hit[2] ?? '').replace(/[\s.!?]+$/g, '').replace(/^["“'‘]|["”'’]$/g, '').trim()
          if (rawMsg && !/^(yoz|yubor|deb|xabar)$/i.test(rawMsg)) params.message = rawMsg
        }
      } else {
        const contactMatch = /(?:telegram(?:'da|da|dan|'dan)?|телеграм(?:\w+)?|xabar)\s+(?:och\w*\s+va\s+)?([A-ZА-ЯЁЎҚҒҲ][a-zа-яёўқғҳ'’`ʻ-]{1,30})(?:ga|'ga|га)?/i.exec(headerText)
        if (contactMatch && !skipWords.has(contactMatch[1].toLowerCase())) {
          params.contact = contactMatch[1]
        }
      }
    }

    if (colonMessage && !params.message) {
      params.message = colonMessage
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

  return params
}
