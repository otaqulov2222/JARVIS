/**
 * Human-readable action labels for default user-facing UI surfaces.
 *
 * Raw internal tool IDs (e.g. `youtube_search_and_play`, `browser_media_control`,
 * `telegram_send_message`) remain strictly in Diagnostics / structured telemetry.
 */

import type { LangCode } from './i18n'

type Labels = { uz: string; cyrl: string; en: string }

const ACTION_LABELS: Record<string, Labels> = {
  youtube_search_and_play: {
    uz: 'YouTube qidiruv va ijro',
    cyrl: 'YouTube қидирув ва ижро',
    en: 'YouTube search & play',
  },
  youtube_stop_playback: {
    uz: 'YouTube ijrosini to‘xtatish',
    cyrl: 'YouTube ижросини тўхтатиш',
    en: 'Stop YouTube playback',
  },
  browser_media_control: {
    uz: 'Media boshqaruvi',
    cyrl: 'Медиа бошқаруви',
    en: 'Media control',
  },
  browser_close: {
    uz: 'Brauzer oynasini yopish',
    cyrl: 'Браузер ойнасини ёпиш',
    en: 'Close browser tab',
  },
  browser_status: {
    uz: 'Brauzer holati',
    cyrl: 'Браузер ҳолати',
    en: 'Browser status',
  },
  browser_tabs: {
    uz: 'Brauzer tablari',
    cyrl: 'Браузер таблари',
    en: 'Browser tabs',
  },
  browser_read_page: {
    uz: 'Sahifani o‘qish',
    cyrl: 'Саҳифани ўқиш',
    en: 'Read web page',
  },
  telegram_send_message: {
    uz: 'Telegram xabari',
    cyrl: 'Telegram хабари',
    en: 'Telegram message',
  },
  telegram_prepare_message: {
    uz: 'Telegram xabarini tayyorlash',
    cyrl: 'Telegram хабарини тайёрлаш',
    en: 'Prepare Telegram message',
  },
  telegram_delete_message: {
    uz: 'Telegram xabarini o‘chirish',
    cyrl: 'Telegram хабарини ўчириш',
    en: 'Delete Telegram message',
  },
  telegram_edit_message: {
    uz: 'Telegram xabarini tahrirlash',
    cyrl: 'Telegram хабарини таҳрирлаш',
    en: 'Edit Telegram message',
  },
  telegram_open_chat: {
    uz: 'Telegram chatini ochish',
    cyrl: 'Telegram чатини очиш',
    en: 'Open Telegram chat',
  },
  telegram_call: {
    uz: 'Telegram qo‘ng‘irog‘i',
    cyrl: 'Telegram қўнғироғи',
    en: 'Telegram call',
  },
  powershell_diag: {
    uz: 'PowerShell diagnostika',
    cyrl: 'PowerShell диагностика',
    en: 'PowerShell diagnostic',
  },
  powershell_run_approved: {
    uz: 'PowerShell buyrug‘i (tasdiqlangan)',
    cyrl: 'PowerShell буйруғи (тасдиқланган)',
    en: 'PowerShell command (approved)',
  },
  telegram_check_inbox: {
    uz: 'Telegram bildirishnomalarini tekshirish',
    cyrl: 'Telegram билдиришномаларини текшириш',
    en: 'Check Telegram notifications',
  },
  close_approved_app: {
    uz: 'Dasturni yopish',
    cyrl: 'Дастурни ёпиш',
    en: 'Close application',
  },
  open_approved_app: {
    uz: 'Dasturni ochish',
    cyrl: 'Дастурни очиш',
    en: 'Open application',
  },
  open_approved_url: {
    uz: 'Saytni ochish',
    cyrl: 'Сайтни очиш',
    en: 'Open website',
  },
  system_info: {
    uz: 'Tizim holati',
    cyrl: 'Тизим ҳолати',
    en: 'System info',
  },
  app_state: {
    uz: 'JARVIS holati',
    cyrl: 'JARVIS ҳолати',
    en: 'Assistant state',
  },
  read_clipboard: {
    uz: 'Buferni o‘qish',
    cyrl: 'Буферни ўқиш',
    en: 'Read clipboard',
  },
  win_list_windows: {
    uz: 'Oynalar ro‘yxati',
    cyrl: 'Ойналар рўйхати',
    en: 'List windows',
  },
  win_focus_window: {
    uz: 'Oynaga o‘tish',
    cyrl: 'Ойнага ўтиш',
    en: 'Focus window',
  },
  win_screenshot: {
    uz: 'Ekran tasviri',
    cyrl: 'Экран тасвири',
    en: 'Screen capture',
  },
  workspace_read_file: {
    uz: 'Faylni o‘qish',
    cyrl: 'Файлни ўқиш',
    en: 'Read file',
  },
  workspace_write_file: {
    uz: 'Fayl yaratish',
    cyrl: 'Файл яратиш',
    en: 'Create file',
  },
  create_and_open_document: {
    uz: 'Hujjat yaratish va ochish',
    cyrl: 'Ҳужжат яратиш ва очиш',
    en: 'Create & open document',
  },
  web_currency: {
    uz: 'Valyuta kursi',
    cyrl: 'Валюта курси',
    en: 'Exchange rates',
  },
  web_speedtest: {
    uz: 'Internet tezligi',
    cyrl: 'Интернет тезлиги',
    en: 'Internet speed',
  },
  gmail_read_inbox: {
    uz: 'Gmail pochtasini tekshirish',
    cyrl: 'Gmail почтасини текшириш',
    en: 'Check Gmail inbox',
  },
  gmail_read_message: {
    uz: 'Gmail xatini o‘qish',
    cyrl: 'Gmail хатини ўқиш',
    en: 'Read Gmail message',
  },
  gmail_send_email: {
    uz: 'Gmail xati yuborish',
    cyrl: 'Gmail хати юбориш',
    en: 'Send Gmail email',
  },
  gmail_mark_read: {
    uz: 'Xatlarni o‘qilgan deb belgilash',
    cyrl: 'Хатларни ўқилган деб белгилаш',
    en: 'Mark emails as read',
  },
  web_football: {
    uz: 'Futbol o‘yinlari',
    cyrl: 'Футбол ўйинлари',
    en: 'Football matches',
  },
  web_weather: {
    uz: 'Ob-havo',
    cyrl: 'Об-ҳаво',
    en: 'Weather',
  },
  web_news_search: {
    uz: 'Yangiliklarni olish',
    cyrl: 'Янгиликларни олиш',
    en: 'Fetch latest news',
  },
  web_on_this_day: {
    uz: 'Tarixda bugun',
    cyrl: 'Тарихда бугун',
    en: 'On this day in history',
  },
  web_search_knowledge: {
    uz: 'Internetdan qidirish',
    cyrl: 'Интернетдан қидириш',
    en: 'Web fact search',
  },
  workspace_edit_file: {
    uz: 'Faylni tahrirlash',
    cyrl: 'Файлни таҳрирлаш',
    en: 'Edit file',
  },
  workspace_search: {
    uz: 'Fayl qidirish',
    cyrl: 'Файл қидириш',
    en: 'Search files',
  },
}

export function humanizeActionLabel(rawTool: string, language: LangCode = 'uz-Latn'): string {
  const key = String(rawTool ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/-/g, '_')
  const hit = ACTION_LABELS[key]
  if (hit) {
    if (language === 'en') return hit.en
    if (language === 'uz-Cyrl') return hit.cyrl
    return hit.uz
  }
  if (key.startsWith('workspace_')) {
    return language === 'en' ? 'File action' : language === 'uz-Cyrl' ? 'Файл амали' : 'Fayl amali'
  }
  if (key.startsWith('win_')) {
    return language === 'en' ? 'Windows action' : language === 'uz-Cyrl' ? 'Windows амали' : 'Windows amali'
  }
  if (key.startsWith('telegram_')) {
    return language === 'en' ? 'Telegram action' : language === 'uz-Cyrl' ? 'Telegram амали' : 'Telegram amali'
  }
  if (key.startsWith('browser_') || key.startsWith('youtube_')) {
    return language === 'en' ? 'Browser action' : language === 'uz-Cyrl' ? 'Браузер амали' : 'Brauzer amali'
  }
  return language === 'en' ? 'Action' : language === 'uz-Cyrl' ? 'Амал' : 'Amal'
}
