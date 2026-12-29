/**
 * Provider-independent Agent Orchestrator.
 *
 * Implements a bounded multi-step loop:
 *   user request → intent detection → model reasoning → normalized tool calls
 *   → local policy + human approval gate → tool result feedback → verification
 *   → final spoken/displayed response.
 *
 * Guarantees:
 *   - Bounded steps (`maxSteps`) & execution deadline (`maxExecutionMs`).
 *   - Infinite tool loops are stopped cleanly.
 *   - Conversation history lives in `MemoryStore`, surviving provider switches.
 *   - All tool calls run strictly inside the local `ToolRegistry`.
 */

import { ERROR_CODES, ProviderError } from './errors.mjs'
import { detectMultilingualIntent, resolveLanguageTurn } from '../language/language-router.mjs'
import { extractBareRecipientReply } from '../language/slot-extractor.mjs'
import { buildUzbekSystemPrompt } from '../language/uzbek-prompt.mjs'
import { toSpokenUzbek } from '../language/uzbek-tts-lexicon.mjs'
import { extractWeatherCity } from '../web-weather.mjs'
import { extractNewsTopic, fetchNewsArticleExtract } from '../web-news.mjs'
import { detectFootballLeague, detectFootballTeam } from '../web-football.mjs'
import { parseCurrencyQuery } from '../web-currency.mjs'
import {
  buildResponseStyleInstruction,
  daysUntilNewYear,
  detectResponseStyle,
  extractNewsItemIndex,
  formatKnowledgeContextBlock,
  shouldAutoGroundQuery,
} from '../web-knowledge.mjs'
import { extractTelegramChatOpenQuery } from '../windows/telegram-open-chat.mjs'
import { extractTelegramCallRequest } from '../windows/telegram-call.mjs'
import { buildSafeDiagnosticScript, checkHardBlockedCommand, extractPowerShellCommand } from '../windows/powershell-exec.mjs'
import { formatTelegramInboxUz } from '../windows/telegram-inbox.mjs'
import { listTelegramContactsMtproto } from '../telegram/telegram-mtproto.mjs'

export const TASK_STATES = Object.freeze({
  CREATED: 'CREATED',
  PLANNING: 'PLANNING',
  PENDING: 'PENDING',
  APP_OPENED: 'APP_OPENED',
  SEARCHING: 'SEARCHING',
  RESULT_SELECTED: 'RESULT_SELECTED',
  PLAYER_WAITING: 'PLAYER_WAITING',
  PLAYER_READY: 'PLAYER_READY',
  PLAYER_OPENED: 'PLAYER_OPENED',
  PLAY_REQUESTED: 'PLAY_REQUESTED',
  PLAY_BLOCKED: 'PLAY_BLOCKED',
  PLAYING: 'PLAYING',
  PLAYING_VERIFIED: 'PLAYING_VERIFIED',
  PLAYBACK_VERIFIED: 'PLAYBACK_VERIFIED',
  PAUSED_VERIFIED: 'PAUSED_VERIFIED',
  MUTED_VERIFIED: 'MUTED_VERIFIED',
  UNMUTED_VERIFIED: 'UNMUTED_VERIFIED',
  VOLUME_VERIFIED: 'VOLUME_VERIFIED',
  STOPPING_PLAYBACK: 'STOPPING_PLAYBACK',
  PLAYBACK_STOPPED: 'PLAYBACK_STOPPED',
  CLOSING_TAB: 'CLOSING_TAB',
  TAB_CLOSED: 'TAB_CLOSED',
  BROWSER_CLOSED: 'BROWSER_CLOSED',
  PARTIAL_SUCCESS: 'PARTIAL_SUCCESS',
  NEEDS_CLARIFICATION: 'NEEDS_CLARIFICATION',
  NEEDS_PERMISSION: 'NEEDS_PERMISSION',
  WAITING_PERMISSION: 'WAITING_PERMISSION',
  RUNNING: 'RUNNING',
  EXECUTING: 'EXECUTING',
  VERIFYING: 'VERIFYING',
  COMPLETED: 'COMPLETED',
  DELIVERED_VERIFIED: 'DELIVERED_VERIFIED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
})

const TOOL_FREE_INTENTS = new Set([
  'wake_word',
  'wellbeing',
  'greeting',
  'capability_query',
  'thanks',
  'memory_recall',
  'stop_speaking',
  'set_browser_preference',
  'conversation',
  'followup',
])

/**
 * Detect leaked textual tool-call markup (XML <tool_call>/<function=...> OR raw JSON tool payloads)
 * so internal tool invocations NEVER appear as plain assistant messages in the UI.
 */
const INTERNAL_TOOL_NAME_RE = /\b(?:browser_close|browser_media_control|youtube_search_and_play|youtube_stop_playback|open_approved_url|telegram_send_message|telegram_delete_message|telegram_edit_message|telegram_prepare_message|telegram_call|powershell_diag|powershell_run_approved|gmail_read_inbox|gmail_read_message|gmail_send_email|gmail_mark_read|close_approved_app|open_approved_app|web_currency|web_speedtest|web_football|web_weather|web_news_search|create_and_open_document|win_[a-z_]+|workspace_[a-z_]+)\b/gi

