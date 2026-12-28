/**
 * JARVIS AI brain runtime, diagnostics, and WebSocket session controller.
 *
 * Isolating the model session lifecycle here buys two things:
 *   1. Accurate error & auth reporting — the Claude Agent SDK emits
 *      `result.subtype === 'success'` with `is_error === true` (and
 *      `assistant.error === 'authentication_failed'`) when not logged in,
 *      then throws from the async iterator. Handling those explicitly stops
 *      the bridge from presenting auth failures as spoken answers or tearing
 *      down the WebSocket in a reconnect loop.
 *   2. Testability — `attachBrainSession()` accepts an injectable `queryFn`,
 *      so streaming, multi-turn session context, interrupts, resets, and error
 *      recovery can all be verified over a real WebSocket without calling the
 *      live Anthropic API.
 *
 * Security: this module never returns, logs, or forwards any secret values.
 * Auth diagnostics expose only booleans and source labels.
 */

import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { ApprovalEngine } from './ai/approval-engine.mjs'
import { defaultPermissionStore } from './windows/telegram-adapter.mjs'
import { MemoryStore } from './ai/memory.mjs'
import { ToolRegistry } from './ai/tool-registry.mjs'
import { AgentOrchestrator } from './ai/orchestrator.mjs'
import { normalizeLanguageCode, toPublicLanguageConfig } from './language/language-profile.mjs'
import { collectConfigSecrets } from './ai/provider-config.mjs'
import { redactSecrets } from './ai/errors.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_NODE_MODULES = join(HERE, '..', 'node_modules')

/**
 * Check whether the platform-specific Claude Agent SDK native binary exists.
 */
export function findBundledClaudeBinary(nodeModulesDir = DEFAULT_NODE_MODULES) {
  const platform = process.platform
  const arch = process.arch
  const ext = platform === 'win32' ? '.exe' : ''
  const candidates = [
    join(nodeModulesDir, `@anthropic-ai/claude-agent-sdk-${platform}-${arch}`, `claude${ext}`),
    ...(platform === 'linux'
      ? [join(nodeModulesDir, `@anthropic-ai/claude-agent-sdk-${platform}-${arch}-musl`, `claude${ext}`)]
      : []),
  ]
  for (const path of candidates) {
    if (existsSync(path)) return path
  }
  return null
}

/**
 * Check whether `claude` CLI is available on PATH (optional when the SDK
 * bundles its own native binary).
 */
export function hasClaudeCliOnPath() {
  try {
    const res = spawnSync('claude', ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
      shell: process.platform === 'win32',
    })
    return res.status === 0
  } catch {
    return false
  }
}

/**
 * Detect authentication source without reading or exposing any secret value.
 */
export function detectClaudeAuth({ env = process.env, home = homedir() } = {}) {
  if (typeof env.ANTHROPIC_API_KEY === 'string' && env.ANTHROPIC_API_KEY.trim()) {
    return { authState: 'configured', authSource: 'api_key_env' }
  }
  if (typeof env.CLAUDE_CODE_OAUTH_TOKEN === 'string' && env.CLAUDE_CODE_OAUTH_TOKEN.trim()) {
    return { authState: 'configured', authSource: 'oauth_token_env' }
  }

  // Claude Code stores OAuth credentials in ~/.claude/.credentials.json or
  // account metadata in ~/.claude.json once `claude` login has completed.
  const credentialsPath = join(home, '.claude', '.credentials.json')
  if (existsSync(credentialsPath)) {
    return { authState: 'configured', authSource: 'claude_login' }
  }

  const claudeJsonPath = join(home, '.claude.json')
  if (existsSync(claudeJsonPath)) {
    try {
      const cfg = JSON.parse(readFileSync(claudeJsonPath, 'utf8'))
      if (cfg && typeof cfg === 'object' && cfg.oauthAccount) {
        return { authState: 'configured', authSource: 'claude_login' }
      }
    } catch {
      /* malformed config — treat as unauthenticated */
    }
  }

  return { authState: 'unauthenticated', authSource: 'none' }
}

/**
 * Build a secret-free status snapshot for `/health` and WebSocket frames.
 */
