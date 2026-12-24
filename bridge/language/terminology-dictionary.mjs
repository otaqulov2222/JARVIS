/**
 * Protected terminology, product/app names, spelling variants, and multilingual
 * computer-command lexicon for Uzbek, Russian, and English mixed input.
 */

export const PROTECTED_TERMS = Object.freeze([
  'J.A.R.V.I.S.',
  'JARVIS',
  'Antigravity',
  'Chrome',
  'Google Chrome',
  'Google',
  'Excel',
  'Word',
  'PowerPoint',
  'Microsoft',
  'Windows',
  'PowerShell',
  'VS Code',
  'Visual Studio',
  'GitHub',
  'Git',
  'Node.js',
  'React',
  'Vite',
  'Three.js',
  'Zustand',
  'TypeScript',
  'JavaScript',
  'Python',
  'PDF',
  'PNG',
  'JPG',
  'JSON',
  'JSONL',
  'CSV',
  'API',
  'URL',
  'HTTP',
  'HTTPS',
  'WebSocket',
  'MCP',
  'STT',
  'TTS',
  'VAD',
  'UIA',
  'WPF',
  'HWND',
  'PID',
  'CPU',
  'RAM',
  'GPU',
  'SSD',
  'OpenRouter',
  'Groq',
  'Gemini',
  'Ollama',
  'ElevenLabs',
  'Whisper',
  'Gapiring',
  'Telegram',
  'YouTube',
  'Gmail',
  'Notepad',
  'Explorer',
  'Calculator',
  'Terminal',
])

/** Common conversational / ASR spelling variations -> canonical term. */
export const SPELLING_VARIANTS = Object.freeze([
  [/\bhrom\b/gi, 'Chrome'],
  [/\bkrom\b/gi, 'Chrome'],
  [/\bхром\b/gi, 'Chrome'],
  [/\bгугл хром\b/gi, 'Google Chrome'],
  [/\bэксель\b/gi, 'Excel'],
  [/\bэксел\b/gi, 'Excel'],
  [/\beksil\b/gi, 'Excel'],
  [/\beksel\b/gi, 'Excel'],
  [/\bжарвис\b/gi, 'JARVIS'],
  [/\bжарвиз\b/gi, 'JARVIS'],
  [/\bjarviz\b/gi, 'JARVIS'],
  [/\bантигравити\b/gi, 'Antigravity'],
  [/\bантигравитация\b/gi, 'Antigravity'],
  [/\bпдф\b/gi, 'PDF'],
  [/\bтелеграм\b/gi, 'Telegram'],
  [/\bютуб\b/gi, 'YouTube'],
  [/\bishstoli\b/gi, 'ish stoli'],
  [/\bishstolimdagi\b/gi, 'ish stolimdagi'],
  [/\bqandaysiz\b/gi, 'qandaysiz'],
  [/\brahmat\b/gi, 'rahmat'],
  [/\braxmat\b/gi, 'rahmat'],
  [/\bkompyuterimni\b/gi, 'kompyuterimning'],
  [/\bkampyuter\b/gi, 'kompyuter'],
  [/\bkampyuterim\b/gi, 'kompyuterim'],
  [/\bpragramma\b/gi, 'dastur'],
  [/\bpapka\b/gi, 'papka'],
])

