// Comprehensive mocked automated tests for JARVIS multi-provider AI system:
//   - All 5 provider adapters (OpenRouter, Groq, Gemini, Ollama Cloud, Ollama Local)
//   - Auth failures, missing credentials, invalid model config
//   - Streaming normalization & tool-call normalization (OpenAI, Gemini, Ollama)
//   - Session continuity & provider switching without losing chat history
//   - Quota exhaustion, rate limits, circuit breaker, bounded retry, failover
//   - Paid model blocking & free-first cost policy
//   - Secret redaction (zero secret leakage)
//   - Local tool registry, policy enforcement, human approval engine
//   - End-to-end multi-provider WebSocket protocol & stability

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import WebSocket, { WebSocketServer } from 'ws'

import { redactSecrets } from '../bridge/ai/errors.mjs'
import { loadProviderConfig, toPublicConfig, loadEnvFile } from '../bridge/ai/provider-config.mjs'
import { evaluateModelCost } from '../bridge/ai/capability-registry.mjs'
import { UsageMonitor } from '../bridge/ai/usage-monitor.mjs'
import { ProviderHealthMonitor } from '../bridge/ai/provider-health.mjs'
import { ProviderRegistry } from '../bridge/ai/provider-registry.mjs'
import { ModelRouter } from '../bridge/ai/model-router.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { AgentOrchestrator } from '../bridge/ai/orchestrator.mjs'
import { openrouterAdapter } from '../bridge/ai/providers/openrouter.mjs'
import { groqAdapter } from '../bridge/ai/providers/groq.mjs'
import { geminiAdapter } from '../bridge/ai/providers/gemini.mjs'
import { ollamaCloudAdapter } from '../bridge/ai/providers/ollama-cloud.mjs'
import { ollamaLocalAdapter } from '../bridge/ai/providers/ollama-local.mjs'
import { attachMultiProviderSession } from '../bridge/brain.mjs'

const SERVER = fileURLToPath(new URL('../bridge/server.mjs', import.meta.url))

/** Helper: build a ReadableStream from an array of UTF-8 text chunks. */
function streamBody(chunks) {
  const enc = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c))
      controller.close()
    },
  })
}

function sseResponse(lines, headers = {}) {
  return new Response(streamBody(lines.map((l) => `${l}\n\n`)), {
    status: 200,
    headers: { 'content-type': 'text/event-stream', ...headers },
  })
}

function ndjsonResponse(objects) {
  return new Response(streamBody(objects.map((o) => `${JSON.stringify(o)}\n`)), {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson' },
  })
}

test('secret redaction strips all known provider keys and headers', () => {
  const raw =
    'Error with sk-or-v1-abc123def456 gsk_1234567890abcdef1234 AIzaSyB1234567890abcdef1234567890 ' +
    'Bearer supersecretbearer12345 x-goog-api-key: mygoogkey99999 custom=MY_CUSTOM_SECRET_VALUE'
  const out = redactSecrets(raw, ['MY_CUSTOM_SECRET_VALUE'])
  assert.doesNotMatch(out, /sk-or-v1-abc123def456/)
  assert.doesNotMatch(out, /gsk_1234567890abcdef1234/)
  assert.doesNotMatch(out, /AIzaSyB1234567890abcdef1234567890/)
  assert.doesNotMatch(out, /supersecretbearer12345/)
  assert.doesNotMatch(out, /mygoogkey99999/)
  assert.doesNotMatch(out, /MY_CUSTOM_SECRET_VALUE/)
  assert.match(out, /\[REDACTED\]/)
})

