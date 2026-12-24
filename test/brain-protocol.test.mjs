// Tests the AI brain runtime, WebSocket protocol, session lifecycle,
// streaming/fallback text handling, error classification, recovery, and /health.
//
// Uses deterministic mock queryFn implementations over a real local WebSocket
// so tests run fast and reliably without hitting live Anthropic APIs.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import WebSocket, { WebSocketServer } from 'ws'
import {
  attachBrainSession,
  classifyBrainError,
  detectClaudeAuth,
  detectClaudeStatus,
} from '../bridge/brain.mjs'

const SERVER = fileURLToPath(new URL('../bridge/server.mjs', import.meta.url))

/** Spin up an ephemeral WS server wired to attachBrainSession with mock queryFn. */
async function startMockWs(queryFn, extra = {}) {
  const server = createServer()
  const wss = new WebSocketServer({ server })
  wss.on('connection', (socket) => {
    attachBrainSession({
      socket,
      queryFn,
      buildOptions: () => ({}),
      getServers: () => ['mock-search'],
      getBrainStatus: () => ({
        ready: true,
        executableAvailable: true,
        executableSource: 'bundled',
        claudeBundled: true,
        claudeCliOnPath: false,
        authState: 'configured',
        authSource: 'api_key_env',
        model: 'claude-opus-5',
        effort: 'high',
        allowWrites: false,
        message: 'AI brain ready.',
      }),
      log: () => {},
      logError: () => {},
      ...extra,
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address()
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  const frames = []
  const waiters = []
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString())
    frames.push(msg)
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred(msg)) {
        const w = waiters.splice(i, 1)[0]
        clearTimeout(w.timer)
        w.resolve(msg)
      }
    }
  })
  await new Promise((r) => ws.once('open', r))

  const waitFor = (pred, timeoutMs = 4000) => {
    const hit = frames.find(pred)
    if (hit) return Promise.resolve(hit)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for frame. Got: ${JSON.stringify(frames)}`)),
        timeoutMs,
      )
      waiters.push({ pred, resolve, timer })
    })
  }

  const close = async () => {
    ws.close()
    await new Promise((r) => wss.close(r))
    await new Promise((r) => server.close(r))
  }

  return { ws, frames, waitFor, close }
}

test('detectClaudeAuth identifies sources without exposing secrets', () => {
  const emptyHome = mkdtempSync(join(tmpdir(), 'jarvis-auth-empty-'))
  try {
    assert.deepEqual(detectClaudeAuth({ env: {}, home: emptyHome }), {
      authState: 'unauthenticated',
      authSource: 'none',
    })

    const apiKeyRes = detectClaudeAuth({
      env: { ANTHROPIC_API_KEY: 'sk-ant-secret-value-never-leak' },
      home: emptyHome,
    })
    assert.deepEqual(apiKeyRes, { authState: 'configured', authSource: 'api_key_env' })
    assert.doesNotMatch(JSON.stringify(apiKeyRes), /sk-ant-secret/)

    const oauthEnvRes = detectClaudeAuth({
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret-never-leak' },
      home: emptyHome,
    })
    assert.deepEqual(oauthEnvRes, { authState: 'configured', authSource: 'oauth_token_env' })
    assert.doesNotMatch(JSON.stringify(oauthEnvRes), /oauth-secret/)

    mkdirSync(join(emptyHome, '.claude'), { recursive: true })
    writeFileSync(join(emptyHome, '.claude', '.credentials.json'), '{}')
    assert.deepEqual(detectClaudeAuth({ env: {}, home: emptyHome }), {
      authState: 'configured',
      authSource: 'claude_login',
    })
  } finally {
    rmSync(emptyHome, { recursive: true, force: true })
  }
})

test('detectClaudeStatus computes readiness and read-only policy accurately', () => {
  const emptyHome = mkdtempSync(join(tmpdir(), 'jarvis-status-'))
  try {
    const status = detectClaudeStatus({
      env: {},
      home: emptyHome,
      model: 'claude-opus-5',
      effort: 'high',
      allowWrites: false,
      checkCliOnPath: false,
    })
    assert.equal(status.ready, false)
    assert.equal(status.authState, 'unauthenticated')
    assert.equal(status.allowWrites, false)
    assert.equal(status.model, 'claude-opus-5')
    assert.equal(status.effort, 'high')
    assert.equal(typeof status.executableAvailable, 'boolean')
    assert.match(status.message, /not authenticated/i)
  } finally {
    rmSync(emptyHome, { recursive: true, force: true })
  }
})

test('classifyBrainError maps SDK error classes to stable codes', () => {
  assert.equal(
    classifyBrainError('Not logged in · Please run /login', 'authentication_failed').code,
    'auth_required',
  )
  assert.equal(classifyBrainError('429 rate limit exceeded').code, 'rate_limited')
  assert.equal(classifyBrainError('insufficient credit quota', 'billing_error').code, 'billing_error')
  assert.equal(classifyBrainError('request timed out').code, 'timeout')
  assert.equal(classifyBrainError('fetch failed: ECONNREFUSED').code, 'network_error')
  assert.equal(classifyBrainError('model not found', 'invalid_request').code, 'invalid_request')
  assert.equal(classifyBrainError('unexpected failure').code, 'sdk_error')
})

test('streams deltas, tracks multi-turn session context, and resets cleanly', async () => {
  let sessionsCreated = 0
  const receivedBySession = []

  const mockQuery = ({ prompt }) => {
    const idx = sessionsCreated++
    const seen = []
    receivedBySession.push(seen)
    const sid = `sess-${idx + 1}`

    async function* stream() {
      let emittedInit = false
      for await (const msg of prompt) {
        const text = msg.message.content
        seen.push(text)
        if (!emittedInit) {
          emittedInit = true
          yield {
            type: 'system',
            subtype: 'init',
            session_id: sid,
            apiKeySource: 'ANTHROPIC_API_KEY',
            mcp_servers: [{ name: 'exa', status: 'connected' }],
          }
        }
        yield {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'Reply: ' },
          },
        }
        yield {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: `${text} (ctx=${seen.length})` },
          },
        }
        // Duplicate assistant block should NOT double-emit text
        yield {
          type: 'assistant',
          content: [{ type: 'text', text: `Reply: ${text} (ctx=${seen.length})` }],
        }
        yield {
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: `Reply: ${text} (ctx=${seen.length})`,
          session_id: sid,
          total_cost_usd: 0.001,
        }
      }
    }
    const gen = stream()
    gen.close = () => {}
    gen.interrupt = async () => {}
    return gen
  }

  const client = await startMockWs(mockQuery)
  try {
    const initial = await client.waitFor((m) => m.type === 'ready')
    assert.deepEqual(initial.servers, ['mock-search'])
    assert.equal(initial.turnCount, 0)

    // Turn 1
    client.ws.send(JSON.stringify({ type: 'ask', id: 'a1', text: 'Hello' }))
    const done1 = await client.waitFor((m) => m.type === 'done' && m.ask === 'a1')
    assert.equal(done1.turnCount, 1)
    assert.equal(done1.sessionId, 'sess-1')
    const deltas1 = client.frames.filter((m) => m.type === 'text' && m.ask === 'a1').map((m) => m.delta)
    assert.equal(deltas1.join(''), 'Reply: Hello (ctx=1)')

    // Turn 2 — same session preserves context
    client.ws.send(JSON.stringify({ type: 'ask', id: 'a2', text: 'Follow up' }))
    const done2 = await client.waitFor((m) => m.type === 'done' && m.ask === 'a2')
    assert.equal(done2.turnCount, 2)
    assert.equal(done2.sessionId, 'sess-1')
    assert.equal(sessionsCreated, 1)
    assert.deepEqual(receivedBySession[0], ['Hello', 'Follow up'])

    // Reset — fresh session
    client.ws.send(JSON.stringify({ type: 'reset' }))
    const resetAck = await client.waitFor((m) => m.type === 'session_reset')
    assert.equal(resetAck.ok, true)
    assert.equal(resetAck.turnCount, 0)

    client.ws.send(JSON.stringify({ type: 'ask', id: 'a3', text: 'After reset' }))
    const done3 = await client.waitFor((m) => m.type === 'done' && m.ask === 'a3')
    assert.equal(done3.turnCount, 1)
    assert.equal(done3.sessionId, 'sess-2')
    assert.equal(sessionsCreated, 2)
    assert.deepEqual(receivedBySession[1], ['After reset'])
  } finally {
    await client.close()
  }
})

test('emits fallback assistant text when no stream_event deltas arrive', async () => {
  const mockQuery = ({ prompt }) => {
    async function* stream() {
      for await (const _ of prompt) {
        yield {
          type: 'assistant',
          content: [{ type: 'text', text: 'Full message only, sir.' }],
        }
        yield {
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'Full message only, sir.',
          session_id: 'sess-fallback',
        }
      }
    }
    const gen = stream()
    gen.close = () => {}
    return gen
  }

  const client = await startMockWs(mockQuery)
  try {
    client.ws.send(JSON.stringify({ type: 'ask', id: 'f1', text: 'Test fallback' }))
    const done = await client.waitFor((m) => m.type === 'done' && m.ask === 'f1')
    assert.equal(done.text, 'Full message only, sir.')
    const texts = client.frames.filter((m) => m.type === 'text' && m.ask === 'f1').map((m) => m.delta)
    assert.deepEqual(texts, ['Full message only, sir.'])
  } finally {
    await client.close()
  }
})

test('handles real SDK auth failure payload without treating it as success or dropping WS', async () => {
  let attempt = 0
  const mockQuery = ({ prompt }) => {
    const run = ++attempt
    async function* stream() {
      for await (const _ of prompt) {
        if (run === 1) {
          yield {
            type: 'system',
            subtype: 'init',
            session_id: 'sess-auth-fail',
            apiKeySource: 'none',
            mcp_servers: [],
          }
          yield {
            type: 'assistant',
            error: 'authentication_failed',
            content: [{ type: 'text', text: 'Not logged in · Please run /login' }],
          }
          // Exact SDK shape observed on @anthropic-ai/claude-agent-sdk 0.3.220
          yield {
            type: 'result',
            subtype: 'success',
            is_error: true,
            result: 'Not logged in · Please run /login',
            session_id: 'sess-auth-fail',
          }
          throw new Error('Claude Code returned an error result: Not logged in · Please run /login')
        }
        yield {
          type: 'stream_event',
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Recovered.' } },
        }
        yield {
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'Recovered.',
          session_id: 'sess-recovered',
        }
      }
    }
    const gen = stream()
    gen.close = () => {}
    return gen
  }

  const client = await startMockWs(mockQuery)
  try {
    client.ws.send(JSON.stringify({ type: 'ask', id: 'auth1', text: 'Hi' }))
    const err = await client.waitFor((m) => m.type === 'error' && m.ask === 'auth1')
    assert.equal(err.code, 'auth_required')
    const status = await client.waitFor((m) => m.type === 'brain_status')
    assert.equal(status.brain.authState, 'unauthenticated')

    // Must NOT have sent a fake `done` for auth1
    assert.equal(client.frames.some((m) => m.type === 'done' && m.ask === 'auth1'), false)
    // Socket must still be open for recovery
    assert.equal(client.ws.readyState, WebSocket.OPEN)

    // Subsequent turn recovers cleanly via a new session
    client.ws.send(JSON.stringify({ type: 'ask', id: 'rec1', text: 'Try again' }))
    const done = await client.waitFor((m) => m.type === 'done' && m.ask === 'rec1')
    assert.equal(done.text, 'Recovered.')
    assert.equal(attempt, 2)
  } finally {
    await client.close()
  }
})

test('validates empty prompts, handles bad JSON, and answers ping', async () => {
  const client = await startMockWs(() => {
    throw new Error('queryFn must not be called for invalid inputs')
  })
  try {
    client.ws.send(JSON.stringify({ type: 'ping' }))
    const pong = await client.waitFor((m) => m.type === 'pong')
    assert.equal(typeof pong.ts, 'number')

    client.ws.send(JSON.stringify({ type: 'ask', id: 'empty1', text: '   ' }))
    const emptyErr = await client.waitFor((m) => m.type === 'error' && m.ask === 'empty1')
    assert.equal(emptyErr.code, 'invalid_input')

    client.ws.send('{not valid json')
    const jsonErr = await client.waitFor((m) => m.type === 'error' && m.code === 'bad_json')
    assert.equal(jsonErr.recoverable, true)
  } finally {
    await client.close()
  }
})

test('real bridge /health reports accurate engines and brain status without secrets', async () => {
  const emptyHome = mkdtempSync(join(tmpdir(), 'jarvis-health-'))
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      HOME: emptyHome,
      USERPROFILE: emptyHome,
      JARVIS_BRIDGE_PORT: '0',
      JARVIS_USE_CLAUDE_SDK: '1',
      ELEVENLABS_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  try {
    const port = await new Promise((resolve, reject) => {
      let log = ''
      const timer = setTimeout(() => reject(new Error(`Bridge start timeout: ${log}`)), 15_000)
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
        reject(new Error(`Bridge exited ${code}: ${log}`))
      })
    })

    const res = await fetch(`http://127.0.0.1:${port}/health`)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.ok, true)
    assert.equal(body.tts, false)
    assert.equal(body.stt, false)
    assert.deepEqual(body.engines, {
      tts: 'browser',
      stt: 'browser',
      elevenlabsConfigured: false,
    })
    assert.equal(body.brain.ready, false)
    assert.equal(body.brain.authState, 'unauthenticated')
    assert.equal(body.brain.allowWrites, false)
  } finally {
    child.kill()
    rmSync(emptyHome, { recursive: true, force: true })
  }
})