export function detectClaudeStatus({
  env = process.env,
  home = homedir(),
  model = 'claude-opus-5',
  effort = 'high',
  allowWrites = false,
  nodeModulesDir = DEFAULT_NODE_MODULES,
  checkCliOnPath = false,
} = {}) {
  const customExe =
    typeof env.JARVIS_CLAUDE_EXECUTABLE === 'string' && env.JARVIS_CLAUDE_EXECUTABLE.trim()
      ? env.JARVIS_CLAUDE_EXECUTABLE.trim()
      : null
  const customAvailable = customExe ? existsSync(customExe) : false
  const bundledPath = findBundledClaudeBinary(nodeModulesDir)
  const claudeBundled = Boolean(bundledPath)
  const claudeCliOnPath = checkCliOnPath ? hasClaudeCliOnPath() : false

  const executableAvailable = customAvailable || claudeBundled || claudeCliOnPath
  const executableSource = customAvailable
    ? 'custom'
    : claudeBundled
      ? 'bundled'
      : claudeCliOnPath
        ? 'path'
        : 'none'

  const { authState, authSource } = detectClaudeAuth({ env, home })
  const ready = executableAvailable && authState === 'configured'

  let message = 'AI brain ready.'
  if (!executableAvailable) {
    message =
      'Claude executable not found. Reinstall dependencies or install @anthropic-ai/claude-code.'
  } else if (authState !== 'configured') {
    message =
      'Claude is not authenticated. Run `claude` to log in, or set ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN in the bridge environment.'
  }

  return {
    ready,
    executableAvailable,
    executableSource,
    claudeBundled,
    claudeCliOnPath,
    authState,
    authSource,
    model,
    effort,
    allowWrites: Boolean(allowWrites),
    message,
  }
}

/**
 * Map raw SDK/API failures into stable, plain-language error records.
 */
export function classifyBrainError(rawMessage, assistantError) {
  const text = String(rawMessage ?? '').trim()
  const lower = text.toLowerCase()
  const errKey = String(assistantError ?? '').toLowerCase()

  if (
    errKey === 'authentication_failed' ||
    lower.includes('not logged in') ||
    lower.includes('/login') ||
    lower.includes('authentication_failed') ||
    lower.includes('invalid api key') ||
    lower.includes('missing api key') ||
    lower.includes('invalid x-api-key') ||
    /\b401\b/.test(lower)
  ) {
    return {
      code: 'auth_required',
      message:
        'Claude is not authenticated. Log in with `claude`, or set ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN in the bridge environment.',
      recoverable: true,
    }
  }

  if (
    errKey === 'rate_limit' ||
    lower.includes('rate limit') ||
    lower.includes('overloaded') ||
    /\b429\b/.test(lower)
  ) {
    return {
      code: 'rate_limited',
      message: 'The model is temporarily rate limited. Please try again shortly.',
      recoverable: true,
    }
  }

  if (
    errKey === 'billing_error' ||
    lower.includes('credit') ||
    lower.includes('billing') ||
    lower.includes('quota')
  ) {
    return {
      code: 'billing_error',
      message: 'Claude account quota or billing needs attention before responding.',
      recoverable: false,
    }
  }

  if (lower.includes('timed out') || lower.includes('timeout')) {
    return {
      code: 'timeout',
      message: 'The model request timed out. Please try again.',
      recoverable: true,
    }
  }

  if (
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  ) {
    return {
      code: 'network_error',
      message: 'Cannot reach the Claude service. Check your network connection.',
      recoverable: true,
    }
  }

  if (
    errKey === 'invalid_request' ||
    lower.includes('model not found') ||
    lower.includes('not_found_error') ||
    lower.includes('invalid model')
  ) {
    return {
      code: 'invalid_request',
      message: text || 'The model rejected the request configuration.',
      recoverable: false,
    }
  }

  return {
    code: 'sdk_error',
    message: text || 'The model session encountered an error.',
    recoverable: true,
  }
}

/**
 * Plain sentences when a result terminates with an error subtype.
 */
export const RESULT_FAILURES = {
  error_during_execution: 'The turn failed part way through.',
  error_max_turns: 'The turn ran too long and was stopped.',
  error_max_budget_usd: 'The budget for this turn ran out.',
  error_max_structured_output_retries: 'The answer could not be assembled.',
  default: 'The turn ended without an answer.',
}

const DEFAULT_SETTLE_CAP_MS = 400

/**
 * Attach the JARVIS brain session controller to a single WebSocket client.
 *
 * Keeps the socket alive across recoverable turn errors (including
 * `auth_required`) by lazily recreating the SDK session on the next turn.
 */