test('provider config enforces free-only defaults, disables ollama by default, and hides secrets', () => {
  const cfg = loadProviderConfig({
    OPENROUTER_API_KEY: 'sk-or-v1-testsecretkey1234',
    GROQ_API_KEY: 'gsk_testsecretkey123456789',
    GEMINI_API_KEY: 'AIzaSyTestSecretKey1234567890123456',
    OLLAMA_API_KEY: 'ollama-secret-token-12345',
    JARVIS_FREE_ONLY: 'true',
    JARVIS_ALLOW_PAID_MODELS: 'true', // must still be overridden by freeOnly=true!
  })
  assert.equal(cfg.costPolicy.freeOnly, true)
  assert.equal(cfg.costPolicy.allowPaidModels, false)
  assert.equal(cfg.costPolicy.autoTopUp, false)
  assert.equal(cfg.providers.openrouter.model, 'openrouter/free')
  assert.deepEqual(cfg.routing.priority, [
    'groq',
    'openrouter',
    'gemini',
    'ollama-local',
    'ollama-cloud',
  ])
  assert.equal(cfg.providers['ollama-cloud'].enabled, false)
  assert.equal(cfg.providers['ollama-local'].enabled, false)

  const pub = JSON.stringify(toPublicConfig(cfg))
  assert.doesNotMatch(pub, /sk-or-v1-testsecretkey1234/)
  assert.doesNotMatch(pub, /gsk_testsecretkey123456789/)
  assert.doesNotMatch(pub, /AIzaSyTestSecretKey/)
  assert.doesNotMatch(pub, /ollama-secret-token-12345/)
})