/** Uzbek Latin grammatical/lexical markers for language detection. */
export const UZBEK_LATIN_MARKERS = Object.freeze([
  'assalomu', 'alaykum', 'salom', 'rahmat', 'iltimos', 'yaxshi', 'qanday',
  'nima', 'qayerda', 'qachon', 'qancha', 'nega', 'kim', 'men', 'menga',
  'mening', 'sen', 'siz', 'sizga', 'biz', 'bu', 'shu', 'ana', 'uchun',
  'bilan', 'va', 'yoki', 'lekin', 'ammo', 'chunki', 'agar', 'keyin',
  'oldin', 'bugun', 'ertaga', 'kecha', 'hozir', 'kerak', 'mumkin',
  'och', 'ochib', 'yop', 'top', 'ko\'rsat', 'korsat', 'tekshir', 'yarat',
  'yoz', 'o\'qi', 'ayt', 'tushuntir', 'qil', 'ber', 'boshla', 'to\'xta',
  'to\'xtat', 'ish', 'stoli', 'stolimdagi', 'fayl', 'fayllarni', 'faylni',
  'dastur', 'dasturini', 'loyiha', 'loyihamni', 'loyihasini', 'kompyuter',
  'kompyuterimning', 'xotira', 'xotirasini', 'tizim', 'oyna', 'oynalarni',
  'ekran', 'rasm', 'ovoz', 'soat', 'necha', 'so\'m', 'jadval', 'oxirgi',
  'ochilgan', 'holat', 'holatini', 'sahifa', 'qidir', 'saqla', 'yangi',
  'o\'zbekcha', 'inglizcha', 'ruscha', 'kirill', 'lotin', 'haqida', 'bor',
  'yo\'q', 'emas', 'edi', 'bo\'ladi', 'bo\'ldi', 'qilib', 'bera', 'olaman',
  'olasan', 'menga', 'ko\'p', 'oz', 'ham', 'yana', 'hamma', 'barcha',
])

/** Uzbek Cyrillic exclusive letters distinguishing Uzbek Cyrillic from pure Russian. */
export const UZBEK_CYRILLIC_CHARS = /[ўқғҳЎҚҒҲ]/

/** Common Russian words frequently appearing in Uzbek+Russian mixed speech. */
export const RUSSIAN_MARKERS = Object.freeze([
  'привет', 'открой', 'найди', 'покажи', 'проверь', 'закрой', 'пожалуйста',
  'спасибо', 'файл', 'файлы', 'папка', 'папку', 'память', 'система',
  'экран', 'окно', 'сделай', 'создай', 'рабочий', 'стол', 'проект',
  'браузер', 'страницу', 'время', 'сегодня', 'завтра', 'можно', 'нужно',
  'какой', 'сколько', 'когда', 'почему', 'что', 'как', 'это', 'для',
  'без', 'или', 'но', 'приложения', 'настройки', 'компьютер', 'поиск',
])

/** Common English words (excluding tech terms already protected). */
export const ENGLISH_MARKERS = Object.freeze([
  'the', 'is', 'are', 'was', 'were', 'what', 'when', 'where', 'why', 'how',
  'please', 'open', 'close', 'find', 'search', 'show', 'check', 'create',
  'read', 'write', 'delete', 'start', 'stop', 'help', 'tell', 'give',
  'my', 'your', 'this', 'that', 'with', 'from', 'about', 'for', 'and', 'or',
  'but', 'hello', 'hi', 'hey', 'thanks', 'thank', 'good', 'morning', 'night',
  'today', 'tomorrow', 'yesterday', 'file', 'files', 'folder', 'desktop',
  'screen', 'window', 'memory', 'system', 'project', 'status', 'speak',
  'switch', 'language', 'time', 'weather', 'explain', 'list',
])

/** English IT/technical words often code-switched inside Uzbek sentences. */
export const TECH_ENGLISH_WORDS = Object.freeze([
  'api', 'url', 'http', 'https', 'json', 'pdf', 'png', 'csv', 'sql', 'cpu',
  'ram', 'gpu', 'ssd', 'usb', 'wifi', 'dns', 'ip', 'ssh', 'git', 'github',
  'npm', 'node', 'react', 'vite', 'build', 'test', 'deploy', 'commit', 'push',
  'pull', 'branch', 'merge', 'bug', 'error', 'debug', 'log', 'logs', 'server',
  'bridge', 'websocket', 'prompt', 'token', 'model', 'cache', 'proxy',
  'screenshot', 'browser', 'tab', 'tabs', 'clipboard', 'app', 'window',
  'folder', 'workspace', 'script', 'config', 'env', 'excel', 'chrome',
  'antigravity', 'python', 'powershell', 'terminal', 'ui', 'uia', 'wpf',
])