export function attachBrainSession({
  socket,
  queryFn,
  buildOptions,
  getServers = () => [],
  getBrainStatus = () => ({ ready: true, authState: 'configured', authSource: 'unknown' }),
  decideTool = () => true,
  settleCapMs = DEFAULT_SETTLE_CAP_MS,
  log = console.log,
  logError = console.error,
}) {
  const send = (msg) => {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(msg))
    }
  }

  // Browser request/reply map (used by camera capture tools).
  const waiting = new Map()
  let asks = 0
  const askClient = (kind, args, timeoutMs = 20_000) =>
    new Promise((resolve, reject) => {
      if (socket.readyState !== socket.OPEN) {
        return reject(new Error('the interface is not connected'))
      }
      const id = `q${++asks}`
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(new Error('the interface did not answer in time'))
      }, timeoutMs)
      waiting.set(id, { resolve, timer })
      send({ type: kind, id, ...args })
    })

  let socketClosed = false
  let sessionId = null
  let turnCount = 0
  let currentEpoch = 0
  let currentSession = null
  let answering = null
  let cancelledAsk = null
  let settling = Promise.resolve()
  let finishTurn = null

  const seenTools = new Set()
  const heldTools = new Map()
  let emittedDelta = false
  let emittedTurnError = false
  let lastAssistantError = null

  const sendTurn = (msg) => send({ ...msg, ...(answering ? { ask: answering } : {}) })

  // Announce initial readiness immediately from config + local diagnostics.
  send({
    type: 'ready',
    servers: getServers(),
    brain: getBrainStatus(),
    sessionId,
    turnCount,
  })

  const announceTool = (id, name) => {
    if (!name || (id && seenTools.has(id))) return
    if (id) seenTools.add(id)
    if (name === 'mcp__jarvis__display') return
    if (name.startsWith('mcp__jarvis_ui__')) return
    if (decideTool(name)) return sendTurn({ type: 'tool', name })
    if (id) heldTools.set(id, name)
  }

  const settleTool = (id, failed) => {
    const name = heldTools.get(id)
    if (name === undefined) return
    heldTools.delete(id)
    if (!failed) sendTurn({ type: 'tool', name })
  }

  const resetTurnState = () => {
    seenTools.clear()
    heldTools.clear()
    emittedDelta = false
    emittedTurnError = false
    lastAssistantError = null
  }

  const notifyTurnFinished = () => {
    if (finishTurn) {
      const done = finishTurn
      finishTurn = null
      done()
    }
  }

  const waitForTurnEnd = () =>
    new Promise((resolve) => {
      finishTurn = resolve
    })

  const closeCurrentSession = () => {
    const active = currentSession
    if (!active) return
    currentSession = null
    active.closed = true
    active.deliver?.(null)
    active.deliver = null
    try {
      active.session?.close?.()
    } catch {
      /* already closed */
    }
  }

  const ensureSession = () => {
    if (currentSession && !currentSession.closed) return currentSession

    const epoch = ++currentEpoch
    const inbox = []
    const state = {
      epoch,
      closed: false,
      deliver: null,
      inbox,
      session: null,
    }

    async function* userMessages() {
      while (!state.closed && !socketClosed) {
        const text =
          state.inbox.shift() ??
          (await new Promise((resolve) => {
            state.deliver = resolve
          }))
        if (state.closed || socketClosed || text == null) return
        yield {
          type: 'user',
          message: { role: 'user', content: text },
          parent_tool_use_id: null,
        }
      }
    }

    const session = queryFn({
      prompt: userMessages(),
      options: buildOptions({ send, ask: askClient }),
    })
    state.session = session
    currentSession = state

    ;(async () => {
      try {
        for await (const msg of session) {
          if (state.closed || socketClosed) break

          if (process.env.JARVIS_DEBUG === '1') {
            log(
              '[msg]',
              msg.type,
              msg.event?.type ?? '',
              msg.type === 'result'
                ? `subtype=${msg.subtype} is_error=${Boolean(msg.is_error)} result=${JSON.stringify(msg.result)}`
                : '',
              msg.type === 'assistant'
                ? `error=${msg.error ?? ''} ${JSON.stringify(msg.message?.content ?? msg.content)}`
                : '',
              msg.type === 'system' && msg.subtype === 'init'
                ? JSON.stringify(msg.mcp_servers)
                : '',
            )
          }

          switch (msg.type) {
            case 'stream_event': {
              const ev = msg.event
              if (
                ev?.type === 'content_block_delta' &&
                ev.delta?.type === 'text_delta' &&
                ev.delta.text
              ) {
                emittedDelta = true
                sendTurn({ type: 'text', delta: ev.delta.text })
              }
              if (
                ev?.type === 'content_block_start' &&
                ev.content_block?.type === 'tool_use'
              ) {
                announceTool(ev.content_block.id, ev.content_block.name)
              }
              break
            }

            case 'assistant': {
              if (msg.error) {
                lastAssistantError = msg.error
              }
              const blocks = msg.content ?? msg.message?.content ?? []
              for (const block of blocks) {
                if (block?.type === 'tool_use') {
                  announceTool(block.id, block.name)
                } else if (
                  block?.type === 'text' &&
                  block.text &&
                  !msg.error &&
                  !emittedDelta
                ) {
                  // Fallback for SDK builds that emit full assistant messages
                  // without partial stream_event deltas.
                  emittedDelta = true
                  sendTurn({ type: 'text', delta: block.text })
                }
              }
              break
            }

            case 'user': {
              const blocks = msg.message?.content
              if (!Array.isArray(blocks)) break
              for (const block of blocks) {
                if (block?.type === 'tool_result') {
                  settleTool(block.tool_use_id, block.is_error === true)
                }
              }
              break
            }

            case 'result': {
              if (msg.session_id) sessionId = msg.session_id

              const isErrorResult = msg.is_error === true || msg.subtype !== 'success'
              if (cancelledAsk !== null && cancelledAsk === answering) {
                log('[jarvis] turn interrupted')
              } else if (!isErrorResult) {
                turnCount += 1
                sendTurn({
                  type: 'done',
                  text: msg.result ?? '',
                  costUsd: msg.total_cost_usd ?? null,
                  sessionId,
                  turnCount,
                })
              } else {
                const rawError =
                  msg.result ||
                  (Array.isArray(msg.errors) && msg.errors.length
                    ? msg.errors.join('; ')
                    : '') ||
                  RESULT_FAILURES[msg.subtype] ||
                  RESULT_FAILURES.default
                const classified = classifyBrainError(rawError, lastAssistantError)
                logError(`[jarvis] turn failed (${classified.code}): ${rawError}`)
                emittedTurnError = true
                sendTurn({
                  type: 'error',
                  code: classified.code,
                  message: classified.message,
                  recoverable: classified.recoverable,
                })
                if (classified.code === 'auth_required') {
                  send({
                    type: 'brain_status',
                    brain: {
                      ...getBrainStatus(),
                      ready: false,
                      authState: 'unauthenticated',
                      message: classified.message,
                    },
                  })
                }
              }

              cancelledAsk = null
              notifyTurnFinished()
              resetTurnState()
              break
            }

            case 'system': {
              if (msg.subtype === 'init') {
                if (msg.session_id) sessionId = msg.session_id
                const usable = (msg.mcp_servers ?? [])
                  .filter((s) => s.status !== 'needs-auth' && s.status !== 'failed')
                  .map((s) => s.name)
                const authFromInit =
                  msg.apiKeySource === 'none'
                    ? { ready: false, authState: 'unauthenticated', authSource: 'none' }
                    : msg.apiKeySource
                      ? { ready: true, authState: 'configured' }
                      : {}
                send({
                  type: 'ready',
                  servers: usable,
                  brain: { ...getBrainStatus(), ...authFromInit },
                  sessionId,
                  turnCount,
                })
                log(`[jarvis] ${usable.length} MCP servers available`)
              }
              break
            }
          }
        }
      } catch (err) {
        if (state.closed || socketClosed) return
        const classified = classifyBrainError(err?.message ?? err, lastAssistantError)
        logError(`[jarvis] session error (${classified.code}):`, err?.message ?? err)

        // Recycle the dead session so the next turn can recover without forcing
        // the WebSocket client to disconnect and lose UI state.
        if (currentSession === state) currentSession = null
        state.closed = true
        state.deliver?.(null)
        state.deliver = null
        try {
          state.session?.close?.()
        } catch {
          /* ignore */
        }

        if (!emittedTurnError && !(cancelledAsk !== null && cancelledAsk === answering)) {
          sendTurn({
            type: 'error',
            code: classified.code,
            message: classified.message,
            recoverable: classified.recoverable,
          })
          if (classified.code === 'auth_required') {
            send({
              type: 'brain_status',
              brain: {
                ...getBrainStatus(),
                ready: false,
                authState: 'unauthenticated',
                message: classified.message,
              },
            })
          }
        }

        cancelledAsk = null
        notifyTurnFinished()
        resetTurnState()
      }
    })()

    return state
  }

  const deliverPrompt = (text, id) => {
    const trimmed = text.trim()
    if (!trimmed) {
      send({
        type: 'error',
        code: 'invalid_input',
        message: 'Empty message ignored.',
        recoverable: true,
        ...(id ? { ask: id } : {}),
      })
      return
    }

    void settling.then(() => {
      if (socketClosed) return
      answering = id
      resetTurnState()
      let state
      try {
        state = ensureSession()
      } catch (err) {
        const classified = classifyBrainError(err?.message ?? err)
        logError(`[jarvis] failed to start session (${classified.code}):`, err?.message ?? err)
        sendTurn({
          type: 'error',
          code: classified.code,
          message: classified.message,
          recoverable: classified.recoverable,
        })
        return
      }
      if (state.deliver) {
        const resolve = state.deliver
        state.deliver = null
        resolve(trimmed)
      } else {
        state.inbox.push(trimmed)
      }
    })
  }

  const handleReset = () => {
    cancelledAsk = answering
    closeCurrentSession()
    answering = null
    cancelledAsk = null
    sessionId = null
    turnCount = 0
    notifyTurnFinished()
    resetTurnState()
    settling = Promise.resolve()
    send({
      type: 'session_reset',
      ok: true,
      sessionId: null,
      turnCount: 0,
      brain: getBrainStatus(),
    })
  }

  socket.on('message', (raw) => {
    let msg
    try {
      msg = JSON.parse(raw.toString())
    } catch {
      send({
        type: 'error',
        code: 'bad_json',
        message: 'Malformed WebSocket message.',
        recoverable: true,
      })
      return
    }

    if (msg.type === 'ping') {
      send({ type: 'pong', ts: Date.now() })
      return
    }

    if (msg.type === 'ask' && typeof msg.text === 'string') {
      const id = typeof msg.id === 'string' ? msg.id : null
      deliverPrompt(msg.text, id)
      return
    }

    if (msg.type === 'reset') {
      handleReset()
      return
    }

    if (msg.type === 'reply' && typeof msg.id === 'string') {
      const slot = waiting.get(msg.id)
      if (slot) {
        waiting.delete(msg.id)
        clearTimeout(slot.timer)
        slot.resolve(msg)
      }
      return
    }

    if (msg.type === 'interrupt') {
      cancelledAsk = answering
      const active = currentSession
      const stopped = waitForTurnEnd()
      settling = Promise.resolve(active?.session?.interrupt?.())
        .catch(() => {})
        .then(() =>
          Promise.race([
            stopped,
            new Promise((r) => setTimeout(r, settleCapMs)),
          ]),
        )
    }
  })

  socket.on('close', () => {
    log('[jarvis] client disconnected')
    socketClosed = true
    for (const [, slot] of waiting) clearTimeout(slot.timer)
    waiting.clear()
    closeCurrentSession()
    notifyTurnFinished()
  })

  return {
    getSessionId: () => sessionId,
    getTurnCount: () => turnCount,
    close: closeCurrentSession,
  }
}

