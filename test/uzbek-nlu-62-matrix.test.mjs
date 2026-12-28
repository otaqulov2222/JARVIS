import test from 'node:test'
import assert from 'node:assert/strict'

import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { extractNewsTopic } from '../bridge/web-news.mjs'

test('62-query real-world colloquial Uzbek NLU matrix across ALL domains (zero false tool hijacks)', () => {
  const cases = [
    // TIME / DATE
    ['soat nechi boldi', 'time_date_query'],
    ['vaqt nechci', 'time_date_query'],
    ['bugun qaysi kun', 'time_date_query'],
    ['bugungi sana nma', 'time_date_query'],
    ['bugun nechanchi sana', 'time_date_query'],
    ['qaysi oy hozir', 'time_date_query'],

    // WEATHER
    ['ov havo qanday', 'weather_query'],
    ['toshkentda havo qanaqa', 'weather_query'],
    ['yomgir yogadimi bugun', 'weather_query'],
    ['samarqandda issiqmi', 'weather_query'],
    ['ertaga qor yogadimi', 'weather_query'],
    ['buxoro obhavo', 'weather_query'],

    // NEWS (every domain & colloquial spelling!)
    ['futbol buyicha yangiliklar', 'news_search', 'futbol'],
    ['fudbol yengiliklari', 'news_search', 'futbol'],
    ['boks buyicha yangilik', 'news_search', 'boks'],
    ['iqtisod sohasida yangilik', 'news_search', 'iqtisod'],
    ['dollar kursi buyicha yangilik', 'news_search', 'dollar'],
    ['texnologiya yunalishida nima yangilik', 'news_search', 'texnologiya'],
    ['avto olamida nima yangilik', 'news_search', 'avto'],
    ['tibbiyot sohasida yangilik', 'news_search', 'tibbiyot'],
    ['siyosat xabarlari', 'news_search', 'siyosat'],
    ['jahon yangiliklari', 'news_search', 'jahon'],
    ['uzbekistonda nima gap', 'news_search', "O'zbekiston"],
    ['turkiya haqida yangilik', 'news_search', 'turkiya'],
    ["ta'lim sohasida yangilik", 'news_search', "ta'lim"],
    ['IT yunalishi buyicha yangiliklar', 'news_search', 'IT'],
    ['bugun dunyoda nimalar bolyapti', 'news_search', ''],

    // TELEGRAM
    ['telergamni och', 'open_resource'],
    ['saydirasulovga salom deb yoz', 'telegram_send'],
    ['qalaysan xabarini qalaysiz deb uzgartir', 'telegram_edit'],
    ['slaom xabarini ochir', 'telegram_delete'],
    ['telegramni butunlay yop', 'close_app'],

    // MEDIA
    ["youttube dan qo'shiq qo", 'media_play'],
    ['pauze qil', 'pause_media'],
    ['ovozni 80 foiz qil', 'media_control'],
    ['ovozsiz qil', 'media_control'],
    ['davom ettir', 'media_control'],
    ['youttube yop', 'close_browser'],

    // DOCS / FILES
    ['yangi word file och', 'create_document'],
    ['ishchi stolda bugungi sana nomi bilan yangi file och', 'create_document'],
    ['desktopga saqla', 'create_document'],
    ['pdf fayllarni top', 'file_lookup'],

    // SYSTEM / MEMORY / CAPABILITY
    ['xotira qancha qoldi', 'system_inspect'],
    ['kompyuter holati qanday', 'system_inspect'],
    ['nmalar qilaolasan', 'capability_query'],
    ['sen kimsan', 'capability_query'],
    ['oldingi gapim nima edi', 'memory_recall'],

    // CONVERSATION / GENERAL Q&A — MUST NOT HIJACK TO WRONG TOOL!!
    ['qizil olma foydalimi?', 'conversation'],
    ["ko'k choy ichish yaxshimi?", 'conversation'],
    ['nima boldi', 'conversation'],
    ['tayyor boldimi', 'conversation'],
    ['dasturlashni qanday organish kerak?', 'conversation'],
    ['crm tizimi biznesga nima uchun kerak?', 'conversation'],
    ['python bilan javascript farqi nima?', 'conversation'],
    ['qara, menga maslahat ber', 'conversation'],
    ['kitob tavsiya qil', 'conversation'],
    ['shaxmat oynashni orgat', 'conversation'],
    ['uyimni qanday bezash mumkin?', 'conversation'],
    ['yaxshi kino tavsiya qil', 'conversation'],
    ["o'zbekiston poytaxti nima?", 'conversation'],
    ['ishim tugadi, charchadim', 'conversation'],
    ['yashil chiroq nimani bildiradi?', 'conversation'],
  ]

  const failures = []
  for (const [text, expIntent, expTopic] of cases) {
    const r = resolveLanguageTurn({ userText: text })
    const topic = expIntent === 'news_search' ? extractNewsTopic(text) : undefined
    const intentOk = r.intent === expIntent
    const topicOk = expTopic === undefined || topic.toLowerCase() === expTopic.toLowerCase()
    if (!intentOk || !topicOk) {
      failures.push(`intent=${r.intent} (exp ${expIntent})${expTopic !== undefined ? ` topic=${JSON.stringify(topic)} (exp ${JSON.stringify(expTopic)})` : ''} | ${text}`)
    }
  }
  assert.equal(failures.length, 0, `Failures:\n${failures.join('\n')}`)
})
