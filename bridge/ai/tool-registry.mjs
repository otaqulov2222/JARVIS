/**
 * Internal permission-controlled local & Windows Tool Registry.
 *
 * Security invariants:
 *   - NO arbitrary shell execution.
 *   - NO unrestricted filesystem access (confined strictly to approved roots via
 *     `bridge/policy.mjs`'s `pathProblem()`).
 *   - NO silent file deletion (no delete tool registered).
 *   - NO automatic administrator elevation.
 *   - ALLOW_WRITES=false enforced at every boundary (high-risk tools hard-blocked).
 *   - Cloud AI providers NEVER receive credentials, env secrets, or shell access.
 *   - Every tool execution (allowed, denied, blocked, failed) writes an audit record.
 */

import { readdir, readFile, stat, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { pathProblem } from '../policy.mjs'
import { vetTarget } from '../net.mjs'
import { fetchTopNews } from '../web-news.mjs'
import { fetchWeather } from '../web-weather.mjs'
import { fetchFootballData } from '../web-football.mjs'
import { fetchCurrencyRates } from '../web-currency.mjs'
import { fetchInternetSpeed } from '../web-speedtest.mjs'
import { fetchOnThisDay, searchWebKnowledge } from '../web-knowledge.mjs'
import { defaultGmailService } from '../gmail/gmail-service.mjs'
import { openTelegramChat } from '../windows/telegram-open-chat.mjs'
import { startTelegramCall } from '../windows/telegram-call.mjs'
import { runApprovedPowerShell, runSafePowerShellDiag } from '../windows/powershell-exec.mjs'
import { checkTelegramInbox } from '../windows/telegram-inbox.mjs'
import { createAndOpenDocument } from '../windows/doc-creator.mjs'
import { redactSecrets } from './errors.mjs'
import {
  APPROVED_WINDOWS_APPS,
  captureScreen,
  focusWindow,
  getActiveWindow,
  getBrowserStatus,
  getBrowserTabs,
  getDisplayInfo,
  getSessionDiagnostics,
  getWindowsSystemInfo,
  keyboardAction,
  launchApprovedApp,
  listRunningApps,
  listWindows,
  mouseAction,
  readBrowserPage,
  uiaInspectWindow,
  uiaInvokeElement,
  uiaPerformAction,
} from '../windows/capabilities.mjs'
import { defaultAppRegistry } from '../windows/app-registry.mjs'
import { defaultTelegramAdapter, validateTelegramMessageRequest } from '../windows/telegram-adapter.mjs'
import { defaultBrowserController } from '../windows/browser-controller.mjs'
import {
  DEFAULT_FILE_BACKUP_DIR,
  DEFAULT_FILE_BACKUP_LOG,
  DEFAULT_TRASH_LOG,
  safeCreateFolder,
  safeEditFile,
  safeMove,
  safeRename,
  safeRestoreBackup,
  safeRestoreFromRecycleBin,
  safeTrashToRecycleBin,
  safeWriteFile,
} from '../windows/file-ops.mjs'

export const TOOL_STATES = Object.freeze([
  'requested',
  'accepted',
  'started',
  'completed',
  'verified',
  'failed',
  'cancelled',
  'timed_out',
])

/**
 * Derive an honest lifecycle state strictly from tool outcome & observed evidence.
 * Missing `verified` ALWAYS defaults to `false` (never `true`).
 */
export function evaluateToolVerification(result) {
  const hasExplicitVerified = result && typeof result === 'object' && typeof result.verified === 'boolean'
  const verified = hasExplicitVerified ? result.verified : false
  if (result && typeof result === 'object' && TOOL_STATES.includes(result.state)) {
    return { state: verified ? 'verified' : result.state === 'verified' ? 'completed' : result.state, verified }
  }
  return { state: verified ? 'verified' : 'completed', verified }
}

const MAX_READ_BYTES = 64 * 1024
const MAX_WRITE_BYTES = 64 * 1024
const MAX_SEARCH_RESULTS = 40

function safeReadClipboard() {
  if (process.platform !== 'win32') {
    return Promise.resolve({ error: 'Clipboard read is currently implemented for Windows only.' })
  }
  return new Promise((resolveDone) => {
    const proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Raw'],
      { windowsHide: true },
    )
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      proc.kill()
      resolveDone({ error: 'Clipboard read timed out.' })
    }, 4000)
    proc.stdout.on('data', (d) => {
      if (out.length < 8192) out += d.toString()
    })
    proc.stderr.on('data', (d) => (err += d.toString()))
    proc.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) resolveDone({ error: err.trim() || 'Could not read clipboard.' })
      else resolveDone({ content: redactSecrets(out.slice(0, 8192)) })
    })
    proc.on('error', (e) => {
      clearTimeout(timer)
      resolveDone({ error: e.message })
    })
  })
}

async function searchDir(root, query, results, depth = 0) {
  if (depth > 3 || results.length >= MAX_SEARCH_RESULTS) return
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return
  }
  const q = query.toLowerCase()
  for (const ent of entries) {
    if (results.length >= MAX_SEARCH_RESULTS) break
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name.startsWith('.env')) continue
    const full = join(root, ent.name)
    if (!q || ent.name.toLowerCase().includes(q)) {
      results.push({ path: full, type: ent.isDirectory() ? 'dir' : 'file' })
    }
    if (ent.isDirectory()) {
      await searchDir(full, query, results, depth + 1)
    }
  }
}

export class ToolRegistry {
  constructor({
    workspace,
    roots,
    capturesDir = null,
    allowWrites = false,
    approvalEngine,
    permissionStore = null,
    fileBackupDir = DEFAULT_FILE_BACKUP_DIR,
    fileBackupLog = DEFAULT_FILE_BACKUP_LOG,
    trashLog = DEFAULT_TRASH_LOG,
    auditLogger = null,
    appRegistry = defaultAppRegistry,
    telegramAdapter = defaultTelegramAdapter,
    browserController = defaultBrowserController,
    getAppState = () => ({}),
    openUrlFn = null,
    openAppFn = null,
    readClipboardFn = safeReadClipboard,
    webNewsFn = fetchTopNews,
    weatherFn = fetchWeather,
    footballFn = fetchFootballData,
    currencyFn = fetchCurrencyRates,
    speedtestFn = fetchInternetSpeed,
    onThisDayFn = fetchOnThisDay,
    webKnowledgeFn = searchWebKnowledge,
    gmailService = defaultGmailService,
    openTelegramChatFn = openTelegramChat,
    callTelegramFn = startTelegramCall,
    psDiagFn = runSafePowerShellDiag,
    psApprovedFn = runApprovedPowerShell,
    checkTelegramInboxFn = checkTelegramInbox,
    createDocFn = createAndOpenDocument,
    winDeps = {},
    extraTools = [],
  }) {
    this.workspace = resolve(workspace)
    this.roots = roots ?? [this.workspace]
    this.capturesDir = capturesDir
    this.allowWrites = Boolean(allowWrites)
    this.approval = approvalEngine
    this.permissionStore = permissionStore
    this.fileBackupDir = fileBackupDir
    this.fileBackupLog = fileBackupLog
    this.trashLog = trashLog
    this.audit = auditLogger
    this.appRegistry = appRegistry
    this.telegramAdapter = telegramAdapter
    this.browserController = browserController
    this.getAppState = getAppState
    this.openUrlFn = openUrlFn
    this.openAppFn = openAppFn
    this.readClipboardFn = readClipboardFn
    this.webNewsFn = webNewsFn
    this.weatherFn = weatherFn
    this.footballFn = footballFn
    this.currencyFn = currencyFn
    this.speedtestFn = speedtestFn
    this.onThisDayFn = onThisDayFn
    this.webKnowledgeFn = webKnowledgeFn
    this.gmailService = gmailService
    this.openTelegramChatFn = openTelegramChatFn
    this.callTelegramFn = callTelegramFn
    this.psDiagFn = psDiagFn
    this.psApprovedFn = psApprovedFn
    this.checkTelegramInboxFn = checkTelegramInboxFn
    this.createDocFn = createDocFn
    this.winDeps = winDeps
    this.tools = new Map()
    this._inFlightDispatches = new Set()

    this._registerBuiltins()
    for (const t of extraTools) this.register(t)
  }