/** Strip internal tool names, PowerShell stack traces, temp .ps1 paths, COM exceptions, and raw JSON. */
export function sanitizeUserFacingMessage(text = '') {
  const s = String(text ?? '')
  if (!s) return ''
  if (/ElementNotAvailableException|FindAll|jarvis-ps-[\w-]+\.ps1|COMException|InvalidOperationException|taskkill/i.test(s)) {
    return 'Dastur bilan aloqa vaqtincha uzildi. Holatni qayta tekshirish kerak.'
  }
  return s
    .replace(/[A-Za-z]:\\Users\\[^\\]+\\AppData\\Local\\Temp\\jarvis-ps-[\w.-]+\.ps1/gi, '')
    .replace(/^\s*at\s+\S+.*$/gm, '')
    .replace(INTERNAL_TOOL_NAME_RE, 'kerakli amal')
    .replace(/\(\s*(?:PID|HWND)\s*[:=]?\s*\d+\s*\)/gi, '')
    .replace(/\b(?:PID|HWND)\s*[:=]?\s*\d+/gi, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

const SAFE_READONLY_RECOVERY_TOOLS = new Set([
  'web_football',
  'web_weather',
  'web_currency',
  'web_speedtest',
  'web_news_search',
  'web_on_this_day',
  'web_search_knowledge',
  'gmail_read_inbox',
  'telegram_check_inbox',
  'system_info',
  'app_state',
])

/**
 * Extract a strictly allowlisted READ-ONLY tool call when a free LLM mistakenly
 * emits `{ "tool": "web_football", "params": { ... } }` as plain text instead of native `tool_calls`.
 * NEVER recovers write, messaging, file, app-launch, or shell tools!
 */
export function extractSafeReadOnlyToolCall(text = '') {
  const s = String(text ?? '').trim()
  if (!s) return null
  const unfenced = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
  const jsonStart = unfenced.indexOf('{')
  const jsonEnd = unfenced.lastIndexOf('}')
  if (jsonStart === -1 || jsonEnd <= jsonStart) return null
  const slice = unfenced.slice(jsonStart, jsonEnd + 1)
  if (slice.length > 1500) return null
  let obj
  try {
    obj = JSON.parse(slice)
  } catch {
    return null
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const name = obj.tool ?? obj.tool_name ?? obj.name ?? obj.function
  if (typeof name !== 'string' || !SAFE_READONLY_RECOVERY_TOOLS.has(name.trim())) return null
  const rawArgs = obj.params ?? obj.parameters ?? obj.arguments ?? obj.args ?? {}
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return null
  return {
    id: `ro_recover_${Date.now().toString(36)}`,
    name: name.trim(),
    arguments: rawArgs,
    recoveredFromText: true,
  }
}

export function detectTextualToolCallMarkup(text = '') {
  const s = String(text ?? '')
  if (/<\s*\/?\s*tool_call\b|<\s*function\s*=|<\s*parameter\s*=/i.test(s)) return true
  if (/\{\s*"(?:tool|tool_name|function|name)"\s*:\s*"(?:system|shell|bash|cmd|powershell|telegram_send_message|telegram_delete_message|telegram_edit_message|telegram_prepare_message|telegram_call|powershell_diag|powershell_run_approved|gmail_read_inbox|gmail_read_message|gmail_send_email|gmail_mark_read|open_approved_app|close_approved_app|open_approved_url|browser_close|browser_media_control|youtube_search_and_play|youtube_stop_playback|web_currency|web_speedtest|web_football|web_weather|web_news_search|create_and_open_document|win_[a-z_]+|workspace_[a-z_]+|system_info)"/i.test(s)) {
    return true
  }
  if (/"cmd"\s*:\s*"[^"]*(?:taskkill|rm\s+-rf|del\s+\/|shutdown)/i.test(s)) {
    return true
  }
  if (/\{\s*"(?:contact|contact_name|recipient)"\s*:\s*"[^"]+"\s*,\s*"message"\s*:/i.test(s)) {
    return true
  }
  return false
}

/** Normalize Telegram recipient parameter aliases (`contact_name`, `recipient`) -> canonical `contact`. */
export function canonicalizeTelegramToolArgs(name, rawArgs) {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return rawArgs
  if (name !== 'telegram_send_message' && name !== 'telegram_prepare_message') return rawArgs
  const out = { ...rawArgs }
  if (!out.contact || (typeof out.contact === 'string' && !out.contact.trim())) {
    const alias = out.contact_name ?? out.recipient
    if (typeof alias === 'string' && alias.trim()) {
      out.contact = alias.trim()
    }
  }
  delete out.contact_name
  delete out.recipient
  return out
}

/**
 * Validate one native structured tool call against ToolRegistry allowlist & required schema fields.
 * Never executes unregistered tools or malformed `_raw` argument payloads.
 */
export function validateStructuredToolCall(call, toolRegistry) {
  if (!call || typeof call !== 'object' || typeof call.name !== 'string' || !call.name.trim()) {
    return { ok: false, code: 'invalid_tool_call', error: 'Vosita chaqiruvi nomi yaroqsiz.' }
  }
  const def = toolRegistry?.tools?.get?.(call.name)
  if (!def) {
    return { ok: false, code: 'unregistered_tool', error: `Ro‘yxatda bo‘lmagan vosita bloklandi: "${call.name}".` }
  }
  if (!call.arguments || typeof call.arguments !== 'object' || Array.isArray(call.arguments)) {
    return { ok: false, code: 'invalid_tool_args', error: `"${call.name}" parametrlari obyekt formatida emas.` }
  }
  const normalizedArgs = canonicalizeTelegramToolArgs(call.name, call.arguments)
  if (Object.prototype.hasOwnProperty.call(normalizedArgs, '_raw')) {
    return { ok: false, code: 'malformed_tool_args', error: `"${call.name}" parametrlari JSON sifatida yaroqsiz.` }
  }
  const reqFields = Array.isArray(def.parameters?.required) ? def.parameters.required : []
  for (const field of reqFields) {
    const val = normalizedArgs[field]
    if (val === undefined || val === null || (typeof val === 'string' && !val.trim())) {
      return {
        ok: false,
        code: 'missing_required_param',
        error: `"${call.name}" uchun majburiy "${field}" parametri yetishmayapti.`,
      }
    }
  }
  return { ok: true, id: call.id || `call_${Date.now().toString(36)}`, name: call.name, arguments: normalizedArgs }
}

/** Lightweight multilingual intent classification for telemetry & task history. */
export function detectIntent(text) {
  return detectMultilingualIntent(text)
}

function levenshteinDistance(a, b) {
  const s = String(a ?? '').toLowerCase()
  const t = String(b ?? '').toLowerCase()
  const m = s.length
  const n = t.length
  if (!m) return n
  if (!n) return m
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = 0; i <= m; i++) dp[i][0] = i
  for (let j = 0; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
    }
  }
  return dp[m][n]
}

const CYR_TO_LAT_MAP = {
  а: 'a', б: 'b', в: 'v', г: 'g', ғ: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j',
  з: 'z', и: 'i', й: 'y', к: 'k', қ: 'q', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ў: 'o', ф: 'f', х: 'x', ҳ: 'h',
  ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya',
}

function foldContactName(raw) {
  let out = ''
  for (const ch of String(raw ?? '').toLowerCase()) {
    out += Object.prototype.hasOwnProperty.call(CYR_TO_LAT_MAP, ch) ? CYR_TO_LAT_MAP[ch] : ch
  }
  return out
    .replace(/ı/g, 'i')
    .replace(/ş/g, 'sh')
    .replace(/ç/g, 'ch')
    .replace(/ğ/g, 'g')
    .replace(/[^a-z0-9]+/g, '')
}

export function matchKnownRecipientFuzzy(spoken, candidates = []) {
  const q = foldContactName(spoken)
  if (q.length < 7) return null
  const scored = []
  const seen = new Set()
  for (const raw of candidates) {
    const name = String(raw ?? '').trim()
    if (!name) continue
    const norm = foldContactName(name)
    if (!norm || seen.has(norm) || norm.length < 7) continue
    seen.add(norm)
    const dist = levenshteinDistance(q, norm)
    const maxLen = Math.max(q.length, norm.length)
    const sim = 1 - dist / maxLen
    // Tight guard for medium names (7..11 chars: dist<=2, sim>=0.80);
    // slightly wider strictly-unique guard for long compound names (>=12 chars: dist<=3, sim>=0.75)
    // so fast Uzbek STT merges like "Kosmika sherik" -> "Kozim aka SHERIK" resolve accurately!
    const okMatch = maxLen >= 12 ? (dist <= 3 && sim >= 0.75) : (dist <= 2 && sim >= 0.8)
    if (okMatch) scored.push({ name, dist, sim })
  }
  if (scored.length === 0) return null
  if (scored.length === 1) return scored[0]
  // Prefer a strictly unique closest match (lowest edit distance, no tie at the minimum).
  scored.sort((a, b) => a.dist - b.dist || b.sim - a.sim)
  if (scored[0].dist < scored[1].dist) return scored[0]
  return null
}

export class AgentOrchestrator {
  constructor({
    router,
    memory,
    toolRegistry,
    systemPrompt = '',
    allowWrites = false,
    defaultLanguage = 'uz-Latn',
    allowLanguageSwitch = true,
    useUzbekPrompt = false,
    fastLocalRouting = true,
    maxSteps = 6,
    maxExecutionMs = 60_000,
    telegramContactsLoader = listTelegramContactsMtproto,
  }) {
    this.router = router
    this.memory = memory
    this.toolRegistry = toolRegistry
    this.systemPrompt = systemPrompt
    this.allowWrites = Boolean(allowWrites)
    this.defaultLanguage = defaultLanguage
    this.allowLanguageSwitch = Boolean(allowLanguageSwitch)
    this.useUzbekPrompt = Boolean(useUzbekPrompt)
    this.fastLocalRouting = Boolean(fastLocalRouting)
    this.maxSteps = maxSteps
    this.maxExecutionMs = maxExecutionMs
    this.telegramContactsLoader = telegramContactsLoader
  }

  async _tryResolveFuzzyContact({ contact, signal }) {
    if (foldContactName(contact).length < 7) return null
    const lastVerified = this.memory.getLastVerifiedTelegramRecipient?.()
    const memCandidates = lastVerified?.contact && !lastVerified.isSelfChat ? [lastVerified.contact] : []
    const memHit = matchKnownRecipientFuzzy(contact, memCandidates)
    if (memHit && memHit.name.toLowerCase() !== String(contact).toLowerCase()) return memHit
    if (memHit) return null // Already matches verified recipient exactly.
    if (typeof this.telegramContactsLoader !== 'function') return null
    const tgContacts = await this.telegramContactsLoader({ signal }).catch(() => [])
    const tgCandidates = []
    for (const c of Array.isArray(tgContacts) ? tgContacts : []) {
      if (typeof c === 'string') {
        tgCandidates.push(c)
      } else if (c && typeof c === 'object') {
        if (c.name) tgCandidates.push(c.name)
        if (c.username) tgCandidates.push(c.username)
      }
    }
    const tgHit = matchKnownRecipientFuzzy(contact, tgCandidates)
    if (tgHit && tgHit.name.toLowerCase() !== String(contact).toLowerCase()) return tgHit
    return null
  }

  async _executeTelegramSend({
    contact,
    message,
    isGroupOrBulk = false,
    isSelfChat = false,
    notePrefix = '',
    _fgRetried = false,
    _fuzzyTried = false,
    onEvent,
    signal,
  }) {
    let targetContact = contact
    let prefix = notePrefix
    // Fast pre-resolution against memory + cached real MTProto contact list (0 ms once warm!)
    // so voice typos like "Said Rasulov" -> "saydirasulov" or "Kozimaga sherik" -> "Kozim aka SHERIK"
    // succeed on the VERY FIRST Telegram Desktop search (2× faster, zero wasted typing!).
    if (!isSelfChat && !isGroupOrBulk && !_fuzzyTried && !prefix && foldContactName(targetContact).length >= 7) {
      const preHit = await this._tryResolveFuzzyContact({ contact: targetContact, signal })
      if (preHit) {
        prefix = preHit.dist > 0 ? `Ovozli nom aniqlashtirildi (${preHit.name}). ` : ''
        targetContact = preHit.name
        _fuzzyTried = true
      }
    }

    onEvent?.({ type: 'tool', name: 'telegram_send_message' })
    const outcome = await this.toolRegistry.execute(
      'telegram_send_message',
      {
        contact: targetContact,
        message,
        isGroupOrBulk: Boolean(isGroupOrBulk),
        isSelfChat: Boolean(isSelfChat),
      },
      { signal },
    )
    const d = outcome?.data ?? {}
    if (outcome?.verified) {
      this.memory.setLastVerifiedTelegramRecipient?.({
        contact: targetContact,
        isSelfChat: Boolean(isSelfChat),
        verified: true,
        deliveryStatus: 'DELIVERED_VERIFIED',
      })
      this.memory.setLastSentTelegramMessage?.({
        contact: targetContact,
        isSelfChat: Boolean(isSelfChat),
        message,
        messageType: /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u.test(message) ? 'emoji' : 'text',
        verified: true,
      })
      return {
        text: `${prefix}Telegram orqali ${targetContact}ga "${message}" xabari yuborildi va tasdiqlandi.`,
        spokenText: 'Telegram xabari yuborildi, boshliq.',
        tools: ['telegram_send_message'],
        taskState: TASK_STATES.COMPLETED,
        deliveryStatus: 'DELIVERED_VERIFIED',
        windowStatus: d.windowStatus ?? 'WINDOW_READY',
        verified: true,
      }
    }
    const ws = d.windowStatus ?? 'FAILED'
    const code = d.code ?? ''

    // Safe single idempotent retry when Windows temporarily denied focus/tray restore
    // BEFORE any text was typed or Enter was pressed (duplicate send is impossible!).
    if (
      !_fgRetried &&
      !signal?.aborted &&
      (code === 'tray_restore_failed' || code === 'foreground_activation_denied' || code === 'focus_lost')
    ) {
      await new Promise((r) => setTimeout(r, 350))
      await this.toolRegistry.execute('open_approved_app', { app: 'Telegram' }, { signal }).catch(() => null)
      await new Promise((r) => setTimeout(r, 250))
      return await this._executeTelegramSend({
        contact: targetContact,
        message,
        isGroupOrBulk,
        isSelfChat,
        notePrefix: prefix,
        _fgRetried: true,
        _fuzzyTried,
        onEvent,
        signal,
      })
    }

    // Backup post-failure fuzzy recovery (e.g. if a contact was missed or exact search failed)
    if (!isSelfChat && !isGroupOrBulk && code === 'contact_not_found' && !_fuzzyTried) {
      const fuzzy = await this._tryResolveFuzzyContact({ contact: targetContact, signal })
      if (fuzzy) {
        return await this._executeTelegramSend({
          contact: fuzzy.name,
          message,
          isGroupOrBulk: false,
          isSelfChat: false,
          notePrefix: fuzzy.dist > 0 ? `Ovozli nom aniqlashtirildi (${fuzzy.name}). ` : prefix,
          _fgRetried,
          _fuzzyTried: true,
          onEvent,
          signal,
        })
      }
    }
    if (!isSelfChat && !isGroupOrBulk && message && (code === 'contact_not_found' || code === 'ambiguous_contact')) {
      this.memory.setPendingTelegramClarification?.({
        message,
        contact: null,
        isSelfChat: false,
        reason: 'missing_recipient',
      })
    }
    const safeErr = outcome?.error || d?.error || d?.note || `Telegram xabari yuborilmadi (${ws}).`
    return {
      text: safeErr,
      tools: ['telegram_send_message'],
      taskState: TASK_STATES.FAILED,
      deliveryStatus: d.deliveryStatus ?? 'FAILED',
      windowStatus: ws,
      verified: false,
      error: safeErr,
    }
  }

  /**
   * Fast deterministic routing for crystal-clear simple intents — eliminates
   * multi-second cloud LLM round-trips while keeping full honesty & verification.
   */
  async _tryFastLocalRoute({ langTurn, taskId = null, transition = null, onEvent, signal }) {
    if (!this.fastLocalRouting || !this.useUzbekPrompt) return null
    if (signal?.aborted) return null
    const { intent, extractedParameters: p, ambiguityStatus, clarificationQuestion, outputLanguage } = langTurn
    const isEn = outputLanguage === 'en'
    const isRu = outputLanguage === 'ru'

    // 0. Pending Telegram clarification continuation (5-min TTL, merges original message + new recipient!).
    // 0a0. Explicit confirmation / cancellation for a pending Gmail send draft (NEVER auto-send!).
    const pendingEmail = this.memory.getPendingEmailDraft?.()
    if (pendingEmail && this.toolRegistry) {
      const rawTrim = String(langTurn.rawTranscript ?? '').trim()
      if (/^\s*(?:yo['’`ʻ]?q|bekor|bekor\s+qil|yuborma|cancel|no|нет|отмена)[\s.!]*$/iu.test(rawTrim)) {
        this.memory.clearPendingEmailDraft?.()
        return {
          text: 'Gmail xatini yuborish bekor qilindi.',
          spokenText: 'Xat yuborish bekor qilindi.',
          tools: [],
          taskState: TASK_STATES.CANCELLED,
          verified: false,
        }
      }
      if (/^\s*(?:ha|xa|ha,?\s*yubor\w*|xa,?\s*yubor\w*|yubor\w*|tasdiq\w*|roziman|mayli|ok|yes|send|да|отправляй)[\s.!]*$/iu.test(rawTrim)) {
        this.memory.clearPendingEmailDraft?.()
        onEvent?.({ type: 'tool', name: 'gmail_send_email' })
        const outcome = await this.toolRegistry.execute(
          'gmail_send_email',
          {
            fromAccount: pendingEmail.fromAccount,
            to: pendingEmail.to,
            subject: pendingEmail.subject,
            body: pendingEmail.body,
            inReplyTo: pendingEmail.inReplyTo,
            references: pendingEmail.references,
            threadId: pendingEmail.threadId,
          },
          { signal, ownerConfirmedEmail: true },
        )
        const d = outcome?.data ?? {}
        if (outcome?.ok && outcome?.verified) {
          return {
            text: `Xat ${d.from || pendingEmail.fromAccount || 'Gmail'} akkauntidan ${pendingEmail.to} manziliga yuborildi va tasdiqlandi.\nMavzu: ${pendingEmail.subject}`,
            spokenText: `Xat ${pendingEmail.to} manziliga yuborildi, boshliq.`,
            tools: ['gmail_send_email'],
            taskState: TASK_STATES.COMPLETED,
            verified: true,
          }
        }
        const safeErr = sanitizeUserFacingMessage(outcome?.error || d.error || 'Xat yuborilmadi.')
        return {
          text: `Xat yuborilmadi: ${safeErr}`,
          spokenText: 'Xat yuborilmadi.',
          tools: ['gmail_send_email'],
          taskState: TASK_STATES.FAILED,
          verified: false,
          error: safeErr,
        }
      }
    }

    // 0a0b. Explicit confirmation / cancellation for bulk Gmail mark-all-read!
    const pendingMarkRead = this.memory.getPendingEmailMarkRead?.()
    if (pendingMarkRead && this.toolRegistry) {
      const rawTrim = String(langTurn.rawTranscript ?? '').trim()
      if (/^\s*(?:yo['’`ʻ]?q|bekor|bekor\s+qil|cancel|no|нет|отмена)[\s.!]*$/iu.test(rawTrim)) {
        this.memory.clearPendingEmailMarkRead?.()
        return {
          text: 'Xatlarni o‘qilgan deb belgilash bekor qilindi.',
          spokenText: 'Bekor qilindi.',
          tools: [],
          taskState: TASK_STATES.CANCELLED,
          verified: false,
        }
      }
      if (/^\s*(?:ha|xa|ha,?\s*belgila\w*|xa,?\s*belgila\w*|belgila\w*|tasdiq\w*|roziman|mayli|ok|yes|да)[\s.!]*$/iu.test(rawTrim)) {
        this.memory.clearPendingEmailMarkRead?.()
        onEvent?.({ type: 'tool', name: 'gmail_mark_read' })
        const outcome = await this.toolRegistry.execute(
          'gmail_mark_read',
          { account: pendingMarkRead.account },
          { signal, ownerConfirmedEmail: true },
        )
        const d = outcome?.data ?? {}
        if (outcome?.ok && outcome?.verified) {
          const perAcc = (d.results ?? []).map((r) => `• ${r.email}: ${r.markedCount} ta xat o‘qilgan deb belgilandi`).join('\n')
          return {
            text: `Tayyor! Jami ${d.totalMarked ?? 0} ta xat o‘qilgan deb belgilandi:\n${perAcc}`,
            spokenText: `Jami ${d.totalMarked ?? 0} ta xat o'qilgan deb belgilandi, boshliq.`,
            tools: ['gmail_mark_read'],
            taskState: TASK_STATES.COMPLETED,
            verified: true,
          }
        }
        const safeErr = sanitizeUserFacingMessage(
          d.code === 'gmail_modify_scope_missing'
            ? 'O‘qilgan deb belgilash uchun Gmail ruxsatini yangilash kerak: PowerShell’da "node .\\scripts\\setup-gmail-oauth.mjs" ni bir marta qayta ishga tushiring.'
            : ((d.results ?? []).find((r) => r.error)?.error || outcome?.error || 'Xatlarni o‘qilgan deb belgilab bo‘lmadi.'),
        )
        return {
          text: safeErr,
          spokenText: d.code === 'gmail_modify_scope_missing' ? 'Gmail ruxsatini bir marta yangilash kerak.' : 'Xatlarni belgilab bo‘lmadi.',
          tools: ['gmail_mark_read'],
          taskState: TASK_STATES.FAILED,
          verified: false,
          error: safeErr,
        }
      }
    }

    const pendingTg = this.memory.getPendingTelegramClarification?.()
    if (pendingTg && this.toolRegistry && intent !== 'capability_query' && intent !== 'memory_recall') {
      // NEVER let a stale missing_recipient clarification hijack a brand-new FULL command
      // like "saidrasulov kontaktiga alo deb yoz"! Clear stale pending and run the new turn.
      if (
        pendingTg.reason === 'missing_recipient' &&
        intent === 'telegram_send' &&
        langTurn.extractedParameters?.contact &&
        langTurn.extractedParameters?.message
      ) {
        this.memory.clearPendingTelegramClarification?.()
      } else if (pendingTg.reason === 'missing_recipient' && pendingTg.message) {
        const reply = extractBareRecipientReply(langTurn.rawTranscript)
        if (reply?.cancelled) {
          this.memory.clearPendingTelegramClarification?.()
          return {
            text: 'Telegram xabarini yuborish bekor qilindi.',
            tools: [],
            taskState: TASK_STATES.CANCELLED,
            verified: false,
          }
        }
        if (reply?.isBulk) {
          this.memory.clearPendingTelegramClarification?.()
          return {
            text: 'Xavfsizlik siyosati bo‘yicha guruh yoki ommaviy xabar yuborish avtomatik bajarilmaydi. Aniq bitta kontakt nomini ayting.',
            tools: [],
            taskState: TASK_STATES.FAILED,
            verified: false,
            error: 'Bulk recipient blocked.',
          }
        }
        let targetContact = reply?.contact ?? null
        let targetSelf = Boolean(reply?.isSelfChat)
        let notePrefix = ''
        if (reply?.useLastRecipient) {
          const last = this.memory.getLastVerifiedTelegramRecipient?.()
          if (last?.contact) {
            targetContact = last.contact
            targetSelf = Boolean(last.isSelfChat)
            notePrefix = `Oxirgi tasdiqlangan kontakt (${targetContact}) tanlandi. `
          } else {
            return {
              text: `Oxirgi tasdiqlangan Telegram kontakti topilmadi. "${pendingTg.message}" xabarini kimga yuboray?`,
              tools: [],
              taskState: TASK_STATES.NEEDS_CLARIFICATION,
              needsClarification: true,
              verified: false,
            }
          }
        }
        if (targetContact) {
          // Clear BEFORE dispatch so a duplicate/follow-up turn can NEVER resend the same pending message!
          this.memory.clearPendingTelegramClarification?.()
          return await this._executeTelegramSend({
            contact: targetContact,
            message: pendingTg.message,
            isSelfChat: targetSelf,
            notePrefix,
            onEvent,
            signal,
          })
        }
      } else if (pendingTg.reason === 'missing_message' && pendingTg.contact) {
        const rawTrim = String(langTurn.rawTranscript ?? '').trim()
        if (/^\s*(?:bekor\s+qil|bekor|yo['’`ʻ]?q|to['’`ʻ]?xtat|cancel|stop|отмена|нет)[\s.!]*$/iu.test(rawTrim)) {
          this.memory.clearPendingTelegramClarification?.()
          return {
            text: 'Telegram xabarini yuborish bekor qilindi.',
            tools: [],
            taskState: TASK_STATES.CANCELLED,
            verified: false,
          }
        }
        const looksLikeQuestion = /[?؟]/.test(rawTrim) || /(?:madimi|dimi|mikan|bormi|yo['ʼʻ’`]?qmi|kerakmi|mumkinmi|to['ʼʻ’`]?g['ʼʻ’`]?rimi)[\s.!]*$/iu.test(rawTrim)
        if (looksLikeQuestion || intent === 'telegram_inbox_check') {
          this.memory.clearPendingTelegramClarification?.()
        } else if (rawTrim && rawTrim.length <= 400 && intent === 'conversation') {
          this.memory.clearPendingTelegramClarification?.()
          return await this._executeTelegramSend({
            contact: pendingTg.contact,
            message: rawTrim,
            isSelfChat: Boolean(pendingTg.isSelfChat),
            onEvent,
            signal,
          })
        }
      } else if (pendingTg.reason === 'missing_delete_message' && pendingTg.contact) {
        const rawTrim = String(langTurn.rawTranscript ?? '').trim()
        if (/^\s*(?:bekor\s+qil|bekor|yo['’`ʻ]?q|to['’`ʻ]?xtat|cancel|stop|отмена|нет)[\s.!]*$/iu.test(rawTrim)) {
          this.memory.clearPendingTelegramClarification?.()
          return {
            text: 'Telegram xabarini o‘chirish bekor qilindi.',
            tools: [],
            taskState: TASK_STATES.CANCELLED,
            verified: false,
          }
        }
        const cleanedMsg = rawTrim
          .replace(/^["'“”«»]+|["'“”«»]+$/g, '')
          .replace(/\s+(?:xabar(?:i|ini|imni|ni)|сообщени\w*|message)(?:\s+ham)?(?:\s+o['ʼʻ’`]?chir\w*)?[\s.!]*$/iu, '')
          .replace(/^(?:\d{1,2}:\d{2}\s+(?:da|dagi)\s+)/iu, '')
          .replace(/^(?:(?:yozgan|yuborgan|yuborilgan|yozilgan)\s+)+/iu, '')
          .trim()
        if (cleanedMsg && cleanedMsg.length <= 200 && !/[?؟]/.test(cleanedMsg)) {
          this.memory.clearPendingTelegramClarification?.()
          const scope = pendingTg.scope === 'for_me' ? 'for_me' : 'for_everyone'
          onEvent?.({ type: 'tool', name: 'telegram_delete_message' })
          const del = await this.toolRegistry.execute(
            'telegram_delete_message',
            {
              contact: pendingTg.contact,
              message: cleanedMsg,
              messageType: 'text',
              scope,
              count: 1,
              isSelfChat: Boolean(pendingTg.isSelfChat),
            },
            { signal },
          )
          if (del?.ok && del?.verified) {
            const okMsg = scope === 'for_everyone'
              ? 'Xabarni siz va qabul qiluvchi uchun o‘chirdim.'
              : 'Xabarni faqat sizning Telegramingizdan o‘chirdim.'
            return { text: okMsg, spokenText: okMsg, tools: ['telegram_delete_message'], taskState: TASK_STATES.COMPLETED, verified: true }
          }
          const failMsg = scope === 'for_everyone'
            ? 'Xabarni ikkala tomon uchun o‘chira olmadim. Telegram bu amalni tasdiqlamadi.'
            : 'Xabarni o‘chira olmadim. Telegram bu amalni tasdiqlamadi.'
          return {
            text: failMsg,
            spokenText: failMsg,
            tools: ['telegram_delete_message'],
            taskState: TASK_STATES.FAILED,
            verified: false,
            error: sanitizeUserFacingMessage(del?.error || del?.data?.error || failMsg),
          }
        }
      }
    }

    // 0. Instant bare wake-word acknowledgement (< 2 ms, zero LLM call, zero repeated "Salom").
    if (intent === 'wake_word' && ambiguityStatus === 'clear') {
      const wakeMsg = isEn ? 'Listening, boss.' : isRu ? 'Слушаю, босс.' : 'Eshitaman, boshliq.'
      return {
        text: wakeMsg,
        spokenText: wakeMsg,
        tools: [],
      }
    }

    // 0b. Deterministic Uzbek wellbeing answer (< 1 ms, zero LLM spelling typos like "Yaximan"!).
    if (intent === 'wellbeing') {
      const msg = isEn
        ? 'I am doing well, thank you. How are you, boss?'
        : isRu
          ? 'Хорошо, спасибо. Как вы, босс?'
          : 'Yaxshiman, rahmat. Siz-chi, boshliq?'
      return {
        text: msg,
        spokenText: msg,
        tools: [],
      }
    }

    // 0c. Persistent browser preference ("Google Chrome'dan foydalan, Edge'dan emas").
    if (intent === 'set_browser_preference') {
      const rawL = String(langTurn.rawTranscript ?? '').toLowerCase()
      const wantsChrome = /chrome|хром/.test(rawL) && !/(chrome['ʼ’`]?dan\s+emas|не\s+chrome)/.test(rawL)
      const wantsEdge = /\bedge\b|эдж/.test(rawL) && !/(edge['ʼ’`]?dan\s+emas|edge\s+emas|не\s+edge)/.test(rawL)
      const chosen = wantsChrome ? 'chrome' : wantsEdge ? 'edge' : 'chrome'
      this.memory.setPreference?.('preferredBrowser', chosen)
      const label = chosen === 'chrome' ? 'Google Chrome' : 'Microsoft Edge'
      const msg = isEn
        ? `Got it. I will use ${label} as the default browser.`
        : `Tushunarli, boshliq. Bundan buyon brauzer sifatida ${label}’dan foydalanaman.`
      return {
        text: msg,
        spokenText: msg,
        tools: [],
        verified: true,
        taskState: TASK_STATES.COMPLETED,
      }
    }

    // 0d. Graceful approved desktop app close (WM_CLOSE ONLY — never raw JSON taskkill /F!).
    //     Allows closing a JARVIS-opened T3 PowerShell window by its exact PID/HWND while protecting Bridge!
    if (intent === 'close_app' && this.toolRegistry) {
      const rawL = String(langTurn.rawTranscript ?? '').toLowerCase()
      const wantsManagedNew = /(yangisini\s+yop|hozir\s+ochgan|yangi\s+powershell\w*\s+yop|close\s+the\s+new\s+one)/i.test(rawL)
      const wantsFullExit = /(to['ʼʻ’`]?liq|toliq|butunlay|traydan|tray|to['ʼʻ’`]?ligicha|completely|quit)/i.test(rawL)
      const explicitApp =
        p.app ||
        (/telegram|телеграм/.test(rawL)
          ? 'telegram'
          : /powershell|повершел/.test(rawL)
            ? 'powershell'
            : /cursor|курсор/.test(rawL)
              ? 'cursor'
              : /notepad/.test(rawL)
                ? 'notepad'
                : /excel/.test(rawL)
                  ? 'excel'
                  : /word/.test(rawL)
                    ? 'word'
                    : /calculator/.test(rawL)
                      ? 'calculator'
                      : null)
      const managedWin = this.memory.getLatestManagedWindow?.(explicitApp) ?? (wantsManagedNew ? this.memory.getLatestManagedWindow?.() : null)
      const lastOpened = this.memory.projectContext?.lastAppOpened ?? null
      const appTarget = explicitApp || managedWin?.appId || lastOpened || null
      if (appTarget) {
        const isTgTarget = String(appTarget).toLowerCase() === 'telegram'
        const closeArgs = { app: appTarget, ...(wantsFullExit || isTgTarget ? { fullExit: true } : {}) }
        if (managedWin && managedWin.appId === String(appTarget).toLowerCase() && (wantsManagedNew || String(appTarget).toLowerCase() === 'powershell')) {
          closeArgs.targetPid = managedWin.pid
          if (managedWin.hwnd) closeArgs.targetHwnd = managedWin.hwnd
        }
        onEvent?.({ type: 'tool', name: 'close_approved_app' })
        const outcome = await this.toolRegistry.execute('close_approved_app', closeArgs, { signal })
        const d = outcome?.data ?? {}
        const label = d.displayName || appTarget
        if (outcome?.ok && d.closed) {
          if (closeArgs.targetPid) this.memory.removeManagedWindow?.(closeArgs.targetPid)
          if (lastOpened && String(lastOpened).toLowerCase() === String(appTarget).toLowerCase()) {
            this.memory.setProjectContext?.('lastAppOpened', null)
          }
          const msg = d.alreadyClosed ? `${label} allaqachon yopiq.` : `${label} to‘liq yopildi.`
          return { text: msg, spokenText: msg, tools: ['close_approved_app'], taskState: TASK_STATES.COMPLETED, verified: true }
        }
        if (outcome?.ok && d.hiddenToTray) {
          const msg = `${label} oynasi yashirildi, lekin jarayon hali tray’da ishlayapti.`
          return {
            text: msg,
            spokenText: msg,
            tools: ['close_approved_app'],
            taskState: wantsFullExit ? TASK_STATES.PARTIAL_SUCCESS : TASK_STATES.COMPLETED,
            verified: !wantsFullExit,
          }
        }
        const cleanErr = sanitizeUserFacingMessage(outcome?.error || d.error || `${label} yopilmadi.`)
        return {
          text: cleanErr,
          spokenText: `${label} dasturini yopa olmadim.`,
          tools: ['close_approved_app'],
          taskState: TASK_STATES.FAILED,
          verified: false,
          error: cleanErr,
        }
      }
    }

    // 0d2. Unified Telegram contact+message parser for BOTH edit and delete (handles kontaktidagi,
    //      kontaktiga, chatidagi, dagi, ga, telegramdan, endi, yozgan, yozilgan, yuborgan, quotes, etc.).
    const stripOuterQuotes = (s) => String(s ?? '').trim().replace(/^["“‘']+|["”’']+$/g, '').trim()
    const stripTgLeadFillers = (s) => {
      let out = stripOuterQuotes(s)
      for (let i = 0; i < 6; i++) {
        const next = out
          .replace(/^(?:(?:endi|hozir|hozirgi|keyin|boya|boyagi|oxirgi|so['ʼʻ’`]?nggi|avvalgi|oldingi|haligi|mana\s+shu|manashu|shu|o['ʼʻ’`]?sha|men|sen|biz|xo['ʼʻ’`]?p|xop|yaxshi|ajoyib|iltimos|mayli|bo['ʼʻ’`]?ldi|boldi|jarvis|энди|ҳозир|кейин|илтимос|яхши)[,:\s]+)+/iu, '')
          .replace(/^(?:telegram(?:['ʼʻ’`]?(?:da|dan|ga|ni))?|телеграм[а-яёўқғҳ]*)(?:\s+(?:dasturi\w*|ilovasi\w*|orqali|орқали|ochib|och))?[,:\s]+/iu, '')
          .replace(/^(?:\d{1,2}:\d{2}\s+(?:da|dagi)\s+)/iu, '')
          .replace(/^(?:(?:yozgan|yuborgan|jo['ʼʻ’`]?natgan|yuborilgan|yozilgan)(?:\s+|$))+/iu, '')
          .trim()
        if (next === out) break
        out = next
      }
      return stripOuterQuotes(out)
    }
    const splitTelegramContactAndMessage = (rawSpan) => {
      let span = stripTgLeadFillers(rawSpan)
      let extractedContact = null
      // 1. "<contact> kontaktidagi/kontaktiga/chatidagi/chatiga/kontaktidan <msg>"
      const kwMatch = /^(.+?)\s+(?:kontaktidagi|kontaktiga|kontaktinga|kontaktidan|chatidagi|chatiga|chatidan|контактдаги|контактга|чатдаги|чатга)\s+(.+)$/iu.exec(span)
      if (kwMatch) {
        extractedContact = stripTgLeadFillers(kwMatch[1])
        span = stripTgLeadFillers(kwMatch[2])
      } else {
        // 2. "<contact>ga / <contact>dagi / <contact>'ga / <contact>'dagi <msg>"
        const sufMatch = /^(.+?)(?:['ʼʻ’`]?(?:dagi|dan|ga)|даги|дан|га)\s+(.+)$/iu.exec(span)
        if (sufMatch) {
          extractedContact = stripTgLeadFillers(sufMatch[1])
          span = stripTgLeadFillers(sufMatch[2])
        }
      }
      // Clean residual fillers inside extracted contact (e.g. "telegramdan saydirasulov" -> "saydirasulov").
      if (extractedContact) {
        extractedContact = stripTgLeadFillers(extractedContact)
          .replace(/\s+(?:kontakt|chat|контакт|чат)\w*$/iu, '')
          .trim() || null
      }
      return { contact: extractedContact, message: stripTgLeadFillers(span) }
    }
    const genericMsgRefRe = /^(?:oxirgi|so['ʼʻ’`]?nggi|avvalgi|oldingi|bu|shu|o['ʼʻ’`]?sha|uni|xabar|xabarni|xabarimni|yozgan|yuborgan|yozilgan|yuborilgan|hozirgi|boyagi)$/iu

    if (intent === 'telegram_edit' && this.toolRegistry) {
      const raw = String(langTurn.rawTranscript ?? '')
      const lastSent = this.memory.getLastSentTelegramMessage?.() ?? null
      const pairMatch =
        /(?:^|\s)(.+?)\s+xabar(?:i|ini|imni|ni)\s+(.+?)(?:\s+deb|\s+ga|ga)\s+(?:o['ʼʻ’`]?zgartir|tahrir)/i.exec(raw) ||
        /(?:^|\s)(.+?)\s+xabar(?:i|ini|imni|ni)\s+(.+?)\s+deb\s*[.!?]*$/iu.exec(raw)
      const split = pairMatch ? splitTelegramContactAndMessage(pairMatch[1]) : { contact: null, message: '' }
      const beforeEdit = pairMatch ? raw.slice(0, pairMatch.index) : raw
      const contactMatch = !pairMatch ? /([A-Za-zА-Яа-яЎўҚқҒғҲҳ0-9_.-]+)(?:['ʼʻ’`]?(?:dagi|ga)|даги|га)\b/i.exec(beforeEdit) : null
      const contact = split.contact || p.contact || (contactMatch ? contactMatch[1].trim() : null) || lastSent?.contact || this.memory.getLastVerifiedTelegramRecipient?.()?.contact || null
      const oldMessage = (split.message && !genericMsgRefRe.test(split.message) ? split.message : null) || lastSent?.message || null
      const rawNew = pairMatch ? stripOuterQuotes(pairMatch[2]) : (p.message || '')
      let newMessage = rawNew
        .replace(/^(?:(?:tahrir(?:la|lab)?|o['ʼʻ’`]?zgartir(?:ib)?|ozgartir(?:ib)?)\s+)+/iu, '')
        .replace(/\s+deb$/iu, '')
        .trim()
      if (oldMessage) {
        const escOld = oldMessage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        newMessage = newMessage
          .replace(new RegExp(`^${escOld}\\s+xabar(?:i|ini|imni|ni)\\s+(?=\\S)`, 'iu'), '')
          .trim()
      }
      // Also strip a repeated "<word> xabari <newText>" when user re-states the old word before the new value.
      newMessage = newMessage
        .replace(/^[\p{L}\d_.-]+\s+xabar(?:i|ini|imni|ni)\s+(?=\S)/iu, '')
        .trim() || null
      if (!contact || !oldMessage || !newMessage) {
        const msg = 'Qaysi xabarni qanday matnga o‘zgartiray? Aniq ayting.'
        return { text: msg, spokenText: msg, tools: [], taskState: TASK_STATES.NEEDS_CLARIFICATION, needsClarification: true, verified: false }
      }
      onEvent?.({ type: 'tool', name: 'telegram_edit_message' })
      const edited = await this.toolRegistry.execute(
        'telegram_edit_message',
        { contact, oldMessage, newMessage, isSelfChat: Boolean(p.isSelfChat || lastSent?.isSelfChat) },
        { signal },
      )
      if (edited?.ok && edited?.verified) {
        this.memory.setLastSentTelegramMessage?.({ contact, isSelfChat: Boolean(p.isSelfChat || lastSent?.isSelfChat), message: newMessage, verified: true })
        const okMsg = 'Xabar tahrirlandi.'
        return { text: okMsg, spokenText: okMsg, tools: ['telegram_edit_message'], taskState: TASK_STATES.COMPLETED, verified: true }
      }
      const failMsg = 'Xabarni tahrirlash tasdiqlanmadi.'
      return {
        text: failMsg,
        spokenText: failMsg,
        tools: ['telegram_edit_message'],
        taskState: TASK_STATES.FAILED,
        verified: false,
        error: sanitizeUserFacingMessage(edited?.error || failMsg),
      }
    }

    // 0e. Telegram Delete for Everyone / Send-then-Delete pipeline (never conflates for_me vs for_everyone!).
    if (intent === 'telegram_delete' && this.toolRegistry) {
      const raw = String(langTurn.rawTranscript ?? '')
      const lowerR = raw.toLowerCase()
      const lastSent = this.memory.getLastSentTelegramMessage?.() ?? null
      const scope = /(faqat\s+o['ʼʻ’`]?zim\s+uchun|for\s+me|только\s+для\s+себя)/i.test(lowerR) ? 'for_me' : 'for_everyone'
      const wantsHeart = /(qizil\s+yurakcha|yurakcha|❤️)/i.test(lowerR)
      const countMatch = /\b([1-5])\s*ta\b/i.exec(lowerR)
      const heartCount = countMatch ? Number(countMatch[1]) : 1
      const wantsSendFirst = /(yubor\s+va|yuborib|jo['ʼʻ’`]?nat\s+va)/i.test(lowerR)
      const quoteMsgMatch = /(?:^|\s)(.+?)\s+xabar(?:i|ini|imni|ni)(?:\s+ham)?\s+(?:ikkala|ikki\s+tomon|faqat|o['ʼʻ’`]?chir|ochir|удалить|удали|delete)/i.exec(raw)
      const split = quoteMsgMatch ? splitTelegramContactAndMessage(quoteMsgMatch[1]) : { contact: null, message: '' }
      const beforeDel = quoteMsgMatch ? raw.slice(0, quoteMsgMatch.index) : raw
      const contactMatch = !quoteMsgMatch ? /([A-Za-zА-Яа-яЎўҚқҒғҲҳ0-9_.-]+)(?:['ʼʻ’`]?(?:dagi|ga)|даги|га)\b/i.exec(beforeDel) : null
      const contact = split.contact || p.contact || (contactMatch ? contactMatch[1].trim() : null) || lastSent?.contact || this.memory.getLastVerifiedTelegramRecipient?.()?.contact || null
      const msgBody = wantsHeart
        ? '❤️'.repeat(heartCount)
        : (split.message && !genericMsgRefRe.test(split.message) ? split.message : (lastSent?.message || p.message || null))

      if (!contact) {
        const msg = "Qaysi kontaktdagi xabarni o‘chiray? Aniq kontakt nomini ayting."
        return { text: msg, spokenText: msg, tools: [], taskState: TASK_STATES.NEEDS_CLARIFICATION, needsClarification: true, verified: false }
      }
      if (!msgBody) {
        this.memory.setPendingTelegramClarification?.({
          contact,
          isSelfChat: Boolean(p.isSelfChat),
          scope,
          reason: 'missing_delete_message',
          taskId,
        })
        const msg = "Qaysi aniq xabarni o‘chiray? Xabar matni yoki turini ayting."
        return { text: msg, spokenText: msg, tools: [], taskState: TASK_STATES.NEEDS_CLARIFICATION, needsClarification: true, verified: false }
      }

      if (wantsSendFirst) {
        onEvent?.({ type: 'tool', name: 'telegram_send_message' })
        const sent = await this.toolRegistry.execute(
          'telegram_send_message',
          { contact, message: msgBody, isSelfChat: Boolean(p.isSelfChat) },
          { signal },
        )
        if (!sent?.ok || !sent?.verified) {
          const cleanErr = sanitizeUserFacingMessage(sent?.error || sent?.data?.error || 'Xabar yuborilmadi.')
          return {
            text: `Xabar yuborilmagani uchun o‘chirish bajarilmadi: ${cleanErr}`,
            spokenText: 'Xabar yuborilmagani uchun o‘chirish bajarilmadi.',
            tools: ['telegram_send_message'],
            taskState: TASK_STATES.FAILED,
            verified: false,
            error: cleanErr,
          }
        }
      }

      onEvent?.({ type: 'tool', name: 'telegram_delete_message' })
      const del = await this.toolRegistry.execute(
        'telegram_delete_message',
        {
          contact,
          message: msgBody,
          messageType: wantsHeart ? 'emoji' : 'text',
          scope,
          count: 1,
          isSelfChat: Boolean(p.isSelfChat),
        },
        { signal },
      )
      const dd = del?.data ?? {}
      const toolsUsed = wantsSendFirst ? ['telegram_send_message', 'telegram_delete_message'] : ['telegram_delete_message']
      if (del?.ok && del?.verified) {
        const okMsg = scope === 'for_everyone'
          ? (wantsHeart
              ? 'Yurakcha xabarini siz va qabul qiluvchi uchun o‘chirdim.'
              : 'Xabarni siz va qabul qiluvchi uchun o‘chirdim.')
          : 'Xabarni faqat sizning Telegramingizdan o‘chirdim.'
        return { text: okMsg, spokenText: okMsg, tools: toolsUsed, taskState: TASK_STATES.COMPLETED, verified: true }
      }
      if (wantsSendFirst) {
        const partMsg = wantsHeart
          ? 'Yurakcha xabarlari yuborildi, ammo ikkala tomon uchun o‘chirish tasdiqlanmadi.'
          : 'Xabar yuborildi, ammo ikkala tomon uchun o‘chirish tasdiqlanmadi.'
        return {
          text: partMsg,
          spokenText: partMsg,
          tools: toolsUsed,
          taskState: TASK_STATES.FAILED,
          verified: false,
          error: sanitizeUserFacingMessage(del?.error || dd.error || partMsg),
        }
      }
      const failMsg = scope === 'for_everyone'
        ? 'Xabarni ikkala tomon uchun o‘chira olmadim. Telegram bu amalni tasdiqlamadi.'
        : 'Xabarni o‘chira olmadim. Telegram bu amalni tasdiqlamadi.'
      return {
        text: failMsg,
        spokenText: failMsg,
        tools: toolsUsed,
        taskState: TASK_STATES.FAILED,
        verified: false,
        error: sanitizeUserFacingMessage(del?.error || dd.error || failMsg),
      }
    }

    // 0a. Instant real local time & date answer (< 1 ms, accurate to the second, zero false "To'xtatdim."!).
    if (intent === 'time_date_query') {
      const now = new Date()
      const hh = String(now.getHours()).padStart(2, '0')
      const mm = String(now.getMinutes()).padStart(2, '0')
      const uzDays = ['yakshanba', 'dushanba', 'seshanba', 'chorshanba', 'payshanba', 'juma', 'shanba']
      const uzMonths = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentyabr', 'oktyabr', 'noyabr', 'dekabr']
      const dayName = uzDays[now.getDay()]
      const monthName = uzMonths[now.getMonth()]
      const rawLowerT = String(langTurn.rawTranscript ?? '').toLowerCase()
      const isTomorrow = /ertaga|tomorrow|завтра/i.test(rawLowerT)
      const isYesterday = /kecha|yesterday|вчера/i.test(rawLowerT)
      const target = new Date(now.getTime())
      if (isTomorrow) target.setDate(target.getDate() + 1)
      else if (isYesterday) target.setDate(target.getDate() - 1)
      const tDayName = uzDays[target.getDay()]
      const tMonthName = uzMonths[target.getMonth()]
      const wantsDate = isTomorrow || isYesterday || /(sana|qaysi\s+kun|qaysi\s+oy|nechanchi|date|число|день)/i.test(rawLowerT)
      if (isEn) {
        const text = wantsDate
          ? `${isTomorrow ? 'Tomorrow' : isYesterday ? 'Yesterday' : 'Today'} is ${target.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}${!isTomorrow && !isYesterday ? `, ${hh}:${mm}` : ''}.`
          : `It is ${hh}:${mm}.`
        return { text, spokenText: text, tools: [], taskState: TASK_STATES.COMPLETED, verified: true }
      }
      if (isRu) {
        const text = wantsDate
          ? `${isTomorrow ? 'Завтра' : isYesterday ? 'Вчера' : 'Сегодня'} ${target.toLocaleDateString('ru-RU', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}${!isTomorrow && !isYesterday ? `, сейчас ${hh}:${mm}` : ''}.`
          : `Сейчас ${hh}:${mm}.`
        return { text, spokenText: text, tools: [], taskState: TASK_STATES.COMPLETED, verified: true }
      }
      const prefixUz = isTomorrow ? 'Ertaga' : isYesterday ? 'Kecha' : 'Bugun'
      const text = wantsDate
        ? `${prefixUz} ${tDayName}, ${target.getFullYear()}-yil ${target.getDate()}-${tMonthName}${!isTomorrow && !isYesterday ? `, soat ${hh}:${mm}` : ''}.`
        : `Hozir soat ${hh}:${mm}, boshliq.`
      return {
        text,
        spokenText: text,
        tools: [],
        taskState: TASK_STATES.COMPLETED,
        verified: true,
      }
    }

    // 0e1. Real read-only Telegram inbox / notification check (Windows Action Center + unread title badge!).
    if (intent === 'telegram_inbox_check') {
      this.memory.clearPendingTelegramClarification?.()
      if (this.toolRegistry) {
        onEvent?.({ type: 'tool', name: 'telegram_check_inbox' })
        const outcome = await this.toolRegistry.execute('telegram_check_inbox', {}, { signal })
        const d = outcome?.data ?? {}
        if (outcome?.ok && (d.source === 'telegram_mtproto' || d.notificationAccess === 'Allowed' || d.text)) {
          if (d.source === 'telegram_mtproto' && d.text) {
            return {
              text: d.text,
              spokenText: d.spokenText || d.text,
              tools: ['telegram_check_inbox'],
              taskState: TASK_STATES.COMPLETED,
              verified: Boolean(outcome.verified),
            }
          }
          const localized = formatTelegramInboxUz({
            telegramRunning: Boolean(d.telegramRunning),
            unreadBadge: d.unreadBadge ?? null,
            notificationAccess: d.notificationAccess || 'Unavailable',
            notifications: d.notifications || [],
            outputLanguage: langTurn.outputLanguage,
          })
          return {
            text: localized.text,
            spokenText: localized.spokenText,
            tools: ['telegram_check_inbox'],
            taskState: TASK_STATES.COMPLETED,
            verified: Boolean(outcome.verified),
          }
        }
        const failMsg = sanitizeUserFacingMessage(outcome?.error || d.error || 'Telegram bildirishnomalarini tekshirib bo‘lmadi.')
        return {
          text: failMsg,
          spokenText: isEn ? 'Could not check Telegram notifications.' : 'Telegram bildirishnomalarini tekshirib bo\'lmadi.',
          tools: ['telegram_check_inbox'],
          taskState: TASK_STATES.FAILED,
          verified: false,
          error: failMsg,
        }
      }
      const fallback = isEn
        ? 'Could not access Windows notifications to check Telegram right now.'
        : 'Hozir Windows bildirishnomalarini tekshirib bo‘lmadi.'
      return {
        text: fallback,
        spokenText: fallback,
        tools: [],
        taskState: TASK_STATES.COMPLETED,
        verified: false,
      }
    }

    // 0e1c. Start a Telegram Desktop voice or video call to ONE verified contact (NEVER bulk/group!).
    if (intent === 'telegram_call_query' && this.toolRegistry) {
      const parsed = extractTelegramCallRequest(langTurn.rawTranscript ?? '')
      if (parsed.isGroupOrBulk) {
        return {
          text: 'Guruh yoki kanalga qo‘ng‘iroq qilish xavfsizlik uchun bloklangan.',
          spokenText: 'Guruhga qongiroq qilib bolmaydi.',
          tools: [],
          taskState: TASK_STATES.FAILED,
          verified: false,
        }
      }
      let targetContact = parsed.contact
      let prefix = ''
      if (!targetContact) {
        return {
          text: parsed.callType === 'video'
            ? 'Kimga video qo‘ng‘iroq qilay? Kontakt nomini ayting.'
            : 'Kimga qo‘ng‘iroq qilay? Kontakt nomini ayting.',
          spokenText: 'Kimga qongiroq qilay, boshliq?',
          tools: [],
          taskState: TASK_STATES.PENDING,
          verified: false,
        }
      }
      const fuzzy = await this._tryResolveFuzzyContact({ contact: targetContact, signal })
      if (fuzzy) {
        prefix = fuzzy.dist > 0 ? `Ovozli nom aniqlashtirildi (${fuzzy.name}). ` : ''
        targetContact = fuzzy.name
      }
      onEvent?.({ type: 'tool', name: 'telegram_call' })
      let outcome = await this.toolRegistry.execute(
        'telegram_call',
        { contact: targetContact, callType: parsed.callType, isGroupOrBulk: false },
        { signal },
      )
      let d = outcome?.data ?? {}
      const code = d.code ?? ''
      // Safe single foreground retry ONLY when failure occurred strictly BEFORE clicking Call!
      if (!outcome?.ok && !signal?.aborted && (code === 'focus_failed' || code === 'focus_lost' || code === 'tray_restore_failed' || code === 'foreground_activation_denied')) {
        await new Promise((r) => setTimeout(r, 300))
        await this.toolRegistry.execute('open_approved_app', { app: 'Telegram' }, { signal }).catch(() => null)
        await new Promise((r) => setTimeout(r, 250))
        outcome = await this.toolRegistry.execute(
          'telegram_call',
          { contact: targetContact, callType: parsed.callType, isGroupOrBulk: false },
          { signal },
        )
        d = outcome?.data ?? {}
      }
      const labelType = parsed.callType === 'video' ? 'video qo‘ng‘iroq' : 'qo‘ng‘iroq'
      if (d.callStatus === 'CALL_STARTED_VERIFIED') {
        return {
          text: `${prefix}Telegram orqali ${targetContact}ga ${labelType} boshlandi va tasdiqlandi.`,
          spokenText: parsed.callType === 'video'
            ? `${targetContact}ga video qongiroq boshlandi, boshliq.`
            : `${targetContact}ga qongiroq boshlandi, boshliq.`,
          tools: ['telegram_call'],
          taskState: TASK_STATES.COMPLETED,
          verified: true,
        }
      }
      if (d.callStatus === 'CALL_BUTTON_CLICKED') {
        return {
          text: `${prefix}Telegram orqali ${targetContact}ga ${labelType} tugmasi bosildi.`,
          spokenText: `${targetContact}ga qongiroq tugmasi bosildi.`,
          tools: ['telegram_call'],
          taskState: TASK_STATES.COMPLETED,
          verified: false,
        }
      }
      if (d.callStatus === 'CHAT_OPENED_MANUAL_CALL') {
        return {
          text: `${prefix}Telegram’da ${targetContact} chati ochildi, lekin ${labelType} tugmasi avtomatik bosish uchun ko‘rinmadi — yuqori burchakdan bosing.`,
          spokenText: `${targetContact} chati ochildi. Qongiroq tugmasini ekrandan bosing, boshliq.`,
          tools: ['telegram_call'],
          taskState: TASK_STATES.COMPLETED,
          verified: false,
        }
      }
      const safeErr = sanitizeUserFacingMessage(outcome?.error || d.error || `Telegram orqali ${targetContact}ga ${labelType} boshlab bo‘lmadi.`)
      return {
        text: safeErr,
        spokenText: `${targetContact}ga qongiroq boshlanmadi.`,
        tools: ['telegram_call'],
        taskState: TASK_STATES.FAILED,
        verified: false,
        error: safeErr,
      }
    }

    // 0e1d. Navigate directly inside Telegram Desktop to Saved Messages / a channel / a chat (NEVER tell user to search manually!).
    if (intent === 'telegram_open_chat_query' && this.toolRegistry) {
      const rawOpen = String(langTurn.rawTranscript ?? '').trim()
      const isRetryManual = /(qolda\s+qidirib\s+tanla|qo['ʼʻ’`]?lda\s+qidirib\s+tanla|o['ʼʻ’`]?zing\s+qidir|o['ʼʻ’`]?zing\s+top|o['ʼʻ’`]?zing\s+och)/i.test(rawOpen)
      const parsed = extractTelegramChatOpenQuery(rawOpen)
      const lastTarget = this.memory.projectContext?.lastTelegramChatOpen ?? null
      const query = isRetryManual && lastTarget?.query ? lastTarget.query : parsed.query
      const isSelfChat = isRetryManual && lastTarget ? Boolean(lastTarget.isSelfChat) : parsed.isSelfChat
      if (query) {
        this.memory.setProjectContext?.('lastTelegramChatOpen', { query, isSelfChat })
        onEvent?.({ type: 'tool', name: 'telegram_open_chat' })
        const outcome = await this.toolRegistry.execute('telegram_open_chat', { query, isSelfChat }, { signal })
        const d = outcome?.data ?? {}
        if (outcome?.ok && outcome?.verified) {
          const titleShow = d.titleAfter || query
          const msg = isEn
            ? `Opened "${titleShow}" in Telegram.`
            : isRu
              ? `Открыл «${titleShow}» в Telegram.`
              : `Telegram’da «${titleShow}» ochildi va tasdiqlandi.`
          return {
            text: msg,
            spokenText: isEn ? `Opened ${titleShow} in Telegram.` : `Telegramda ${titleShow} ochildi.`,
            tools: ['telegram_open_chat'],
            taskState: TASK_STATES.COMPLETED,
            verified: true,
          }
        }
        const safeErr = sanitizeUserFacingMessage(outcome?.error || d.error || `Telegram’da «${query}» ochilmadi.`)
        return {
          text: safeErr,
          spokenText: isEn ? `Could not open ${query} in Telegram.` : `Telegramda ${query} ochilmadi.`,
          tools: ['telegram_open_chat'],
          taskState: TASK_STATES.FAILED,
          verified: false,
          error: safeErr,
        }
      }
    }

    // 0e1f. Safe two-step Gmail mark-all-read confirmation (NEVER mutates unread labels silently!).
    if (intent === 'gmail_mark_read_query' && this.toolRegistry) {
      const lowerM = String(langTurn.rawTranscript ?? '').toLowerCase()
      const account = /(otaqulov|ish\b|loyiha|asosiy)/i.test(lowerM)
        ? 'otaqulov2222@gmail.com'
        : /(firdavs|saydirasulov|shaxsiy|ikkinchi)/i.test(lowerM)
          ? 'saydirasulovfirdavs040507@gmail.com'
          : null
      this.memory.setPendingEmailMarkRead?.({ account })
      const targetLabel = account ? `${account} akkauntidagi` : 'ikkala Gmail akkauntingizdagi'
      return {
        text: `${targetLabel} barcha o‘qilmagan xatlarni o‘qilgan deb belgilaymi?\n\nTasdiqlash uchun «ha», bekor qilish uchun «yo‘q» deb yozing.`,
        spokenText: `${targetLabel} barcha o'qilmagan xatlarni o'qilgan deb belgilaymi? Tasdiqlasangiz "ha" deng.`,
        tools: [],
        taskState: TASK_STATES.NEEDS_CLARIFICATION,
        needsClarification: true,
        verified: false,
      }
    }

    // 0e1g. Multi-account Gmail read-only monitor & professional Uzbek report.
    if (intent === 'gmail_read_query' && this.toolRegistry) {
      const rawG = String(langTurn.rawTranscript ?? '')
      const lowerG = rawG.toLowerCase()
      const account = /(otaqulov|ish\b|loyiha|asosiy|main)/i.test(lowerG)
        ? 'otaqulov2222@gmail.com'
        : /(firdavs|saydirasulov|shaxsiy|personal|ikkinchi)/i.test(lowerG)
          ? 'saydirasulovfirdavs040507@gmail.com'
          : null
      const unreadOnly = /(o['ʼʻ’`]?qilmagan|yangi\s+xat|unread|непрочитан)/i.test(lowerG)
      onEvent?.({ type: 'tool', name: 'gmail_read_inbox' })
      const outcome = await this.toolRegistry.execute(
        'gmail_read_inbox',
        { account, unreadOnly, max: 12 },
        { signal },
      )
      const d = outcome?.data ?? {}
      if (outcome?.ok && d.reportText) {
        const flatMsgs = []
        for (const acc of d.accounts ?? []) {
          for (const m of acc.messages ?? []) {
            flatMsgs.push({ ...m, account: acc.email })
          }
        }
        this.memory.setLastGmailContext?.({
          accounts: (d.accounts ?? []).map((a) => a.email),
          messages: flatMsgs,
        })
        return {
          text: d.reportText,
          spokenText: d.spokenText || 'Gmail hisoboti tayyor, boshliq.',
          tools: ['gmail_read_inbox'],
          taskState: TASK_STATES.COMPLETED,
          verified: Boolean(outcome.verified),
        }
      }
      const errMsg = sanitizeUserFacingMessage(outcome?.error || d.error || 'Gmail pochtasini o‘qib bo‘lmadi.')
      return {
        text: errMsg,
        spokenText: d.code === 'gmail_not_configured'
          ? 'Lokal Gmail ulanishi hali sozlanmagan.'
          : 'Gmail pochtasini tekshirib bo‘lmadi.',
        tools: ['gmail_read_inbox'],
        taskState: TASK_STATES.FAILED,
        verified: false,
        error: errMsg,
      }
    }

    // 0e1h. Safe two-step Gmail send / reply draft (ALWAYS previews & asks confirmation before sending!).
    if (intent === 'gmail_send_query' && this.toolRegistry) {
      const rawG = String(langTurn.rawTranscript ?? '').trim()
      const lowerG = rawG.toLowerCase()
      const emailMatches = [...rawG.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].map((m) => m[0])
      let fromAccount = /(otaqulov|ishdan\b|loyihadan|asosiy)/i.test(lowerG)
        ? 'otaqulov2222@gmail.com'
        : /(firdavsdan|saydirasulov|shaxsiydan|shaxsiy)/i.test(lowerG)
          ? 'saydirasulovfirdavs040507@gmail.com'
          : null
      let to = null
      let inReplyTo = null
      let references = null
      let threadId = null
      let subject = 'Xabar'

      // Separate sender vs recipient if 2 email addresses were provided
      if (emailMatches.length >= 2) {
        fromAccount = fromAccount || emailMatches[0]
        to = emailMatches[1]
      } else if (emailMatches.length === 1) {
        if (!fromAccount || fromAccount.toLowerCase() !== emailMatches[0].toLowerCase()) {
          to = emailMatches[0]
        }
      }

      // If replying to the last email from session memory ("oxirgi xatga javob yoz: ...")
      const isReply = /(javob\s+(?:yoz|ber|qaytar)|reply|ответь)/i.test(lowerG)
      const lastCtx = this.memory.getLastGmailContext?.()
      if (!to && isReply && lastCtx?.messages?.length > 0) {
        const lastMsg = lastCtx.messages[0]
        to = lastMsg.fromEmail
        fromAccount = fromAccount || lastMsg.account
        inReplyTo = lastMsg.messageId || null
        references = lastMsg.references ? `${lastMsg.references} ${lastMsg.messageId || ''}`.trim() : (lastMsg.messageId || null)
        threadId = lastMsg.threadId || null
        subject = lastMsg.subject
          ? (/^re:/i.test(lastMsg.subject) ? lastMsg.subject : `Re: ${lastMsg.subject}`)
          : 'Re: Xabar'
      }

      // Extract optional explicit subject & body
      const subjMatch = /mavzu\s*[:=]\s*([^,\n]+?)(?:,\s*matn\s*[:=]|deb\s+(?:yoz|yubor)|$)/i.exec(rawG)
      if (subjMatch?.[1]?.trim()) subject = subjMatch[1].trim()

      let body = null
      const bodyColon = /(?:matn\s*[:=]|javob\s+(?:yoz|ber|qaytar)\s*[:=]|yoz\s*[:=]|yubor\s*[:=])\s*(.+)$/i.exec(rawG)
      const bodyDeb = /(?:ga|manziliga)\s+(?:gmail\w*\s+(?:orqali\s+)?)?(.+?)\s+deb\s+(?:xat\s+|email\s+|pochta\w*\s+)?(?:yoz\w*|yubor\w*|jo['ʼʻ’`]?nat\w*)/i.exec(rawG)
      if (bodyColon?.[1]?.trim()) body = bodyColon[1].trim()
      else if (bodyDeb?.[1]?.trim()) body = bodyDeb[1].replace(/^mavzu\s*[:=][^,]+,?\s*/i, '').trim()

      if (!to) {
        return {
          text: 'Xatni qaysi email manziliga yuboray? (Masalan: otaqulovdan ali@example.com ga salom deb xat yoz)',
          spokenText: 'Xatni qaysi email manziliga yuboray?',
          tools: [],
          taskState: TASK_STATES.NEEDS_CLARIFICATION,
          needsClarification: true,
          verified: false,
        }
      }
      if (!body) {
        return {
          text: `${to} manziliga nima deb yozay?`,
          spokenText: 'Xat matnini ayting.',
          tools: [],
          taskState: TASK_STATES.NEEDS_CLARIFICATION,
          needsClarification: true,
          verified: false,
        }
      }
      fromAccount = fromAccount || 'otaqulov2222@gmail.com'
      this.memory.setPendingEmailDraft?.({ fromAccount, to, subject, body, inReplyTo, references, threadId })
      return {
        text: `Quyidagi xatni yuboraymi?\n• Kimdan: ${fromAccount}\n• Kimga: ${to}\n• Mavzu: ${subject}\n• Matn: ${body}\n\nTasdiqlash uchun «ha, yubor», bekor qilish uchun «yo‘q» deb yozing.`,
        spokenText: `${to} manziliga "${body}" deb xat yuboraymi? Tasdiqlasangiz "ha, yubor" deng.`,
        tools: [],
        taskState: TASK_STATES.NEEDS_CLARIFICATION,
        needsClarification: true,
        verified: false,
      }
    }

    // 0e1o. Real verified "On This Day" historical events (Wikipedia REST API + exact calendar math — ZERO hallucinations!).
    if (intent === 'on_this_day_query' && this.toolRegistry) {
      onEvent?.({ type: 'tool', name: 'web_on_this_day' })
      const outcome = await this.toolRegistry.execute('web_on_this_day', {}, { signal })
      const d = outcome?.data ?? {}
      if (outcome?.ok && outcome?.verified && Array.isArray(d.events) && d.events.length > 0) {
        const now = new Date()
        const uzMonths = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentyabr', 'oktyabr', 'noyabr', 'dekabr']
        const uzDays = ['yakshanba', 'dushanba', 'seshanba', 'chorshanba', 'payshanba', 'juma', 'shanba']
        const ny = Number.isInteger(d.daysUntilNewYear) ? { days: d.daysUntilNewYear, nextYear: d.nextYear } : daysUntilNewYear(now)
        const header = isEn
          ? `Today is ${d.dateLabel}. Days until New Year (${ny.nextYear}): ${ny.days}. Verified events on this day (Wikipedia):`
          : isRu
            ? `Сегодня ${d.dateLabel}. До Нового ${ny.nextYear} года осталось дней: ${ny.days}. Проверенные события этого дня (Wikipedia):`
            : `Bugun ${now.getFullYear()}-yil ${now.getDate()}-${uzMonths[now.getMonth()]}, ${uzDays[now.getDay()]} (${ny.nextYear}-yil Yangi yilgacha ${ny.days} kun qoldi).\nTarixda bugun yuz bergan tasdiqlangan voqealar (Wikipedia):`
        const rawList = (isRu && Array.isArray(d.ruEvents) && d.ruEvents.length > 0 ? d.ruEvents : d.events).slice(0, 5)
        // When LLM router is available, ask it to translate/summarize strictly from verified Wikipedia facts!
        if (this.router && !isEn && !isRu) {
          try {
            const factsText = rawList.map((e) => `- ${e.year}: ${e.text}`).join('\n')
            const trSignal = signal
              ? AbortSignal.any([signal, AbortSignal.timeout(7_000)])
              : AbortSignal.timeout(7_000)
            const tr = await this.router.chat({
              messages: [{ role: 'user', content: `Quyidagi Wikipedia tasdiqlangan tarixiy faktlarni o'zbek lotin tilida tabiiy, qisqa va ANIQ tarjima qiling. HECH QANDAY boshqa sana, bayram, yubiley yoki yangi fakt qo'shmang! Har bir qatorni "- YIL: matn" shaklida qoldiring:\n${factsText}` }],
              systemPrompt: 'Siz aniq fakt tarjimonisiz. Faqat berilgan matndagi faktlarni o‘zbek tiliga o‘giring, hech narsa to‘qimang.',
              tools: [],
              stream: false,
              signal: trSignal,
            })
            const translated = String(tr?.text ?? '').trim()
            if (translated && translated.length > 20) {
              return {
                text: `${header}\n${translated}`,
                spokenText: `Bugun ${now.getDate()}-${uzMonths[now.getMonth()]}, Yangi yilgacha ${ny.days} kun qoldi. Tarixdagi tasdiqlangan voqealar ekranda, boshliq.`,
                tools: ['web_on_this_day'],
                taskState: TASK_STATES.COMPLETED,
                verified: true,
              }
            }
          } catch { /* fall through to exact verified text */ }
        }
        const lines = rawList.map((e) => `- ${e.year}: ${e.text}`)
        return {
          text: [header, ...lines].join('\n'),
          spokenText: isEn
            ? `Today is ${d.dateLabel}, with verified historical events from Wikipedia.`
            : isRu
              ? `Сегодня ${d.dateLabel}. Проверенные исторические события из Wikipedia на экране.`
              : `Bugun ${now.getDate()}-${uzMonths[now.getMonth()]}, Yangi yilgacha ${ny.days} kun qoldi. Tarixiy voqealar ekranda, boshliq.`,
          tools: ['web_on_this_day'],
          taskState: TASK_STATES.COMPLETED,
          verified: true,
        }
      }
      const failMsg = 'Hozir ushbu sana bo‘yicha tasdiqlangan tarixiy ma’lumotlarni olib bo‘lmadi.'
      return {
        text: failMsg,
        spokenText: failMsg,
        tools: ['web_on_this_day'],
        taskState: TASK_STATES.FAILED,
        verified: false,
        error: failMsg,
      }
    }

    // 0e1p. Pending custom PowerShell one-shot owner confirmation / cancellation (NEVER runs silently!).
    const pendingPs = this.memory?.projectContext?.pendingPowerShellCmd ?? null
    if (pendingPs && pendingPs.command && (Date.now() - (pendingPs.at ?? 0) < 90_000) && this.toolRegistry) {
      const lowerReply = String(langTurn.rawTranscript ?? '').toLowerCase().trim()
      if (/^(?:ha|xa|ha\s+bajar|tasdiqlayman|bajar|ishga\s+tushir|run(?:\s+it)?|yes|confirm|да|выполни)[\s!.]*$/iu.test(lowerReply)) {
        this.memory.setProjectContext?.('pendingPowerShellCmd', null)
        onEvent?.({ type: 'tool', name: 'powershell_run_approved' })
        const outcome = await this.toolRegistry.execute(
          'powershell_run_approved',
          { command: pendingPs.command },
          { signal, ownerConfirmedPowerShell: true },
        )
        const d = outcome?.data ?? {}
        if (outcome?.ok) {
          const outText = String(d.output ?? '').trim().slice(0, 3500) || '(bo‘sh natija)'
          return {
            text: `PowerShell natijasi (\`${pendingPs.command}\`):\n\`\`\`\n${outText}\n\`\`\``,
            spokenText: 'PowerShell buyrug‘i bajarildi. Natija ekranda, boshliq.',
            tools: ['powershell_run_approved'],
            taskState: TASK_STATES.COMPLETED,
            verified: true,
          }
        }
        const safeErr = sanitizeUserFacingMessage(outcome?.error || d.error || 'PowerShell buyrug‘i bajarilmadi.')
        return {
          text: `PowerShell xatosi (\`${pendingPs.command}\`): ${safeErr}`,
          spokenText: 'PowerShell buyrug‘ida xatolik yuz berdi.',
          tools: ['powershell_run_approved'],
          taskState: TASK_STATES.FAILED,
          verified: false,
          error: safeErr,
        }
      }
      if (/^(?:yo['ʼʻ’`]?q|bekor|bekor\s+qil|to['ʼʻ’`]?xtat|cancel|no|нет|отмена)[\s!.]*$/iu.test(lowerReply)) {
        this.memory.setProjectContext?.('pendingPowerShellCmd', null)
        return {
          text: 'PowerShell buyrug‘i bekor qilindi.',
          spokenText: 'Bekor qilindi, boshliq.',
          tools: [],
          taskState: TASK_STATES.COMPLETED,
          verified: true,
        }
      }
    }

    // 0e1p2. Explicit PowerShell diagnostic (Tier 1 immediate) or custom command (Tier 2 asks exact confirmation!).
    if (intent === 'powershell_exec_query' && this.toolRegistry) {
      const cmd = extractPowerShellCommand(langTurn.rawTranscript ?? '')
      if (cmd) {
        const block = checkHardBlockedCommand(cmd)
        if (block.blocked) {
          return {
            text: `Xavfsizlik sababli bloklandi: ${block.reason}`,
            spokenText: 'Bu buyruq xavfsizlik sababli bloklandi.',
            tools: [],
            taskState: TASK_STATES.FAILED,
            verified: false,
            error: block.reason,
          }
        }
        const diagCheck = buildSafeDiagnosticScript(cmd)
        if (diagCheck.allowed) {
          onEvent?.({ type: 'tool', name: 'powershell_diag' })
          const outcome = await this.toolRegistry.execute('powershell_diag', { command: cmd }, { signal })
          const d = outcome?.data ?? {}
          if (outcome?.ok) {
            const outText = String(d.output ?? '').trim().slice(0, 3500) || '(bo‘sh natija)'
            return {
              text: `PowerShell natijasi (\`${d.command || cmd}\`):\n\`\`\`\n${outText}\n\`\`\``,
              spokenText: 'PowerShell tekshiruvi tugadi. Natija ekranda, boshliq.',
              tools: ['powershell_diag'],
              taskState: TASK_STATES.COMPLETED,
              verified: true,
            }
          }
          const safeErr = sanitizeUserFacingMessage(outcome?.error || d.error || 'PowerShell tekshiruvi bajarilmadi.')
          return {
            text: safeErr,
            spokenText: 'PowerShell tekshiruvida xatolik yuz berdi.',
            tools: ['powershell_diag'],
            taskState: TASK_STATES.FAILED,
            verified: false,
            error: safeErr,
          }
        }
        // Tier 2: save pending command and ask explicit confirmation showing the EXACT command!
        this.memory.setProjectContext?.('pendingPowerShellCmd', { command: cmd, at: Date.now() })
        return {
          text: `Ushbu PowerShell buyrug‘ini bajaraymi?\n\`${cmd}\`\nTasdiqlash uchun **"Ha, bajar"** deb yozing yoki ayting (bekor qilish uchun **"Bekor"**).`,
          spokenText: 'Bu maxsus PowerShell buyrug‘i. Bajarishdan oldin tasdiqlang, boshliq.',
          tools: [],
          taskState: TASK_STATES.PENDING,
          verified: false,
        }
      }
    }

    // 0e1s. Real live internet speed / connectivity check (ping ms, download Mbps, upload Mbps via Cloudflare).
    // Also catches referential follow-ups like "tekshir shuni" right after an internet/Test-NetConnection turn!
    const rawTrimLower = String(langTurn.rawTranscript ?? '').toLowerCase().trim()
    const isNetCheckFollowup = (() => {
      if (!/^(?:tekshir\s+shuni|shuni\s+tekshir|o['ʼʻ’`]?zing\s+tekshir|bajar\s+shuni|shuni\s+bajar|tekshirib\s+ber)[\s!.]*$/iu.test(rawTrimLower)) {
        return false
      }
      const msgs = this.memory.getMessages?.() ?? []
      const recent = msgs.slice(-3).map((m) => String(m.content ?? '')).join(' ')
      return /(?:internet|test-netconnection|tarmoq|ping|ulanish|speedtest)/i.test(recent)
    })()
    if ((intent === 'speedtest_query' || isNetCheckFollowup) && this.toolRegistry) {
      onEvent?.({ type: 'tool', name: 'web_speedtest' })
      const outcome = await this.toolRegistry.execute('web_speedtest', {}, { signal })
      const d = outcome?.data ?? {}
      if (outcome?.ok && outcome?.verified && Number.isFinite(d.downloadMbps)) {
        const parts = [`yuklab olish: ${d.downloadMbps} Mbps`]
        if (Number.isFinite(d.uploadMbps)) parts.push(`yuklash: ${d.uploadMbps} Mbps`)
        if (Number.isFinite(d.pingMs)) parts.push(`ping: ${d.pingMs} ms`)
        const qual = d.qualityUz ? ` (${d.qualityUz})` : ''
        const text = `Internet tezligi (${d.source || 'Cloudflare'} sinovi)${qual}: ${parts.join(', ')}.`
        const spokenParts = [`Yuklab olish ${d.downloadMbps} Mbps`]
        if (Number.isFinite(d.uploadMbps)) spokenParts.push(`yuklash ${d.uploadMbps} Mbps`)
        if (Number.isFinite(d.pingMs)) spokenParts.push(`ping ${d.pingMs} ms`)
        return {
          text,
          spokenText: `Internet tezligi: ${spokenParts.join(', ')}.`,
          tools: ['web_speedtest'],
          taskState: TASK_STATES.COMPLETED,
          verified: true,
        }
      }
      const failMsg = 'Hozir internet tezligini o‘lchab bo‘lmadi.'
      const detail = sanitizeUserFacingMessage(outcome?.error || d.error || '')
      return {
        text: detail && detail !== failMsg ? detail : failMsg,
        spokenText: failMsg,
        tools: ['web_speedtest'],
        taskState: TASK_STATES.FAILED,
        verified: false,
        error: detail || failMsg,
      }
    }

    // 0e1a. Official live currency exchange rates & conversion (Central Bank of Uzbekistan / CBU.uz).
    if (intent === 'currency_query' && this.toolRegistry) {
      const pq = parseCurrencyQuery(String(langTurn.rawTranscript ?? ''))
      onEvent?.({ type: 'tool', name: 'web_currency' })
      const outcome = await this.toolRegistry.execute(
        'web_currency',
        { codes: pq.codes, amount: pq.amount },
        { signal },
      )
      const d = outcome?.data ?? {}
      const rates = Array.isArray(d.rates) ? d.rates : []
      if (outcome?.ok && outcome?.verified && rates.length > 0) {
        const fmtUzs = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/,/g, ' ')
        const header = `Markaziy bank (CBU.uz) rasmiy valyuta kurslari${d.date ? ` (${d.date})` : ''}:`
        const lines = rates.map((r) => {
          const sign = r.diff > 0 ? `+${r.diff}` : `${r.diff}`
          if (pq.amount && r.convertedUzs != null) {
            return `${pq.amount} ${r.code} = ${fmtUzs(r.convertedUzs)} so‘m (1 ${r.code} = ${fmtUzs(r.rate)} so‘m, ${sign})`
          }
          return `${r.nameUz} (${r.code}): ${fmtUzs(r.rate)} so‘m (${sign})`
        })
        const text = [header, ...lines].join('\n')
        const spokenLead = pq.amount && rates[0].convertedUzs != null
          ? `${pq.amount} ${rates[0].nameUz} ${Math.round(rates[0].convertedUzs)} so'm.`
          : rates.slice(0, 3).map((r) => `${r.nameUz} ${Math.round(r.rate)} so'm`).join('. ') + '.'
        return {
          text,
          spokenText: spokenLead,
          tools: ['web_currency'],
          taskState: TASK_STATES.COMPLETED,
          verified: true,
        }
      }
      const failMsg = 'Hozir valyuta kurslari xizmatiga ulanib bo‘lmadi.'
      const detail = sanitizeUserFacingMessage(outcome?.error || d.error || '')
      return {
        text: detail && detail !== failMsg ? `${failMsg} ${detail}` : failMsg,
        spokenText: failMsg,
        tools: ['web_currency'],
        taskState: TASK_STATES.FAILED,
        verified: false,
        error: detail || failMsg,
      }
    }

    // 0e1b. Real live football matches, club schedules, scores & standings (APL/EPL, La Liga, Liverpool, Arsenal, Real Madrid, ...).
    if (intent === 'football_query' && this.toolRegistry) {
      const rawF = String(langTurn.rawTranscript ?? '')
      const lowerF = rawF.toLowerCase()
      const teamMeta = detectFootballTeam(rawF)
      const leagueMeta = detectFootballLeague(rawF)
      const wantsStandings = /(jadval|o['ʼʻ’`]?rin|ochko|standings|table|таблиц)/i.test(lowerF)
      const when = /ertaga|tomorrow|завтра/i.test(lowerF) ? 'tomorrow' : 'today'
      onEvent?.({ type: 'tool', name: 'web_football' })
      const outcome = await this.toolRegistry.execute(
        'web_football',
        { league: leagueMeta.code, team: teamMeta?.name ?? '', mode: wantsStandings ? 'standings' : 'matches', when },
        { signal },
      )
      const d = outcome?.data ?? {}
      if (outcome?.ok && outcome?.verified) {
        if (d.mode === 'team_matches' && Array.isArray(d.matches) && d.matches.length > 0) {
          const header = `${d.team} — keyingi o‘yinlari (mahalliy vaqt bilan):`
          const lines = d.matches.map((m, idx) => {
            const whenTxt = m.dateLabel && m.timeLabel ? `${m.dateLabel} ${m.timeLabel}` : (m.timeLabel || m.dateLabel)
            const lg = m.leagueName ? `, ${m.leagueName}` : ''
            return `${idx + 1}. ${m.home} vs ${m.away} [${whenTxt}${lg}]`
          })
          const text = [header, ...lines].join('\n')
          const first = d.matches[0]
          const spoken = `${d.team}ning keyingi o'yini: ${first.home} va ${first.away}, ${first.dateLabel} soat ${first.timeLabel}.`
          return { text, spokenText: spoken, tools: ['web_football'], taskState: TASK_STATES.COMPLETED, verified: true }
        }
        if (d.mode === 'standings' && Array.isArray(d.standings) && d.standings.length > 0) {
          const header = `${d.league} — turnir jadvali (Top ${d.standings.length}):`
          const lines = d.standings.map((t) => `${t.rank}. ${t.team} — ${t.played} o‘yin, ${t.points} ochko`)
          const text = [header, ...lines].join('\n')
          const top3 = d.standings.slice(0, 3).map((t) => `${t.rank}-o'rin ${t.team}, ${t.points} ochko`).join('. ')
          return {
            text,
            spokenText: `${d.league} jadvali: ${top3}.`,
            tools: ['web_football'],
            taskState: TASK_STATES.COMPLETED,
            verified: true,
          }
        }
        const matches = Array.isArray(d.matches) ? d.matches : []
        if (matches.length > 0) {
          const dayLabel = when === 'tomorrow' ? 'ertaga' : 'bugun'
          const header = d.hasTargetDayMatches
            ? `${d.league} — ${dayLabel}gi o‘yinlar (mahalliy vaqt bilan):`
            : `${d.league} — ${dayLabel} o‘yin yo‘q. Yaqin o‘yinlar (mahalliy vaqt bilan):`
          const lines = matches.map((m, idx) => {
            const score = m.homeScore != null && m.awayScore != null ? `${m.homeScore}:${m.awayScore}` : 'vs'
            const whenTxt = m.dateLabel && m.timeLabel ? `${m.dateLabel} ${m.timeLabel}` : (m.timeLabel || m.dateLabel)
            return `${idx + 1}. ${m.home} ${score} ${m.away} [${whenTxt}, ${m.statusUz}]`
          })
          const text = [header, ...lines].join('\n')
          const spokenLead = d.hasTargetDayMatches
            ? `${d.league}da ${dayLabel} ${matches.length} ta o'yin bor.`
            : `${d.league}da ${dayLabel} o'yin yo'q. Yaqin o'yin: ${matches[0].home} va ${matches[0].away}, ${matches[0].dateLabel} soat ${matches[0].timeLabel}.`
          return {
            text,
            spokenText: spokenLead,
            tools: ['web_football'],
            taskState: TASK_STATES.COMPLETED,
            verified: true,
          }
        }
        const emptyMsg = `${d.league} bo‘yicha hozircha yaqin o‘yinlar topilmadi.`
        return { text: emptyMsg, spokenText: emptyMsg, tools: ['web_football'], taskState: TASK_STATES.COMPLETED, verified: true }
      }
      const failMsg = 'Hozir futbol o‘yinlari xizmatiga ulanib bo‘lmadi.'
      const detail = sanitizeUserFacingMessage(outcome?.error || d.error || '')
      return {
        text: detail && detail !== failMsg ? `${failMsg} ${detail}` : failMsg,
        spokenText: failMsg,
        tools: ['web_football'],
        taskState: TASK_STATES.FAILED,
        verified: false,
        error: detail || failMsg,
      }
    }

    // 0e2. Real live weather via free Open-Meteo HTTPS API (supports Uzbekistan cities + global geocoding!).
    const lastWeatherCity = this.memory.projectContext?.lastWeatherCity ?? null
    const rawTrimW = String(langTurn.rawTranscript ?? '').trim()
    const isWeatherFollowup =
      Boolean(lastWeatherCity) &&
      intent === 'conversation' &&
      /^(?:ertaga(?:chi)?|indin(?:chi)?|[A-Za-zА-Яа-яЎўҚқҒғҲҳ'’-]{3,28}dachi)[\s?!.]*$/iu.test(rawTrimW)
    if ((intent === 'weather_query' || isWeatherFollowup) && this.toolRegistry) {
      const lowerW = rawTrimW.toLowerCase()
      const langCode = isEn ? 'en' : isRu ? 'ru' : 'uz'
      const city = extractWeatherCity(rawTrimW, lastWeatherCity || 'Toshkent')
      const wantsTomorrow = /ertaga|tomorrow|завтра/i.test(lowerW)
      onEvent?.({ type: 'tool', name: 'web_weather' })
      const outcome = await this.toolRegistry.execute(
        'web_weather',
        { city, language: langCode },
        { signal },
      )
      const d = outcome?.data ?? {}
      if (outcome?.ok && outcome?.verified && d.current) {
        this.memory.setProjectContext?.('lastWeatherCity', d.city || city)
        const c = d.current
        const today = d.days?.[0]
        const tomorrow = d.days?.[1]
        const fmt = (n) => (Number.isFinite(Number(n)) ? `${Math.round(Number(n))}` : '?')
        const fmt1 = (n) => (Number.isFinite(Number(n)) ? `${Number(n).toFixed(1)}` : '?')
        if (isEn) {
          const lines = [
            `Weather in ${d.city}${d.observedTime ? ` (${d.observedTime})` : ''}: ${fmt1(c.temp)}°C (feels like ${fmt1(c.feelsLike)}°C), ${c.condition}.`,
            `Humidity: ${fmt(c.humidity)}%, wind: ${fmt1(c.windKmh)} km/h.`,
          ]
          if (today) lines.push(`Today: ${fmt(today.tempMin)}..${fmt(today.tempMax)}°C, precipitation chance ${fmt(today.precipProb)}%.`)
          if (tomorrow) lines.push(`Tomorrow: ${fmt(tomorrow.tempMin)}..${fmt(tomorrow.tempMax)}°C, ${tomorrow.condition}, precip ${fmt(tomorrow.precipProb)}%.`)
          return {
            text: lines.join('\n'),
            spokenText: `In ${d.city}, it is ${fmt(c.temp)} degrees and ${c.condition}.`,
            tools: ['web_weather'],
            taskState: TASK_STATES.COMPLETED,
            verified: true,
          }
        }
        if (isRu) {
          const lines = [
            `Погода в ${d.city}${d.observedTime ? ` (${d.observedTime})` : ''}: ${fmt1(c.temp)}°C (ощущается как ${fmt1(c.feelsLike)}°C), ${c.condition}.`,
            `Влажность: ${fmt(c.humidity)}%, ветер: ${fmt1(c.windKmh)} км/ч.`,
          ]
          if (today) lines.push(`Сегодня: ${fmt(today.tempMin)}..${fmt(today.tempMax)}°C, вероятность осадков ${fmt(today.precipProb)}%.`)
          if (tomorrow) lines.push(`Завтра: ${fmt(tomorrow.tempMin)}..${fmt(tomorrow.tempMax)}°C, ${tomorrow.condition}, осадки ${fmt(tomorrow.precipProb)}%.`)
          return {
            text: lines.join('\n'),
            spokenText: `В ${d.city} сейчас ${fmt(c.temp)} градусов, ${c.condition}.`,
            tools: ['web_weather'],
            taskState: TASK_STATES.COMPLETED,
            verified: true,
          }
        }
        const lines = [
          `${d.city} ob-havosi${d.observedTime ? ` (${d.observedTime} holatiga)` : ''}: ${fmt1(c.temp)}°C (his qilinishi ${fmt1(c.feelsLike)}°C), ${c.condition}.`,
          `Namlik: ${fmt(c.humidity)}%, shamol: ${fmt1(c.windKmh)} km/h.`,
        ]
        if (today) {
          lines.push(`Bugun: ${fmt(today.tempMin)}°C dan ${fmt(today.tempMax)}°C gacha, yog‘ingarchilik ehtimoli ${fmt(today.precipProb)}%.`)
        }
        if (tomorrow) {
          lines.push(`Ertaga: ${fmt(tomorrow.tempMin)}°C dan ${fmt(tomorrow.tempMax)}°C gacha, ${tomorrow.condition}, yog‘ingarchilik ehtimoli ${fmt(tomorrow.precipProb)}%.`)
        }
        const spokenText = wantsTomorrow && tomorrow
          ? `Ertaga ${d.city}da ${fmt(tomorrow.tempMin)} dan ${fmt(tomorrow.tempMax)} gradusgacha, ${tomorrow.condition}. Yog'ingarchilik ehtimoli ${fmt(tomorrow.precipProb)} foiz.`
          : `${d.city}da hozir ${fmt(c.temp)} gradus, ${c.condition}. His qilinishi ${fmt(c.feelsLike)} gradus.` +
            (today ? ` Bugun ${fmt(today.tempMin)} dan ${fmt(today.tempMax)} gradusgacha.` : '')
        return {
          text: lines.join('\n'),
          spokenText,
          tools: ['web_weather'],
          taskState: TASK_STATES.COMPLETED,
          verified: true,
        }
      }
      const failMsg = isEn
        ? 'Could not reach live weather service right now.'
        : isRu
          ? 'Сейчас не удалось подключиться к сервису погоды.'
          : 'Hozir jonli ob-havo xizmatiga ulanib bo‘lmadi.'
      const detail = sanitizeUserFacingMessage(outcome?.error || d.error || '')
      return {
        text: detail && detail !== failMsg ? `${failMsg} ${detail}` : failMsg,
        spokenText: failMsg,
        tools: ['web_weather'],
        taskState: TASK_STATES.FAILED,
        verified: false,
        error: detail || failMsg,
      }
    }

    // 0f. Free live web news via SSRF-safe allowlisted RSS feeds (Kun.uz / Google News / BBC Uzbek).
    if (intent === 'news_search' && this.toolRegistry) {
      const raw = String(langTurn.rawTranscript ?? '')
      const lowerN = raw.toLowerCase()
      const countMatch = /(?:top\s*|eng\s*top\s*)(\d{1,2})\s*(?:ta)?/i.exec(lowerN) || /\b(\d{1,2})\s*ta\s+(?:xabar|yangilik)/i.exec(lowerN)
      const wantsDetailed = /(dolzarb|eng\s+muhim|eng\s+kerakli|to['ʼʻ’`]?liq|toliq|batafsil|asosiy)/i.test(lowerN)
      const limit = countMatch ? Math.max(1, Math.min(10, Number(countMatch[1]))) : (wantsDetailed ? 5 : 3)
      const source = /google|гугл/i.test(lowerN)
        ? 'google'
        : /kun\.?uz/i.test(lowerN)
          ? 'kunuz'
          : /bbc/i.test(lowerN)
            ? 'bbc'
            : 'auto'
      const langCode = isEn ? 'en' : isRu ? 'ru' : 'uz'
      // Extract topic from ALL natural Uzbek phrasings ("IT ga bogliq yangiliklar bormi", "sport yangiliklari", "AI haqida", etc.)
      const query = extractNewsTopic(raw)

      onEvent?.({ type: 'tool', name: 'web_news_search' })
      const outcome = await this.toolRegistry.execute(
        'web_news_search',
        { query, limit, source, language: langCode },
        { signal },
      )
      const d = outcome?.data ?? {}
      const items = Array.isArray(d.items) ? d.items : []
      if (outcome?.ok && outcome?.verified && items.length > 0) {
        const topicSuffixUz = query ? ` ("${query}" bo‘yicha)` : ''
        const topicSuffixEn = query ? ` for "${query}"` : ''
        const topicSuffixRu = query ? ` по теме "${query}"` : ''
        const header = isEn
          ? `Top ${items.length} latest headlines${topicSuffixEn} (${d.source || 'News'}):`
          : isRu
            ? `Топ-${items.length} свежих новостей${topicSuffixRu} (${d.source || 'Новости'}):`
            : `Eng so‘nggi va dolzarb ${items.length} ta yangilik${topicSuffixUz} (manba: ${d.source || 'Yangiliklar'}):`
        const lines = items.map((it, idx) => {
          const metaParts = []
          if (it.category) metaParts.push(it.category)
          if (it.publishedLabel) metaParts.push(it.publishedLabel)
          if (it.source && it.source !== d.source) metaParts.push(it.source)
          const meta = metaParts.length > 0 ? ` [${metaParts.join(', ')}]` : ''
          return it.summary
            ? `${idx + 1}. ${it.title}${meta}\n   ${it.summary}`
            : `${idx + 1}. ${it.title}${meta}`
        })
        const text = [header, ...lines].join('\n')
        this.memory.setProjectContext?.(
          'lastNewsItems',
          items.slice(0, 6).map((it) => ({
            title: String(it.title ?? ''),
            summary: String(it.summary ?? ''),
            link: String(it.link || it.url || ''),
            source: String(it.source || d.source || ''),
            publishedLabel: String(it.publishedLabel || ''),
          })),
        )
        const spokenText = isEn
          ? `Here are the top ${items.length} headlines.`
          : isRu
            ? `Вот ${items.length} последних новостей.`
            : `Eng dolzarb ${items.length} ta yangilik: ${items.map((it) => it.title).join('. ')}.`
        return {
          text,
          spokenText: spokenText.slice(0, 520),
          tools: ['web_news_search'],
          taskState: TASK_STATES.COMPLETED,
          verified: true,
        }
      }
      if (d.code === 'news_topic_empty' && query) {
        const emptyMsg = isEn
          ? `No recent articles found for "${query}".`
          : isRu
            ? `Свежих новостей по теме "${query}" пока не найдено.`
            : `Hozir "${query}" mavzusi bo‘yicha yangi xabar topilmadi.`
        return {
          text: emptyMsg,
          spokenText: emptyMsg,
          tools: ['web_news_search'],
          taskState: TASK_STATES.COMPLETED,
          verified: true,
        }
      }
      const failMsg = isEn
        ? 'Could not reach live news feeds right now.'
        : isRu
          ? 'Сейчас не удалось подключиться к источникам новостей.'
          : 'Hozir jonli yangiliklar manbalariga ulanib bo‘lmadi.'
      return {
        text: failMsg,
        spokenText: failMsg,
        tools: ['web_news_search'],
        taskState: TASK_STATES.FAILED,
        verified: false,
        error: sanitizeUserFacingMessage(outcome?.error || d.error || failMsg),
      }
    }

    // 0g. Safe non-overwriting document creator & opener (Desktop/Documents/workspace on C:, valid minimal OOXML .docx).
    if (intent === 'create_document' && this.toolRegistry) {
      const raw = String(langTurn.rawTranscript ?? '')
      const lowerD = raw.toLowerCase()
      const pendingDoc = this.memory.getPendingDocumentCreate?.() ?? null
      const docType = /\b(txt|text|matn|bloknot|notepad)\b/i.test(lowerD)
        ? 'txt'
        : /\b(md|markdown)\b/i.test(lowerD)
          ? 'md'
          : /\bcsv\b/i.test(lowerD)
            ? 'csv'
            : /\b(word|docx?|hujjat)\b/i.test(lowerD)
              ? 'docx'
              : (pendingDoc?.docType || 'docx')
      const folder = /(hujjatlar|documents|документы)/i.test(lowerD)
        ? 'documents'
        : /(workspace|ishchi\s+papka)/i.test(lowerD)
          ? 'workspace'
          : /(ishchi\s*stol|desktop|рабочий\s*стол)/i.test(lowerD)
            ? 'desktop'
            : (pendingDoc?.folder || 'desktop')

      // Never accept hallucinated <foydalanuvchi> placeholders or literal "bugungi sana" phrases as filenames.
      const quotedName = /["'“”«»]([^"'“”«»]{1,80})["'“”«»]/.exec(raw)
      const explicitExtName = /([A-Za-z0-9А-Яа-яЎўҚқҒғҲҳ _-]{1,60})\.(docx|txt|md|csv)\b/i.exec(raw)
      const namedMatch = /nomi(?:ni)?\s+([A-Za-z0-9А-Яа-яЎўҚқҒғҲҳ _-]{1,60})(?:\s+deb|\s+bilan|\s+qil|$)/i.exec(raw)
      const wantsToday = /(bugungi\s+sana|today['’]?s?\s+date|сегодняшн\w*\s+дат)/i.test(lowerD)
      let fileName = ''
      if (!wantsToday) {
        const candidate = quotedName?.[1] || explicitExtName?.[1] || namedMatch?.[1] || ''
        if (candidate && !/(bugungi|sana|<|>|foydalanuvchi|ismingiz|yangi|word|file|fayl)/i.test(candidate)) {
          fileName = candidate.trim()
        }
      }

      this.memory.clearPendingDocumentCreate?.()
      onEvent?.({ type: 'tool', name: 'create_and_open_document' })
      const outcome = await this.toolRegistry.execute(
        'create_and_open_document',
        { fileName, docType, folder, openAfterCreate: true },
        { signal },
      )
      const d = outcome?.data ?? {}
      if (outcome?.ok && outcome?.verified) {
        const openNote = d.opened ? ' va ochildi' : ' (yaratildi, lekin avtomatik ochib bo‘lmadi)'
        const okMsg = isEn
          ? `Created ${d.fileName} in ${d.folderLabel} (${d.path})${d.opened ? ' and opened it.' : '.'}`
          : isRu
            ? `Создан файл ${d.fileName} (${d.path})${d.opened ? ' и открыт.' : '.'}`
            : `Yangi ${d.docType?.toUpperCase() || 'hujjat'} fayl yaratildi${openNote}: ${d.path}`
        const spokenMsg = d.opened
          ? `Yangi ${d.fileName} faylini yaratib, ochdim.`
          : `Yangi ${d.fileName} faylini yaratdim.`
        return {
          text: okMsg,
          spokenText: spokenMsg,
          tools: ['create_and_open_document'],
          taskState: TASK_STATES.COMPLETED,
          verified: true,
        }
      }
      const failMsg = isEn
        ? 'Could not create the document.'
        : isRu
          ? 'Не удалось создать документ.'
          : 'Yangi faylni yaratib bo‘lmadi.'
      return {
        text: `${failMsg} ${sanitizeUserFacingMessage(outcome?.error || d.error || '')}`.trim(),
        spokenText: failMsg,
        tools: ['create_and_open_document'],
        taskState: TASK_STATES.FAILED,
        verified: false,
        error: sanitizeUserFacingMessage(outcome?.error || d.error || failMsg),
      }
    }

    // 1. Instant greeting (< 5 ms, zero LLM call, zero tools).
    if (intent === 'greeting' && ambiguityStatus === 'clear') {
      const greetMsg = isEn ? 'Hello, boss. How can I help you?' : isRu ? 'Привет, босс. Чем могу помочь?' : 'Salom, boshliq. Qanday yordam beray?'
      return {
        text: greetMsg,
        spokenText: greetMsg,
        tools: [],
      }
    }

    // 1b. Honest, natural capability & owner identity self-description (< 5 ms, zero LLM call, ZERO Windows tools!).
    if (intent === 'capability_query') {
      const lowerQ = `${langTurn.searchText ?? ''} ${langTurn.rawTranscript ?? ''}`.toLowerCase()
      if (/(egang|egasi|egam|dasturchi|yaratuvchi|yaratgan|yaratdi|yasad|tuzd|qurd|m[ae]n\s+kimman|ismim|owner|owns\s+you|created\s+you|made\s+you|who\s+are\s+you|s[ae]n\s+kimsan|владелец|создал|кто\s+ты)/i.test(lowerQ)) {
        const ownerText = isEn
          ? 'I am JARVIS. My owner and developer is Firdavs.'
          : isRu
            ? 'Я JARVIS. Мой владелец и разработчик — Фирдавс (Firdavs).'
            : 'Men JARVISman. Egam va dasturchim — Firdavs.'
        const ownerSpoken = isEn
          ? 'I am Jarvis. My owner and developer is Firdavs.'
          : isRu
            ? 'Я Джарвис. Мой владелец и разработчик, Фирдавс.'
            : 'Men Jarvisman. Egam va dasturchim, Firdavs.'
        return {
          text: ownerText,
          spokenText: ownerSpoken,
          tools: [],
        }
      }
      return {
        text: isEn
          ? 'I can answer questions in Uzbek, Russian, and English, keep track of our conversation, check your RAM, CPU, and C: drive space, create, edit, move, and recycle user files on C:, and open installed apps like Telegram, Chrome, Edge, Cursor, or Antigravity. Permanent deletion, shell commands, and system-changing actions stay off unless you explicitly allow them.'
          : isRu
            ? 'Я могу отвечать на узбекском, русском и английском языках, помнить контекст нашего диалога, проверять RAM, CPU и свободное место на диске C:, создавать, редактировать, перемещать и отправлять в корзину пользовательские файлы на C:, а также открывать установленные программы, например Telegram, Chrome, Cursor или Antigravity. Безвозвратное удаление, shell и системные изменения отключены.'
            : 'Savollaringizga o‘zbek, rus va ingliz tillarida javob beraman, suhbatimiz davomini eslab qolaman, RAM, CPU va C: disk holatini tekshiraman, C: diskdagi foydalanuvchi fayllarini yaratib, tahrirlab, ko‘chirib va Savatchaga o‘chira olaman hamda Telegram, Chrome, Edge, Cursor va Antigravity kabi o‘rnatilgan dasturlarni ochib bera olaman. Doimiy o‘chirish, shell buyruqlari va tizim sozlamalarini o‘zgartirish amallari alohida ruxsat talab qiladi.',
        tools: [],
      }
    }

    // 1b2. Natural acknowledgement for thanks (< 2 ms, zero LLM call, zero tools).
    if (intent === 'thanks') {
      return {
        text: isEn
          ? 'You are welcome. Let me know if you need anything else.'
          : isRu
            ? 'Пожалуйста. Если понадобится помощь, я рядом.'
            : 'Arzimaydi. Yana biror yordam kerak bo‘lsa, ayting.',
        tools: [],
      }
    }

    // 1b3. Fast deterministic concise-repeat / explanation follow-up when prior assistant message exists.
    if (intent === 'followup') {
      const lowerRaw = String(langTurn.rawTranscript ?? '').toLowerCase()
      const msgs = this.memory.getMessages?.() ?? []
      const lastAssistant = [...msgs].reverse().find((m) => m.role === 'assistant' && m.content?.trim())
      const prevG = this.memory?.projectContext?.lastGroundedContext ?? null
      const hasFreshGrounded = Boolean(prevG?.block && (Date.now() - (prevG.at ?? 0) < 30 * 60 * 1000))
      if (!hasFreshGrounded && lastAssistant && /(qisqaroq|qisqa\s+qilib|shorter)/i.test(lowerRaw)) {
        const firstSentence = lastAssistant.content.trim().split(/(?<=[.!?])\s+/)[0] || lastAssistant.content.trim().slice(0, 140)
        return {
          text: isEn ? `In short: ${firstSentence}` : isRu ? `Коротко: ${firstSentence}` : `Qisqacha: ${firstSentence}`,
          tools: [],
        }
      }
      if (/(nima\s+uchun\s+(?:bu|bunday|shunday)\s+javob|nega\s+(?:bunday|shunday)\s+(?:javob|deding)|why\s+did\s+you\s+(?:say|choose))/i.test(lowerRaw)) {
        const lastTask = this.memory.getTaskHistory?.(1)?.[0]
        const basis = lastTask?.intent ? lastTask.intent : 'suhbat konteksti'
        return {
          text: isEn
            ? `I answered based on your previous request and the verified local context (${basis}).`
            : isRu
              ? `Я ответил исходя из вашего предыдущего запроса и проверенного локального контекста (${basis}).`
              : `Oldingi savolingiz mazmuni va tasdiqlangan mahalliy natija (${basis}) asosida shunday javob berdim.`,
          tools: [],
        }
      }
    }

    // 1c. Honest conversation memory recall (< 5 ms, retrieves real prior user turns!).
    if (intent === 'memory_recall') {
      const prev = this.memory.getRecentUserMessages?.({ skipLatest: 1, limit: 3 }) ?? []
      if (prev.length === 0) {
        return {
          text: isEn
            ? 'I do not have any earlier message from you in this session yet.'
            : isRu
              ? 'В этой сессии пока нет ваших предыдущих сообщений.'
              : "Ushbu sessiyada hali oldingi xabaringiz yo‘q.",
          tools: [],
        }
      }
      const last = prev[0].content
      return {
        text: isEn
          ? `Your previous message was: "${last}".`
          : isRu
            ? `Ваше предыдущее сообщение: «${last}».`
            : `Oldingi gaplaringizdan oxirgisi: "${last}".`,
        tools: [],
      }
    }

    // 2. Instant stop acknowledgement — distinguish explicit speech-only stop ("gapirishni to'xtat")
    //    from general "to'xtat"/"toxtat"/"bo'ldi" (when YouTube media is active, ALWAYS run canonical
    //    pause verification and NEVER fall through to false "To'xtatdim." success!).
    if (intent === 'stop_speaking') {
      const rawStop = String(langTurn.rawTranscript ?? '')
      const isSpeechOnlyStop = /(gapirish\w*|nutq\w*|ovozing\w*|jim\s+bo['‘’`ʻʼ]?l|\bjim\b|uxla|хватит\s+говорить|молчи|stop\s+(?:speaking|talking))/i.test(rawStop)
      const mediaCtx = this.memory.getMediaContext?.()
      if (!isSpeechOnlyStop && mediaCtx && this.toolRegistry && /(to['‘’`ʻʼ]?xtat|toxtat|tuxtat|tuhtat|to['‘’`ʻʼ]?xta|toxta|tuxta|tuhta|bo['‘’`ʻʼ]?ldi|boldi|stop|pauz[ae]|bas|тўхтат|бўлди)/i.test(rawStop)) {
        if (mediaCtx.playbackState === 'PAUSED_VERIFIED' || mediaCtx.mediaState === 'PAUSED_VERIFIED' || mediaCtx.mediaState === 'PLAYBACK_STOPPED') {
          const msg = isEn ? 'Already paused.' : isRu ? 'Уже на паузе.' : 'Video allaqachon to‘xtatilgan.'
          return {
            text: msg,
            spokenText: msg,
            tools: [],
            taskState: TASK_STATES.COMPLETED,
            mediaState: 'PAUSED_VERIFIED',
            verified: true,
            duplicateSkipped: true,
          }
        }
        if (mediaCtx.mediaState !== 'TAB_CLOSED' && mediaCtx.mediaState !== 'BROWSER_CLOSED') {
          transition?.(TASK_STATES.STOPPING_PLAYBACK)
          onEvent?.({ type: 'tool', name: 'browser_media_control' })
          const paused = await this.toolRegistry.execute(
            'browser_media_control',
            { action: 'pause', targetId: mediaCtx.targetId ?? null },
            { signal },
          )
          const pd = paused?.data ?? {}
          if (paused?.ok && paused?.verified) {
            transition?.(TASK_STATES.PAUSED_VERIFIED)
            this.memory.setMediaContext?.({
              mediaState: 'PAUSED_VERIFIED',
              playbackState: 'PAUSED_VERIFIED',
              targetId: pd.targetId ?? mediaCtx.targetId ?? null,
            })
            return {
              text: isEn ? 'Paused.' : isRu ? 'Поставил на паузу.' : 'Videoni to‘xtatdim.',
              spokenText: isEn ? 'Paused.' : isRu ? 'Поставил на паузу.' : 'Videoni to‘xtatdim.',
              tools: ['browser_media_control'],
              taskState: TASK_STATES.COMPLETED,
              mediaState: 'PAUSED_VERIFIED',
              verified: true,
            }
          }
          const cleanErr = sanitizeUserFacingMessage(paused?.error || pd.error || 'YouTube bilan aloqa uzilgan.')
          return {
            text: isEn ? `Could not pause video: ${cleanErr}` : isRu ? `Не удалось поставить видео на паузу: ${cleanErr}` : `Videoni to‘xtata olmadim: ${cleanErr}`,
            spokenText: isEn ? 'Could not pause the video. Connection to YouTube was lost.' : isRu ? 'Не удалось остановить видео.' : 'Videoni to‘xtata olmadim. YouTube bilan aloqa uzilgan.',
            tools: ['browser_media_control'],
            taskState: TASK_STATES.FAILED,
            mediaState: 'FAILED',
            verified: false,
            error: cleanErr,
          }
        }
      }
      const stopMsg = isEn ? 'Stopped.' : isRu ? 'Остановился.' : 'To‘xtatdim.'
      return {
        text: stopMsg,
        spokenText: stopMsg,
        tools: [],
      }
    }

    // 2a. Explicit media stop / pause (NEVER closes browser or tab!).
    if ((intent === 'stop_media' || intent === 'pause_media') && this.toolRegistry) {
      const ctx = this.memory.getMediaContext?.()
      if (ctx?.playbackState === 'PAUSED_VERIFIED' || ctx?.mediaState === 'PAUSED_VERIFIED' || ctx?.mediaState === 'PLAYBACK_STOPPED') {
        return {
          text: isEn ? 'Playback is already paused.' : isRu ? 'Воспроизведение уже на паузе.' : 'Musiqa allaqachon to‘xtatilgan.',
          tools: [],
          taskState: TASK_STATES.COMPLETED,
          mediaState: 'PAUSED_VERIFIED',
          verified: true,
          duplicateSkipped: true,
        }
      }
      if (ctx?.mediaState === 'TAB_CLOSED' || ctx?.mediaState === 'BROWSER_CLOSED') {
        return {
          text: isEn ? 'YouTube tab is already closed.' : isRu ? 'Вкладка YouTube уже закрыта.' : 'YouTube oynasi allaqachon yopilgan.',
          tools: [],
          taskState: TASK_STATES.COMPLETED,
          mediaState: ctx.mediaState,
          verified: true,
          duplicateSkipped: true,
        }
      }
      transition?.(TASK_STATES.STOPPING_PLAYBACK)
      onEvent?.({ type: 'tool', name: 'browser_media_control' })
      const outcome = await this.toolRegistry.execute(
        'browser_media_control',
        { action: 'pause', targetId: ctx?.targetId ?? null },
        { signal },
      )
      const d = outcome?.data ?? {}
      if (outcome?.ok && outcome.verified) {
        transition?.(TASK_STATES.PAUSED_VERIFIED)
        this.memory.setMediaContext?.({
          mediaState: 'PAUSED_VERIFIED',
          playbackState: 'PAUSED_VERIFIED',
          targetId: d.targetId ?? ctx?.targetId ?? null,
        })
        const msg = d.alreadyPaused
          ? (isEn ? 'Playback is already paused.' : isRu ? 'Воспроизведение уже на паузе.' : 'Musiqa allaqachon to‘xtatilgan.')
          : intent === 'pause_media'
            ? (isEn ? 'Video paused.' : isRu ? 'Видео поставлено на паузу.' : 'Video pauzaga qo‘yildi.')
            : (isEn ? 'Music stopped.' : isRu ? 'Музыка остановлена.' : 'Musiqa to‘xtatildi.')
        return {
          text: msg,
          spokenText: d.alreadyPaused
            ? (isEn ? 'Playback is already paused.' : isRu ? 'Видео уже на паузе.' : 'Video allaqachon to‘xtatilgan.')
            : intent === 'pause_media'
              ? (isEn ? 'Video paused.' : isRu ? 'Видео на паузе.' : 'Videoni to‘xtatdim.')
              : (isEn ? 'Music stopped.' : isRu ? 'Музыка остановлена.' : 'Musiqani to‘xtatdim.'),
          tools: ['browser_media_control'],
          taskState: TASK_STATES.COMPLETED,
          mediaState: 'PAUSED_VERIFIED',
          verified: true,
        }
      }
      const cleanErr = sanitizeUserFacingMessage(outcome?.error || d.error || 'Ochiq YouTube ijrosi topilmadi.')
      return {
        text: isEn ? `Could not stop playback: ${cleanErr}` : isRu ? `Не удалось остановить воспроизведение: ${cleanErr}` : `Musiqani to‘xtatib bo‘lmadi: ${cleanErr}`,
        spokenText: isEn ? 'Could not pause the video. Connection to YouTube was lost.' : isRu ? 'Не удалось остановить видео.' : 'Videoni to‘xtata olmadim. YouTube bilan aloqa uzilgan.',
        tools: ['browser_media_control'],
        taskState: TASK_STATES.FAILED,
        mediaState: 'FAILED',
        verified: false,
        error: cleanErr,
      }
    }

    // 2a2. Managed YouTube tab / managed browser close (with optional verified pause first!).
    if (intent === 'close_browser' && this.toolRegistry) {
      const ctx = this.memory.getMediaContext?.()
      const closeTarget = p.closeTarget ?? 'youtube'
      const stopFirst = Boolean(p.stopAndClose)
      const targetId = ctx?.targetId ?? null

      if (closeTarget === 'youtube' && ctx?.mediaState === 'TAB_CLOSED') {
        return {
          text: isEn ? 'The YouTube tab is already closed.' : isRu ? 'Вкладка YouTube уже закрыта.' : 'YouTube oynasi allaqachon yopilgan.',
          tools: [],
          taskState: TASK_STATES.COMPLETED,
          mediaState: 'TAB_CLOSED',
          verified: true,
          duplicateSkipped: true,
        }
      }

      const usedTools = []
      let resolvedTargetId = targetId
      let playbackStopped = false

      if (stopFirst) {
        transition?.(TASK_STATES.STOPPING_PLAYBACK)
        onEvent?.({ type: 'tool', name: 'browser_media_control' })
        usedTools.push('browser_media_control')
        const pauseOutcome = await this.toolRegistry.execute(
          'browser_media_control',
          { action: 'pause', targetId },
          { signal },
        )
        const pd = pauseOutcome?.data ?? {}
        if (!pauseOutcome?.ok || !pauseOutcome.verified) {
          const cleanErr = sanitizeUserFacingMessage(pauseOutcome?.error || pd.error || 'Ijroni to‘xtatib bo‘lmadi.')
          return {
            text: isEn ? `Could not stop playback before closing: ${cleanErr}` : isRu ? `Не удалось остановить музыку перед закрытием: ${cleanErr}` : `Musiqani to‘xtatib bo‘lmadi: ${cleanErr}`,
            tools: usedTools,
            taskState: TASK_STATES.FAILED,
            mediaState: 'FAILED',
            verified: false,
            playbackStopped: false,
            tabClosed: false,
            error: cleanErr,
          }
        }
        playbackStopped = true
        resolvedTargetId = pd.targetId ?? targetId
        transition?.(TASK_STATES.PAUSED_VERIFIED)
        this.memory.setMediaContext?.({ mediaState: 'PAUSED_VERIFIED', playbackState: 'PAUSED_VERIFIED', targetId: resolvedTargetId })
      }

      transition?.(TASK_STATES.CLOSING_TAB)
      onEvent?.({ type: 'tool', name: 'browser_close' })
      usedTools.push('browser_close')
      const closeOutcome = await this.toolRegistry.execute(
        'browser_close',
        { target: closeTarget, targetId: resolvedTargetId, stopPlaybackFirst: false },
        { signal },
      )
      const cd = closeOutcome?.data ?? {}
      if (closeOutcome?.ok && closeOutcome.verified && cd.tabClosed) {
        const finalCloseState = closeTarget === 'browser' ? TASK_STATES.BROWSER_CLOSED : TASK_STATES.TAB_CLOSED
        transition?.(finalCloseState)
        this.memory.setMediaContext?.({
          mediaState: finalCloseState,
          playbackState: finalCloseState,
          targetId: null,
        })
        const successText = stopFirst
          ? (closeTarget === 'browser'
              ? (isEn ? 'Playback stopped and the managed browser was closed.' : isRu ? 'Музыка остановлена, управляемый браузер закрыт.' : 'Musiqa to‘xtatildi va boshqariladigan brauzer oynasi yopildi.')
              : (isEn ? 'Playback stopped and the YouTube tab was closed.' : isRu ? 'Музыка остановлена, вкладка YouTube закрыта.' : 'Musiqa to‘xtatildi va YouTube oynasi yopildi.'))
          : (closeTarget === 'browser'
              ? (isEn ? 'Managed browser window closed.' : isRu ? 'Управляемое окно браузера закрыто.' : 'Boshqariladigan brauzer oynasi yopildi.')
              : (isEn ? 'YouTube tab closed.' : isRu ? 'Вкладка YouTube закрыта.' : 'YouTube oynasi yopildi.'))
        return {
          text: successText,
          spokenText: stopFirst
            ? (closeTarget === 'browser' ? 'Musiqani to‘xtatdim va brauzer oynasini yopdim.' : 'Musiqani to‘xtatdim va YouTube oynasini yopdim.')
            : (closeTarget === 'browser' ? 'Brauzer oynasini yopdim.' : 'YouTube oynasini yopdim.'),
          tools: usedTools,
          taskState: TASK_STATES.COMPLETED,
          mediaState: finalCloseState,
          verified: true,
          playbackStopped,
          tabClosed: true,
        }
      }

      const cleanErr = sanitizeUserFacingMessage(closeOutcome?.error || cd.error || 'Oynani yopib bo‘lmadi.')
      const failText = playbackStopped
        ? (isEn ? `Playback stopped, but the YouTube tab could not be closed: ${cleanErr}` : isRu ? `Музыка остановлена, но вкладка YouTube не закрылась: ${cleanErr}` : `Musiqa to‘xtatildi, lekin YouTube oynasi yopilmadi: ${cleanErr}`)
        : (isEn ? `Could not close the browser tab: ${cleanErr}` : isRu ? `Не удалось закрыть вкладку: ${cleanErr}` : `YouTube oynasi yopilmadi: ${cleanErr}`)
      return {
        text: failText,
        tools: usedTools,
        taskState: playbackStopped ? TASK_STATES.PARTIAL_SUCCESS : TASK_STATES.FAILED,
        mediaState: playbackStopped ? 'PAUSED_VERIFIED' : 'FAILED',
        verified: false,
        playbackStopped,
        tabClosed: false,
        error: cleanErr,
      }
    }

    // 2b. YouTube media search, playback & verification (composite lifecycle -> COMPLETED ONLY on PLAYBACK_VERIFIED!).
    if (intent === 'media_play' && this.toolRegistry && p.mediaQuery) {
      onEvent?.({ type: 'tool', name: 'youtube_search_and_play' })
      const prefBrowser = this.memory.getPreferences?.()?.preferredBrowser ?? null
      const outcome = await this.toolRegistry.execute(
        'youtube_search_and_play',
        { query: p.mediaQuery, pickIndex: p.pickIndex ?? 0, play: p.play !== false, ...(prefBrowser ? { preferBrowser: prefBrowser } : {}) },
        { signal },
      )
      const d = outcome?.data ?? {}
      this.memory.setMediaContext?.({
        query: d.query ?? p.mediaQuery,
        selectedTitle: d.selectedTitle ?? null,
        selectedUrl: d.selectedUrl ?? null,
        mediaState: d.mediaState ?? 'FAILED',
        results: d.results ?? [],
        browser: d.browser ?? null,
        targetId: d.targetId ?? null,
      })
      if (outcome?.verified && d.mediaState === 'PLAYBACK_VERIFIED') {
        const av = d.audioVerification ?? null
        const epName = av?.defaultEndpoint?.name ? `, chiqish: ${av.defaultEndpoint.name}` : ''
        const audioNote = d.audioOutputState === 'AUDIO_OUTPUT_VERIFIED'
          ? ` Audio signal tasdiqlandi (AUDIO_OUTPUT_VERIFIED${epName}; fizik dinamika ovozi dasturiy tarzda kafolatlanmaydi).`
          : d.audioOutputState === 'AUDIO_OUTPUT_UNVERIFIED'
            ? ` Audio chiqish holati: AUDIO_OUTPUT_UNVERIFIED${epName ? ` (${epName.slice(2)})` : ''}.`
            : ''
        return {
          text: `YouTube’dan "${d.selectedTitle ?? p.mediaQuery}" qo‘yildi va ijro tasdiqlandi (PLAYBACK_VERIFIED, +${d.deltaSec ?? 0}s).${audioNote}`,
          spokenText: 'Musiqa qo‘yildi.',
          tools: ['youtube_search_and_play'],
          taskState: TASK_STATES.COMPLETED,
          mediaState: 'PLAYBACK_VERIFIED',
          ...(d.audioOutputState ? { audioOutputState: d.audioOutputState } : {}),
          ...(av ? { audioVerification: av } : {}),
          verified: true,
        }
      }
      const ms = d.mediaState ?? 'FAILED'
      const reason = outcome?.error || d.error || 'Ijroni tasdiqlab bo‘lmadi.'
      return {
        text: ms === 'PLAY_BLOCKED'
          ? `Player tayyor, lekin Play bloklandi (PLAY_BLOCKED): ${reason}`
          : ms === 'PLAYER_READY' || ms === 'PLAYER_OPENED'
            ? `Video player tayyor (${ms}), lekin ijro tasdiqlanmadi: ${reason}`
            : `YouTube ijrosi amalga oshmadi (${ms}): ${reason}`,
        tools: ['youtube_search_and_play'],
        taskState: ms === 'PLAY_BLOCKED'
          ? TASK_STATES.PLAY_BLOCKED
          : ms === 'PLAYER_READY'
            ? TASK_STATES.PLAYER_READY
            : ms === 'PLAYER_OPENED'
              ? TASK_STATES.PLAYER_OPENED
              : TASK_STATES.FAILED,
        mediaState: ms,
        verified: false,
        error: reason,
      }
    }

    // 2c. Media follow-up commands ("100% qil", "ovozsiz qil", "ovozni yoq", "davom ettir", "ovozini balandroq qil", "keyingi qo'shiq").
    if (intent === 'media_control' && this.toolRegistry) {
      const ctx = this.memory.getMediaContext?.()
      const act = p.mediaAction ?? null
      // NEVER silently default a missing mediaAction to 'play' (caused "100% qil" -> PLAYBACK_VERIFIED!).
      if (!act) {
        return {
          text: 'Qaysi media amalini bajarishni aniqlashtiring: pauza, davom ettirish, ovozsiz qilish yoki ovoz foizi.',
          tools: [],
          taskState: TASK_STATES.NEEDS_CLARIFICATION,
          needsClarification: true,
          verified: false,
        }
      }
      // Bare percentage ("100% qil") without an active media session must clarify instead of guessing!
      if (p.isBarePercentage && (!ctx || ctx.mediaState === 'TAB_CLOSED' || ctx.mediaState === 'BROWSER_CLOSED')) {
        return {
          text: `${p.mediaValue}% ni YouTube ovoz balandligi sifatida sozlaymi? Hozir faol YouTube ijrosi topilmadi.`,
          tools: [],
          taskState: TASK_STATES.NEEDS_CLARIFICATION,
          needsClarification: true,
          verified: false,
        }
      }
      // Duplicate mute / unmute idempotency guard
      if (act === 'mute' && ctx?.muted === true && ctx?.mediaState === 'MUTED_VERIFIED') {
        return {
          text: 'YouTube ovozi allaqachon o‘chirilgan.',
          tools: [],
          taskState: TASK_STATES.COMPLETED,
          mediaState: 'MUTED_VERIFIED',
          verified: true,
          duplicateSkipped: true,
        }
      }
      if (act === 'unmute' && ctx?.muted === false && ctx?.mediaState === 'UNMUTED_VERIFIED') {
        return {
          text: 'YouTube ovozi allaqachon yoqilgan.',
          tools: [],
          taskState: TASK_STATES.COMPLETED,
          mediaState: 'UNMUTED_VERIFIED',
          verified: true,
          duplicateSkipped: true,
        }
      }
      if (act === 'pick' && ctx?.query) {
        onEvent?.({ type: 'tool', name: 'youtube_search_and_play' })
        const outcome = await this.toolRegistry.execute(
          'youtube_search_and_play',
          { query: ctx.query, pickIndex: p.pickIndex ?? 0, play: true },
          { signal },
        )
        const d = outcome?.data ?? {}
        this.memory.setMediaContext?.({
          selectedTitle: d.selectedTitle ?? ctx.selectedTitle,
          selectedUrl: d.selectedUrl ?? ctx.selectedUrl,
          mediaState: d.mediaState ?? 'FAILED',
          targetId: d.targetId ?? ctx.targetId ?? null,
        })
        if (outcome?.verified && d.mediaState === 'PLAYBACK_VERIFIED') {
          return {
            text: `"${d.selectedTitle ?? ctx.query}" qo‘yildi va tasdiqlandi (PLAYBACK_VERIFIED).`,
            tools: ['youtube_search_and_play'],
            taskState: TASK_STATES.COMPLETED,
            mediaState: 'PLAYBACK_VERIFIED',
            verified: true,
          }
        }
        return {
          text: `Ijro tasdiqlanmadi (${d.mediaState ?? 'FAILED'}): ${outcome?.error || d.error || 'noma’lum xato'}.`,
          tools: ['youtube_search_and_play'],
          taskState: TASK_STATES.FAILED,
          mediaState: d.mediaState ?? 'FAILED',
          verified: false,
          error: outcome?.error || d.error || 'Playback not verified.',
        }
      }
      onEvent?.({ type: 'tool', name: 'browser_media_control' })
      const toolValue = act === 'unmute'
        ? (ctx?.lastNonZeroVolume ?? 80)
        : (p.mediaValue ?? null)
      const outcome = await this.toolRegistry.execute(
        'browser_media_control',
        { action: act, value: toolValue, targetId: ctx?.targetId ?? null },
        { signal },
      )
      const d = outcome?.data ?? {}
      if (outcome?.ok && outcome.verified) {
        this.memory.setMediaContext?.({
          mediaState: d.mediaState ?? null,
          targetId: d.targetId ?? ctx?.targetId ?? null,
          ...(d.actualVolume !== undefined ? { lastKnownVolume: d.actualVolume } : {}),
          ...(Number(d.actualVolume) > 0 ? { lastNonZeroVolume: d.actualVolume } : (d.lastNonZeroVolume ? { lastNonZeroVolume: d.lastNonZeroVolume } : {})),
          ...(d.muted !== undefined ? { muted: Boolean(d.muted) } : {}),
          ...(act === 'play' || act === 'resume' ? { playbackState: 'PLAYBACK_VERIFIED' } : {}),
          ...(act === 'pause' ? { playbackState: 'PAUSED_VERIFIED' } : {}),
        })
      }
      if (!outcome?.ok && (act === 'play' || act === 'resume') && ctx?.query) {
        const retry = await this.toolRegistry.execute(
          'youtube_search_and_play',
          { query: ctx.query, pickIndex: 0, play: true },
          { signal },
        )
        const rd = retry?.data ?? {}
        if (retry?.verified && rd.mediaState === 'PLAYBACK_VERIFIED') {
          this.memory.setMediaContext?.({
            selectedTitle: rd.selectedTitle ?? ctx.selectedTitle,
            selectedUrl: rd.selectedUrl ?? ctx.selectedUrl,
            mediaState: 'PLAYBACK_VERIFIED',
            playbackState: 'PLAYBACK_VERIFIED',
            targetId: rd.targetId ?? null,
          })
          return {
            text: `"${rd.selectedTitle ?? ctx.query}" qo‘yildi va tasdiqlandi (PLAYBACK_VERIFIED).`,
            tools: ['browser_media_control', 'youtube_search_and_play'],
            taskState: TASK_STATES.COMPLETED,
            mediaState: 'PLAYBACK_VERIFIED',
            verified: true,
          }
        }
      }
      if (outcome?.ok && outcome.verified) {
        const volPct = Number.isFinite(Number(d.actualVolume))
          ? Math.round(Number(d.actualVolume))
          : Number.isFinite(Number(d.playerVolume))
            ? Math.round(Number(d.playerVolume))
            : Math.round(Number(d.volume ?? 0) * 100)
        const labels = {
          play: 'Video ijrosi boshlandi.',
          resume: 'Video davom ettirildi.',
          pause: 'Video pauzaga qo‘yildi.',
          set_volume: `YouTube ovozi ${volPct}% ga sozlandi.`,
          volume_up: `YouTube ovozi balandlatildi (${volPct}%).`,
          volume_down: `YouTube ovozi pasaytirildi (${volPct}%).`,
          mute: 'YouTube ovozi o‘chirildi.',
          unmute: `YouTube ovozi yoqildi (${volPct}%).`,
          next: 'Keyingi video qo‘yildi.',
        }
        const spokenLabels = {
          play: 'Musiqa davom etyapti.',
          resume: 'Musiqa davom etyapti.',
          pause: 'Videoni to‘xtatdim.',
          set_volume: `Ovozni ${volPct} foizga sozladim.`,
          volume_up: `Ovozni ${volPct} foizga balandlatdim.`,
          volume_down: `Ovozni ${volPct} foizga pasaytirdim.`,
          mute: 'Ovozni o‘chirdim.',
          unmute: `Ovozni ${volPct} foizda yoqdim.`,
          next: 'Keyingi qo‘shiq qo‘yildi.',
        }
        return {
          text: labels[act] ?? 'Media amali bajarildi.',
          spokenText: spokenLabels[act] ?? 'Media amali bajarildi.',
          tools: ['browser_media_control'],
          taskState: TASK_STATES.COMPLETED,
          mediaState: d.mediaState ?? (act === 'mute' ? 'MUTED_VERIFIED' : act === 'unmute' ? 'UNMUTED_VERIFIED' : act === 'set_volume' ? 'VOLUME_VERIFIED' : 'PLAYING'),
          ...(d.browserSession ? { browserSession: d.browserSession } : {}),
          verified: true,
        }
      }
      if (d.code === 'volume_readback_mismatch') {
        const reqV = Number.isFinite(Number(d.requestedVolume)) ? Math.round(Number(d.requestedVolume)) : p.mediaValue
        const actV = Number.isFinite(Number(d.actualVolume)) ? Math.round(Number(d.actualVolume)) : '?'
        const msg = `YouTube ovozini ${reqV}% ga sozlab bo‘lmadi (haqiqiy qiymat: ${actV}%).`
        return {
          text: msg,
          tools: ['browser_media_control'],
          taskState: TASK_STATES.FAILED,
          mediaState: 'FAILED',
          verified: false,
          error: msg,
        }
      }
      const cleanErr = sanitizeUserFacingMessage(outcome?.error || d.error || 'brauzer ulanmagan')
      return {
        text: `Media amali bajarilmadi (${d.code || d.mediaState || 'FAILED'}): ${cleanErr}.`,
        tools: ['browser_media_control'],
        taskState: TASK_STATES.FAILED,
        mediaState: d.mediaState ?? 'FAILED',
        verified: false,
        error: cleanErr,
      }
    }

    // 3. Telegram send — resolve last verified recipient, hold pending clarification (5-min TTL), or execute via scoped adapter.
    if (intent === 'telegram_send' && this.toolRegistry) {
      if (p.isGroupOrBulk || ambiguityStatus === 'bulk_blocked') {
        this.memory.clearPendingTelegramClarification?.()
        return {
          text: clarificationQuestion || 'Xavfsizlik siyosati bo‘yicha guruh yoki ommaviy xabar yuborish avtomatik bajarilmaydi.',
          tools: [],
          taskState: TASK_STATES.FAILED,
          verified: false,
          error: 'Bulk or group send blocked.',
        }
      }

      let resolvedContact = p.contact || null
      let resolvedSelf = Boolean(p.isSelfChat)
      let notePrefix = ''
      if (!resolvedContact && !resolvedSelf && p.useLastRecipient) {
        const last = this.memory.getLastVerifiedTelegramRecipient?.()
        if (last?.contact) {
          resolvedContact = last.contact
          resolvedSelf = Boolean(last.isSelfChat)
          notePrefix = `Oxirgi tasdiqlangan kontakt (${resolvedContact}) tanlandi. `
        }
      }

      if (!resolvedContact && !resolvedSelf) {
        if (p.message) {
          this.memory.setPendingTelegramClarification?.({
            message: p.message,
            reason: 'missing_recipient',
            taskId,
          })
          return {
            text: p.useLastRecipient
              ? `Oxirgi tasdiqlangan Telegram kontakti topilmadi. "${p.message}" xabarini kimga yuboray? Aniq kontakt nomini ayting.`
              : `"${p.message}" xabarini kimga yuboray? Aniq kontakt nomini ayting.`,
            tools: [],
            taskState: TASK_STATES.NEEDS_CLARIFICATION,
            needsClarification: true,
            verified: false,
          }
        }
        return {
          text: clarificationQuestion || 'Telegram xabarini kimga yuboray? Aniq kontakt nomini ayting.',
          tools: [],
          taskState: TASK_STATES.NEEDS_CLARIFICATION,
          needsClarification: true,
          verified: false,
        }
      }

      if (!p.message) {
        const target = resolvedSelf ? 'Saqlangan xabarlarga' : `${resolvedContact}ga`
        this.memory.setPendingTelegramClarification?.({
          contact: resolvedContact,
          isSelfChat: resolvedSelf,
          reason: 'missing_message',
          taskId,
        })
        return {
          text: `${target} nima deb yozay?`,
          tools: [],
          taskState: TASK_STATES.NEEDS_CLARIFICATION,
          needsClarification: true,
          verified: false,
        }
      }

      this.memory.clearPendingTelegramClarification?.()
      return await this._executeTelegramSend({
        contact: resolvedContact,
        message: p.message,
        isGroupOrBulk: Boolean(p.isGroupOrBulk),
        isSelfChat: resolvedSelf,
        notePrefix,
        onEvent,
        signal,
      })
    }

    // 4. Direct read-only RAM/CPU system check (zero LLM call, zero unrelated permission prompts!).
    if (intent === 'system_inspect' && ambiguityStatus === 'clear' && this.toolRegistry && !p.app && !p.project) {
      const lower = `${langTurn.searchText} ${langTurn.rawTranscript}`.toLowerCase()
      if (/(xotira|ram|memory|cpu|tizim|system|batareya|holat|xolat|kompyut|kampyut|noutbuk|disk|память|памяти|оперативной|оперативная|процессор|система)/.test(lower)) {
        onEvent?.({ type: 'tool', name: 'system_info' })
        const outcome = await this.toolRegistry.execute('system_info', {}, { signal })
        if (outcome?.ok && outcome.data) {
          const d = outcome.data
          const totalGb = (Number(d.totalMemoryMB) / 1024).toFixed(1)
          const freeGb = (Number(d.freeMemoryMB) / 1024).toFixed(1)
          const usedPct = d.totalMemoryMB
            ? Math.round(((d.totalMemoryMB - d.freeMemoryMB) / d.totalMemoryMB) * 100)
            : 0
          const upSec = Number(d.uptimeSeconds ?? d.uptime ?? 0)
          const upTxt = upSec > 0
            ? ` Ishlash vaqti: ${Math.floor(upSec / 3600)} soat ${Math.floor((upSec % 3600) / 60)} daqiqa.`
            : ''
          return {
            text: isEn
              ? `Memory: ${freeGb} GB free of ${totalGb} GB (${usedPct}% used), ${d.cpus} CPU threads.`
              : isRu
                ? `Память: свободно ${freeGb} ГБ из ${totalGb} ГБ (занято ${usedPct}%), ${d.cpus} потоков CPU.`
                : `Kompyuter holati — xotira: ${totalGb} GB dan ${freeGb} GB bo‘sh (${usedPct}% band), ${d.cpus} ta CPU oqimi.${upTxt}`,
            tools: ['system_info'],
            taskState: TASK_STATES.COMPLETED,
            verified: true,
          }
        }
      }
    }

    // 5. Single clear verified T1 desktop app launch/focus OR explicit new window ("yangi powershell och", "men yangisini och dedim").
    const rawOpenL = String(langTurn.rawTranscript ?? '').toLowerCase()
    const wantsNewWindow = /\b(yangi|yangisini|boshqasini|new\s+(?:one|window))\b/i.test(rawOpenL)
    const lastOpenedApp = this.memory.projectContext?.lastAppOpened ?? null
    const effectiveApp = p.app || (wantsNewWindow && /(yangisini|boshqasini|new\s+one)/i.test(rawOpenL) ? lastOpenedApp : null)
    if (
      intent === 'open_resource' &&
      ambiguityStatus === 'clear' &&
      effectiveApp &&
      !p.url &&
      !p.project &&
      !p.fileName &&
      this.toolRegistry
    ) {
      const words = langTurn.searchText.trim().split(/\s+/).filter(Boolean)
      if (words.length <= 6) {
        this.memory.setProjectContext?.('lastAppOpened', effectiveApp)
        onEvent?.({ type: 'tool', name: 'open_approved_app' })
        const outcome = await this.toolRegistry.execute(
          'open_approved_app',
          { app: effectiveApp, ...(wantsNewWindow ? { newWindow: true } : {}) },
          { signal },
        )
        const d = outcome?.data ?? {}
        if (outcome?.ok && outcome.verified) {
          if (d.action === 'opened_new_window' && d.pid) {
            this.memory.recordManagedWindow?.({ appId: effectiveApp, pid: d.pid, hwnd: d.hwnd ?? 0 })
          }
          const verb = d.action === 'opened_new_window'
            ? 'yangi oynasi ochildi va tasdiqlandi'
            : d.action === 'restored_from_tray'
              ? 'tray’dan tiklandi va tasdiqlandi'
              : d.action === 'focused_existing'
                ? 'oldindan ochiq oynaga o‘tildi'
                : 'ochildi va tasdiqlandi'
          const cleanName = d.displayName ?? effectiveApp
          return {
            text: isEn
              ? `${cleanName} is open and verified.`
              : `${cleanName} ${verb}.`,
            spokenText: isEn
              ? `${cleanName} is open.`
              : wantsNewWindow
                ? `${cleanName} yangi oynada ochildi.`
                : `${cleanName} ochildi.`,
            tools: ['open_approved_app'],
            taskState: TASK_STATES.COMPLETED,
            verified: true,
          }
        }
        if (outcome?.ok && !outcome.verified) {
          const cleanErr = sanitizeUserFacingMessage(d.desktopNote || 'Oyna hali tasdiqlanmadi.')
          return {
            text: `${d.displayName ?? effectiveApp}: ${cleanErr}`,
            spokenText: cleanErr,
            tools: ['open_approved_app'],
            taskState: TASK_STATES.FAILED,
            verified: false,
            error: cleanErr,
          }
        }
        const safeErr = sanitizeUserFacingMessage(outcome?.error || `${effectiveApp} dasturini ochib bo‘lmadi.`)
        return {
          text: safeErr,
          spokenText: `${effectiveApp} dasturini ochib bo‘lmadi.`,
          tools: ['open_approved_app'],
          taskState: TASK_STATES.FAILED,
          verified: false,
          error: safeErr,
        }
      }
    }

    return null
  }

  _buildSystemPrompt(outputLanguage = 'uz-Latn', { toolsAvailable = true } = {}) {
    const context = this.memory.buildContextBlock()
    const capabilities =
      this.toolRegistry?.permissionStore?.getCapabilities?.() ??
      this.toolRegistry?.approval?.permissionStore?.getCapabilities?.() ??
      null
    const base = this.useUzbekPrompt
      ? buildUzbekSystemPrompt({
          outputLanguage,
          allowWrites: this.allowWrites,
          capabilities,
          toolsAvailable,
          baseExtra: this.systemPrompt,
        })
      : this.systemPrompt.trim()
    const parts = [base]
    if (context) parts.push(context)
    return parts.filter(Boolean).join('\n\n')
  }

  async runTurn({
    userText,
    provider = null,
    model = null,
    language = null,
    signal,
    onEvent,
  }) {
    const startedAt = Date.now()
    const deadline = startedAt + this.maxExecutionMs
    const taskId = `task_${startedAt.toString(36)}_${Math.random().toString(36).slice(2, 6)}`
    const taskLifecycle = []
    let taskState = TASK_STATES.CREATED
    const transition = (next) => {
      taskState = next
      taskLifecycle.push({ state: next, at: Date.now() })
      onEvent?.({ type: 'task_state', taskId, state: next })
    }
    transition(TASK_STATES.PLANNING)

    const preferredLanguage =
      language ?? this.memory.getPreferences?.()?.language ?? this.defaultLanguage
    const langTurn = resolveLanguageTurn({
      userText,
      preferredLanguage,
      defaultLanguage: this.defaultLanguage,
      allowLanguageSwitch: this.allowLanguageSwitch,
    })
    const intent = langTurn.intent
    const invokedTools = []
    // NEVER expose Windows/computer tools on pure conversation, capability, or memory questions.
    // HOWEVER, if a typo bypassed deterministic routing and the text contains a concrete desktop/media
    // action verb, keep toolSchemas attached so the LLM never falsely claims "kerakli vosita yo'q"!
    const hasActionCue = /(?:^|[^\p{L}])(yop\w*|och\w*|o['ʼʻ’`]?chir\w*|ochir\w*|tahrir\w*|o['ʼʻ’`]?zgartir\w*|yubor\w*|jo['ʼʻ’`]?nat\w*|yoz\w*|qo['ʼʻ’`]?y\w*|qoy\w*|qo|to['ʼʻ’`]?xtat\w*|pauz\w*|ob[- ]?havo\w*|ov\s*havo\w*|havo\w*|harorat\w*|yomg['ʼʻ’`]?ir\w*|qor\w*|shamol\w*|soyabon\w*|yangilik\w*|dolzarb|tezlik|tezlig\w*|speedtest|ping|gmail\w*|e-?mail\w*|pochta\w*|dollar\w*|yevro\w*|rubl\w*|funt\w*|valyuta\w*|kurs\w*|futbol\w*|fudbol\w*|o['ʼʻ’`]?yin\w*|oyin\w*|match\w*|jadval\w*|chempion\w*|liga\w*|apl|epl|arsenal|liverp[ou]{1,2}l|chels[ei]|barselona|barcelona|real|bavariya|psj|psg|kompyut\w*|kampyut\w*|xotira\w*|ram|cpu|disk|pogod\w*|weather|news|close|open|play|delete|edit|send|stop|pause|закрой\w*|открой\w*|удали\w*|измени\w*)(?=$|[^\p{L}])/iu.test(langTurn.normalizedTranscript || userText)
    const toolSchemas =
      this.toolRegistry && (!TOOL_FREE_INTENTS.has(intent) || (intent === 'conversation' && hasActionCue))
        ? this.toolRegistry.getSchemas()
        : []

    if (langTurn.explicitSwitch && this.memory.setPreference) {
      this.memory.setPreference('language', langTurn.explicitSwitch)
    }

    // Persist normalized user message in provider-independent conversation memory
    // while keeping rawTranscript intact in returned turn metadata.
    this.memory.addMessage({ role: 'user', content: langTurn.normalizedTranscript || userText })

    let finalText = ''
    let fastSpokenText = null
    let activeProvider = null
    let activeModel = null
    let routingMode = 'llm'
    let totalUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
    let verifiedOutcome = false
    let failedToolError = null
    let fastTaskState = null
    let fastDeliveryStatus = null
    let fastWindowStatus = null
    let fastMediaState = null
    let fastNeedsClarification = false
    let failoverOccurred = false
    let nativeToolCallsReturned = 0
    const selectedProvider = provider ?? this.router?.getSelectedProvider?.() ?? 'auto'

    try {
      const fast = await this._tryFastLocalRoute({ langTurn, taskId, transition, onEvent, signal })
      if (fast) {
        routingMode = 'deterministic_fast'
        activeProvider = 'local-fast'
        activeModel = 'deterministic-router'
        finalText = fast.text
        if (fast.spokenText !== undefined) fastSpokenText = fast.spokenText
        verifiedOutcome = Boolean(fast.verified)
        if (fast.taskState) fastTaskState = fast.taskState
        if (fast.deliveryStatus) fastDeliveryStatus = fast.deliveryStatus
        if (fast.windowStatus) fastWindowStatus = fast.windowStatus
        if (fast.mediaState) fastMediaState = fast.mediaState
        if (fast.needsClarification) fastNeedsClarification = true
        if (fast.taskState === TASK_STATES.FAILED) {
          failedToolError = fast.error ?? fast.text
        }
        for (const t of fast.tools) invokedTools.push(t)
        if (finalText) onEvent?.({ type: 'text', delta: finalText, provider: activeProvider, model: activeModel })
        this.memory.addMessage({
          role: 'assistant',
          content: finalText,
          provider: activeProvider,
          model: activeModel,
        })
      } else {
        // Auto web-grounding & smart follow-up engine:
        //   1. Detects depth/style controls ("to'liqroq", "batafsilroq", "qisqa qilib", "oddiy tilda", "ro'yxat qilib").
        //   2. Resolves numbered news follow-ups ("3-chi yangilik haqida batafsil", "ikkinchisini qisqa qilib").
        //   3. Matches topic overlap against recently shown news items (fetches FULL Kun.uz/Gazeta.uz article!).
        //   4. Reuses `lastGroundedContext` (0 ms!) when user asks to expand/shorten/simplify the previous topic.
        //   5. Searches live Kun.uz RSS + Google News RSS (EN/RU) + Wikipedia (UZ/EN/RU) + DuckDuckGo in parallel.
        let groundedBlock = ''
        const qText = langTurn.rawTranscript || userText
        const responseStyle = detectResponseStyle(qText)
        const styleDirective = buildResponseStyleInstruction(responseStyle, langTurn.outputLanguage)
        const shouldGround = Boolean(this.toolRegistry && shouldAutoGroundQuery(qText, intent))
        const lastNews = Array.isArray(this.memory?.projectContext?.lastNewsItems)
          ? this.memory.projectContext.lastNewsItems
          : []
        const prevGround = this.memory?.projectContext?.lastGroundedContext ?? null
        const prevGroundFresh = Boolean(prevGround && prevGround.block && (Date.now() - (prevGround.at ?? 0) < 30 * 60 * 1000))

        const qStemTokens = String(qText ?? '')
          .toLowerCase()
          .replace(/[‘’ʻʼ`ʹ']/g, '')
          .replace(/[^a-z0-9а-яёўқғҳ\s]+/gi, ' ')
          .split(/\s+/)
          .map((w) => w.replace(/(?:ning|dan|ga|da|ni|lar)$/, ''))
          .filter((w) => w.length >= 4 && !/^(?:nima|nmaga|nega|sabab|uchun|qanday|qaysi|haqida|batafsil|batafsilroq|toliq|toliqroq|kengroq|chuqurroq|qisqa|qisqaroq|qilib|oddiy|tilda|sodda|royxat|tushuntir|berdi|qildi|boldi|bolgan|aytib|yangilik|xabar|maqola|davom|buni|shuni)$/.test(w))

        const ordinalIdx = extractNewsItemIndex(qText, lastNews.length)
        let matchedNews = ordinalIdx >= 0 ? lastNews[ordinalIdx] : null
        let bestNewsScore = matchedNews ? 99 : 0
        if (!matchedNews && qStemTokens.length > 0) {
          for (const item of lastNews) {
            const hay = `${item.title} ${item.summary}`.toLowerCase()
            let score = 0
            for (const tk of qStemTokens) {
              if (hay.includes(tk)) score++
            }
            if (score > bestNewsScore) {
              bestNewsScore = score
              matchedNews = item
            }
          }
        }
        const hasArticleFollowup = Boolean(matchedNews && bestNewsScore >= (intent === 'followup' ? 1 : 2))
        const isPureStyleFollowup = Boolean(
          prevGroundFresh &&
          !hasArticleFollowup &&
          qStemTokens.length === 0 &&
          (intent === 'followup' || responseStyle !== null),
        )

        if (isPureStyleFollowup) {
          groundedBlock = styleDirective ? `${prevGround.block}\n\n${styleDirective}` : prevGround.block
          verifiedOutcome = true
        } else if (hasArticleFollowup || shouldGround) {
          const searchQ = hasArticleFollowup && ordinalIdx >= 0 ? matchedNews.title : qText
          const parts = []
          const [articleOut, gOut] = await Promise.allSettled([
            hasArticleFollowup && matchedNews.link
              ? fetchNewsArticleExtract(matchedNews.link, { signal })
              : Promise.resolve(null),
            shouldGround || hasArticleFollowup
              ? this.toolRegistry.execute('web_search_knowledge', { query: searchQ }, { signal })
              : Promise.resolve(null),
          ])
          if (hasArticleFollowup) {
            const art = articleOut.status === 'fulfilled' ? articleOut.value : null
            if (art?.ok && art?.text) {
              parts.push(
                `[SO'NGGI_YANGILIK_MAQOLASI — ${matchedNews.source || 'Kun.uz'}: "${matchedNews.title}"]\n${art.text}\n[/SO'NGGI_YANGILIK_MAQOLASI]`,
              )
            } else {
              parts.push(
                `[SO'NGGI_YANGILIK_XULOSASI — ${matchedNews.source || 'Kun.uz'}]\n${matchedNews.title}\n${matchedNews.summary}\n[/SO'NGGI_YANGILIK_XULOSASI]`,
              )
            }
            verifiedOutcome = true
          }
          const gRes = gOut.status === 'fulfilled' ? gOut.value : null
          if (gRes?.ok && gRes?.verified && gRes.data?.facts?.length) {
            parts.push(formatKnowledgeContextBlock(gRes.data))
            invokedTools.push('web_search_knowledge')
            verifiedOutcome = true
            onEvent?.({ type: 'tool', name: 'web_search_knowledge' })
          }
          if (parts.length > 0) {
            parts.push(
              "Ko'rsatma: Faqat yuqoridagi tasdiqlangan ma'lumotlar asosida aniq va tabiiy o'zbek tilida javob bering, manbani ko'rsating. Agar savolning biror sababi maqolada to'liq aytilmagan bo'lsa, mavjud tasdiqlangan tafsilotlarni aytib, qaysi qismi hali rasman tasdiqlanmaganini halol yozing — HECH NARSANI TO'QIMANG.",
            )
            const baseBlock = parts.join('\n\n')
            this.memory.setProjectContext?.('lastGroundedContext', {
              query: searchQ,
              block: baseBlock,
              at: Date.now(),
            })
            groundedBlock = styleDirective ? `${baseBlock}\n\n${styleDirective}` : baseBlock
          } else if (styleDirective) {
            groundedBlock = styleDirective
          }
        } else if (styleDirective) {
          groundedBlock = styleDirective
        }
        for (let step = 0; step < this.maxSteps; step++) {
        if (signal?.aborted) {
          throw new ProviderError({
            code: ERROR_CODES.CANCELLED,
            message: 'Turn cancelled.',
            provider: activeProvider ?? 'orchestrator',
          })
        }
        if (Date.now() > deadline) {
          throw new ProviderError({
            code: ERROR_CODES.TIMEOUT,
            message: 'Agent execution time limit reached.',
            provider: activeProvider ?? 'orchestrator',
          })
        }

        // Safe stream gate: buffer leading deltas if output begins with `{` or `<`
        // so raw JSON `{ "tool": ... }` or `<tool_call>` XML can NEVER stream live to the UI!
        let bufferedDeltas = []
        let streamDecision = null // 'pass' | 'hold'
        const safeOnEvent = (ev) => {
          if (ev?.type !== 'text' || !ev.delta) {
            onEvent?.(ev)
            return
          }
          if (streamDecision === 'pass') {
            onEvent?.(ev)
            return
          }
          bufferedDeltas.push(ev)
          const joined = bufferedDeltas.map((x) => x.delta).join('').trimStart()
          if (!joined) return
          if (joined.startsWith('{') || joined.startsWith('<') || joined.startsWith('```')) {
            streamDecision = 'hold'
            return
          }
          if (joined === '`' || joined === '``') {
            return
          }
          streamDecision = 'pass'
          for (const d of bufferedDeltas) onEvent?.(d)
          bufferedDeltas = []
        }

        const sysWithGround = groundedBlock
          ? `${this._buildSystemPrompt(langTurn.outputLanguage, { toolsAvailable: toolSchemas.length > 0 })}\n\n${groundedBlock}`
          : this._buildSystemPrompt(langTurn.outputLanguage, { toolsAvailable: toolSchemas.length > 0 })
        const res = await this.router.chat({
          messages: this.memory.getMessages(),
          systemPrompt: sysWithGround,
          tools: toolSchemas,
          provider,
          model,
          stream: true,
          signal,
          onEvent: safeOnEvent,
        })

        activeProvider = res.provider
        activeModel = res.model
        if (Array.isArray(res.attempts) && res.attempts.length > 0) {
          failoverOccurred = true
        }
        if (res.usage) {
          totalUsage.promptTokens += res.usage.promptTokens ?? 0
          totalUsage.completionTokens += res.usage.completionTokens ?? 0
          totalUsage.totalTokens += res.usage.totalTokens ?? 0
        }

        let toolCalls = Array.isArray(res.toolCalls) ? res.toolCalls : []
        nativeToolCallsReturned += toolCalls.length
        const rawResText = String(res.text ?? '')

        // Safe read-only recovery: if a free LLM emitted `{ "tool": "web_football", "params": { ... } }`
        // as plain JSON text instead of native `tool_calls`, execute ONLY strictly allowlisted read-only
        // info tools (web_football, web_weather, web_currency, web_news_search, system_info, app_state).
        // Write/messaging/file/shell tools remain 100% hard-blocked from textual recovery!
        let recoveredReadOnly = false
        if (toolCalls.length === 0 && this.toolRegistry && step < this.maxSteps - 1) {
          const recovered = extractSafeReadOnlyToolCall(rawResText)
          if (recovered && toolSchemas.some((sc) => sc.name === recovered.name)) {
            toolCalls = [recovered]
            recoveredReadOnly = true
          }
        }

        // Phase 2.3.5 safety gate: NEVER display raw <tool_call> XML or JSON tool markup as a normal answer
        // and NEVER mark the task COMPLETED when the model emitted unrecovered textual tool markup!
        if (!recoveredReadOnly && toolCalls.length === 0 && (detectTextualToolCallMarkup(rawResText) || (invokedTools.length === 0 && INTERNAL_TOOL_NAME_RE.test(rawResText)))) {
          INTERNAL_TOOL_NAME_RE.lastIndex = 0
          const safeFailure =
            langTurn.outputLanguage === 'en'
              ? 'The requested action could not be completed automatically.'
              : langTurn.outputLanguage === 'ru'
                ? 'Не удалось автоматически выполнить запрошенное действие.'
                : 'Bu amalni avtomatik bajarib bo‘lmadi.'
          transition(TASK_STATES.FAILED)
          this.memory.addMessage({
            role: 'assistant',
            content: safeFailure,
            provider: res.provider,
            model: res.model,
          })
          this.memory.recordTask({
            intent,
            provider: activeProvider,
            model: activeModel,
            tools: invokedTools,
            status: TASK_STATES.FAILED,
            summary: 'Blocked leaked textual tool markup or internal tool name.',
          })
          return {
            taskId,
            taskState: TASK_STATES.FAILED,
            taskLifecycle,
            text: safeFailure,
            provider: activeProvider,
            model: activeModel,
            tools: invokedTools,
            intent,
            error: safeFailure,
            blockedTextualToolCall: true,
            language: {
              input: langTurn.detection.language,
              script: langTurn.detection.script,
              confidence: langTurn.detection.confidence,
              mixed: langTurn.detection.mixed,
              output: langTurn.outputLanguage,
              explicitSwitch: langTurn.explicitSwitch,
              techTerms: langTurn.detection.techTerms,
            },
            understanding: {
              rawTranscript: langTurn.rawTranscript,
              normalizedTranscript: langTurn.normalizedTranscript,
              resolvedEntities: langTurn.resolvedEntities,
              extractedParameters: langTurn.extractedParameters,
              confidence: langTurn.confidence,
              ambiguityStatus: langTurn.ambiguityStatus,
              clarificationQuestion: langTurn.clarificationQuestion,
            },
            usage: totalUsage,
            routingMode,
            latencyMs: Date.now() - startedAt,
          }
        }
        INTERNAL_TOOL_NAME_RE.lastIndex = 0
        if (streamDecision === 'hold' && bufferedDeltas.length > 0 && !recoveredReadOnly && !detectTextualToolCallMarkup(rawResText)) {
          for (const d of bufferedDeltas) onEvent?.(d)
          bufferedDeltas = []
        }

        if (rawResText && !recoveredReadOnly && !detectTextualToolCallMarkup(rawResText)) {
          const cleanChunk = rawResText.trim()
          if (!finalText) finalText = cleanChunk
          else if (finalText.trim() !== cleanChunk && !finalText.trim().endsWith(cleanChunk)) {
            finalText = `${finalText}\n${cleanChunk}`
          }
        }

        // Save assistant turn in memory (with normalized toolCalls if any).
        this.memory.addMessage({
          role: 'assistant',
          content: recoveredReadOnly || detectTextualToolCallMarkup(rawResText) ? '' : rawResText,
          toolCalls: toolCalls.length ? toolCalls : undefined,
          provider: res.provider,
          model: res.model,
        })

        if (!toolCalls.length || !this.toolRegistry) {
          break
        }

        // Execute each tool call strictly through allowlist/schema check + local policy + approval engine WITH AbortSignal!
        transition(TASK_STATES.EXECUTING)
        for (const call of toolCalls) {
          if (signal?.aborted) {
            throw new ProviderError({
              code: ERROR_CODES.CANCELLED,
              message: 'Turn cancelled before tool execution.',
              provider: activeProvider ?? 'orchestrator',
            })
          }
          const validCall = validateStructuredToolCall(call, this.toolRegistry)
          if (!validCall.ok) {
            const badOutcome = {
              ok: false,
              state: 'failed',
              verified: false,
              code: validCall.code,
              error: validCall.error,
            }
            this.memory.addMessage({
              role: 'tool',
              toolCallId: call?.id ?? `invalid_${Date.now().toString(36)}`,
              name: String(call?.name ?? 'unknown'),
              content: JSON.stringify(badOutcome),
            })
            continue
          }
          invokedTools.push(validCall.name)
          onEvent?.({ type: 'tool', name: validCall.name, id: validCall.id })
          const outcome = await this.toolRegistry.execute(validCall.name, validCall.arguments, { signal })
          if (signal?.aborted || outcome?.state === 'cancelled') {
            throw new ProviderError({
              code: ERROR_CODES.CANCELLED,
              message: 'Tool execution cancelled.',
              provider: activeProvider ?? 'orchestrator',
            })
          }
          if (outcome?.ok === false) {
            failedToolError = outcome.error || `${validCall.name} failed.`
            verifiedOutcome = false
          } else if (validCall.name === 'telegram_send_message') {
            if (outcome?.verified === true) {
              verifiedOutcome = true
              fastDeliveryStatus = 'DELIVERED_VERIFIED'
              fastWindowStatus = outcome?.data?.windowStatus ?? 'WINDOW_READY'
              this.memory.setLastVerifiedTelegramRecipient?.({
                contact: validCall.arguments.contact,
                isSelfChat: Boolean(validCall.arguments.isSelfChat),
                verified: true,
                deliveryStatus: 'DELIVERED_VERIFIED',
              })
              this.memory.clearPendingTelegramClarification?.()
            } else {
              failedToolError = outcome?.data?.error || outcome?.data?.note || 'Telegram delivery not verified.'
              verifiedOutcome = false
            }
          } else if (outcome?.verified === true) {
            verifiedOutcome = true
          }
          this.memory.addMessage({
            role: 'tool',
            toolCallId: validCall.id,
            name: validCall.name,
            content: JSON.stringify(outcome),
          })
        }
        transition(TASK_STATES.VERIFYING)

        // If this was the final allowed step, stop before calling the model again.
        if (step === this.maxSteps - 1) {
          if (!finalText) {
            finalText = 'Step limit reached before finishing the response.'
            onEvent?.({ type: 'text', delta: finalText })
          }
        }
      }
      }

      if (signal?.aborted) {
        throw new ProviderError({
          code: ERROR_CODES.CANCELLED,
          message: 'Turn cancelled.',
          provider: activeProvider ?? 'orchestrator',
        })
      }
      // Anti-hallucination guard: NEVER let the LLM claim a Telegram message was sent / is being sent
      // when NO Telegram tool was actually executed!
      if (
        invokedTools.length === 0 &&
        !failedToolError &&
        /telegram\w*/i.test(finalText) &&
        /(?:xabar(?:i|ni)?\s+(?:yuborilmoqda|yuborildi|yubordim|jo['’`ʻ]?natildi)|yuborilmoqda)/i.test(finalText)
      ) {
        failedToolError = 'Telegram xabari yuborilmadi — kontakt nomi va xabar matnini aniqroq ayting.'
        finalText = failedToolError
        fastSpokenText = 'Telegram xabari yuborilmadi. Kontakt nomini aniqroq ayting.'
        verifiedOutcome = false
      }
      transition(fastTaskState ?? (failedToolError ? TASK_STATES.FAILED : TASK_STATES.COMPLETED))
      this.memory.recordTask({
        intent,
        provider: activeProvider,
        model: activeModel,
        tools: invokedTools,
        status: taskState,
        summary: failedToolError || finalText,
      })

      return {
        taskId,
        taskState,
        taskLifecycle,
        verified: failedToolError ? false : verifiedOutcome,
        ...(fastDeliveryStatus ? { deliveryStatus: fastDeliveryStatus } : {}),
        ...(fastWindowStatus ? { windowStatus: fastWindowStatus } : {}),
        ...(fastMediaState ? { mediaState: fastMediaState } : {}),
        ...(fastNeedsClarification ? { needsClarification: true } : {}),
        ...(failedToolError ? { error: failedToolError } : {}),
        selectedProvider,
        actualProvider: activeProvider,
        actualModel: activeModel,
        failoverOccurred,
        nativeToolCallsReturned,
        toolExecuted: invokedTools.length > 0,
        text: finalText.trim(),
        spokenText: toSpokenUzbek(fastSpokenText ?? finalText, { outputLanguage: langTurn.outputLanguage }),
        provider: activeProvider,
        model: activeModel,
        tools: invokedTools,
        intent,
        language: {
          input: langTurn.detection.language,
          script: langTurn.detection.script,
          confidence: langTurn.detection.confidence,
          mixed: langTurn.detection.mixed,
          output: langTurn.outputLanguage,
          explicitSwitch: langTurn.explicitSwitch,
          techTerms: langTurn.detection.techTerms,
        },
        understanding: {
          rawTranscript: langTurn.rawTranscript,
          normalizedTranscript: langTurn.normalizedTranscript,
          resolvedEntities: langTurn.resolvedEntities,
          extractedParameters: langTurn.extractedParameters,
          confidence: langTurn.confidence,
          ambiguityStatus: langTurn.ambiguityStatus,
          clarificationQuestion: langTurn.clarificationQuestion,
        },
        usage: totalUsage,
        routingMode,
        latencyMs: Date.now() - startedAt,
      }
    } catch (err) {
      const isCancelled = signal?.aborted || err?.code === ERROR_CODES.CANCELLED
      transition(isCancelled ? TASK_STATES.CANCELLED : TASK_STATES.FAILED)
      this.memory.recordTask({
        intent,
        provider: activeProvider ?? err?.provider ?? null,
        model: activeModel ?? err?.model ?? null,
        tools: invokedTools,
        status: taskState,
        summary: err?.message ?? String(err),
      })
      throw err
    }
  }
}
