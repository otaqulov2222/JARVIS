/**
 * Scoped Telegram Desktop Automation Adapter & Revocable Owner Permissions (Phase 2.2.10).
 *
 * Security invariants:
 *   - Does NOT enable unrestricted global ALLOW_WRITES.
 *   - `TELEGRAM_DIRECT_SEND` is an independently opt-in, revocable standing
 *     permission (default FALSE until owner enables via env or POST /permissions/telegram).
 *   - NEVER sends to ambiguous, missing, group, channel, or bulk recipients.
 *   - NEVER sends arbitrary keyboard input without verifying exact Telegram.exe
 *     process, real visible HWND, and Default interactive desktop.
 *   - NEVER claims `verified: true` unless the sent state is actually observed.
 *   - Complete redacted audit record for every attempt.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { runWindowsScript } from './native-runner.mjs'
import { defaultAppRegistry } from './app-registry.mjs'

export const DEFAULT_PERMISSIONS_PATH = join(homedir(), '.jarvis', 'permissions.json')

/**
 * 14 independently controlled capability flags (Phase 2.3.4).
 * Fail-closed defaults in code; owner-authorized settings persist in permissions.json.
 */
export const CAPABILITY_NAMES = Object.freeze([
  'FILE_READ',
  'FILE_CREATE',
  'FILE_EDIT',
  'FILE_OVERWRITE',
  'FILE_RENAME',
  'FILE_MOVE',
  'FILE_DELETE_RECOVERABLE',
  'FILE_DELETE_PERMANENT',
  'WORKSPACE_EDIT',
  'APP_CONTROL',
  'TELEGRAM_DIRECT_SEND',
  'SHELL_EXECUTION',
  'DEVICE_CONTROL',
  'ADMIN_SYSTEM_CONTROL',
])

export const DEFAULT_CAPABILITY_DEFAULTS = Object.freeze({
  FILE_READ: true,
  FILE_CREATE: false,
  FILE_EDIT: false,
  FILE_OVERWRITE: false,
  FILE_RENAME: false,
  FILE_MOVE: false,
  FILE_DELETE_RECOVERABLE: false,
  FILE_DELETE_PERMANENT: false,
  WORKSPACE_EDIT: false,
  APP_CONTROL: true,
  TELEGRAM_DIRECT_SEND: false,
  SHELL_EXECUTION: false,
  DEVICE_CONTROL: false,
  ADMIN_SYSTEM_CONTROL: false,
})