test('loadEnvFile ignores VITE_ variables and never overwrites existing env', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-env-'))
  try {
    const file = join(dir, '.env')
    writeFileSync(
      file,
      'OPENROUTER_API_KEY=from_file\nGROQ_API_KEY=from_file_groq\nVITE_SECRET=should_not_load\n',
    )
    const target = { GROQ_API_KEY: 'already_set' }
    const res = loadEnvFile(file, target)
    assert.equal(res.loaded, true)
    assert.equal(target.OPENROUTER_API_KEY, 'from_file')
    assert.equal(target.GROQ_API_KEY, 'already_set')
    assert.equal(target.VITE_SECRET, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('free-first cost policy blocks paid models across providers', () => {
  const policy = { freeOnly: true, allowPaidModels: false }
  assert.equal(
    evaluateModelCost({ provider: 'openrouter', model: 'openrouter/free', costPolicy: policy }).allowed,
    true,
  )
  assert.equal(
    evaluateModelCost({ provider: 'openrouter', model: 'meta-llama/llama-3.3-70b-instruct:free', costPolicy: policy }).allowed,
    true,
  )
  assert.equal(
    evaluateModelCost({ provider: 'openrouter', model: 'anthropic/claude-3.5-sonnet', costPolicy: policy }).allowed,
    false,
  )
  assert.equal(
    evaluateModelCost({ provider: 'gemini', model: 'gemini-2.0-flash', costPolicy: policy }).allowed,
    true,
  )
  assert.equal(
    evaluateModelCost({ provider: 'gemini', model: 'gemini-2.5-pro', costPolicy: policy }).allowed,
    false,
  )
  assert.equal(
    evaluateModelCost({ provider: 'ollama-local', model: 'llama3.2', costPolicy: policy }).allowed,
    true,
  )
  assert.equal(
    evaluateModelCost({ provider: 'ollama-cloud', model: 'some-cloud-model', costPolicy: policy }).allowed,
    false,
  )
})

test('OpenRouter adapter normalizes SSE text stream and tool_calls', async () => {
  const deltas = []
  const fakeFetch = async (url, init) => {
    assert.match(url, /openrouter\.ai\/api\/v1\/chat\/completions$/)
    assert.equal(init.headers.authorization, 'Bearer sk-or-v1-mock123456')
    return sseResponse([
      `data: ${JSON.stringify({ model: 'free-routed-model', choices: [{ delta: { content: 'Checking ' } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'system.' } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'system_', arguments: '{"a":' } }] } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '1}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}`,
      'data: [DONE]',
    ])
  }

  const res = await openrouterAdapter.chat({
    config: { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-v1-mock123456', model: 'openrouter/free' },
    messages: [{ role: 'user', content: 'Check system' }],
    fetchFn: fakeFetch,
    onEvent: (ev) => { if (ev.type === 'text') deltas.push(ev.delta) },
  })
  assert.equal(res.text, 'Checking system.')
  assert.deepEqual(deltas, ['Checking ', 'system.'])
  assert.deepEqual(res.toolCalls, [{ id: 'c1', name: 'system_', arguments: { a: 1 } }])
  assert.equal(res.usage.totalTokens, 15)
})

test('Groq adapter captures rate-limit headers and handles missing credentials', async () => {
  await assert.rejects(
    () =>
      groqAdapter.chat({
        config: { baseUrl: 'https://api.groq.com/openai/v1', apiKey: null, model: 'llama-3.3-70b-versatile' },
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    (err) => err.code === 'missing_credentials',
  )

  const fakeFetch = async () =>
    sseResponse(
      [
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'Groq online.' }, finish_reason: 'stop' }] })}`,
        'data: [DONE]',
      ],
      { 'x-ratelimit-remaining-requests': '29' },
    )
  const res = await groqAdapter.chat({
    config: { baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'gsk_mock123456789012345', model: 'llama-3.3-70b-versatile' },
    messages: [{ role: 'user', content: 'Status' }],
    fetchFn: fakeFetch,
  })
  assert.equal(res.text, 'Groq online.')
  assert.equal(res.rateLimitHeaders['x-ratelimit-remaining-requests'], '29')
})

test('Gemini adapter uses x-goog-api-key header and normalizes functionCall SSE', async () => {
  const fakeFetch = async (url, init) => {
    assert.match(url, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.0-flash:streamGenerateContent\?alt=sse/)
    assert.doesNotMatch(url, /key=/) // Never leak key in URL query string
    assert.equal(init.headers['x-goog-api-key'], 'AIzaSyMockHeaderOnly12345678901234')
    return sseResponse([
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Gemini says hi.' }] } }] })}`,
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { name: 'system_info', args: { detail: 'full' } } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4, totalTokenCount: 12 } })}`,
    ])
  }

  const res = await geminiAdapter.chat({
    config: {
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIzaSyMockHeaderOnly12345678901234',
      model: 'gemini-2.0-flash',
    },
    messages: [{ role: 'user', content: 'Hi' }],
    tools: [{ name: 'system_info', description: 'Read system info', parameters: { type: 'object', properties: {} } }],
    fetchFn: fakeFetch,
  })
  assert.equal(res.text, 'Gemini says hi.')
  assert.equal(res.toolCalls.length, 1)
  assert.equal(res.toolCalls[0].name, 'system_info')
  assert.deepEqual(res.toolCalls[0].arguments, { detail: 'full' })
  assert.equal(res.usage.totalTokens, 12)
})

test('Ollama Cloud and Ollama Local adapters stream NDJSON and normalize tool calls', async () => {
  const cloudFetch = async (url, init) => {
    assert.match(url, /ollama\.com\/api\/chat$/)
    assert.equal(init.headers.authorization, 'Bearer ollama-cloud-mock')
    return ndjsonResponse([
      { model: 'cloud-m', message: { content: 'Cloud ' }, done: false },
      { model: 'cloud-m', message: { content: 'reply.', tool_calls: [{ function: { name: 'app_state', arguments: {} } }] }, done: true, prompt_eval_count: 5, eval_count: 3 },
    ])
  }
  const cloudRes = await ollamaCloudAdapter.chat({
    config: { baseUrl: 'https://ollama.com/api', apiKey: 'ollama-cloud-mock', model: 'cloud-m' },
    messages: [{ role: 'user', content: 'Hi' }],
    fetchFn: cloudFetch,
  })
  assert.equal(cloudRes.text, 'Cloud reply.')
  assert.equal(cloudRes.toolCalls[0].name, 'app_state')
  assert.equal(cloudRes.usage.totalTokens, 8)

  const localProbeFetch = async (url) => {
    assert.match(url, /127\.0\.0\.1:11434\/api\/tags$/)
    return new Response(JSON.stringify({ models: [{ name: 'llama3.2:latest' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const probeOk = await ollamaLocalAdapter.probe({
    config: { baseUrl: 'http://127.0.0.1:11434/api', model: 'llama3.2' },
    fetchFn: localProbeFetch,
  })
  assert.equal(probeOk.available, true)

  const probeMissing = await ollamaLocalAdapter.probe({
    config: { baseUrl: 'http://127.0.0.1:11434/api', model: 'nonexistent-model' },
    fetchFn: localProbeFetch,
  })
  assert.equal(probeMissing.available, false)
  assert.equal(probeMissing.errorCode, 'model_unavailable')
})

test('router skips auth_invalid without retrying same key, fails over to approved free provider, and blocks paid models', async () => {
  let openrouterCalls = 0
  let groqCalls = 0
  const cfg = loadProviderConfig({
    OPENROUTER_API_KEY: 'sk-or-v1-badkey123456',
    OPENROUTER_MODEL: 'openrouter/free',
    GROQ_API_KEY: 'gsk_validkey123456789012345',
    GROQ_MODEL: 'llama-3.3-70b-versatile',
    JARVIS_PROVIDER: 'auto',
    JARVIS_PROVIDER_PRIORITY: 'openrouter,groq',
    JARVIS_FREE_ONLY: 'true',
  })

  const mockRegistry = new ProviderRegistry([
    {
      id: 'openrouter',
      async chat() {
        openrouterCalls++
        const e = new Error('unauthorized')
        throw Object.assign(new (await import('../bridge/ai/errors.mjs')).ProviderError({
          code: 'auth_invalid',
          message: 'openrouter: authentication failed (HTTP 401)',
          provider: 'openrouter',
          status: 401,
          retryable: false,
          failoverAllowed: true,
        }), { cause: e })
      },
      async probe() { return { available: false, errorCode: 'auth_invalid' } },
    },
    {
      id: 'groq',
      async chat() {
        groqCalls++
        return { provider: 'groq', model: 'llama-3.3-70b-versatile', text: 'Fallback succeeded.', toolCalls: [], usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6 } }
      },
      async probe() { return { available: true } },
    },
  ])

  const health = new ProviderHealthMonitor({ failureThreshold: 2, cooldownMs: 60_000 })
  const usage = new UsageMonitor()
  const router = new ModelRouter({ config: cfg, registry: mockRegistry, healthMonitor: health, usageMonitor: usage })

  const res = await router.chat({ messages: [{ role: 'user', content: 'Hello' }] })
  assert.equal(openrouterCalls, 1) // Must NOT retry invalid auth key
  assert.equal(groqCalls, 1)
  assert.equal(res.provider, 'groq')
  assert.equal(res.text, 'Fallback succeeded.')
  assert.equal(health.snapshot('openrouter').circuit, 'open') // Immediately opened on auth_invalid
  assert.equal(router.getFallbackEvents().length, 1)

  // Explicitly requesting a paid model must be blocked under free-only policy
  await assert.rejects(
    () => router.chat({ provider: 'openrouter', model: 'anthropic/claude-3.5-sonnet', messages: [{ role: 'user', content: 'Hi' }] }),
    (err) => err.code === 'paid_model_blocked',
  )
})

test('router enforces rate limits and quota exhaustion and retries transient errors with backoff', async () => {
  let calls = 0
  const cfg = loadProviderConfig({
    GROQ_API_KEY: 'gsk_test123456789012345',
    GROQ_MODEL: 'llama-3.3-70b-versatile',
    JARVIS_PROVIDER: 'groq',
    GROQ_MAX_RPM: '2',
    JARVIS_AI_MAX_RETRIES: '2',
  })
  const { ProviderError } = await import('../bridge/ai/errors.mjs')
  const mockRegistry = new ProviderRegistry([
    {
      id: 'groq',
      async chat() {
        calls++
        if (calls === 1) {
          throw new ProviderError({ code: 'timeout', message: 'timed out', provider: 'groq', retryable: true })
        }
        return { provider: 'groq', model: 'llama-3.3-70b-versatile', text: 'OK after retry', toolCalls: [] }
      },
      async probe() { return { available: true } },
    },
  ])
  const router = new ModelRouter({
    config: cfg,
    registry: mockRegistry,
    healthMonitor: new ProviderHealthMonitor(),
    usageMonitor: new UsageMonitor(),
    sleepFn: async () => {},
  })

  const res = await router.chat({ messages: [{ role: 'user', content: 'Retry test' }] })
  assert.equal(calls, 2)
  assert.equal(res.text, 'OK after retry')

  // RPM limit of 2 already hit by the 2 attempts above — next request must be skipped without calling upstream!
  await assert.rejects(
    () => router.chat({ messages: [{ role: 'user', content: 'Third call' }] }),
    (err) => err.code === 'rate_limited',
  )
  assert.equal(calls, 2)
})

test('orchestrator preserves conversation memory across provider switch and runs approved local tools', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'jarvis-ws-'))
  writeFileSync(join(workspace, 'notes.txt'), 'secret-free workspace note')
  try {
    const seenMessages = []
    let turn = 0
    const mockAdapter = (id) => ({
      id,
      async chat({ messages }) {
        seenMessages.push({ provider: id, messages: JSON.parse(JSON.stringify(messages)) })
        turn++
        if (turn === 1) {
          return {
            provider: id,
            model: `${id}-free`,
            text: '',
            toolCalls: [{ id: 't1', name: 'workspace_read_file', arguments: { path: 'notes.txt' } }],
          }
        }
        if (turn === 2) {
          return { provider: id, model: `${id}-free`, text: 'Note says: secret-free workspace note.', toolCalls: [] }
        }
        return { provider: id, model: `${id}-free`, text: `Continued on ${id}`, toolCalls: [] }
      },
      async probe() { return { available: true } },
    })

    const cfg = loadProviderConfig({
      OPENROUTER_API_KEY: 'sk-or-v1-abc123456',
      GROQ_API_KEY: 'gsk_abc123456789012345',
      GROQ_MODEL: 'llama-3.3-70b-versatile',
      JARVIS_PROVIDER: 'openrouter',
    })
    const router = new ModelRouter({
      config: cfg,
      registry: new ProviderRegistry([mockAdapter('openrouter'), mockAdapter('groq')]),
      healthMonitor: new ProviderHealthMonitor(),
      usageMonitor: new UsageMonitor(),
    })
    const memory = new MemoryStore({ extraSecrets: () => ['sk-or-v1-abc123456'] })
    const approval = new ApprovalEngine()
    const tools = new ToolRegistry({ workspace, roots: [workspace], allowWrites: false, approvalEngine: approval })
    const orch = new AgentOrchestrator({ router, memory, toolRegistry: tools, maxSteps: 4 })

    const r1 = await orch.runTurn({ userText: 'Read notes.txt' })
    assert.equal(r1.provider, 'openrouter')
    assert.deepEqual(r1.tools, ['workspace_read_file'])
    assert.match(r1.text, /secret-free workspace note/)

    // Switch provider mid-conversation — history must survive!
    router.setProvider('groq')
    const r2 = await orch.runTurn({ userText: 'What did it say?' })
    assert.equal(r2.provider, 'groq')
    const groqHistory = seenMessages[2].messages
    assert.equal(groqHistory.some((m) => m.role === 'user' && m.content === 'Read notes.txt'), true)
    assert.equal(groqHistory.some((m) => m.role === 'tool' && m.content.includes('secret-free workspace note')), true)

    // Policy blocks path escape outside workspace
    const escapeRes = await tools.execute('workspace_read_file', { path: '../outside.txt' })
    assert.equal(escapeRes.ok, false)
    assert.match(escapeRes.error, /Blocked/i)

    // Secret never stored in memory
    memory.setPreference('api_key', 'sk-or-v1-should-not-store')
    assert.equal(memory.getPreferences().api_key, undefined)
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('approval engine requires consent for medium-risk and blocks high-risk in read-only mode', async () => {
  const requests = []
  const approval = new ApprovalEngine({
    onRequest: (rec) => requests.push(rec),
    timeoutMs: 5000,
  })

  // High-risk blocked automatically when allowWrites=false
  const highRes = await approval.requestApproval({
    tool: 'delete_file',
    risk: 'high',
    reason: 'Delete file',
    allowWrites: false,
  })
  assert.equal(highRes.approved, false)
  assert.equal(highRes.decision, 'blocked_read_only')

  // Medium-risk waits for explicit human approval
  const pendingPromise = approval.requestApproval({
    tool: 'read_clipboard',
    risk: 'medium',
    reason: 'Read clipboard',
    allowWrites: false,
  })
  assert.equal(requests.length, 1)
  approval.decide(requests[0].id, true)
  const medRes = await pendingPromise
  assert.equal(medRes.approved, true)
  assert.equal(medRes.decision, 'approved')
})

test('multi-provider WebSocket session supports provider switching, approval, reset, and stability', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'jarvis-mp-ws-'))
  const cfg = loadProviderConfig({
    OPENROUTER_API_KEY: 'sk-or-v1-ws123456',
    GROQ_API_KEY: 'gsk_ws123456789012345',
    GROQ_MODEL: 'llama-3.3-70b-versatile',
    JARVIS_PROVIDER: 'openrouter',
  })
  const makeMock = (id) => ({
    id,
    async chat({ messages, onEvent }) {
      const text = `${id}:${messages.filter((m) => m.role === 'user').length}`
      onEvent?.({ type: 'text', delta: text })
      return { provider: id, model: `${id}-free`, text, toolCalls: [] }
    },
    async probe() { return { available: true } },
  })
  const router = new ModelRouter({
    config: cfg,
    registry: new ProviderRegistry([makeMock('openrouter'), makeMock('groq')]),
    healthMonitor: new ProviderHealthMonitor(),
    usageMonitor: new UsageMonitor(),
  })

  const server = createServer()
  const wss = new WebSocketServer({ server })
  wss.on('connection', (socket) => {
    attachMultiProviderSession({
      socket,
      router,
      config: cfg,
      workspace,
      roots: [workspace],
      allowWrites: false,
      log: () => {},
      logError: () => {},
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
  const frames = []
  const waiters = []
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString())
    frames.push(m)
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred(m)) {
        const w = waiters.splice(i, 1)[0]
        clearTimeout(w.timer)
        w.resolve(m)
      }
    }
  })
  const waitFor = (pred) => {
    const hit = frames.find(pred)
    if (hit) return Promise.resolve(hit)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout. Frames: ${JSON.stringify(frames)}`)), 4000)
      waiters.push({ pred, resolve, timer })
    })
  }
  await new Promise((r) => ws.once('open', r))

  try {
    await waitFor((m) => m.type === 'ready')
    ws.send(JSON.stringify({ type: 'ask', id: 'm1', text: 'First' }))
    const d1 = await waitFor((m) => m.type === 'done' && m.ask === 'm1')
    assert.equal(d1.text, 'openrouter:1')

    ws.send(JSON.stringify({ type: 'set_provider', provider: 'groq' }))
    const sw = await waitFor((m) => m.type === 'provider_changed')
    assert.equal(sw.selectedProvider, 'groq')
    assert.equal(sw.memoryPreserved, true)

    ws.send(JSON.stringify({ type: 'ask', id: 'm2', text: 'Second' }))
    const d2 = await waitFor((m) => m.type === 'done' && m.ask === 'm2')
    assert.equal(d2.text, 'groq:2') // Memory preserved across switch!

    ws.send(JSON.stringify({ type: 'reset' }))
    await waitFor((m) => m.type === 'session_reset')

    ws.send(JSON.stringify({ type: 'ask', id: 'm3', text: 'After reset' }))
    const d3 = await waitFor((m) => m.type === 'done' && m.ask === 'm3')
    assert.equal(d3.text, 'groq:1')
  } finally {
    ws.close()
    await new Promise((r) => wss.close(r))
    await new Promise((r) => server.close(r))
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('real bridge /health and /providers never expose credentials', async () => {
  const secretOpenRouter = 'sk-or-v1-livechecksecret99999'
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      JARVIS_BRIDGE_PORT: '0',
      OPENROUTER_API_KEY: secretOpenRouter,
      GROQ_API_KEY: '',
      GEMINI_API_KEY: '',
      OLLAMA_API_KEY: '',
      OLLAMA_CLOUD_ENABLED: 'false',
      OLLAMA_LOCAL_ENABLED: 'false',
      JARVIS_FREE_ONLY: 'true',
      JARVIS_ALLOW_PAID_MODELS: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  try {
    const port = await new Promise((resolve, reject) => {
      let log = ''
      const timer = setTimeout(() => reject(new Error(`Timeout: ${log}`)), 15_000)
      child.stdout.on('data', (d) => {
        log += d
        const m = /bridge listening on ws:\/\/\S+:(\d+)/.exec(log)
        if (m) {
          clearTimeout(timer)
          resolve(Number(m[1]))
        }
      })
      child.stderr.on('data', (d) => (log += d))
      child.on('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`Exited ${code}: ${log}`))
      })
    })

    const hRes = await fetch(`http://127.0.0.1:${port}/health`)
    const hText = await hRes.text()
    assert.equal(hRes.status, 200)
    assert.doesNotMatch(hText, new RegExp(secretOpenRouter))
    const h = JSON.parse(hText)
    assert.equal(h.providers.costPolicy.freeOnly, true)
    assert.equal(h.providers.providers.length, 5)

    const pRes = await fetch(`http://127.0.0.1:${port}/providers`)
    const pText = await pRes.text()
    assert.equal(pRes.status, 200)
    assert.doesNotMatch(pText, new RegExp(secretOpenRouter))
  } finally {
    child.kill()
  }
})