/**
 * Attach the unified multi-provider AI brain session to a WebSocket client.
 *
 * Preserves conversation continuity across provider switches, enforces local
 * policy & human approvals for medium/high-risk tool calls, and streams
 * normalized text & tool events back to the JARVIS HUD.
 */
export function attachMultiProviderSession({
  socket,
  router,
  config,
  workspace,
  roots,
  capturesDir = null,
  auditLogger = null,
  allowWrites = false,
  systemPrompt = '',
  languageConfig = null,
  speechService = null,
  getServers = () => [],
  memoryPersistPath = null,
  toolOptions = {},
  log = console.log,
  logError = console.error,
}) {
  const send = (msg) => {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(msg))
    }
  }

  let sessionId = `mp_${randomUUID().slice(0, 8)}`
  let turnCount = 0
  let socketClosed = false
  let activeAbort = null
  let activeAskId = null
  let lastAcceptedAskText = ''
  let lastAcceptedAskAt = 0
  const DEDUP_WINDOW_MS = 2500

  const approvalEngine = new ApprovalEngine({
    onRequest: (record) => send({ type: 'approval_request', approval: record }),
    permissionStore: defaultPermissionStore,
  })

  const memory = new MemoryStore({
    persistPath: memoryPersistPath,
    extraSecrets: () => collectConfigSecrets(config),
    initialTelegramRecipient: auditLogger?.getLastVerifiedTelegramRecipient?.() ?? null,
  })

  const toolRegistry = new ToolRegistry({
    workspace,
    roots,
    capturesDir,
    allowWrites,
    permissionStore: defaultPermissionStore,
    approvalEngine,
    auditLogger,
    getAppState: () => ({
      selectedProvider: router.getSelectedProvider(),
      activeProvider: router.activeProvider,
      activeModel: router.activeModel,
      allowWrites: Boolean(allowWrites),
      permissions: defaultPermissionStore.getCapabilities(),
      costPolicy: config.costPolicy,
      memory: memory.summary(),
      turnCount,
      sessionId,
    }),
    ...toolOptions,
  })

  const defaultLang = languageConfig?.defaultLanguage ?? 'uz-Latn'
  let preferredLanguage = defaultLang

  const orchestrator = new AgentOrchestrator({
    router,
    memory,
    toolRegistry,
    systemPrompt,
    allowWrites,
    defaultLanguage: defaultLang,
    allowLanguageSwitch: languageConfig?.allowLanguageSwitch ?? true,
    useUzbekPrompt: Boolean(languageConfig),
    maxSteps: config.agent?.maxSteps ?? 6,
    maxExecutionMs: config.agent?.maxExecutionMs ?? 60_000,
  })

  const brainPayload = () => {
    const status = router.getStatusSnapshot()
    return {
      ready: status.ready,
      executableAvailable: true,
      executableSource: 'multi-provider',
      claudeBundled: false,
      claudeCliOnPath: false,
      authState: status.ready ? 'configured' : 'unauthenticated',
      authSource: status.activeProvider ?? status.selectedProvider,
      model: status.activeModel ?? 'auto',
      effort: 'standard',
      allowWrites: Boolean(allowWrites),
      message: status.message,
      selectedProvider: status.selectedProvider,
      activeProvider: status.activeProvider,
      costPolicy: status.costPolicy,
    }
  }

  const sendProviderStatus = () => {
    const status = router.getStatusSnapshot()
    send({
      type: 'provider_status',
      ...status,
      brain: brainPayload(),
    })
  }

  // Announce initial readiness and available local tools immediately on connect.
  send({
    type: 'ready',
    servers: getServers(),
    brain: brainPayload(),
    providers: router.getStatusSnapshot(),
    tools: toolRegistry.getPublicList(),
    ...(languageConfig ? { language: toPublicLanguageConfig(languageConfig) } : {}),
    ...(speechService ? { speech: speechService.getStatus() } : {}),
    sessionId,
    turnCount,
  })

  const runAsk = async (text, id) => {
    const trimmed = text.trim()
    if (!trimmed) {
      send({
        type: 'error',
        code: 'invalid_input',
        message: 'Empty message ignored.',
        recoverable: true,
        ...(id ? { ask: id } : {}),
      })
      return
    }

    // Rapid duplicate-request guard (prevents double-Enter / double STT firing two tasks or two sends).
    const now = Date.now()
    const dedupKey = trimmed.toLowerCase().replace(/\s+/g, ' ')
    if (dedupKey === lastAcceptedAskText && now - lastAcceptedAskAt < DEDUP_WINDOW_MS) {
      log(`[jarvis] suppressed duplicate ask within ${now - lastAcceptedAskAt}ms`)
      send({
        type: 'done',
        duplicateSuppressed: true,
        text: '',
        sessionId,
        turnCount,
        ...(id ? { ask: id } : {}),
      })
      return
    }
    lastAcceptedAskText = dedupKey
    lastAcceptedAskAt = now

    // Voice/text approval confirmation: if an approval is pending AND user says "ha/xa/roziman/ruxsat beraman/tasdiqlayman"
    // or "yo'q/rad etaman/bekor qil", resolve THAT EXACT pending approval ID instead of cancelling it!
    const VOICE_APPROVE_RE = /^\s*(?:ha|xa|roziman|ruxsat\s+beraman|ruxsat|tasdiqlayman|tasdiq|mayli|bajar|yes|approve|confirm|да|разрешаю|подтверждаю)[\s.!]*$/iu
    const VOICE_DENY_RE = /^\s*(?:yo['’`ʻ]?q|rad\s+etaman|rad|bekor\s+qil|bekor|to['’`ʻ]?xtat|no|deny|reject|cancel|нет|отмена|отклонить)[\s.!]*$/iu
    if (approvalEngine.hasPending?.() && (VOICE_APPROVE_RE.test(trimmed) || VOICE_DENY_RE.test(trimmed))) {
      const pendingApr = approvalEngine.getLatestPending?.()
      if (pendingApr) {
        const approved = VOICE_APPROVE_RE.test(trimmed)
        const res = approvalEngine.decide(pendingApr.id, approved, 'voice_or_text_confirmation')
        send({ type: 'approval_result', id: pendingApr.id, approved, ...res })
        send({
          type: 'done',
          text: approved
            ? (res.ok ? 'Tasdiqlandi — amal davom ettirilmoqda.' : 'Bu ruxsat so‘rovi allaqachon yakunlangan yoki muddati tugagan.')
            : 'So‘rov bekor qilindi.',
          taskState: approved ? 'RUNNING' : 'CANCELLED',
          verified: false,
          sessionId,
          turnCount,
          ...(id ? { ask: id } : {}),
        })
        return
      }
    }

    // Cancel any previous in-flight request AND stale pending approvals before starting the new turn
    // (prevents an old win_focus_window prompt from appearing alongside a fresh question like "Nimalar qila olasan?").
    if (activeAbort) {
      activeAbort.abort()
      activeAbort = null
    }
    approvalEngine.cancelAll()

    const controller = new AbortController()
    activeAbort = controller
    activeAskId = id

    const sendTurn = (msg) => send({ ...msg, ...(id ? { ask: id } : {}) })

    try {
      const result = await orchestrator.runTurn({
        userText: trimmed,
        language: preferredLanguage,
        signal: controller.signal,
        onEvent: (ev) => {
          if (controller.signal.aborted) return
          if (ev.type === 'text' && ev.delta) {
            sendTurn({
              type: 'text',
              delta: ev.delta,
              provider: ev.provider,
              model: ev.model,
            })
          } else if (ev.type === 'tool' && ev.name) {
            sendTurn({ type: 'tool', name: ev.name })
          }
        },
      })

      if (controller.signal.aborted || socketClosed) return
      turnCount += 1
      sendTurn({
        type: 'done',
        text: result.text,
        spokenText: result.spokenText ?? '',
        provider: result.provider,
        model: result.model,
        latencyMs: result.latencyMs,
        usage: result.usage,
        tools: result.tools,
        intent: result.intent,
        taskId: result.taskId ?? null,
        taskState: result.taskState ?? 'COMPLETED',
        ...(result.deliveryStatus ? { deliveryStatus: result.deliveryStatus } : {}),
        ...(result.windowStatus ? { windowStatus: result.windowStatus } : {}),
        ...(result.mediaState ? { mediaState: result.mediaState } : {}),
        ...(result.needsClarification ? { needsClarification: true } : {}),
        verified: Boolean(result.verified),
        ...(result.error ? { error: result.error } : {}),
        selectedProvider: result.selectedProvider ?? router.getSelectedProvider(),
        actualProvider: result.actualProvider ?? result.provider,
        actualModel: result.actualModel ?? result.model,
        failoverOccurred: Boolean(result.failoverOccurred),
        nativeToolCallsReturned: result.nativeToolCallsReturned ?? 0,
        toolExecuted: Boolean(result.toolExecuted),
        language: result.language,
        sessionId,
        turnCount,
      })
      sendProviderStatus()
    } catch (err) {
      if (controller.signal.aborted || err?.code === 'cancelled') {
        log('[jarvis] turn interrupted')
        return
      }
      const safeMsg = redactSecrets(err?.message ?? String(err), collectConfigSecrets(config))
      logError(`[jarvis] turn failed (${err?.code ?? 'provider_error'}): ${safeMsg}`)
      sendTurn({
        type: 'error',
        code: err?.code ?? 'provider_error',
        message: safeMsg,
        provider: err?.provider ?? router.getSelectedProvider(),
        recoverable: err?.retryable ?? true,
      })
      sendProviderStatus()
    } finally {
      if (activeAbort === controller) {
        activeAbort = null
        activeAskId = null
      }
    }
  }

  socket.on('message', (raw) => {
    let msg
    try {
      msg = JSON.parse(raw.toString())
    } catch {
      send({
        type: 'error',
        code: 'bad_json',
        message: 'Malformed WebSocket message.',
        recoverable: true,
      })
      return
    }

    if (msg.type === 'ping') {
      send({ type: 'pong', ts: Date.now() })
      return
    }

    if (msg.type === 'ask' && typeof msg.text === 'string') {
      const id = typeof msg.id === 'string' ? msg.id : null
      void runAsk(msg.text, id)
      return
    }

    if (msg.type === 'interrupt') {
      if (activeAbort) {
        activeAbort.abort()
        activeAbort = null
        activeAskId = null
      }
      approvalEngine.cancelAll()
      return
    }

    if (msg.type === 'reset' || msg.type === 'clear_memory') {
      if (activeAbort) {
        activeAbort.abort()
        activeAbort = null
      }
      memory.clearConversation()
      approvalEngine.cancelAll()
      sessionId = `mp_${randomUUID().slice(0, 8)}`
      turnCount = 0
      send({
        type: 'session_reset',
        ok: true,
        sessionId,
        turnCount: 0,
        brain: brainPayload(),
        memory: memory.summary(),
      })
      return
    }

    if (msg.type === 'set_provider' && typeof msg.provider === 'string') {
      try {
        const selected = router.setProvider(msg.provider)
        send({
          type: 'provider_changed',
          ok: true,
          selectedProvider: selected,
          sessionId,
          turnCount,
          memoryPreserved: true,
        })
        sendProviderStatus()
      } catch (err) {
        send({
          type: 'error',
          code: err?.code ?? 'invalid_input',
          message: err?.message ?? 'Invalid provider.',
          recoverable: true,
        })
      }
      return
    }

    if (msg.type === 'list_providers') {
      sendProviderStatus()
      return
    }

    if (msg.type === 'probe_providers') {
      void router.probeAll().then(() => sendProviderStatus())
      return
    }

    if (msg.type === 'approve_action' && typeof msg.id === 'string') {
      const res = approvalEngine.decide(msg.id, true, msg.note ?? '')
      send({ type: 'approval_result', ...res })
      return
    }

    if (msg.type === 'deny_action' && typeof msg.id === 'string') {
      const res = approvalEngine.decide(msg.id, false, msg.note ?? 'Denied by user.')
      send({ type: 'approval_result', ...res })
      return
    }

    if (msg.type === 'memory_status') {
      send({ type: 'memory_status', memory: memory.summary() })
      return
    }

    if (msg.type === 'get_usage') {
      send({ type: 'usage_status', usage: router.usage.allSnapshots() })
      return
    }

    if (msg.type === 'list_tools') {
      send({ type: 'tools_list', tools: toolRegistry.getPublicList() })
      return
    }

    if (msg.type === 'set_language' && typeof msg.language === 'string') {
      preferredLanguage = normalizeLanguageCode(msg.language, defaultLang)
      memory.setPreference?.('language', preferredLanguage)
      send({
        type: 'language_changed',
        ok: true,
        language: preferredLanguage,
        sessionId,
        turnCount,
        memoryPreserved: true,
      })
      return
    }

    if (msg.type === 'get_audit') {
      send({
        type: 'audit_log',
        entries: auditLogger ? auditLogger.recent(msg.limit ?? 30) : approvalEngine.getAudit(30),
      })
      return
    }
  })

  socket.on('close', () => {
    log('[jarvis] client disconnected')
    socketClosed = true
    if (activeAbort) activeAbort.abort()
    approvalEngine.cancelAll()
  })

  return {
    getSessionId: () => sessionId,
    getTurnCount: () => turnCount,
    getMemory: () => memory,
    getApprovalEngine: () => approvalEngine,
    getToolRegistry: () => toolRegistry,
    close: () => {
      socketClosed = true
      if (activeAbort) activeAbort.abort()
      approvalEngine.cancelAll()
    },
  }
}