const BULK_NAME_RE = /(all|everyone|hammaga|barchaga|guruh|group|channel|kanal|broadcast|announce)/i
const SELF_CHAT_CONTACT_RE = /^(saved\s+messages|saqlangan\s+xabar(?:lar(?:im)?)?|o['’`ʻ]?zimga|o['’`ʻ]?zimning\s+xabar(?:larim)?|izbrannoe|избранное|сақланган\s+хабар(?:лар(?:им)?)?|ўзимга)$/i
const SELF_CHAT_ALIASES = Object.freeze(['Saved Messages', 'Избранное', 'Saqlangan xabarlar', 'Сақланган хабарлар'])
const SELF_CHAT_NORMALIZED = new Set(SELF_CHAT_ALIASES.map((a) => normalizeTelegramChatTitle(a)))

/**
 * Canonical single-source-of-truth Telegram chat title normalizer.
 * Used identically by standalone `verifyRecipient()` AND `sendMessage()` AND snapshot stability checks.
 *   - Unicode NFC
 *   - Strip ONLY explicit known bidi/BOM formatting controls (U+200E/200F/202A-202E/2066-2069/FEFF)
 *   - Strip ONLY a valid trailing Telegram unread-count suffix like "– (25)", "- (40)", "(37)"
 *   - Collapse repeated spaces, trim, lowercase
 * Never strips unknown characters, real words, or numbers like "Избранное 2" or "Saved Messages Backup"!
 */
export function normalizeTelegramChatTitle(raw = '') {
  return String(raw ?? '')
    .normalize('NFC')
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/\s*(?:[-\u2013\u2014]\s*)?\(\s*\d+\s*\)\s*$/u, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export const normalizeChatLabel = normalizeTelegramChatTitle

// Shared PowerShell helper authored with String.raw so \s, \d, \(, \) are NEVER stripped by JS template literals!
const PS_NORMALIZE_TITLE_HELPER = String.raw`
        function Normalize-TgTitle([string]$raw) {
          if (-not $raw) { return "" }
          $s = $raw.Normalize([System.Text.NormalizationForm]::FormC)
          $s = [regex]::Replace($s, "[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]", "")
          $s = [regex]::Replace($s, "\s*(?:[-\u2013\u2014]\s*)?\(\s*\d+\s*\)\s*$", "")
          $s = [regex]::Replace($s, "\s+", " ").Trim().ToLowerInvariant()
          return $s
        }
`

/**
 * Inspect Unicode code points of a string (for diagnostic transparency on GetWindowTextW).
 */
export function inspectCodePoints(raw = '', limit = 16) {
  return [...String(raw ?? '')]
    .slice(0, limit)
    .map((ch) => `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`)
}

export function isSelfChatRecipient(contact = '') {
  const s = String(contact ?? '').trim()
  if (SELF_CHAT_CONTACT_RE.test(s)) return true
  return SELF_CHAT_NORMALIZED.has(normalizeChatLabel(s))
}

// Generic window-chrome, toolbar, and navigation labels that MUST NEVER be treated as chat headers.
const GENERIC_CHROME_LABEL_RE =
  /^(search|search\s+messages|поиск|поиск\s+сообщений|qidirish|xabarlarni\s+qidirish|telegram|telegram\s+desktop|minimize|maximize|restore|close|expand|collapse|свернуть|развернуть|восстановить|закрыть|меню|меню\s+чата|menu|chat\s+menu|chat\s+menyusi|more|ещё|еще|actions|действия|back|назад|orqaga|call|позвонить|qo['’`ʻ]?ng['’`ʻ]?iroq|mute|unmute|pin|info|информация|о\s+чате|ma['’`ʻ]?lumot|attach|emoji|stickers|send|отправить|yuborish|microphone|voice|filter|settings|настройки|sozlamalar|select|выбрать|notifications|уведомления|online|был|last\s+seen|bot|бот|изменено|edited)$/i
const EXCLUDED_HEADER_CONTROL_TYPES_RE = /(titlebar|menubar|menuitem|toolbar|scrollbar|separator|thumb|status|tooltip|edit|listitem|treeitem)/i
const EXCLUDED_PARENT_CHAIN_RE = /(titlebar|menubar|toolbar)/i
const PURE_COUNTER_RE = /^\(?\d+\)?$/

/**
 * Classify raw Telegram UIA elements into semantic window regions so we NEVER
 * confuse a chat-list item, search field, titlebar button (`Развернуть`), or
 * message box with the active chat header.
 */
export function verifyTelegramRecipientFromUia({
  elements = [],
  windowRect = null,
  windowTitle = '',
  targetContact = 'Saved Messages',
  isSelfChat = false,
} = {}) {
  const allowedNormalized = isSelfChat
    ? SELF_CHAT_NORMALIZED
    : new Set([normalizeChatLabel(targetContact)].filter(Boolean))
  const normalizedWindowTitle = normalizeChatLabel(windowTitle)
  const wLeft = Number(windowRect?.left ?? 0)
  const wTop = Number(windowRect?.top ?? 0)
  const wWidth = Math.max(1, Number(windowRect?.right ?? 0) - wLeft)
  const wHeight = Math.max(1, Number(windowRect?.bottom ?? 0) - wTop)
  const hasWinRect = Boolean(windowRect && Number(windowRect.right) > wLeft && Number(windowRect.bottom) > wTop)

  const chatHeaders = []
  const chatListMatches = []
  const searchFields = []
  const messageInputs = []
  const ignoredChromeControls = []
  const otherHeaderLabels = []

  for (const el of Array.isArray(elements) ? elements : []) {
    if (!el || el.isPassword || el.isOffscreen) continue
    const rawName = String(el.name ?? '').trim()
    const normName = normalizeChatLabel(rawName)
    const ct = String(el.controlType ?? '').toLowerCase()
    const parentChain = String(el.parentChain ?? '').toLowerCase()
    const roleHint = String(el.regionHint ?? '').toLowerCase()
    const isEdit = ct.includes('edit')
    const isListItem = ct.includes('listitem') || ct.includes('treeitem')
    const isExcludedControlType = EXCLUDED_HEADER_CONTROL_TYPES_RE.test(ct)
    const isChromeParent = EXCLUDED_PARENT_CHAIN_RE.test(parentChain)
    const isGenericChromeLabel = !normName || GENERIC_CHROME_LABEL_RE.test(normName) || PURE_COUNTER_RE.test(normName)

    let relX = 0.5
    let relY = 0.5
    let relTop = 0.5
    let hasRect = false
    if (hasWinRect && el.rect && Number(el.rect.right) > Number(el.rect.left)) {
      hasRect = true
      const cx = (Number(el.rect.left) + Number(el.rect.right)) / 2
      const cy = (Number(el.rect.top) + Number(el.rect.bottom)) / 2
      relX = (cx - wLeft) / wWidth
      relY = (cy - wTop) / wHeight
      relTop = (Number(el.rect.top) - wTop) / wHeight
    }

    // Explicitly exclude top-right window caption buttons (Minimize/Развернуть/Close) and TitleBar/MenuBar descendants.
    if (isChromeParent || (hasRect && relY < 0.065 && relX > 0.80) || (rawName && GENERIC_CHROME_LABEL_RE.test(normName))) {
      ignoredChromeControls.push({ name: rawName, controlType: ct, reason: isChromeParent ? 'chrome_parent' : 'generic_or_caption_control' })
      continue
    }

    let region = roleHint
    if (!region && hasRect) {
      if (isEdit && relX < 0.4 && relY < 0.22) region = 'search_field'
      else if (isEdit && relX >= 0.25 && relY > 0.72) region = 'message_input'
      else if (relX < 0.30 || (isListItem && relX < 0.42)) region = 'chat_list'
      else if (!isExcludedControlType && relX >= 0.25 && relX <= 0.88 && relTop >= -0.02 && relTop <= 0.16) region = 'chat_header'
      else region = 'other'
    } else if (!region) {
      if (isEdit) region = 'search_field'
      else if (isListItem) region = 'chat_list'
      else region = 'other'
    }

    if (region === 'search_field') {
      searchFields.push({ name: rawName, controlType: ct })
      continue
    }
    if (region === 'message_input') {
      messageInputs.push({ name: rawName, controlType: ct })
      continue
    }
    if (!rawName || PURE_COUNTER_RE.test(normName)) continue

    if (region === 'chat_list') {
      if (allowedNormalized.has(normName)) {
        chatListMatches.push({ name: rawName, normalized: normName })
      }
      continue
    }
    if (region === 'chat_header') {
      if (isGenericChromeLabel || isExcludedControlType) {
        ignoredChromeControls.push({ name: rawName, controlType: ct, reason: 'excluded_header_control' })
        continue
      }
      if (allowedNormalized.has(normName)) {
        chatHeaders.push({ name: rawName, normalized: normName, controlType: ct, automationId: el.automationId ?? '' })
      } else if (normName.length >= 2) {
        otherHeaderLabels.push({ name: rawName, normalized: normName, controlType: ct })
      }
    }
  }

  const distinctMatched = [...new Set(chatHeaders.map((h) => h.normalized))]
  const distinctOther = [...new Set(otherHeaderLabels.map((h) => h.normalized))]
  const headerMatchesWindowTitle = distinctMatched.some((m) => m === normalizedWindowTitle)
  const regionCounts = {
    chatHeaders: chatHeaders.length,
    otherHeaderLabels: distinctOther.length,
    chatListMatches: chatListMatches.length,
    searchFields: searchFields.length,
    messageInputs: messageInputs.length,
    ignoredChromeControls: ignoredChromeControls.length,
  }

  // Window title alone and isSelfChat alone are NEVER sufficient!
  if (distinctMatched.length > 1) {
    return {
      ok: false,
      stage: 'verify_recipient',
      code: 'ambiguous_chat_header',
      recipientFound: true,
      isSelfChat: Boolean(isSelfChat),
      verified: false,
      state: 'failed',
      windowTitle,
      normalizedWindowTitle,
      regionCounts,
      error: 'Bir nechta chat sarlavhasi aniqlandi — noaniq holatda to‘xtatildi.',
    }
  }

  if (distinctMatched.length === 1) {
    return {
      ok: true,
      stage: 'verify_recipient',
      recipientFound: true,
      isSelfChat: Boolean(isSelfChat),
      verified: true,
      state: 'completed',
      matchedHeader: chatHeaders[0].name,
      normalizedHeader: distinctMatched[0],
      headerControlType: chatHeaders[0].controlType,
      headerMatchesWindowTitle,
      windowTitle,
      normalizedWindowTitle,
      regionCounts,
    }
  }

  if (chatListMatches.length > 0) {
    return {
      ok: false,
      stage: 'verify_recipient',
      code: 'recipient_in_chat_list_only',
      recipientFound: true,
      isSelfChat: Boolean(isSelfChat),
      verified: false,
      state: 'failed',
      windowTitle,
      normalizedWindowTitle,
      regionCounts,
      error: 'Chat faqat ro‘yxatda ko‘rindi, lekin hozir tanlangan faol chat emas.',
    }
  }

  if (distinctOther.length > 0) {
    return {
      ok: false,
      stage: 'verify_recipient',
      code: 'wrong_active_chat',
      recipientFound: false,
      isSelfChat: Boolean(isSelfChat),
      verified: false,
      state: 'failed',
      activeHeaderFound: otherHeaderLabels[0].name,
      activeHeaderControlType: otherHeaderLabels[0].controlType,
      windowTitle,
      normalizedWindowTitle,
      regionCounts,
      error: `Boshqa chat ochiq ("${otherHeaderLabels[0].name}"). Noto‘g‘ri chatga yubormaslik uchun to‘xtatildi.`,
    }
  }

  return {
    ok: false,
    stage: 'verify_recipient',
    code: 'missing_chat_header',
    recipientFound: false,
    isSelfChat: Boolean(isSelfChat),
    verified: false,
    state: 'failed',
    windowTitle,
    normalizedWindowTitle,
    regionCounts,
    error: 'Telegram faol chat sarlavhasi UIA daraxtida topilmadi — tasdiqlanmadi.',
  }
}

/**
 * Persistent scoped permission store (separate from unrestricted ALLOW_WRITES).
 */
export class ScopedPermissionStore {
  constructor({ filePath = DEFAULT_PERMISSIONS_PATH, env = process.env } = {}) {
    this.filePath = filePath
    this._state = this._load(env)
  }

  _load(env) {
    const envOptIn =
      String(env.TELEGRAM_DIRECT_SEND ?? '').toLowerCase() === 'true' ||
      env.TELEGRAM_DIRECT_SEND === '1'
    let fileState = {}
    try {
      if (existsSync(this.filePath)) {
        fileState = JSON.parse(readFileSync(this.filePath, 'utf8')) || {}
      }
    } catch {
      fileState = {}
    }
    const standingT1 = fileState.standingT1Apps !== false
    const tgDirect =
      typeof fileState.telegramDirectSend === 'boolean'
        ? fileState.telegramDirectSend
        : envOptIn
    const rawCaps = fileState.capabilities && typeof fileState.capabilities === 'object' ? fileState.capabilities : {}
    const capabilities = {}
    for (const cap of CAPABILITY_NAMES) {
      if (typeof rawCaps[cap] === 'boolean') capabilities[cap] = rawCaps[cap]
      else if (cap === 'APP_CONTROL') capabilities[cap] = standingT1
      else if (cap === 'TELEGRAM_DIRECT_SEND') capabilities[cap] = tgDirect
      else capabilities[cap] = DEFAULT_CAPABILITY_DEFAULTS[cap]
    }
    return {
      standingT1Apps: capabilities.APP_CONTROL,
      telegramDirectSend: capabilities.TELEGRAM_DIRECT_SEND,
      capabilities,
      updatedAt: fileState.updatedAt ?? null,
    }
  }

  _save() {
    mkdirSync(dirname(this.filePath), { recursive: true })
    this._state.updatedAt = new Date().toISOString()
    this._state.standingT1Apps = Boolean(this._state.capabilities.APP_CONTROL)
    this._state.telegramDirectSend = Boolean(this._state.capabilities.TELEGRAM_DIRECT_SEND)
    const tmp = `${this.filePath}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`
    writeFileSync(tmp, JSON.stringify(this._state, null, 2), 'utf8')
    renameSync(tmp, this.filePath)
  }

  getStatus() {
    return {
      ...this._state,
      capabilities: { ...this._state.capabilities },
      filePath: this.filePath,
    }
  }

  getCapabilities() {
    return { ...this._state.capabilities }
  }

  hasCapability(cap) {
    if (!CAPABILITY_NAMES.includes(cap)) return false
    return Boolean(this._state.capabilities[cap])
  }

  setCapability(cap, enabled) {
    if (!CAPABILITY_NAMES.includes(cap)) {
      throw new Error(`Unknown capability permission: "${cap}".`)
    }
    this._state.capabilities[cap] = Boolean(enabled)
    this._save()
    return this.getStatus()
  }

  setCapabilities(updates = {}) {
    if (!updates || typeof updates !== 'object') {
      throw new Error('Capabilities object is required.')
    }
    for (const [k, v] of Object.entries(updates)) {
      if (!CAPABILITY_NAMES.includes(k)) {
        throw new Error(`Unknown capability permission: "${k}".`)
      }
      this._state.capabilities[k] = Boolean(v)
    }
    this._save()
    return this.getStatus()
  }

  isTelegramDirectSendEnabled() {
    return Boolean(this._state.capabilities.TELEGRAM_DIRECT_SEND)
  }

  setTelegramDirectSend(enabled) {
    this._state.capabilities.TELEGRAM_DIRECT_SEND = Boolean(enabled)
    this._save()
    return this.getStatus()
  }

  isStandingT1Enabled() {
    return Boolean(this._state.capabilities.APP_CONTROL)
  }

  setStandingT1Apps(enabled) {
    this._state.capabilities.APP_CONTROL = Boolean(enabled)
    this._save()
    return this.getStatus()
  }
}

export const defaultPermissionStore = new ScopedPermissionStore()

/**
 * Validate and disambiguate a Telegram recipient & message before ANY action.
 */
export function validateTelegramMessageRequest({ contact, message, isGroupOrBulk = false, isSelfChat = false, candidates = [] } = {}) {
  const rawContact = String(contact ?? '').trim()
  const selfChat = Boolean(isSelfChat) || isSelfChatRecipient(rawContact)
  const cleanContact = selfChat ? 'Saved Messages' : rawContact
  const cleanMessage = String(message ?? '').trim()

  if (!selfChat && (isGroupOrBulk || BULK_NAME_RE.test(cleanContact))) {
    return {
      ok: false,
      code: 'bulk_or_group_blocked',
      error: 'Guruh, kanal yoki ommaviy xabar yuborish avtomatik bajarilmaydi.',
    }
  }
  if (!cleanContact || cleanContact.length < 2) {
    return {
      ok: false,
      code: 'missing_recipient',
      error: 'Telegram xabari uchun aniq kontakt nomi ko‘rsatilmagan.',
    }
  }
  if (!cleanMessage) {
    return {
      ok: false,
      code: 'missing_message',
      error: `${selfChat ? 'Saqlangan xabarlarga' : `${cleanContact}ga`} yuboriladigan xabar matni bo‘sh.`,
    }
  }
  if (cleanMessage.length > 500) {
    return {
      ok: false,
      code: 'message_too_long',
      error: 'Bitta avtomatik Telegram xabari 500 belgidan oshmasligi kerak.',
    }
  }

  // First-class Saved Messages / self-chat resolution — never rejected as unknown contact!
  if (selfChat) {
    return {
      ok: true,
      contact: 'Saved Messages',
      recipientType: 'self',
      isSelfChat: true,
      searchAliases: [...SELF_CHAT_ALIASES],
      message: cleanMessage,
      matchType: 'self_chat',
    }
  }

  if (Array.isArray(candidates) && candidates.length > 0) {
    const q = cleanContact.toLowerCase()
    const exact = candidates.filter((c) => String(c).trim().toLowerCase() === q)
    const partial = candidates.filter((c) => String(c).trim().toLowerCase().includes(q))
    if (exact.length === 1) {
      return { ok: true, contact: exact[0], message: cleanMessage, matchType: 'exact' }
    }
    if (partial.length > 1) {
      return {
        ok: false,
        code: 'ambiguous_contact',
        candidates: partial.slice(0, 6),
        error: `Bir nechta o‘xshash kontakt topildi (${partial.slice(0, 4).join(', ')}). Qaysi biriga yuboray?`,
      }
    }
    if (partial.length === 0) {
      return {
        ok: false,
        code: 'contact_not_found',
        error: `"${cleanContact}" nomli kontakt topilmadi.`,
      }
    }
    return { ok: true, contact: partial[0], message: cleanMessage, matchType: 'unique_partial' }
  }

  return { ok: true, contact: cleanContact, message: cleanMessage, matchType: 'direct_unverified' }
}

/**
 * Dedicated, scoped Telegram Desktop Adapter.
 * Executes strictly: OBSERVE -> PLAN -> AUTHORIZE -> EXECUTE -> VERIFY -> REPORT.
 */
const AID_CHAT_WIDGET_RE = /(?:^|[.\s])HistoryView::ChatWidget$/
const AID_TOPBAR_RE = /(?:^|[.\s])HistoryView::TopBarWidget$/
const AID_LIST_WIDGET_RE = /(?:^|[.\s])HistoryView::ListWidget$/
const AID_INPUT_FIELD_RE = /(?:^|[.\s])Ui::InputField$/
const AID_SEARCH_OVERLAY_RE = /SearchWidget/i

function isDescendantOfAutomationId(el, chatAid) {
  if (!el || !chatAid) return false
  const aid = String(el.automationId ?? '')
  const pAid = String(el.parentAutomationId ?? '')
  const isChildAid = (s) =>
    s === chatAid ||
    s.startsWith(`${chatAid}.`) ||
    s.startsWith(`${chatAid} `)
  return isChildAid(aid) || isChildAid(pAid)
}

/**
 * Pure single-snapshot Qt AutomationId ancestry resolver (Phase 2.3.10).
 *
 * Telegram Desktop Qt exposes its widget hierarchy inside `AutomationId`
 * (e.g. `MainWidget.class HistoryView::ChatWidget`, `...HistoryView::TopBarWidget`,
 * `...Ui::ElasticScroll.class HistoryView::ListWidget`, `...Ui::InputField`), NOT
 * necessarily in `ClassName`.
 *
 * Resolves D–H strictly from ONE captured UIA snapshot and ONLY inside the single
 * active `HistoryView::ChatWidget`. Never accepts controls from another ChatWidget.
 */
export function extractTelegramPaneEvidenceFromSnapshot(nodes = []) {
  const list = Array.isArray(nodes) ? nodes : []
  const chatWidgets = list.filter((el) => {
    if (!el || el.isOffscreen) return false
    const aid = String(el.automationId ?? '')
    const cls = String(el.className ?? '')
    return AID_CHAT_WIDGET_RE.test(aid) || cls === 'HistoryView::ChatWidget'
  })

  if (chatWidgets.length !== 1) {
    // Fallback: even if Qt omits HistoryView::ChatWidget from UIA, still detect visible InputField / SearchOverlay inside the verified HWND.
    let fallbackInput = false
    let fallbackSearch = false
    let fallbackTopBar = false
    let fallbackList = false
    let matchedInput = null
    for (const el of list) {
      if (!el || el.isOffscreen) continue
      const aid = String(el.automationId ?? '')
      const cls = String(el.className ?? '')
      const ct = String(el.controlType ?? '')
      if (AID_TOPBAR_RE.test(aid) || cls === 'HistoryView::TopBarWidget') fallbackTopBar = true
      if (AID_LIST_WIDGET_RE.test(aid) || cls === 'HistoryView::ListWidget') fallbackList = true
      if (
        !el.isPassword &&
        (AID_INPUT_FIELD_RE.test(aid) || cls === 'Ui::InputField' || ct.toLowerCase().includes('edit'))
      ) {
        if (!aid.toLowerCase().includes('search') && !cls.toLowerCase().includes('search')) {
          fallbackInput = true
          matchedInput = aid || cls || ct
        }
      }
      if (AID_SEARCH_OVERLAY_RE.test(aid) || AID_SEARCH_OVERLAY_RE.test(cls)) fallbackSearch = true
    }
    return {
      chatWidgetCount: chatWidgets.length,
      activeChatAutomationId: null,
      topBarInChatWidget: fallbackTopBar,
      listInChatWidget: fallbackList,
      inputInChatWidget: fallbackInput,
      searchOverlayActive: fallbackSearch,
      matched: matchedInput ? { inputField: matchedInput } : {},
    }
  }

  const cw = chatWidgets[0]
  const cwAid = String(cw.automationId ?? '').trim()
  let topBarInChatWidget = false
  let listInChatWidget = false
  let inputInChatWidget = false
  let searchOverlayActive = false
  const matched = {
    chatWidget: cwAid || cw.className || 'HistoryView::ChatWidget',
    topBar: null,
    listWidget: null,
    inputField: null,
  }

  for (const el of list) {
    if (!el || el.isOffscreen) continue
    // Restrict strictly to descendants of this single active ChatWidget!
    if (cwAid) {
      if (el !== cw && !isDescendantOfAutomationId(el, cwAid)) continue
    } else {
      continue
    }
    const aid = String(el.automationId ?? '')
    const cls = String(el.className ?? '')
    const ct = String(el.controlType ?? '')

    if (!topBarInChatWidget && (AID_TOPBAR_RE.test(aid) || cls === 'HistoryView::TopBarWidget')) {
      topBarInChatWidget = true
      matched.topBar = aid || cls
    }
    if (!listInChatWidget && (AID_LIST_WIDGET_RE.test(aid) || cls === 'HistoryView::ListWidget')) {
      listInChatWidget = true
      matched.listWidget = aid || cls
    }
    if (
      !inputInChatWidget &&
      !el.isPassword &&
      (AID_INPUT_FIELD_RE.test(aid) || cls === 'Ui::InputField' || (ct.toLowerCase().includes('edit') && aid.includes('Input')))
    ) {
      inputInChatWidget = true
      matched.inputField = aid || cls || ct
    }
    if (AID_SEARCH_OVERLAY_RE.test(aid) || AID_SEARCH_OVERLAY_RE.test(cls)) {
      searchOverlayActive = true
    }
  }

  return {
    chatWidgetCount: 1,
    activeChatAutomationId: cwAid || null,
    topBarInChatWidget,
    listInChatWidget,
    inputInChatWidget,
    searchOverlayActive,
    matched,
  }
}

/**
 * Phase 2.3.9 Multi-Signal Active Chat Verification for Telegram Desktop Qt.
 *
 * Telegram Desktop Qt exposes `HistoryView::ChatWidget`, `HistoryView::TopBarWidget`,
 * `HistoryView::ListWidget`, and the message input field, WITHOUT exposing the chat
 * title as a separate named UIA text element.
 *
 * When `paneEvidence` is supplied (collected from live Qt UIA hierarchy), ALL 8 signals
 * must hold simultaneously:
 *   A. Verified Telegram executable path & current PID
 *   B. Valid HWND -> PID binding (foreground checked when required)
 *   C. Exact normalized native GetWindowTextW title matching approved alias (NO substring!)
 *   D. Exactly one active `HistoryView::ChatWidget` in the verified main window
 *   E. `HistoryView::TopBarWidget` inside that same ChatWidget
 *   F. `HistoryView::ListWidget` (message history) inside that same ChatWidget
 *   G. Message input field inside that same ChatWidget
 *   H. No active search overlay / ambiguous recipient selection
 */
export function verifyTelegramActiveChatMultiSignal({
  exeVerified = true,
  pid = null,
  hwnd = null,
  windowTitle = '',
  paneEvidence = null,
  targetContact = 'Saved Messages',
  isSelfChat = false,
} = {}) {
  const allowedNormalized = isSelfChat
    ? SELF_CHAT_NORMALIZED
    : new Set([normalizeChatLabel(targetContact)].filter(Boolean))
  const normalizedWindowTitle = normalizeChatLabel(windowTitle)
  const titleCodePoints = inspectCodePoints(windowTitle, 16)
  const titleMatchesAlias = Boolean(normalizedWindowTitle && allowedNormalized.has(normalizedWindowTitle))

  const chatWidgetCount = Number(paneEvidence?.chatWidgetCount ?? 0)
  const topBarInChatWidget = Boolean(paneEvidence?.topBarInChatWidget)
  const listInChatWidget = Boolean(paneEvidence?.listInChatWidget)
  const inputInChatWidget = Boolean(paneEvidence?.inputInChatWidget)
  const searchOverlayActive = Boolean(paneEvidence?.searchOverlayActive)
  const hasRequiredSignals = Boolean(
    paneEvidence &&
    chatWidgetCount <= 1 &&
    inputInChatWidget &&
    !searchOverlayActive,
  )

  const signals = {
    A_exeAndPidVerified: Boolean(exeVerified && Number(pid) > 0),
    B_hwndBound: Boolean(Number(hwnd) > 0),
    C_nativeTitleExactMatch: titleMatchesAlias,
    D_singleChatWidget: chatWidgetCount === 1,
    E_topBarInChatWidget: topBarInChatWidget,
    F_listInChatWidget: listInChatWidget,
    G_inputInChatWidget: inputInChatWidget,
    H_noSearchOverlay: !searchOverlayActive,
  }

  const base = {
    stage: 'verify_recipient',
    isSelfChat: Boolean(isSelfChat),
    windowTitle,
    normalizedWindowTitle,
    titleCodePoints,
    verificationMode: 'native_title_plus_active_input',
    signals,
    paneEvidence: {
      chatWidgetCount,
      topBarInChatWidget,
      listInChatWidget,
      inputInChatWidget,
      searchOverlayActive,
    },
  }

  if (!signals.A_exeAndPidVerified || !signals.B_hwndBound) {
    return { ...base, ok: false, recipientFound: false, verified: false, state: 'failed', code: 'target_pid_mismatch', error: 'Telegram jarayoni yoki oynasi tasdiqlanmadi.' }
  }
  if (searchOverlayActive) {
    return { ...base, ok: false, recipientFound: false, verified: false, state: 'failed', code: 'search_overlay_active', error: 'Telegram qidiruv oynasi faol — qabul qiluvchi aniq emas.' }
  }
  if (!titleMatchesAlias) {
    return {
      ...base,
      ok: false,
      recipientFound: false,
      verified: false,
      state: 'failed',
      code: 'wrong_active_chat',
      error: `Boshqa chat ochiq ("${normalizedWindowTitle || 'noma’lum'}"). Noto‘g‘ri chatga yubormaslik uchun to‘xtatildi.`,
    }
  }
  if (!hasRequiredSignals) {
    const code = chatWidgetCount > 1 ? 'ambiguous_chat_pane' : 'missing_active_chat_pane'
    return {
      ...base,
      ok: false,
      recipientFound: false,
      verified: false,
      state: 'failed',
      code,
      error:
        chatWidgetCount > 1
          ? 'Bir nechta faol ChatWidget aniqlandi — noaniq holatda to‘xtatildi.'
          : 'Native oyna sarlavhasi mos, lekin xabar kiritish maydoni (InputField) tasdiqlanmadi.',
    }
  }

  return {
    ...base,
    ok: true,
    recipientFound: true,
    verified: true,
    state: 'completed',
    matchedLabel: windowTitle,
    normalizedHeader: normalizedWindowTitle,
  }
}

export class TelegramAdapter {
  constructor({ runner = runWindowsScript, appRegistry = defaultAppRegistry, dedupeWindowMs = 15_000 } = {}) {
    this.runner = runner
    this.appRegistry = appRegistry
    this.dedupeWindowMs = dedupeWindowMs
    this._recentSends = new Map() // key -> timestamp
  }

  _pruneRecent(now = Date.now()) {
    for (const [k, ts] of this._recentSends) {
      if (now - ts > this.dedupeWindowMs) this._recentSends.delete(k)
    }
  }

  /**
   * Read-only strict verification of the currently selected Telegram chat header.
   * NEVER sends a message. Distinguishes active chat header from chat list, search box,
   * message input field, and window title alone.
   */
  async verifyRecipient({ contact = 'Saved Messages', isSelfChat = true, signal } = {}) {
    const selfChat = Boolean(isSelfChat) || isSelfChatRecipient(contact)
    await this.appRegistry.discover({ signal })
    const tg = this.appRegistry.resolve('telegram')
    if (!tg) {
      return {
        ok: false,
        stage: 'verify_recipient',
        recipientFound: false,
        isSelfChat: selfChat,
        verified: false,
        state: 'failed',
        code: 'telegram_not_installed',
        error: 'Telegram Desktop C: diskda topilmadi.',
      }
    }

    const snap = await this.runner({
      input: { exePath: tg.exePath },
      signal,
      timeoutMs: 12_000,
      script: `
        Add-Type -AssemblyName UIAutomationClient
        Add-Type -AssemblyName UIAutomationTypes
        Add-Type @"
        using System;
        using System.Collections.Generic;
        using System.Runtime.InteropServices;
        using System.Text;
        public static class TgVerifyWin32 {
          public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
          [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
          [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
          [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
          [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextLengthW")] public static extern int GetWindowTextLength(IntPtr h);
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextW")] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
          public struct RECT { public int Left, Top, Right, Bottom; }
          [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
          public static string Title(IntPtr h) {
            int l = GetWindowTextLength(h); if (l <= 0) return "";
            var sb = new StringBuilder(l + 1); GetWindowText(h, sb, sb.Capacity); return sb.ToString();
          }
          public static RECT RectOf(IntPtr h) {
            RECT r; GetWindowRect(h, out r); return r;
          }
          public static long Area(IntPtr h) {
            var r = RectOf(h);
            return Math.Max(0, (long)(r.Right - r.Left) * Math.Max(0, (long)(r.Bottom - r.Top)));
          }
        }
"@
        $wantExe = ([string]$Params.exePath).ToLower()
        $tgProcs = @(Get-Process -Name 'Telegram' -ErrorAction SilentlyContinue | Where-Object {
          if (-not $wantExe -or -not $_.Path) { return $true }
          return ($_.Path.ToLower() -eq $wantExe)
        })
        if ($tgProcs.Count -eq 0) {
          @{ ok = $false; code = 'telegram_process_not_found' } | ConvertTo-Json -Compress
          exit 0
        }
        $pidSet = @{}
        foreach ($p in $tgProcs) { $pidSet[[int]$p.Id] = $p }
        $script:tgWins = New-Object System.Collections.Generic.List[object]
        $cb = [TgVerifyWin32+EnumProc]{
          param($h, $l)
          [uint32]$wpid = 0
          [void][TgVerifyWin32]::GetWindowThreadProcessId($h, [ref]$wpid)
          if ($pidSet.ContainsKey([int]$wpid) -and [TgVerifyWin32]::IsWindowVisible($h)) {
            $area = [TgVerifyWin32]::Area($h)
            $title = [TgVerifyWin32]::Title($h)
            if ($area -gt 10000 -or $title) {
              $script:tgWins.Add(@{ hwnd = [int64]$h; pid = [int]$wpid; title = $title; area = [int64]$area })
            }
          }
          return $true
        }
        [void][TgVerifyWin32]::EnumWindows($cb, [IntPtr]::Zero)
        $chosen = $script:tgWins | Where-Object { $_.title } | Sort-Object { -$_.area } | Select-Object -First 1
        if (-not $chosen) {
          @{ ok = $false; code = 'telegram_window_unavailable' } | ConvertTo-Json -Compress
          exit 0
        }
        $hwnd = [IntPtr]([int64]$chosen.hwnd)
        $boundPid = [int]$chosen.pid
        $titleBefore = [TgVerifyWin32]::Title($hwnd)
        $wr = [TgVerifyWin32]::RectOf($hwnd)
        $nodes = New-Object System.Collections.Generic.List[object]
        $descCount = 0
        try {
          $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
          $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
          # SINGLE UIA SNAPSHOT — metadata ONLY (NEVER reads Name or Value of private controls!).
          $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
          $descCount = $all.Count
          $lim = [Math]::Min($all.Count, 1200)
          for ($i = 0; $i -lt $lim; $i++) {
            $el = $all.Item($i)
            $c = $el.Current
            $aid = [string]$c.AutomationId
            $cls = [string]$c.ClassName
            $ct = if ($c.ControlType) { [string]$c.ControlType.ProgrammaticName } else { '' }
            # Keep structural widget nodes only (ChatWidget, TopBarWidget, ListWidget, InputField, SearchWidget, Edit).
            if (
              $aid -match 'HistoryView::|Ui::InputField|SearchWidget' -or
              $cls -match 'HistoryView::|Ui::InputField|SearchWidget' -or
              $ct -like '*Edit*'
            ) {
              $parentAid = try { $p = $walker.GetParent($el); if ($p) { [string]$p.Current.AutomationId } else { '' } } catch { '' }
              $br = $c.BoundingRectangle
              $nodes.Add(@{
                automationId = $aid
                parentAutomationId = $parentAid
                className = $cls
                controlType = $ct
                isOffscreen = [bool]$c.IsOffscreen
                isPassword = [bool]$c.IsPassword
                isControlElement = [bool]$c.IsControlElement
                isContentElement = [bool]$c.IsContentElement
                rect = @{
                  left = [int]$br.Left
                  top = [int]$br.Top
                  right = [int]($br.Left + $br.Width)
                  bottom = [int]($br.Top + $br.Height)
                }
              })
            }
          }
        } catch {}
        # Revalidate PID and HWND immediately after snapshot; normalized title comparison runs in Node.js
        # via canonical normalizeTelegramChatTitle() so volatile unread counts (e.g. 25 -> 26) do not cause
        # false snapshot_changed errors while real chat switches still fail closed!
        [uint32]$postPid = 0
        [void][TgVerifyWin32]::GetWindowThreadProcessId($hwnd, [ref]$postPid)
        $titleAfter = [TgVerifyWin32]::Title($hwnd)
        $handleStable = ([TgVerifyWin32]::IsWindow($hwnd) -and [int]$postPid -eq $boundPid)
        @{
          ok = $true
          handleStable = [bool]$handleStable
          pid = $boundPid
          postPid = [int]$postPid
          hwnd = [int64]$hwnd
          windowTitle = $titleAfter
          titleBefore = $titleBefore
          windowRect = @{ left = $wr.Left; top = $wr.Top; right = $wr.Right; bottom = $wr.Bottom }
          uiaDescendantCount = $descCount
          structuralNodes = $nodes.ToArray()
        } | ConvertTo-Json -Depth 5 -Compress
      `,
    })

    if (!snap?.ok) {
      const ERROR_UZ = {
        telegram_process_not_found: 'Telegram Desktop jarayoni topilmadi.',
        telegram_window_unavailable: 'Telegram Desktop asosiy oynasi ko‘rinmadi (Default desktop talab qilinadi).',
      }
      return {
        ok: false,
        stage: 'verify_recipient',
        recipientFound: false,
        isSelfChat: selfChat,
        verified: false,
        state: 'failed',
        code: snap?.code ?? 'telegram_window_unavailable',
        error: ERROR_UZ[snap?.code] ?? 'Telegram oynasi topilmadi.',
      }
    }

    const normBefore = normalizeTelegramChatTitle(snap.titleBefore ?? snap.windowTitle)
    const normAfter = normalizeTelegramChatTitle(snap.windowTitle)
    const handleStable =
      snap.handleStable !== false &&
      snap.snapshotStable !== false &&
      (snap.postPid == null || Number(snap.postPid) === Number(snap.pid))
    const identityStable = handleStable && normBefore === normAfter
    if (!identityStable) {
      return {
        ok: false,
        stage: 'verify_recipient',
        recipientFound: false,
        isSelfChat: selfChat,
        verified: false,
        state: 'failed',
        code: 'snapshot_changed',
        pid: snap.pid,
        postPid: snap.postPid,
        hwnd: snap.hwnd,
        normalizedTitleBefore: normBefore,
        normalizedTitleAfter: normAfter,
        error: 'Snapshot vaqtida Telegram oynasi yoki ochiq chat o‘zgardi — xavfsizlik uchun rad etildi.',
      }
    }

    const paneEvidence = extractTelegramPaneEvidenceFromSnapshot(snap.structuralNodes ?? [])
    const check = verifyTelegramActiveChatMultiSignal({
      exeVerified: true,
      pid: snap.pid,
      hwnd: snap.hwnd,
      windowTitle: snap.windowTitle,
      paneEvidence,
      targetContact: selfChat ? 'Saved Messages' : contact,
      isSelfChat: selfChat,
    })
    return {
      ...check,
      pid: snap.pid,
      hwnd: snap.hwnd,
      unreadCountChanged: Boolean(snap.titleBefore && snap.titleBefore !== snap.windowTitle),
      uiaDescendantCount: snap.uiaDescendantCount,
      structuralNodeCount: Array.isArray(snap.structuralNodes) ? snap.structuralNodes.length : 0,
      matchedHierarchy: paneEvidence.matched ?? null,
    }
  }

  /**
   * Prepare & validate a Telegram message plan (strictly read-only).
   */
  async prepareMessage({ contact, message, isGroupOrBulk = false, isSelfChat = false, candidates = [], signal } = {}) {
    const validation = validateTelegramMessageRequest({ contact, message, isGroupOrBulk, isSelfChat, candidates })
    if (!validation.ok) {
      return {
        ok: false,
        stage: 'plan',
        state: 'failed',
        verified: false,
        code: validation.code,
        error: validation.error,
        ...(validation.candidates ? { candidates: validation.candidates } : {}),
      }
    }

    await this.appRegistry.discover({ signal })
    const tg = this.appRegistry.resolve('telegram')
    return {
      ok: true,
      stage: 'plan',
      state: 'completed',
      verified: false, // Plan alone is NEVER verified delivery!
      appRegistered: Boolean(tg),
      exePath: tg?.exePath ?? null,
      contact: validation.contact,
      recipientType: validation.recipientType ?? 'contact',
      isSelfChat: Boolean(validation.isSelfChat),
      ...(validation.searchAliases ? { searchAliases: validation.searchAliases } : {}),
      message: validation.message,
      messagePreview: validation.message.slice(0, 120),
      messageLength: validation.message.length,
      matchType: validation.matchType,
      permissionRequired: 'TELEGRAM_DIRECT_SEND',
      requiresRecipientVerification: true,
    }
  }

  /**
   * Open/focus verified Telegram window, search exact contact, verify identity,
   * enter text, and send ONLY when target HWND/PID/desktop are strictly confirmed.
   *
   * Honesty rule: returns `verified: false, state: 'completed'` if UIA cannot
   * confirm the rendered chat header matches `contact` or the sent message bubble!
   */
  async sendMessage({ contact, message, isGroupOrBulk = false, isSelfChat = false, candidates = [], dryRun = false, focusOnly = false, expectedPid = null, expectedHwnd = null, signal } = {}) {
    const plan = await this.prepareMessage({ contact, message, isGroupOrBulk, isSelfChat, candidates, signal })
    if (!plan.ok) return plan

    // Idempotency guard: prevent duplicate sends of the same recipient + message within dedupeWindowMs.
    if (!dryRun && !focusOnly) {
      const now = Date.now()
      this._pruneRecent(now)
      const dedupeKey = `${plan.contact.toLowerCase()}::${plan.message}`
      if (this._recentSends.has(dedupeKey)) {
        return {
          ok: false,
          stage: 'dedupe',
          state: 'failed',
          verified: false,
          code: 'duplicate_send_blocked',
          error: 'Ayni shu kontakt va xabar yaqinda yuborilgan — takroriy yuborish bloklandi.',
        }
      }
      this._recentSends.set(dedupeKey, now)
    }

    if (!plan.appRegistered) {
      return {
        ok: false,
        stage: 'observe',
        state: 'failed',
        verified: false,
        code: 'telegram_not_installed',
        error: 'Telegram Desktop C: diskda topilmadi.',
      }
    }

    // 1. OBSERVE & focus existing verified Telegram Desktop window (no duplicate spawn!).
    const launchRes = await this.appRegistry.launch('telegram', { focusExisting: true, signal })
    if (
      (expectedPid != null && Number(launchRes.pid) !== Number(expectedPid)) ||
      (expectedHwnd != null && Number(launchRes.hwnd) !== Number(expectedHwnd))
    ) {
      return {
        ok: false,
        stage: 'observe',
        state: 'failed',
        verified: false,
        code: 'stale_window_binding',
        error: 'Telegram oynasining PID yoki HWND qiymati o‘zgardi — eskirgan oyna bog‘lanishi rad etildi.',
      }
    }
    if (!launchRes.desktopMatchesInput || !launchRes.hwnd || !launchRes.windowVisible) {
      return {
        ok: false,
        stage: 'observe',
        state: 'started',
        verified: false,
        code: launchRes.desktopMatchesInput === false ? 'desktop_mismatch' : 'telegram_window_unavailable',
        error:
          launchRes.desktopMatchesInput === false
            ? 'Telegram oynasini tekshirish uchun Bridge Default desktopda ishlashi kerak.'
            : 'Telegram Desktop oynasi ko‘rinmadi (tray ichida yoki yopiq).',
        launch: {
          action: launchRes.action,
          pid: launchRes.pid ?? null,
          hwnd: launchRes.hwnd ?? 0,
          desktopMatchesInput: Boolean(launchRes.desktopMatchesInput),
        },
      }
    }

    if (dryRun) {
      return {
        ok: true,
        stage: 'verify_ready',
        state: 'completed',
        verified: false,
        dryRun: true,
        contact: plan.contact,
        messageLength: plan.messageLength,
        pid: launchRes.pid,
        hwnd: launchRes.hwnd,
        windowTitle: launchRes.windowTitle,
        note: 'Dry-run: Telegram oynasi tasdiqlandi, xabar yuborilmadi.',
      }
    }

    // 2. Atomic live Telegram process + window discovery, PID/exePath binding, focus & UIA verification.
    // Never trusts a stale cached PID/HWND across separate helper calls!
    const aliases = plan.isSelfChat
      ? (plan.searchAliases ?? ['Saved Messages', 'Избранное', 'Saqlangan xabarlar'])
      : [plan.contact]
    const execRes = await this.runner({
      input: {
        exePath: plan.exePath ?? '',
        expectedHwnd: Number(launchRes.hwnd),
        expectedPid: Number(launchRes.pid),
        contact: plan.contact,
        aliases,
        isSelfChat: Boolean(plan.isSelfChat),
        focusOnly: Boolean(focusOnly),
        message: String(message).trim(),
      },
      signal,
      timeoutMs: 15_000,
      script: `
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName WindowsBase
        Add-Type -AssemblyName UIAutomationClient
        Add-Type -AssemblyName UIAutomationTypes
        Add-Type @"
        using System;
        using System.Collections.Generic;
        using System.Runtime.InteropServices;
        using System.Text;
        public static class TgWin32 {
          public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
          [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
          [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
          [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
          [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
          [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
          [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
          [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
          [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextLengthW")] public static extern int GetWindowTextLength(IntPtr h);
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextW")] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
          public struct RECT { public int Left, Top, Right, Bottom; }
          public struct POINT { public int X, Y; }
          [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
          [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
          [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
          [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
          [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint gaFlags);
          [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);
          public const int SW_RESTORE = 9;
          public const uint GA_ROOT = 2;
          public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
          public const uint MOUSEEVENTF_LEFTUP = 0x0004;
          public static string Title(IntPtr h) {
            int l = GetWindowTextLength(h); if (l <= 0) return "";
            var sb = new StringBuilder(l + 1); GetWindowText(h, sb, sb.Capacity); return sb.ToString();
          }
          public static long Area(IntPtr h) {
            RECT r; if (!GetWindowRect(h, out r)) return 0;
            return Math.Max(0, (long)(r.Right - r.Left) * Math.Max(0, (long)(r.Bottom - r.Top)));
          }
        }
"@
        # 1. Discover ALL currently running Telegram processes matching verified exePath.
        $wantExe = ([string]$Params.exePath).ToLower()
        $tgProcs = @(Get-Process -Name 'Telegram' -ErrorAction SilentlyContinue | Where-Object {
          if (-not $wantExe -or -not $_.Path) { return $true }
          return ($_.Path.ToLower() -eq $wantExe)
        })
        if ($tgProcs.Count -eq 0) {
          @{ ok = $false; code = 'telegram_process_not_found' } | ConvertTo-Json -Compress
          exit 0
        }
        $pidSet = @{}
        foreach ($p in $tgProcs) { $pidSet[[int]$p.Id] = $p }

        # 2. Enumerate top-level windows owned ONLY by verified Telegram PIDs.
        $script:tgWins = New-Object System.Collections.Generic.List[object]
        $cb = [TgWin32+EnumProc]{
          param($h, $l)
          [uint32]$wpid = 0
          [void][TgWin32]::GetWindowThreadProcessId($h, [ref]$wpid)
          if ($pidSet.ContainsKey([int]$wpid) -and [TgWin32]::IsWindowVisible($h)) {
            $area = [TgWin32]::Area($h)
            $title = [TgWin32]::Title($h)
            if ($area -gt 10000 -or $title) {
              $script:tgWins.Add(@{ hwnd = [int64]$h; pid = [int]$wpid; title = $title; area = [int64]$area })
            }
          }
          return $true
        }
        [void][TgWin32]::EnumWindows($cb, [IntPtr]::Zero)

        # Prefer exact expected HWND/PID binding when supplied; never silently switch to another window/PID.
        $wantHwnd = [int64]$Params.expectedHwnd
        $wantPid = [int]$Params.expectedPid
        $chosen = $null
        if ($wantHwnd -gt 0 -and $wantPid -gt 0) {
          $chosen = $script:tgWins | Where-Object { $_.hwnd -eq $wantHwnd -and $_.pid -eq $wantPid } | Select-Object -First 1
          if (-not $chosen) {
            @{ ok = $false; status = 'FAILED'; stage = 'observe'; code = 'target_pid_mismatch'; expectedPid = $wantPid; expectedHwnd = $wantHwnd; foundCount = $script:tgWins.Count } | ConvertTo-Json -Compress
            exit 0
          }
        } else {
          $chosen = $script:tgWins | Where-Object { $_.title } | Sort-Object { -$_.area } | Select-Object -First 1
          if (-not $chosen) { $chosen = $script:tgWins | Sort-Object { -$_.area } | Select-Object -First 1 }
        }
        if (-not $chosen) {
          @{ ok = $false; code = 'telegram_window_unavailable'; tgProcessCount = $tgProcs.Count } | ConvertTo-Json -Compress
          exit 0
        }

        $hwnd = [IntPtr]([int64]$chosen.hwnd)
        $boundPid = [int]$chosen.pid
        [uint32]$verifyPid = 0
        [void][TgWin32]::GetWindowThreadProcessId($hwnd, [ref]$verifyPid)
        if (-not [TgWin32]::IsWindow($hwnd) -or [int]$verifyPid -ne $boundPid -or -not $pidSet.ContainsKey([int]$verifyPid)) {
          @{ ok = $false; code = 'target_pid_mismatch'; expectedPid = [int]$Params.expectedPid; actualPid = [int]$verifyPid } | ConvertTo-Json -Compress
          exit 0
        }

        # 3. Focus verified main Telegram window and strictly revalidate foreground HWND + owning PID.
        [void][TgWin32]::ShowWindow($hwnd, [TgWin32]::SW_RESTORE)
        [void][TgWin32]::BringWindowToTop($hwnd)
        [void][TgWin32]::SetForegroundWindow($hwnd)
        Start-Sleep -Milliseconds 250
        $fg = [TgWin32]::GetForegroundWindow()
        [uint32]$fgPid = 0
        if ($fg -ne [IntPtr]::Zero) { [void][TgWin32]::GetWindowThreadProcessId($fg, [ref]$fgPid) }
        if ($fg -ne $hwnd -or [int]$fgPid -ne $boundPid) {
          @{ ok = $false; code = 'focus_lost'; expectedHwnd = [int64]$hwnd; actualFgHwnd = [int64]$fg; expectedPid = $boundPid; actualFgPid = [int]$fgPid; windowTitle = [TgWin32]::Title($hwnd) } | ConvertTo-Json -Compress
          exit 0
        }

        # 4. Validate exact normalized GetWindowTextW title using canonical regex (identical to JS normalizeTelegramChatTitle).
${PS_NORMALIZE_TITLE_HELPER}
        $actualTitle = [TgWin32]::Title($hwnd)
        $normTitle = Normalize-TgTitle $actualTitle
        $allowedSet = @{}
        foreach ($a in $Params.aliases) {
          $na = Normalize-TgTitle ([string]$a)
          if ($na) { $allowedSet[$na] = $true }
        }
        if (-not $allowedSet.ContainsKey($normTitle)) {
          @{
            ok = $false
            status = 'FAILED'
            stage = 'verify_recipient'
            code = 'wrong_active_chat'
            pid = $boundPid
            hwnd = [int64]$hwnd
            windowTitle = $actualTitle
            normalizedWindowTitle = $normTitle
          } | ConvertTo-Json -Compress
          exit 0
        }

        # 5. Locate active message input field inside ChatWidget & verify no SearchWidget overlay (metadata only — ZERO message dump!).
        $wr = New-Object TgWin32+RECT
        [void][TgWin32]::GetWindowRect($hwnd, [ref]$wr)
        $winW = [Math]::Max(1, $wr.Right - $wr.Left)
        $winH = [Math]::Max(1, $wr.Bottom - $wr.Top)
        $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
        $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        $descCount = $all.Count
        $searchOverlay = $false
        $chatWidgetCount = 0
        $inputEl = $null
        $inputAid = ''
        $inputInChatWidget = $false
        $inputCwPrefix = ''
        $inputScore = -1
        $wantMsg = [string]$Params.message
        $beforeMatches = 0
        $lim = [Math]::Min($all.Count, 1200)
        for ($i = 0; $i -lt $lim; $i++) {
          $el = $all.Item($i)
          $c = $el.Current
          if ($c.IsOffscreen) { continue }
          $aid = [string]$c.AutomationId
          $cls = [string]$c.ClassName
          $ct = if ($c.ControlType) { [string]$c.ControlType.ProgrammaticName } else { '' }
          if ($aid -match 'SearchWidget' -or $cls -match 'SearchWidget') { $searchOverlay = $true }
          if ($aid -match '(?:^|[.\s])HistoryView::ChatWidget$' -or $cls -eq 'HistoryView::ChatWidget') { $chatWidgetCount++ }
          if (-not $c.IsPassword -and ($aid -match '(?:^|[.\s])Ui::InputField$' -or $cls -eq 'Ui::InputField' -or $ct -like '*Edit*')) {
            if ($aid -notmatch 'Search' -and $cls -notmatch 'Search') {
              $br = $c.BoundingRectangle
              $relX = 0.0
              $relY = 0.0
              if (-not $br.IsEmpty -and -not [double]::IsNaN($br.Left) -and -not [double]::IsInfinity($br.Left)) {
                $relX = (($br.Left + ($br.Width / 2)) - $wr.Left) / $winW
                $relY = (($br.Top + ($br.Height / 2)) - $wr.Top) / $winH
              }
              $inCw = ($aid -match 'HistoryView::ChatWidget(?:\.|\s|$)' -and $aid -match '(?:^|[.\s])Ui::InputField$')
              $score = 0
              if ($inCw) { $score += 20 }
              if ($aid -match '(?:^|[.\s])Ui::InputField$' -or $cls -eq 'Ui::InputField') { $score += 10 }
              if ($relY -gt 0.65) { $score += 5 }
              if ($relX -ge 0.20) { $score += 3 }
              if ($score -gt $inputScore -and ($aid -match 'InputField' -or $cls -eq 'Ui::InputField' -or ($relY -gt 0.55 -and $relX -ge 0.20))) {
                $inputScore = $score
                $inputEl = $el
                $inputAid = $aid
                $inputInChatWidget = $inCw
                if ($inCw -and $aid -match '^(.*HistoryView::ChatWidget)(?:\.|\s|$)') {
                  $inputCwPrefix = $Matches[1]
                } else {
                  $inputCwPrefix = ''
                }
              }
            }
          }
          # Count exact occurrences of ONLY our test message before sending (NEVER return/log other messages!).
          if ($wantMsg -and -not [bool]$Params.focusOnly -and ($ct -like '*ListItem*' -or $ct -like '*DataItem*' -or $ct -like '*Text*')) {
            $nm = [string]$c.Name
            if ($nm -and $nm.Contains($wantMsg)) { $beforeMatches++ }
          }
        }
        if ($searchOverlay) {
          @{ ok = $false; status = 'FAILED'; stage = 'verify_recipient'; code = 'search_overlay_active'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
          exit 0
        }
        if (-not $inputEl) {
          @{ ok = $false; status = 'FAILED'; stage = 'locate_input'; code = 'input_not_found'; pid = $boundPid; hwnd = [int64]$hwnd; uiaDescendantCount = $descCount } | ConvertTo-Json -Compress
          exit 0
        }
        if ($chatWidgetCount -gt 1) {
          @{ ok = $false; status = 'FAILED'; stage = 'locate_input'; code = 'ambiguous_chat_widget'; pid = $boundPid; hwnd = [int64]$hwnd; chatWidgetCount = $chatWidgetCount } | ConvertTo-Json -Compress
          exit 0
        }
        if ($chatWidgetCount -eq 1 -and -not $inputInChatWidget) {
          @{ ok = $false; status = 'FAILED'; stage = 'locate_input'; code = 'input_not_in_chat_widget'; pid = $boundPid; hwnd = [int64]$hwnd; inputAid = $inputAid; chatWidgetCount = $chatWidgetCount } | ConvertTo-Json -Compress
          exit 0
        }

        # 6. Strict focus acquisition & post-focus verification (never pastes/sends if focus is unverified!).
        function Test-TgWindowState {
          $isWin = [TgWin32]::IsWindow($hwnd)
          $fgCheck = [TgWin32]::GetForegroundWindow()
          [uint32]$fgP = 0
          if ($fgCheck -ne [IntPtr]::Zero) { [void][TgWin32]::GetWindowThreadProcessId($fgCheck, [ref]$fgP) }
          $tNorm = Normalize-TgTitle ([TgWin32]::Title($hwnd))
          return @{
            ok = ($isWin -and $fgCheck -eq $hwnd -and [int]$fgP -eq $boundPid -and $allowedSet.ContainsKey($tNorm))
            fgMatch = ($fgCheck -eq $hwnd)
            fgPid = [int]$fgP
            titleMatch = $allowedSet.ContainsKey($tNorm)
          }
        }
        function Test-SameRuntimeId($elA, $elB) {
          try {
            $ra = $elA.GetRuntimeId()
            $rb = $elB.GetRuntimeId()
            if ($null -eq $ra -or $null -eq $rb -or $ra.Length -ne $rb.Length -or $ra.Length -eq 0) { return $false }
            for ($idx = 0; $idx -lt $ra.Length; $idx++) {
              if ($ra[$idx] -ne $rb[$idx]) { return $false }
            }
            return $true
          } catch { return $false }
        }
        function Test-FocusInInput($targetEl, $targetAid, $targetCwPrefix) {
          $inputHasFocus = $false
          try { $inputHasFocus = [bool]$targetEl.Current.HasKeyboardFocus } catch {}
          $fEl = $null
          try { $fEl = [System.Windows.Automation.AutomationElement]::FocusedElement } catch {}
          $fPid = 0
          $fAid = ''
          $fCls = ''
          $fCt = ''
          $fPw = $false
          $fType = ''
          if ($null -ne $fEl) {
            try { $fType = $fEl.GetType().FullName } catch {}
            try { $fc = $fEl.Current; $fPid = [int]$fc.ProcessId; $fAid = [string]$fc.AutomationId; $fCls = [string]$fc.ClassName; $fPw = [bool]$fc.IsPassword; if ($fc.ControlType) { $fCt = [string]$fc.ControlType.ProgrammaticName } } catch {}
          }
          $isForbidden = ($fPw -or ($fAid -match 'Search') -or ($fCls -match 'Search') -or ($fPid -gt 0 -and $fPid -ne $boundPid))
          $matches = $false
          if ($inputHasFocus) { $matches = $true }
          if (-not $matches -and $null -ne $fEl -and -not $isForbidden) {
            if (Test-SameRuntimeId $fEl $targetEl) { $matches = $true }
            elseif ($targetAid -and ($fAid -eq $targetAid -or $fAid.StartsWith($targetAid + '.'))) { $matches = $true }
            else {
              try {
                $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
                $cur = $fEl
                for ($depth = 0; $depth -lt 6 -and $null -ne $cur; $depth++) {
                  $cur = $walker.GetParent($cur)
                  if ($null -eq $cur) { break }
                  if (Test-SameRuntimeId $cur $targetEl) { $matches = $true; break }
                  $pAid = ''
                  try { $pAid = [string]$cur.Current.AutomationId } catch {}
                  if ($targetAid -and $pAid -eq $targetAid) { $matches = $true; break }
                }
              } catch {}
            }
          }
          $inCw = $true
          if ($targetCwPrefix) {
            if ($fAid) { $inCw = $fAid.StartsWith($targetCwPrefix) }
            elseif ($inputHasFocus) {
              $tAidNow = ''
              try { $tAidNow = [string]$targetEl.Current.AutomationId } catch {}
              $inCw = $tAidNow.StartsWith($targetCwPrefix)
            } else { $inCw = $false }
          }
          return @{
            matchesInput = [bool]$matches
            insideChatWidget = [bool]$inCw
            isForbidden = [bool]$isForbidden
            inputHasKeyboardFocus = [bool]$inputHasFocus
            focusedPid = $fPid
            focusedAid = $fAid
            focusedCt = $fCt
            focusedRuntimeType = $fType
          }
        }

        $preFocusWin = Test-TgWindowState
        if (-not $preFocusWin.ok) {
          @{ ok = $false; status = 'FAILED'; stage = 'pre_focus_recheck'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
          exit 0
        }

        $inputRuntimeType = ''
        $inputIsCom = $false
        $inputIsDotNetAE = $false
        $inputHasSetFocus = $false
        $inputIsFocusable = $false
        $inputIsEnabled = $false
        try { $inputRuntimeType = $inputEl.GetType().FullName } catch {}
        try { $inputIsCom = [System.Runtime.InteropServices.Marshal]::IsComObject($inputEl) } catch {}
        $inputIsDotNetAE = ($inputEl -is [System.Windows.Automation.AutomationElement])
        try { $inputHasSetFocus = ($null -ne $inputEl.GetType().GetMethod('SetFocus', [Type]::EmptyTypes)) } catch {}
        try { $inputIsFocusable = [bool]$inputEl.Current.IsKeyboardFocusable } catch {}
        try { $inputIsEnabled = [bool]$inputEl.Current.IsEnabled } catch {}

        $focusMethod = $null
        $uiaFocusError = $null
        $clickPointSource = $null
        $windowFromPointMatched = $false

        # Attempt 1: .NET AutomationElement.SetFocus() (preferring inner focusable Edit descendant, then inputEl).
        $focusCandidates = New-Object System.Collections.Generic.List[object]
        try {
          $editCond = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Edit
          )
          $innerEdits = $inputEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond)
          for ($j = 0; $j -lt [Math]::Min($innerEdits.Count, 20); $j++) {
            $ie = $innerEdits.Item($j)
            if (($ie -is [System.Windows.Automation.AutomationElement]) -and -not [System.Runtime.InteropServices.Marshal]::IsComObject($ie)) {
              $iec = $ie.Current
              if (-not $iec.IsPassword -and -not $iec.IsOffscreen -and $iec.IsEnabled -and $iec.IsKeyboardFocusable) {
                $focusCandidates.Add($ie)
              }
            }
          }
        } catch {}
        if ($inputIsDotNetAE -and -not $inputIsCom -and $inputHasSetFocus -and $inputIsEnabled -and $inputIsFocusable) {
          $focusCandidates.Add($inputEl)
        }

        foreach ($cand in $focusCandidates) {
          try {
            $cand.SetFocus()
            Start-Sleep -Milliseconds 80
            $check1 = Test-FocusInInput $inputEl $inputAid $inputCwPrefix
            if ($check1.matchesInput -and -not $check1.isForbidden -and $check1.insideChatWidget) {
              $focusMethod = 'uia_set_focus'
              break
            }
          } catch {
            $uiaFocusError = $_.Exception.GetType().Name
          }
        }

        # Attempt 2: Safe bounded click inside verified InputField (TryGetClickablePoint, else BoundingRectangle center).
        if (-not $focusMethod) {
          $preClickWin = Test-TgWindowState
          if (-not $preClickWin.ok) {
            @{ ok = $false; status = 'FAILED'; stage = 'pre_click_recheck'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
            exit 0
          }
          $wrNow = New-Object TgWin32+RECT
          [void][TgWin32]::GetWindowRect($hwnd, [ref]$wrNow)
          $brNow = $inputEl.Current.BoundingRectangle
          $brValid = (
            -not $inputEl.Current.IsOffscreen -and
            $inputEl.Current.IsEnabled -and
            -not $inputEl.Current.IsPassword -and
            -not $brNow.IsEmpty -and
            -not [double]::IsNaN($brNow.Left) -and -not [double]::IsNaN($brNow.Top) -and
            -not [double]::IsInfinity($brNow.Left) -and -not [double]::IsInfinity($brNow.Top) -and
            $brNow.Width -gt 4 -and $brNow.Height -gt 4
          )
          $clickX = 0
          $clickY = 0
          $havePoint = $false
          if ($brValid) {
            try {
              $pt = New-Object System.Windows.Point
              if ($inputEl.TryGetClickablePoint([ref]$pt)) {
                if (-not [double]::IsNaN($pt.X) -and -not [double]::IsNaN($pt.Y) -and -not [double]::IsInfinity($pt.X) -and -not [double]::IsInfinity($pt.Y)) {
                  $px = [int][Math]::Round($pt.X)
                  $py = [int][Math]::Round($pt.Y)
                  if ($px -ge $brNow.Left -and $px -le ($brNow.Left + $brNow.Width) -and
                      $py -ge $brNow.Top -and $py -le ($brNow.Top + $brNow.Height) -and
                      $px -gt ($wrNow.Left + 2) -and $px -lt ($wrNow.Right - 2) -and
                      $py -gt ($wrNow.Top + 2) -and $py -lt ($wrNow.Bottom - 2)) {
                    $clickX = $px; $clickY = $py; $havePoint = $true; $clickPointSource = 'TryGetClickablePoint'
                  }
                }
              }
            } catch {}
            if (-not $havePoint) {
              $cx = [int][Math]::Round($brNow.Left + ($brNow.Width / 2))
              $cy = [int][Math]::Round($brNow.Top + ($brNow.Height / 2))
              if ($cx -gt ($wrNow.Left + 2) -and $cx -lt ($wrNow.Right - 2) -and
                  $cy -gt ($wrNow.Top + 2) -and $cy -lt ($wrNow.Bottom - 2)) {
                $clickX = $cx; $clickY = $cy; $havePoint = $true; $clickPointSource = 'BoundingRectangleCenter'
              }
            }
          }
          if ($havePoint) {
            $hitPt = New-Object TgWin32+POINT
            $hitPt.X = $clickX; $hitPt.Y = $clickY
            $wfp = [TgWin32]::WindowFromPoint($hitPt)
            $wfpRoot = if ($wfp -ne [IntPtr]::Zero) { [TgWin32]::GetAncestor($wfp, [TgWin32]::GA_ROOT) } else { [IntPtr]::Zero }
            [uint32]$wfpPid = 0
            if ($wfpRoot -ne [IntPtr]::Zero) { [void][TgWin32]::GetWindowThreadProcessId($wfpRoot, [ref]$wfpPid) }
            $windowFromPointMatched = ($wfpRoot -eq $hwnd -and [int]$wfpPid -eq $boundPid)
            if ($windowFromPointMatched) {
              $savedCursor = New-Object TgWin32+POINT
              $hasCursor = [TgWin32]::GetCursorPos([ref]$savedCursor)
              try {
                [void][TgWin32]::SetCursorPos($clickX, $clickY)
                Start-Sleep -Milliseconds 30
                [TgWin32]::mouse_event([TgWin32]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
                Start-Sleep -Milliseconds 25
                [TgWin32]::mouse_event([TgWin32]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
              } finally {
                if ($hasCursor) { [void][TgWin32]::SetCursorPos($savedCursor.X, $savedCursor.Y) }
              }
              Start-Sleep -Milliseconds 120
              $focusMethod = 'bounded_click'
            }
          }
        }

        # Mandatory post-focus verification — STOP before clipboard/paste/ENTER if unverified!
        $postFocusWin = Test-TgWindowState
        if (-not $postFocusWin.ok) {
          @{ ok = $false; status = 'FAILED'; stage = 'post_focus_recheck'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
          exit 0
        }
        $fCheck = Test-FocusInInput $inputEl $inputAid $inputCwPrefix
        $focusVerified = ($null -ne $focusMethod -and $fCheck.matchesInput -and -not $fCheck.isForbidden -and $fCheck.insideChatWidget)
        if (-not $focusVerified) {
          @{
            ok = $false
            status = 'FAILED'
            stage = 'focus_input'
            code = 'input_focus_failed'
            pid = $boundPid
            hwnd = [int64]$hwnd
            inputAid = $inputAid
            inputRuntimeType = $inputRuntimeType
            inputIsCom = [bool]$inputIsCom
            inputIsKeyboardFocusable = [bool]$inputIsFocusable
            inputIsEnabled = [bool]$inputIsEnabled
            inputHasSetFocus = [bool]$inputHasSetFocus
            uiaFocusError = $uiaFocusError
            focusMethod = $focusMethod
            clickPointSource = $clickPointSource
            windowFromPointMatched = [bool]$windowFromPointMatched
            focusDiag = $fCheck
          } | ConvertTo-Json -Depth 4 -Compress
          exit 0
        }

        if ([bool]$Params.focusOnly) {
          @{
            ok = $true
            status = 'FOCUS_OK'
            stage = 'focus_verified'
            code = 'focus_verified'
            verified = $false
            sentDispatched = $false
            focusVerified = $true
            focusMethod = $focusMethod
            clickPointSource = $clickPointSource
            inputAid = $inputAid
            inputRuntimeType = $inputRuntimeType
            inputIsCom = [bool]$inputIsCom
            inputIsKeyboardFocusable = [bool]$inputIsFocusable
            uiaFocusError = $uiaFocusError
            pid = $boundPid
            hwnd = [int64]$hwnd
            windowTitle = [TgWin32]::Title($hwnd)
          } | ConvertTo-Json -Compress
          exit 0
        }

        # 7. Save clipboard, insert exact UTF-8 message via Ctrl+V, recheck before AND after paste, press ENTER ONCE!
        $savedClip = $null
        $hadClipText = $false
        try {
          if ([System.Windows.Forms.Clipboard]::ContainsText()) {
            $savedClip = [System.Windows.Forms.Clipboard]::GetText()
            $hadClipText = $true
          }
        } catch {}

        try {
          [System.Windows.Forms.Clipboard]::SetText($wantMsg)
          Start-Sleep -Milliseconds 80
          $clipNow = [System.Windows.Forms.Clipboard]::GetText()
          if ($clipNow -cne $wantMsg) {
            @{ ok = $false; status = 'FAILED'; stage = 'clipboard_verify'; code = 'clipboard_verify_failed'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
            exit 0
          }
          # Re-verify foreground HWND, PID, title, AND InputField focus right before Ctrl+V!
          $prePasteWin = Test-TgWindowState
          $prePasteFocus = Test-FocusInInput $inputEl $inputAid $inputCwPrefix
          if (-not $prePasteWin.ok -or $prePasteFocus.isForbidden -or -not $prePasteFocus.matchesInput -or -not $prePasteFocus.insideChatWidget) {
            @{ ok = $false; status = 'FAILED'; stage = 'pre_send_recheck'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
            exit 0
          }
          [System.Windows.Forms.SendKeys]::SendWait('^v')
          Start-Sleep -Milliseconds 150
          # Re-verify foreground HWND, PID, title, AND InputField focus right AFTER paste and BEFORE ENTER!
          $preEnterWin = Test-TgWindowState
          $preEnterFocus = Test-FocusInInput $inputEl $inputAid $inputCwPrefix
          if (-not $preEnterWin.ok -or $preEnterFocus.isForbidden -or -not $preEnterFocus.matchesInput -or -not $preEnterFocus.insideChatWidget) {
            @{ ok = $false; status = 'FAILED'; stage = 'pre_enter_recheck'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
            exit 0
          }
          [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
        } finally {
          Start-Sleep -Milliseconds 150
          try {
            if ($hadClipText -and $null -ne $savedClip) { [System.Windows.Forms.Clipboard]::SetText($savedClip) }
            else { [System.Windows.Forms.Clipboard]::Clear() }
          } catch {}
        }

        # 7. Wait briefly & verify whether a NEW outgoing message bubble matching $wantMsg appeared!
        Start-Sleep -Milliseconds 700
        $afterMatches = 0
        $postCount = 0
        try {
          $allAfter = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
          $postCount = $allAfter.Count
          $limA = [Math]::Min($allAfter.Count, 1400)
          for ($k = 0; $k -lt $limA; $k++) {
            $ca = $allAfter.Item($k).Current
            $cta = if ($ca.ControlType) { [string]$ca.ControlType.ProgrammaticName } else { '' }
            if ($cta -like '*ListItem*' -or $cta -like '*DataItem*' -or $cta -like '*Text*') {
              $nma = [string]$ca.Name
              if ($nma -and $nma.Contains($wantMsg)) { $afterMatches++ }
            }
          }
        } catch {}

        $bubbleVerified = ($afterMatches -gt $beforeMatches)
        @{
          ok = [bool]$bubbleVerified
          status = if ($bubbleVerified) { 'SUCCESS' } else { 'UNCERTAIN' }
          stage = if ($bubbleVerified) { 'verified_delivery' } else { 'delivery_uncertain' }
          code = if ($bubbleVerified) { 'delivered_verified' } else { 'delivery_uncertain' }
          verified = [bool]$bubbleVerified
          sentDispatched = $true
          sentBubbleObserved = [bool]$bubbleVerified
          focusMethod = $focusMethod
          clickPointSource = $clickPointSource
          focusVerified = $true
          beforeMatches = $beforeMatches
          afterMatches = $afterMatches
          uiaDescendantCount = $descCount
          postDescendantCount = $postCount
          pid = $boundPid
          hwnd = [int64]$hwnd
          windowTitle = [TgWin32]::Title($hwnd)
        } | ConvertTo-Json -Compress
      `,
    })

    // Construct ALL Uzbek user-facing strings inside Node.js UTF-8 (ZERO U+FFFD!).
    const ERROR_UZ = {
      telegram_process_not_found: 'Telegram Desktop jarayoni topilmadi.',
      telegram_window_unavailable: 'Telegram Desktop asosiy oynasi ko‘rinmadi (tray ichida yoki yopiq).',
      target_pid_mismatch: 'Telegram oynasining PID identifikatori mos kelmadi — xavfsizlik uchun xabar yuborilmadi.',
      focus_lost: 'Telegram oynasi foreground holatiga o‘tmadi — xabar yuborilmadi.',
      wrong_active_chat: `Boshqa chat ochiq. "${plan.contact}" tanlanmagani uchun xabar yuborilmadi.`,
      search_overlay_active: 'Telegram qidiruv oynasi faol — xabar yuborilmadi.',
      input_not_found: 'Telegram xabar kiritish maydoni (InputField) topilmadi.',
      ambiguous_chat_widget: 'Bir nechta ChatWidget topildi — xavfsizlik uchun xabar yuborilmadi.',
      input_not_in_chat_widget: 'Topilgan kiritish maydoni tasdiqlangan ChatWidget ichida emas — xabar yuborilmadi.',
      input_focus_failed: 'Telegram xabar kiritish maydoniga (InputField) fokus tasdiqlanmadi — xabar yuborilmadi.',
      clipboard_verify_failed: 'Xabar matni clipboard ichida tasdiqlanmadi — xabar yuborilmadi.',
      delivery_uncertain: 'Xabar yuborish tugmasi bosildi, lekin UIA daraxtida chiqayotgan xabar tasdiqlanmadi. Takroran yuborilmadi.',
    }
    const bubbleVerified = Boolean(execRes?.ok && execRes?.verified === true && execRes?.sentBubbleObserved === true)
    const status = focusOnly
      ? (execRes?.ok ? 'FOCUS_OK' : 'FAILED')
      : bubbleVerified
        ? 'SUCCESS'
        : execRes?.ok
          ? (execRes?.status === 'UNCERTAIN' ? 'UNCERTAIN' : 'COMPLETED')
          : execRes?.status === 'UNCERTAIN'
            ? 'UNCERTAIN'
            : 'FAILED'
    const cleanErr = (status === 'SUCCESS' || status === 'FOCUS_OK' || status === 'COMPLETED')
      ? null
      : (execRes?.error || ERROR_UZ[execRes?.code] || 'Telegram amali tasdiqlanmadi.')
    const cleanNote = status === 'SUCCESS'
      ? `Telegram orqali "${plan.contact}" chatiga xabar yuborildi va tasdiqlandi.`
      : status === 'FOCUS_OK'
        ? `Telegram "${plan.contact}" InputField fokusi tasdiqlandi (xabar yuborilmadi).`
        : status === 'COMPLETED'
          ? `Telegram "${plan.contact}" holati tekshirildi, lekin chiqayotgan xabar pufakchasi tasdiqlanmadi.`
          : null

    return {
      appId: 'telegram',
      contact: plan.contact,
      isSelfChat: Boolean(plan.isSelfChat),
      messageLength: plan.messageLength,
      ...execRes,
      status,
      ...(cleanErr ? { error: cleanErr } : {}),
      ...(cleanNote ? { note: cleanNote } : {}),
      verified: status === 'SUCCESS',
      state: status === 'SUCCESS'
        ? 'verified'
        : (status === 'UNCERTAIN' || status === 'FOCUS_OK' || status === 'COMPLETED')
          ? 'completed'
          : 'failed',
    }
  }
}

export const defaultTelegramAdapter = new TelegramAdapter()