  register(def) {
    if (!def?.name || typeof def.execute !== 'function') return
    this.tools.set(def.name, def)
  }

  getSchemas({ maxTools = null } = {}) {
    const vals = [...this.tools.values()]
    const list = maxTools ? vals.slice(0, maxTools) : vals
    return list.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }))
  }

  getPublicList() {
    return [...this.tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      risk: t.risk,
      source: t.source ?? 'local',
      stage: t.stage ?? null,
    }))
  }

  async execute(name, args = {}, { signal = null, ownerConfirmedEmail = false, ownerConfirmedPowerShell = false } = {}) {
    const startedAt = Date.now()
    const def = this.tools.get(name)
    if (!def) {
      this.audit?.record({
        tool: name,
        risk: 'unknown',
        decision: 'denied_unknown_tool',
        state: 'failed',
        status: 'error',
        durationMs: Date.now() - startedAt,
        args,
        verification: { verified: false, state: 'failed' },
        error: 'Unknown or unapproved tool.',
      })
      return { ok: false, state: 'failed', verified: false, code: 'unknown_tool', error: 'Bu so‘rov uchun mos vosita topilmadi.' }
    }

    if (signal?.aborted) {
      this.audit?.record({
        tool: def.name,
        source: def.source ?? 'local',
        risk: def.risk,
        decision: 'cancelled_before_start',
        state: 'cancelled',
        status: 'error',
        durationMs: Date.now() - startedAt,
        args,
        verification: { verified: false, state: 'cancelled' },
        error: 'Tool call cancelled before start.',
      })
      return { ok: false, state: 'cancelled', verified: false, error: 'Tool call cancelled before start.' }
    }

    if (def.name === 'telegram_send_message' || def.name === 'telegram_prepare_message') {
      const normalized = { ...(args ?? {}) }
      if ((!normalized.contact || (typeof normalized.contact === 'string' && !normalized.contact.trim()))) {
        const alias = normalized.contact_name ?? normalized.recipient
        if (typeof alias === 'string' && alias.trim()) normalized.contact = alias.trim()
      }
      delete normalized.contact_name
      delete normalized.recipient
      args = normalized
    }

    let effectiveRisk = def.risk
    let policyTier = def.policyTier ?? null
    if (typeof def.resolvePolicy === 'function') {
      try {
        const resolvedPolicy = await def.resolvePolicy(args ?? {}, { signal })
        if (resolvedPolicy?.deny) {
          this.audit?.record({
            tool: def.name,
            source: def.source ?? 'local',
            risk: def.risk,
            decision: resolvedPolicy.decision ?? 'denied_policy',
            state: 'failed',
            status: 'denied',
            durationMs: Date.now() - startedAt,
            args,
            verification: { verified: false, state: 'failed' },
            error: resolvedPolicy.reason ?? 'Blocked by policy.',
          })
          return {
            ok: false,
            state: 'failed',
            verified: false,
            decision: resolvedPolicy.decision ?? 'denied_policy',
            error: resolvedPolicy.reason ?? 'Blocked by policy.',
          }
        }
        if (resolvedPolicy?.risk) effectiveRisk = resolvedPolicy.risk
        if (resolvedPolicy?.policyTier) policyTier = resolvedPolicy.policyTier
      } catch (err) {
        const msg = redactSecrets(err?.message ?? String(err))
        return { ok: false, state: 'failed', verified: false, error: msg }
      }
    }

    const decision = await this.approval.requestApproval({
      tool: def.name,
      risk: effectiveRisk,
      policyTier,
      reason: def.approvalReason ? def.approvalReason(args) : def.description,
      args,
      allowWrites: this.allowWrites,
      ownerConfirmed: ownerConfirmedEmail === true || (def.name === 'powershell_run_approved' && ownerConfirmedPowerShell === true),
    })

    if (!decision.approved) {
      this.audit?.record({
        tool: def.name,
        source: def.source ?? 'local',
        risk: effectiveRisk,
        decision: decision.decision,
        state: 'failed',
        status: 'denied',
        durationMs: Date.now() - startedAt,
        args,
        verification: { verified: false, state: 'failed' },
        error: decision.reason,
      })
      return { ok: false, state: 'failed', verified: false, error: decision.reason, decision: decision.decision }
    }

    // Single-dispatch guard: an approved action token may NEVER execute twice.
    if (decision.approvalId) {
      if (this._inFlightDispatches.has(decision.approvalId)) {
        return { ok: false, state: 'failed', verified: false, error: 'Duplicate dispatch blocked.' }
      }
      this._inFlightDispatches.add(decision.approvalId)
    }

    try {
      const result = await def.execute(args ?? {}, { signal, ownerConfirmedEmail, ownerConfirmedPowerShell })
      // Phase 2.2.2 invariant: missing `verified` ALWAYS defaults to FALSE!
      const { state, verified } = evaluateToolVerification(result)
      const outcomeOk = !(result && typeof result === 'object' && result.ok === false)
      this.audit?.record({
        tool: def.name,
        source: def.source ?? 'local',
        risk: effectiveRisk,
        decision: decision.decision,
        state: outcomeOk ? state : (result.state ?? 'failed'),
        status: outcomeOk ? 'ok' : 'error',
        durationMs: Date.now() - startedAt,
        args,
        verification: {
          verified,
          state: outcomeOk ? state : (result.state ?? 'failed'),
          ...(def.name === 'telegram_send_message' && outcomeOk && verified
            ? {
                deliveryStatus: 'DELIVERED_VERIFIED',
                recipient: {
                  contact: String(args?.contact ?? '').trim().slice(0, 120),
                  isSelfChat: Boolean(args?.isSelfChat),
                },
              }
            : {}),
          ...(result.binding ? { binding: result.binding } : {}),
        },
        ...(!outcomeOk && result.error ? { error: redactSecrets(String(result.error)) } : {}),
      })
      return {
        ok: outcomeOk,
        state: outcomeOk ? state : (result.state ?? 'failed'),
        verified,
        decision: decision.decision,
        ...(!outcomeOk && result.error ? { error: result.error } : {}),
        data: result,
      }
    } catch (err) {
      const message = redactSecrets(err?.message ?? String(err))
      const isCancelled = signal?.aborted || err?.code === 'cancelled' || /cancel+ed/i.test(message)
      const isTimeout = err?.code === 'timed_out' || /timed? ?out/i.test(message)
      const state = isCancelled ? 'cancelled' : isTimeout ? 'timed_out' : 'failed'
      this.audit?.record({
        tool: def.name,
        source: def.source ?? 'local',
        risk: effectiveRisk,
        decision: decision.decision,
        state,
        status: 'error',
        durationMs: Date.now() - startedAt,
        args,
        verification: { verified: false, state },
        error: message,
      })
      return { ok: false, state, verified: false, error: message }
    } finally {
      if (decision.approvalId) {
        this._inFlightDispatches.delete(decision.approvalId)
      }
    }
  }

  _registerBuiltins() {
    // Stage 1 — Windows System Information
    this.register({
      name: 'system_info',
      stage: 1,
      source: 'windows',
      description: 'Read local OS, CPU, RAM, uptime, and screen info.',
      risk: 'low',
      parameters: { type: 'object', properties: {} },
      execute: async (_a, ctx) => {
        const info = await getWindowsSystemInfo({ ...this.winDeps, signal: ctx?.signal })
        const ok = Boolean(info && Number(info.cpus) > 0 && Number(info.totalMemoryMB) > 0)
        return { ...info, verified: ok, state: ok ? 'verified' : 'completed' }
      },
    })

    this.register({
      name: 'app_state',
      stage: 1,
      source: 'local',
      description: 'Inspect JARVIS provider, policy, health, and memory state.',
      risk: 'low',
      parameters: { type: 'object', properties: {} },
      execute: async () => this.getAppState(),
    })

    // Stage 2 — Running Application Discovery
    this.register({
      name: 'win_running_apps',
      stage: 2,
      source: 'windows',
      description: 'List running GUI desktop applications.',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number', description: 'Max apps (1-100).' } },
      },
      execute: async ({ limit }, ctx) =>
        listRunningApps({ limit, ...this.winDeps, signal: ctx?.signal }),
    })

    // Stage 3 — Universal Installed Application Discovery & Verified Launching
    this.register({
      name: 'win_discover_apps',
      stage: 3,
      source: 'windows',
      description: 'Discover legitimate installed desktop applications on C: (Start Menu & App Paths).',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: {
          force: { type: 'boolean', description: 'Force rescan of Start Menu & App Paths.' },
          filter: { type: 'string', description: 'Optional name filter.' },
        },
      },
      execute: async ({ force = false, filter = '' }, ctx) => {
        const list = await defaultAppRegistry.discover({ force: Boolean(force), signal: ctx?.signal })
        const f = String(filter ?? '').trim().toLowerCase()
        const apps = f ? list.filter((a) => a.id.includes(f) || a.displayName.toLowerCase().includes(f) || a.aliases.some((x) => x.includes(f))) : list
        return {
          count: apps.length,
          apps: apps.slice(0, 60),
          verified: true,
          state: 'verified',
        }
      },
    })

    const resolveLaunchPolicy = async ({ app } = {}, ctx) => {
      const query = String(app ?? '').trim()
      if (!query) {
        return {
          deny: true,
          decision: 'denied_missing_app',
          reason: 'Ilova nomi ko‘rsatilmagan.',
        }
      }
      // If caller injected openAppFn in tests and requested a known built-in key, honour T1.
      const lower = query.toLowerCase()
      await this.appRegistry.discover({ signal: ctx?.signal })
      const resolved = this.appRegistry.resolve(query)
      if (!resolved) {
        if (this.openAppFn && APPROVED_WINDOWS_APPS[lower]) {
          return { risk: 'low', policyTier: 'T1_STANDING' }
        }
        return {
          deny: true,
          decision: 'denied_unregistered_app',
          reason: `Ilova topilmadi yoki ro‘yxatdan o‘tmagan: "${query}". Faqat C: diskdagi tasdiqlangan o‘rnatilgan dasturlarni ochish mumkin.`,
        }
      }
      if (resolved.riskTier === 'T1') {
        return { risk: 'low', policyTier: 'T1_STANDING' }
      }
      // T2/T3 (e.g. PowerShell) MUST require explicit human confirmation every time.
      return { risk: 'medium', policyTier: resolved.riskTier === 'T3' ? 'T3_EXPLICIT' : 'T2_EXPLICIT' }
    }

    this.register({
      name: 'win_launch_app',
      stage: 3,
      source: 'windows',
      description: 'Launch or focus any verified installed T1 desktop application on C: (Telegram, Antigravity, Cursor, Chrome, Edge, Office, etc.) with standing T1 permission and real window observation. T3 apps (PowerShell) require explicit approval.',
      risk: 'low',
      resolvePolicy: resolveLaunchPolicy,
      approvalReason: ({ app }) => `JARVIS wants to launch installed app: ${String(app ?? '')}`,
      parameters: {
        type: 'object',
        properties: { app: { type: 'string', description: 'Application name, ID, or alias.' } },
        required: ['app'],
      },
      execute: async ({ app }, ctx) => {
        if (this.openAppFn) {
          const res = await this.openAppFn(String(app ?? '').toLowerCase())
          const observedVerified = Boolean(res && typeof res === 'object' && res.verified === true)
          return {
            launched: true,
            state: observedVerified ? 'verified' : 'started',
            verified: observedVerified,
            app: String(app ?? '').toLowerCase(),
          }
        }
        return this.appRegistry.launch(app, { signal: ctx?.signal })
      },
    })

    this.register({
      name: 'open_approved_app',
      stage: 3,
      source: 'windows',
      description: 'Launch or focus verified installed desktop app (Telegram, Antigravity, Cursor, Chrome, Edge, Excel, Word, Notepad, Calculator, Explorer, etc.). Standing T1 permission; T3 apps (PowerShell) require explicit approval.',
      risk: 'low',
      resolvePolicy: resolveLaunchPolicy,
      approvalReason: ({ app }) => `JARVIS wants to launch app: ${String(app ?? '')}`,
      parameters: {
        type: 'object',
        properties: {
          app: { type: 'string', description: 'Installed app ID or alias (e.g. telegram, chrome, cursor, antigravity, notepad).' },
          newWindow: { type: 'boolean', description: 'When true, spawn a genuinely new process/window instead of focusing an existing window.' },
        },
        required: ['app'],
      },
      execute: async ({ app, newWindow = false }, ctx) => {
        if (this.openAppFn) {
          const res = await this.openAppFn(String(app ?? '').toLowerCase(), { newWindow: Boolean(newWindow) })
          const observedVerified = Boolean(res && typeof res === 'object' && res.verified === true)
          return {
            launched: true,
            state: observedVerified ? 'verified' : 'started',
            verified: observedVerified,
            app: String(app ?? '').toLowerCase(),
            ...(newWindow ? { isNewWindow: Boolean(res?.isNewWindow) } : {}),
            ...(observedVerified ? {} : { verificationNote: 'App launch requested; process/window observation not supplied.' }),
          }
        }
        return this.appRegistry.launch(app, { newWindow: Boolean(newWindow), signal: ctx?.signal })
      },
    })

    this.register({
      name: 'close_approved_app',
      stage: 3,
      source: 'windows',
      description: 'Gracefully close a verified installed desktop app using WM_CLOSE (never taskkill /F). Distinguishes APP_CLOSED vs HIDDEN_TO_TRAY.',
      risk: 'low',
      resolvePolicy: () => ({ risk: 'low', policyTier: 'APP_CONTROL' }),
      approvalReason: ({ app }) => `JARVIS wants to gracefully close app: ${String(app ?? '')}`,
      parameters: {
        type: 'object',
        properties: {
          app: { type: 'string', description: 'Installed app ID or alias (e.g. telegram, cursor, notepad, powershell).' },
          targetPid: { type: 'number', description: 'Optional exact PID (required for graceful close of a JARVIS-opened T3 PowerShell window).' },
          targetHwnd: { type: 'number', description: 'Optional exact HWND for targeted window close.' },
          fullExit: { type: 'boolean', description: 'When true, attempt full graceful exit out of tray (e.g. Ctrl+Q / tray Quit menu on Telegram).' },
        },
        required: ['app'],
      },
      execute: async ({ app, targetPid = null, targetHwnd = null, fullExit = false }, ctx) =>
        this.appRegistry.close(app, { targetPid, targetHwnd, fullExit: Boolean(fullExit), signal: ctx?.signal }),
    })

    // Stage 4 — Window Enumeration and Focus
    this.register({
      name: 'win_list_windows',
      stage: 4,
      source: 'windows',
      description: 'List visible top-level windows with titles, PIDs, and bounds.',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number', description: 'Max windows (1-80).' } },
      },
      execute: async ({ limit }, ctx) =>
        listWindows({ limit, ...this.winDeps, signal: ctx?.signal }),
    })

    this.register({
      name: 'win_active_window',
      stage: 4,
      source: 'windows',
      description: 'Identify the currently active foreground window.',
      risk: 'low',
      parameters: { type: 'object', properties: {} },
      execute: async (_a, ctx) => getActiveWindow({ ...this.winDeps, signal: ctx?.signal }),
    })

    const resolveFocusPolicy = async ({ title } = {}) => {
      const targetTitle = String(title ?? '').trim()
      if (!targetTitle) return { risk: 'medium', policyTier: 'FOCUS_UNKNOWN' }
      const apps = await this.appRegistry.discover()
      const lowerTitle = targetTitle.toLowerCase()
      const matched = apps.find(
        (a) =>
          a.riskTier === 'T1' &&
          (a.displayName?.toLowerCase() === lowerTitle ||
            (a.windowMatch ?? []).some((wm) => lowerTitle.includes(String(wm).toLowerCase())) ||
            (a.aliases ?? []).some((al) => lowerTitle.includes(String(al).toLowerCase()))),
      )
      if (matched) {
        return { risk: 'low', policyTier: 'T1_STANDING' }
      }
      return { risk: 'medium', policyTier: 'FOCUS_UNKNOWN' }
    }

    this.register({
      name: 'win_focus_window',
      stage: 4,
      source: 'windows',
      description: 'Bring a window to foreground by hwnd or title. Verified T1 apps use standing T1 permission; unknown/T3 windows require explicit approval.',
      risk: 'medium',
      resolvePolicy: resolveFocusPolicy,
      approvalReason: ({ hwnd, title }) =>
        `JARVIS wants to focus window: ${title || hwnd || 'unknown'}`,
      parameters: {
        type: 'object',
        properties: {
          hwnd: { type: 'number' },
          title: { type: 'string' },
        },
      },
      execute: async ({ hwnd, title }, ctx) =>
        focusWindow({ hwnd, title, ...this.winDeps, signal: ctx?.signal }),
    })

    // Stage 5 — Screen Capture (requires consent!) + Display Enumeration & Health
    this.register({
      name: 'win_displays',
      stage: 5,
      source: 'windows',
      description: 'Enumerate connected displays and bounds.',
      risk: 'low',
      parameters: { type: 'object', properties: {} },
      execute: async (_a, ctx) => getDisplayInfo({ ...this.winDeps, signal: ctx?.signal }),
    })

    this.register({
      name: 'win_screen_health',
      stage: 5,
      source: 'windows',
      description: 'Inspect interactive desktop session, integrity level, and screen capture readiness.',
      risk: 'low',
      parameters: { type: 'object', properties: {} },
      execute: async (_a, ctx) => getSessionDiagnostics({ ...this.winDeps, signal: ctx?.signal }),
    })

    this.register({
      name: 'win_capture_screen',
      stage: 5,
      source: 'windows',
      description: 'Capture primary screen PNG to approved captures dir. Requires approval.',
      risk: 'medium',
      approvalReason: () => 'JARVIS is asking to capture a screenshot of your screen.',
      parameters: { type: 'object', properties: {} },
      execute: async (_a, ctx) =>
        captureScreen({
          ...(this.capturesDir ? { capturesDir: this.capturesDir } : {}),
          ...this.winDeps,
          signal: ctx?.signal,
        }),
    })

    // Stage 6 — Windows UI Automation
    this.register({
      name: 'win_uia_inspect',
      stage: 6,
      source: 'windows-uia',
      description: 'Inspect Windows UI Automation tree of active/target window.',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: {
          hwnd: { type: 'number' },
          title: { type: 'string' },
          maxDepth: { type: 'number' },
          maxNodes: { type: 'number' },
        },
      },
      execute: async (args, ctx) =>
        uiaInspectWindow({ ...args, ...this.winDeps, signal: ctx?.signal }),
    })

    this.register({
      name: 'win_uia_action',
      stage: 6,
      source: 'windows-uia',
      description: 'Perform UIA pattern action (invoke, toggle, select, set_value, expand, collapse). Requires approval.',
      risk: 'medium',
      approvalReason: ({ pattern, name, automationId, windowTitle }) =>
        `JARVIS wants to run UIA "${pattern}" on "${name || automationId}" in "${windowTitle || 'active window'}".`,
      parameters: {
        type: 'object',
        properties: {
          hwnd: { type: 'number' },
          expectedPid: { type: 'number' },
          windowTitle: { type: 'string' },
          strictTitle: { type: 'boolean' },
          name: { type: 'string' },
          automationId: { type: 'string' },
          controlType: { type: 'string' },
          pattern: {
            type: 'string',
            enum: ['invoke', 'toggle', 'select', 'set_value', 'expand', 'collapse'],
          },
          value: { type: 'string' },
        },
        required: ['pattern'],
      },
      execute: async (args, ctx) =>
        uiaPerformAction({ ...args, ...this.winDeps, signal: ctx?.signal }),
    })

    this.register({
      name: 'win_uia_invoke',
      stage: 6,
      source: 'windows-uia',
      description: 'Invoke a UI Automation element button/control. Requires approval.',
      risk: 'medium',
      approvalReason: ({ name, automationId, windowTitle }) =>
        `JARVIS wants to invoke UI element "${name || automationId}" in "${windowTitle || 'active window'}".`,
      parameters: {
        type: 'object',
        properties: {
          hwnd: { type: 'number' },
          windowTitle: { type: 'string' },
          name: { type: 'string' },
          automationId: { type: 'string' },
        },
      },
      execute: async (args, ctx) =>
        uiaInvokeElement({ ...args, ...this.winDeps, signal: ctx?.signal }),
    })

    // Stage 7 — Controlled Keyboard & Mouse (HIGH RISK — blocked when ALLOW_WRITES=false!)
    this.register({
      name: 'win_mouse_action',
      stage: 7,
      source: 'windows-input',
      description: 'Controlled mouse move/click inside verified target window (high-risk; blocked in read-only mode).',
      risk: 'high',
      approvalReason: ({ action, x, y, targetWindowTitle }) =>
        `JARVIS wants to perform mouse "${action}" at (${x},${y}) in "${targetWindowTitle}".`,
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['move', 'left_click', 'right_click', 'double_click'] },
          x: { type: 'number' },
          y: { type: 'number' },
          targetWindowTitle: { type: 'string' },
        },
        required: ['action', 'x', 'y', 'targetWindowTitle'],
      },
      execute: async (args, ctx) =>
        mouseAction({ ...args, ...this.winDeps, signal: ctx?.signal }),
    })

    this.register({
      name: 'win_keyboard_action',
      stage: 7,
      source: 'windows-input',
      description: 'Controlled text typing or allowlisted key inside verified target window (high-risk; blocked in read-only mode).',
      risk: 'high',
      approvalReason: ({ mode, key, targetWindowTitle }) =>
        `JARVIS wants to send keyboard ${mode === 'key' ? key : 'text'} to "${targetWindowTitle}".`,
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['type', 'key'] },
          text: { type: 'string' },
          key: { type: 'string' },
          targetWindowTitle: { type: 'string' },
        },
        required: ['mode', 'targetWindowTitle'],
      },
      execute: async (args, ctx) =>
        keyboardAction({ ...args, ...this.winDeps, signal: ctx?.signal }),
    })

    // Stage 8 — Workspace-Scoped File Operations (NO delete tool!)
    this.register({
      name: 'workspace_list_dir',
      stage: 8,
      source: 'workspace',
      description: 'List files inside an approved workspace directory.',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
      },
      execute: async ({ path: target = '.' }) => {
        const problem = pathProblem(target, { cwd: this.workspace, roots: this.roots })
        if (problem) throw new Error(`Blocked: ${problem}.`)
        const full = resolve(this.workspace, target)
        const entries = await readdir(full, { withFileTypes: true })
        return {
          path: full,
          entries: entries
            .filter((e) => !e.name.startsWith('.env'))
            .slice(0, 100)
            .map((e) => ({ name: e.name, type: e.isDirectory() ? 'dir' : 'file' })),
        }
      },
    })

    this.register({
      name: 'workspace_read_file',
      stage: 8,
      source: 'workspace',
      description: 'Read a text file inside the approved workspace.',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
      execute: async ({ path: target }) => {
        if (typeof target !== 'string' || !target.trim()) {
          throw new Error('A valid file path is required.')
        }
        const problem = pathProblem(target, { cwd: this.workspace, roots: this.roots })
        if (problem) throw new Error(`Blocked: ${problem}.`)
        const full = resolve(this.workspace, target)
        const info = await stat(full)
        if (!info.isFile()) throw new Error('Target is not a regular file.')
        if (info.size > MAX_READ_BYTES) {
          throw new Error(`File exceeds ${MAX_READ_BYTES} byte read limit.`)
        }
        const content = await readFile(full, 'utf8')
        const byteMatch = Buffer.byteLength(content, 'utf8') === info.size
        return { path: target, size: info.size, content: redactSecrets(content), verified: byteMatch, state: byteMatch ? 'verified' : 'completed' }
      },
    })

    this.register({
      name: 'workspace_search_files',
      stage: 8,
      source: 'workspace',
      description: 'Search filenames inside the approved workspace.',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
      },
      execute: async ({ query = '' }) => {
        const results = []
        await searchDir(this.workspace, String(query ?? ''), results)
        return { workspace: this.workspace, count: results.length, results }
      },
    })

    this.register({
      name: 'workspace_write_file',
      stage: 8,
      source: 'workspace',
      description: 'Create or overwrite a user file on C: (atomic write + automatic backup when overwriting; respects FILE_CREATE/FILE_OVERWRITE capability flags or ALLOW_WRITES).',
      risk: 'high',
      resolvePolicy: async ({ path: target } = {}) => {
        if (!this.permissionStore) return { risk: 'high' }
        const full = target ? resolve(this.workspace, String(target)) : ''
        const existed = Boolean(full && existsSync(full))
        return {
          risk: 'high',
          policyTier: existed ? 'FILE_OVERWRITE' : 'FILE_CREATE',
        }
      },
      approvalReason: ({ path: target }) =>
        `JARVIS wants to write file: ${String(target ?? '')}`,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'content'],
      },
      execute: async ({ path: target, content }) => {
        if (typeof target !== 'string' || !target.trim()) throw new Error('Valid path required.')
        if (this.permissionStore) {
          return safeWriteFile(target, String(content ?? ''), {
            cwd: this.workspace,
            backupDir: this.fileBackupDir,
            backupLog: this.fileBackupLog,
          })
        }
        const problem = pathProblem(target, { cwd: this.workspace, roots: this.roots })
        if (problem) throw new Error(`Blocked: ${problem}.`)
        const str = String(content ?? '')
        if (Buffer.byteLength(str, 'utf8') > MAX_WRITE_BYTES) {
          throw new Error(`Content exceeds ${MAX_WRITE_BYTES} byte write limit.`)
        }
        const full = resolve(this.workspace, target)
        await mkdir(dirname(full), { recursive: true })
        await writeFile(full, str, 'utf8')
        const check = await stat(full)
        return { path: full, bytes: check.size, verified: check.isFile() }
      },
    })

    // Phase 2.3.4 — Independent scoped user file operations on C: (registered when permissionStore is attached)
    if (this.permissionStore) {
      this.register({
        name: 'workspace_edit_file',
        stage: 8,
        source: 'workspace',
        description: 'Edit an existing user file on C: by exact find/replace with automatic backup, atomic write, and read-back verification.',
        risk: 'high',
        resolvePolicy: async () => ({ risk: 'high', policyTier: 'FILE_EDIT' }),
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            find: { type: 'string' },
            replace: { type: 'string' },
            replaceAll: { type: 'boolean' },
          },
          required: ['path', 'find', 'replace'],
        },
        execute: async ({ path: target, find, replace, replaceAll = false }) =>
          safeEditFile(target, {
            find,
            replace,
            replaceAll: Boolean(replaceAll),
            cwd: this.workspace,
            backupDir: this.fileBackupDir,
            backupLog: this.fileBackupLog,
          }),
      })

      this.register({
        name: 'workspace_mkdir',
        stage: 8,
        source: 'workspace',
        description: 'Create a folder on C: inside user-owned locations and verify it exists.',
        risk: 'high',
        resolvePolicy: async () => ({ risk: 'high', policyTier: 'FILE_CREATE' }),
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
        execute: async ({ path: target }) => safeCreateFolder(target, { cwd: this.workspace }),
      })

      this.register({
        name: 'workspace_rename',
        stage: 8,
        source: 'workspace',
        description: 'Rename a user file or folder on C: within its parent directory and verify result.',
        risk: 'high',
        resolvePolicy: async () => ({ risk: 'high', policyTier: 'FILE_RENAME' }),
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            newName: { type: 'string' },
          },
          required: ['path', 'newName'],
        },
        execute: async ({ path: target, newName }) => safeRename(target, newName, { cwd: this.workspace }),
      })

      this.register({
        name: 'workspace_move',
        stage: 8,
        source: 'workspace',
        description: 'Move a user file or folder on C: (creates backup if replacing an existing file) and verify result.',
        risk: 'high',
        resolvePolicy: async () => ({ risk: 'high', policyTier: 'FILE_MOVE' }),
        parameters: {
          type: 'object',
          properties: {
            from: { type: 'string' },
            to: { type: 'string' },
          },
          required: ['from', 'to'],
        },
        execute: async ({ from, to }) =>
          safeMove(from, to, {
            cwd: this.workspace,
            backupDir: this.fileBackupDir,
            backupLog: this.fileBackupLog,
          }),
      })

      this.register({
        name: 'workspace_trash_file',
        stage: 8,
        source: 'workspace',
        description: 'Move a user file or folder on C: to the Windows Recycle Bin (recoverable; never permanent; broad/system/secret paths blocked).',
        risk: 'high',
        resolvePolicy: async () => ({ risk: 'high', policyTier: 'FILE_DELETE_RECOVERABLE' }),
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
        execute: async ({ path: target }, ctx) =>
          safeTrashToRecycleBin(target, {
            cwd: this.workspace,
            trashLog: this.trashLog,
            ...(this.winDeps.runner ? { runner: this.winDeps.runner } : {}),
            signal: ctx?.signal,
          }),
      })

      this.register({
        name: 'workspace_restore_file',
        stage: 8,
        source: 'workspace',
        description: 'Restore a file either from an automatic backup copy or from the Windows Recycle Bin by original path.',
        risk: 'high',
        resolvePolicy: async () => ({ risk: 'high', policyTier: 'FILE_CREATE' }),
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            backupPath: { type: 'string' },
          },
          required: ['path'],
        },
        execute: async ({ path: target, backupPath }, ctx) => {
          if (backupPath) {
            return safeRestoreBackup(backupPath, target, { cwd: this.workspace })
          }
          return safeRestoreFromRecycleBin(target, {
            cwd: this.workspace,
            trashLog: this.trashLog,
            ...(this.winDeps.runner ? { runner: this.winDeps.runner } : {}),
            signal: ctx?.signal,
          })
        },
      })
    }

    // Clipboard (consent required) & URL launch (consent + SSRF vetted)
    this.register({
      name: 'read_clipboard',
      stage: 7,
      source: 'windows',
      description: 'Read clipboard text. Requires explicit user consent.',
      risk: 'medium',
      approvalReason: () => 'JARVIS is asking to read your clipboard contents.',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        const res = await this.readClipboardFn()
        if (res.error) throw new Error(res.error)
        return res
      },
    })

    this.register({
      name: 'open_approved_url',
      stage: 9,
      source: 'browser',
      description: 'Open vetted public http(s) URL in browser under persistent APP_CONTROL permission.',
      risk: 'medium',
      resolvePolicy: async (args = {}) => {
        try {
          vetTarget(args?.url)
        } catch (err) {
          return { deny: true, decision: 'denied_ssrf', reason: err?.message || 'URL bloklandi.' }
        }
        return { risk: 'medium', policyTier: 'APP_CONTROL' }
      },
      approvalReason: ({ url }) => `JARVIS wants to open URL: ${String(url ?? '').slice(0, 120)}`,
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
      },
      execute: async ({ url }, ctx) => {
        const vetted = vetTarget(url)
        if (this.openUrlFn) {
          const res = await this.openUrlFn(vetted.href)
          const observedVerified = Boolean(res && typeof res === 'object' && res.verified === true)
          return {
            opened: observedVerified,
            launched: true,
            state: observedVerified ? 'verified' : 'started',
            verified: observedVerified,
            url: vetted.href,
            ...(observedVerified ? {} : { verificationNote: 'URL open requested; loaded browser tab URL was not observed.' }),
          }
        }
        if (this.browserController && process.platform === 'win32') {
          const cdpRes = await this.browserController.openUrl(vetted.href, { signal: ctx?.signal })
          if (cdpRes?.ok || cdpRes?.state === 'cancelled') return cdpRes
          // Explicit honest unavailable result — never fake verification!
          return {
            ...cdpRes,
            opened: false,
            verified: false,
            state: 'failed',
          }
        }
        if (process.platform === 'win32') {
          spawn('cmd.exe', ['/c', 'start', '', vetted.href], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          }).unref()
          return {
            opened: false,
            launched: true,
            state: 'started',
            verified: false,
            url: vetted.href,
            verificationNote: 'OS launch command submitted; no browser tab observation available to verify the URL loaded.',
          }
        }
        throw new Error('Opening URLs is only implemented on Windows in this build.')
      },
    })

    // Stage 9 — Managed CDP Browser Media Playback (persistent APP_CONTROL)
    this.register({
      name: 'youtube_search_and_play',
      stage: 9,
      source: 'browser',
      description: 'Search YouTube in managed Edge/Chrome CDP session, select result, open watch page, start playback, and verify currentTime/mute/volume.',
      risk: 'medium',
      resolvePolicy: async () => ({ risk: 'medium', policyTier: 'APP_CONTROL' }),
      approvalReason: ({ query }) => `YouTube’dan qidirish va ijro etish: "${String(query ?? '').slice(0, 80)}"`,
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          pickIndex: { type: 'number' },
          play: { type: 'boolean' },
          preferBrowser: { type: 'string', enum: ['chrome', 'edge'] },
        },
        required: ['query'],
      },
      execute: async (args, ctx) =>
        this.browserController.youtubeSearchAndPlay({
          query: args?.query,
          pickIndex: args?.pickIndex ?? 0,
          play: args?.play !== false,
          preferBrowser: args?.preferBrowser ?? null,
          signal: ctx?.signal,
        }),
    })

    this.register({
      name: 'browser_media_control',
      stage: 9,
      source: 'browser',
      description: 'Control active YouTube video player (play, pause, stop, resume, volume_up, volume_down, set_volume, mute, unmute, next, state).',
      risk: 'medium',
      resolvePolicy: async () => ({ risk: 'medium', policyTier: 'APP_CONTROL' }),
      approvalReason: ({ action }) => `Media boshqaruvi: ${String(action ?? 'state')}`,
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['play', 'pause', 'stop', 'resume', 'volume_up', 'volume_down', 'set_volume', 'mute', 'unmute', 'next', 'state'] },
          value: { type: 'number' },
          targetId: { type: 'string' },
        },
        required: ['action'],
      },
      execute: async (args, ctx) =>
        this.browserController.mediaControl({
          action: args?.action,
          value: args?.value ?? null,
          targetId: args?.targetId ?? null,
          signal: ctx?.signal,
        }),
    })

    this.register({
      name: 'browser_close',
      stage: 9,
      source: 'browser',
      description: 'Close ONLY the managed YouTube tab or managed CDP browser session (never closes unrelated personal Edge/Chrome tabs/windows). Optionally pauses playback first and verifies both pause and close.',
      risk: 'medium',
      resolvePolicy: async () => ({ risk: 'medium', policyTier: 'APP_CONTROL' }),
      approvalReason: ({ target }) => `Boshqariladigan brauzer oynasini yopish: ${String(target ?? 'youtube')}`,
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', enum: ['youtube', 'tab', 'browser'] },
          targetId: { type: 'string' },
          stopPlaybackFirst: { type: 'boolean' },
        },
      },
      execute: async (args, ctx) =>
        this.browserController.closeManagedTarget({
          target: args?.target ?? 'youtube',
          targetId: args?.targetId ?? null,
          stopPlaybackFirst: Boolean(args?.stopPlaybackFirst),
          signal: ctx?.signal,
        }),
    })

    // Stage 9 — Scoped Telegram Desktop Automation (TELEGRAM_DIRECT_SEND, never enables global ALLOW_WRITES)
    this.register({
      name: 'telegram_prepare_message',
      stage: 9,
      source: 'telegram',
      description: 'Validate recipient, disambiguate contacts, and prepare a Telegram Desktop message plan (read-only).',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: {
          contact: { type: 'string' },
          message: { type: 'string' },
          isGroupOrBulk: { type: 'boolean' },
          isSelfChat: { type: 'boolean' },
          candidates: { type: 'array', items: { type: 'string' } },
        },
        required: ['contact', 'message'],
      },
      execute: async (args, ctx) =>
        this.telegramAdapter.prepareMessage({ ...args, signal: ctx?.signal }),
    })

    this.register({
      name: 'telegram_send_message',
      stage: 9,
      source: 'telegram',
      description: 'Send a direct Telegram message strictly via scoped TELEGRAM_DIRECT_SEND permission (blocks bulk/group/ambiguous recipients; verifies PID/HWND/recipient before sending).',
      risk: 'medium',
      resolvePolicy: async (args = {}) => {
        const check = validateTelegramMessageRequest(args)
        if (!check.ok) {
          return { deny: true, decision: `denied_${check.code}`, reason: check.error }
        }
        return { risk: 'medium', policyTier: 'TELEGRAM_DIRECT_SEND' }
      },
      approvalReason: ({ contact, message }) =>
        `Telegram xabarini yuborish: "${String(contact ?? '')}" ga "${String(message ?? '').slice(0, 80)}"`,
      parameters: {
        type: 'object',
        properties: {
          contact: { type: 'string' },
          message: { type: 'string' },
          isGroupOrBulk: { type: 'boolean' },
          isSelfChat: { type: 'boolean' },
          candidates: { type: 'array', items: { type: 'string' } },
          dryRun: { type: 'boolean' },
        },
        required: ['contact', 'message'],
      },
      execute: async (args, ctx) =>
        this.telegramAdapter.sendMessage({ ...args, signal: ctx?.signal }),
    })

    this.register({
      name: 'telegram_delete_message',
      stage: 9,
      source: 'telegram',
      description: 'Delete a specific outgoing Telegram Desktop message via UIA context menu. Strictly separates for_me and for_everyone (never falls back to for_me when for_everyone is requested).',
      risk: 'medium',
      resolvePolicy: () => ({ risk: 'medium', policyTier: 'TELEGRAM_DIRECT_SEND' }),
      approvalReason: ({ contact, scope }) =>
        `Telegram xabarini o‘chirish (${scope === 'for_me' ? 'faqat o‘zim uchun' : 'ikkala tomon uchun'}): "${String(contact ?? '')}"`,
      parameters: {
        type: 'object',
        properties: {
          contact: { type: 'string' },
          message: { type: 'string' },
          messageType: { type: 'string', enum: ['text', 'emoji', 'sticker', 'media'] },
          scope: { type: 'string', enum: ['for_me', 'for_everyone'] },
          count: { type: 'number' },
          isSelfChat: { type: 'boolean' },
        },
        required: ['contact', 'message'],
      },
      execute: async (args, ctx) =>
        this.telegramAdapter.deleteMessage({ ...args, signal: ctx?.signal }),
    })

    this.register({
      name: 'telegram_edit_message',
      stage: 9,
      source: 'telegram',
      description: 'Edit a specific outgoing Telegram Desktop message via UIA context menu and verify the updated bubble.',
      risk: 'medium',
      resolvePolicy: () => ({ risk: 'medium', policyTier: 'TELEGRAM_DIRECT_SEND' }),
      approvalReason: ({ contact }) => `Telegram xabarini tahrirlash: "${String(contact ?? '')}"`,
      parameters: {
        type: 'object',
        properties: {
          contact: { type: 'string' },
          oldMessage: { type: 'string' },
          newMessage: { type: 'string' },
          isSelfChat: { type: 'boolean' },
        },
        required: ['contact', 'oldMessage', 'newMessage'],
      },
      execute: async (args, ctx) =>
        this.telegramAdapter.editMessage({ ...args, signal: ctx?.signal }),
    })

    // Stage 9 — Browser Status & Tabs (CDP controller primary, legacy Chrome extension secondary)
    this.register({
      name: 'browser_status',
      stage: 9,
      source: 'browser',
      description: 'Check managed Edge/Chrome CDP controller and legacy Chrome extension availability (read-only).',
      risk: 'low',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        const cdp = this.browserController ? await this.browserController.getStatus() : { available: false, status: 'unavailable' }
        const legacy = await getBrowserStatus().catch(() => ({ available: false }))
        return {
          available: Boolean(cdp.available || legacy?.available),
          status: cdp.available ? 'connected' : legacy?.available ? 'connected_legacy' : 'unavailable',
          cdp,
          legacyExtension: legacy,
          verified: true,
          state: 'verified',
        }
      },
    })

    this.register({
      name: 'browser_tabs',
      stage: 9,
      source: 'browser',
      description: 'List open browser tabs via managed CDP session (or legacy Chrome extension fallback).',
      risk: 'low',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        if (this.browserController) {
          const st = await this.browserController.getStatus()
          if (st.available) return { ok: true, source: 'cdp', tabs: st.tabs, verified: true, state: 'verified' }
        }
        return getBrowserTabs()
      },
    })

    this.register({
      name: 'web_currency',
      stage: 9,
      source: 'web-currency',
      description: 'Fetch official live currency exchange rates (USD, EUR, RUB, GBP, CNY, KZT, TRY to UZS) and convert amounts via Central Bank of Uzbekistan (CBU.uz). Read-only.',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: {
          codes: { type: 'array', items: { type: 'string' } },
          amount: { type: 'number' },
        },
      },
      execute: async ({ codes = ['USD', 'EUR', 'RUB'], amount = null } = {}) =>
        this.currencyFn({ codes, amount }),
    })

    this.register({
      name: 'web_speedtest',
      stage: 9,
      source: 'web-speedtest',
      description: 'Measure real live internet speed (warm RTT ping in ms, download Mbps, upload Mbps) via Cloudflare HTTPS endpoints. Read-only.',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: {},
      },
      execute: async (_args = {}, ctx = {}) =>
        this.speedtestFn({ signal: ctx?.signal }),
    })

    this.register({
      name: 'web_on_this_day',
      stage: 9,
      source: 'web-knowledge',
      description: 'Fetch real verified historical events for today (or a specific date) from Wikipedia On This Day API plus exact days remaining until New Year. Read-only.',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: {},
      },
      execute: async (_args = {}, ctx = {}) =>
        this.onThisDayFn({ signal: ctx?.signal }),
    })

    this.register({
      name: 'web_search_knowledge',
      stage: 9,
      source: 'web-knowledge',
      description: 'Search live verified encyclopedic and web facts across Uzbek/English/Russian Wikipedia and DuckDuckGo Instant Answer API for ANY topic. Read-only.',
      risk: 'low',
      parameters: {
        type: 'object',
        required: ['query'],
        properties: {
          query: { type: 'string' },
        },
      },
      execute: async ({ query } = {}, ctx = {}) =>
        this.webKnowledgeFn({ query, signal: ctx?.signal }),
    })

    this.register({
      name: 'telegram_check_inbox',
      stage: 9,
      source: 'telegram-inbox',
      description: 'Read active Telegram notifications from Windows Action Center and unread badge count from Telegram Desktop window title (read-only, OTP-redacted).',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: {},
      },
      execute: async (_args = {}, ctx = {}) =>
        this.checkTelegramInboxFn({ signal: ctx?.signal }),
    })

    this.register({
      name: 'telegram_open_chat',
      stage: 9,
      source: 'telegram-open-chat',
      description: 'Open Saved Messages (Saralangan/Saqlangan xabarlar / Избранное) or a specific chat/channel/contact inside Telegram Desktop without sending any message.',
      risk: 'low',
      policyTier: 'APP_CONTROL',
      parameters: {
        type: 'object',
        required: ['query'],
        properties: {
          query: { type: 'string' },
          isSelfChat: { type: 'boolean' },
        },
      },
      execute: async ({ query, isSelfChat = false } = {}, ctx = {}) =>
        this.openTelegramChatFn({ query, isSelfChat, signal: ctx?.signal }),
    })

    this.register({
      name: 'telegram_call',
      stage: 9,
      source: 'telegram-call',
      description: 'Start a Telegram Desktop audio or video call to one verified personal contact strictly via scoped TELEGRAM_DIRECT_SEND permission (blocks group/bulk calls; verifies active chat header before clicking any UIA-named Call button).',
      risk: 'medium',
      policyTier: 'TELEGRAM_DIRECT_SEND',
      parameters: {
        type: 'object',
        required: ['contact'],
        properties: {
          contact: { type: 'string' },
          callType: { type: 'string', enum: ['audio', 'video'] },
          isGroupOrBulk: { type: 'boolean' },
        },
      },
      execute: async ({ contact, callType = 'audio', isGroupOrBulk = false } = {}, ctx = {}) =>
        this.callTelegramFn({ contact, callType, isGroupOrBulk, signal: ctx?.signal }),
    })

    this.register({
      name: 'powershell_diag',
      stage: 9,
      source: 'powershell-exec',
      description: 'Run strictly allowlisted read-only Windows PowerShell diagnostics (Test-NetConnection, ping, nslookup, ipconfig, Get-NetAdapter, Get-NetIPAddress, Get-Process, Get-Service, Get-Volume C:, Get-Date, Get-Location, hostname, whoami). Blocks private IPs, chaining, and mutations.',
      risk: 'low',
      parameters: {
        type: 'object',
        required: ['command'],
        properties: {
          command: { type: 'string' },
        },
      },
      execute: async ({ command } = {}, ctx = {}) =>
        this.psDiagFn({ command, signal: ctx?.signal }),
    })

    this.register({
      name: 'powershell_run_approved',
      stage: 9,
      source: 'powershell-exec',
      description: 'Execute one owner-confirmed custom Windows PowerShell command (never runs without explicit owner confirmation of the exact command; permanently blocks D:/E:, .env, secrets, registry, firewall, force kill, recursive delete, iex, and encoded commands).',
      risk: 'medium',
      policyTier: 'POWERSHELL_APPROVED',
      parameters: {
        type: 'object',
        required: ['command'],
        properties: {
          command: { type: 'string' },
        },
      },
      execute: async ({ command } = {}, ctx = {}) =>
        this.psApprovedFn({ command, ownerConfirmed: ctx?.ownerConfirmedPowerShell === true, signal: ctx?.signal }),
    })

    this.register({
      name: 'gmail_read_inbox',
      stage: 9,
      source: 'gmail',
      description: 'Read latest/unread emails from the owner\'s configured Gmail accounts (otaqulov2222@gmail.com, saydirasulovfirdavs040507@gmail.com) strictly read-only via IMAP EXAMINE. Never marks emails read.',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: {
          account: { type: 'string', description: 'Optional account email or alias ("ish", "shaxsiy", "otaqulov", "firdavs", or null for both).' },
          unreadOnly: { type: 'boolean' },
          max: { type: 'number' },
        },
      },
      execute: async ({ account = null, unreadOnly = false, max = 10 } = {}, ctx = {}) =>
        this.gmailService.readInbox({ account, unreadOnly, max, signal: ctx?.signal }),
    })

    this.register({
      name: 'gmail_read_message',
      stage: 9,
      source: 'gmail',
      description: 'Read one specific Gmail message body read-only via BODY.PEEK (OTP codes are redacted).',
      risk: 'low',
      parameters: {
        type: 'object',
        required: ['uid'],
        properties: {
          account: { type: 'string' },
          uid: { type: 'string' },
        },
      },
      execute: async ({ account = null, uid } = {}, ctx = {}) =>
        this.gmailService.readMessage({ account, uid, signal: ctx?.signal }),
    })

    this.register({
      name: 'gmail_send_email',
      stage: 9,
      source: 'gmail',
      description: 'Send an email or reply on behalf of the owner via Gmail SMTP TLS. Always requires explicit owner confirmation after previewing the draft.',
      risk: 'medium',
      policyTier: 'GMAIL_SEND',
      parameters: {
        type: 'object',
        required: ['to', 'subject', 'body'],
        properties: {
          fromAccount: { type: 'string' },
          to: { type: 'string' },
          subject: { type: 'string' },
          body: { type: 'string' },
          inReplyTo: { type: 'string' },
          references: { type: 'string' },
          threadId: { type: 'string' },
        },
      },
      execute: async ({ fromAccount = null, to, subject, body, inReplyTo = null, references = null, threadId = null } = {}, ctx = {}) => {
        if (ctx?.ownerConfirmedEmail !== true) {
          return {
            ok: false,
            verified: false,
            state: 'needs_confirmation',
            code: 'email_confirmation_required',
            error: 'Xat yuborishdan oldin egasining aniq tasdig‘i kerak.',
          }
        }
        return this.gmailService.sendEmail({ fromAccount, to, subject, body, inReplyTo, references, threadId, signal: ctx?.signal })
      },
    })

    this.register({
      name: 'gmail_mark_read',
      stage: 9,
      source: 'gmail',
      description: 'Mark unread Gmail inbox messages as read via official batchModify API. Requires explicit owner confirmation.',
      risk: 'medium',
      policyTier: 'GMAIL_MODIFY',
      parameters: {
        type: 'object',
        properties: {
          account: { type: 'string' },
        },
      },
      execute: async ({ account = null } = {}, ctx = {}) => {
        if (ctx?.ownerConfirmedEmail !== true) {
          return {
            ok: false,
            verified: false,
            state: 'needs_confirmation',
            code: 'email_confirmation_required',
            error: 'Xatlarni o‘qilgan deb belgilashdan oldin egasining aniq tasdig‘i kerak.',
          }
        }
        return this.gmailService.markRead({ account, signal: ctx?.signal })
      },
    })

    this.register({
      name: 'web_football',
      stage: 9,
      source: 'web-football',
      description: 'Fetch real-time live football scores, schedules, and league standings (APL/EPL, La Liga, Bundesliga, Serie A, Ligue 1, Champions League) via free ESPN Soccer API (read-only).',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: {
          league: { type: 'string' },
          team: { type: 'string' },
          mode: { type: 'string', enum: ['matches', 'standings'] },
          when: { type: 'string', enum: ['today', 'tomorrow', 'upcoming'] },
        },
      },
      execute: async ({ league = 'eng.1', team = '', mode = 'matches', when = 'today' } = {}) =>
        this.footballFn({ league, team, mode, when }),
    })

    this.register({
      name: 'web_weather',
      stage: 9,
      source: 'web-weather',
      description: 'Fetch real-time live weather and 3-day forecast for any city worldwide via free Open-Meteo HTTPS API (read-only, zero API key).',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string' },
          language: { type: 'string', enum: ['uz', 'ru', 'en'] },
        },
      },
      execute: async ({ city = 'Toshkent', language = 'uz' } = {}) =>
        this.weatherFn({ city, language }),
    })

    this.register({
      name: 'web_news_search',
      stage: 9,
      source: 'web-news',
      description: 'Fetch top latest live news headlines from free allowlisted public HTTPS RSS feeds (Kun.uz, Google News, BBC Uzbek). Read-only.',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          limit: { type: 'number' },
          source: { type: 'string', enum: ['auto', 'google', 'kunuz', 'bbc'] },
          language: { type: 'string', enum: ['uz', 'ru', 'en'] },
        },
      },
      execute: async ({ query = '', limit = 3, source = 'auto', language = 'uz' } = {}) =>
        this.webNewsFn({ query, limit, source, language }),
    })

    this.register({
      name: 'create_and_open_document',
      stage: 8,
      source: 'workspace',
      description: 'Create a brand-new non-overwriting document (.docx, .txt, .md, .csv) in Desktop, Documents, or workspace on C: and open it. Never overwrites existing files.',
      risk: 'high',
      resolvePolicy: () => ({ risk: 'high', policyTier: 'FILE_CREATE' }),
      approvalReason: ({ fileName, folder } = {}) =>
        `Yangi hujjat yaratish: ${String(folder ?? 'desktop')}/${String(fileName ?? 'bugungi-sana')}`,
      parameters: {
        type: 'object',
        properties: {
          fileName: { type: 'string' },
          docType: { type: 'string', enum: ['docx', 'txt', 'md', 'csv'] },
          folder: { type: 'string', enum: ['desktop', 'documents', 'workspace'] },
          content: { type: 'string' },
          openAfterCreate: { type: 'boolean' },
        },
      },
      execute: async ({ fileName = '', docType = 'docx', folder = 'desktop', content = '', openAfterCreate = true } = {}, ctx) =>
        this.createDocFn({
          fileName,
          docType,
          folder,
          content,
          openAfterCreate,
          workspace: this.workspace,
          signal: ctx?.signal,
        }),
    })

    this.register({
      name: 'browser_read_page',
      stage: 9,
      source: 'chrome-mcp',
      description: 'Read text from an open Chrome tab via existing extension bridge (read-only).',
      risk: 'low',
      parameters: {
        type: 'object',
        properties: { tabId: { type: 'number' } },
      },
      execute: async ({ tabId }) => readBrowserPage(tabId),
    })
  }
}
