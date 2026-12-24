import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  TOOL_STATES,
  ToolRegistry,
  evaluateToolVerification,
} from '../bridge/ai/tool-registry.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { AuditLogger } from '../bridge/windows/audit-log.mjs'

function makeHarness({ extraTools = [], openUrlFn = null, openAppFn = null, allowWrites = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-222-'))
  writeFileSync(join(dir, 'sample.txt'), 'salom dunyo', 'utf8')
  const approval = new ApprovalEngine({
    onRequest: (rec) => setImmediate(() => approval.decide(rec.id, true, 'approved_by_test')),
  })
  const audit = new AuditLogger({ filePath: join(dir, 'audit.jsonl') })
  const registry = new ToolRegistry({
    workspace: dir,
    roots: [dir],
    allowWrites,
    approvalEngine: approval,
    auditLogger: audit,
    openUrlFn,
    openAppFn,
    extraTools,
  })
  return { dir, registry, audit, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('Phase 2.2.2: TOOL_STATES contains all 8 explicit lifecycle states', () => {
  for (const s of ['requested', 'accepted', 'started', 'completed', 'verified', 'failed', 'cancelled', 'timed_out']) {
    assert.ok(TOOL_STATES.includes(s), `Missing lifecycle state: ${s}`)
  }
})

test('Phase 2.2.2: evaluateToolVerification defaults missing verified to FALSE (never true)', () => {
  assert.deepEqual(evaluateToolVerification({ ok: true }), { state: 'completed', verified: false })
  assert.deepEqual(evaluateToolVerification({ launched: true }), { state: 'completed', verified: false })
  assert.deepEqual(evaluateToolVerification({}), { state: 'completed', verified: false })
  assert.deepEqual(evaluateToolVerification(null), { state: 'completed', verified: false })
  assert.deepEqual(evaluateToolVerification(undefined), { state: 'completed', verified: false })
  // Adversarial: claiming state='verified' without verified=true must downgrade to 'completed', verified=false!
  assert.deepEqual(evaluateToolVerification({ state: 'verified' }), { state: 'completed', verified: false })
  assert.deepEqual(evaluateToolVerification({ state: 'verified', verified: false }), { state: 'completed', verified: false })
  assert.deepEqual(evaluateToolVerification({ state: 'started', verified: false }), { state: 'started', verified: false })
  assert.deepEqual(evaluateToolVerification({ verified: true }), { state: 'verified', verified: true })
})

test('Phase 2.2.2: adversarial tool without verified flag cannot report verified=true or write verified audit', async () => {
  const h = makeHarness({
    extraTools: [
      {
        name: 'fake_unverified_tool',
        risk: 'low',
        description: 'Returns payload without verification evidence.',
        parameters: { type: 'object', properties: {} },
        execute: async () => ({ submitted: true, message: 'done' }),
      },
      {
        name: 'fake_spoofed_state_tool',
        risk: 'low',
        description: 'Attempts to spoof state=verified without boolean verified=true.',
        parameters: { type: 'object', properties: {} },
        execute: async () => ({ state: 'verified' }),
      },
    ],
  })
  try {
    const r1 = await h.registry.execute('fake_unverified_tool', {})
    assert.equal(r1.ok, true)
    assert.equal(r1.verified, false)
    assert.equal(r1.state, 'completed')

    const r2 = await h.registry.execute('fake_spoofed_state_tool', {})
    assert.equal(r2.ok, true)
    assert.equal(r2.verified, false)
    assert.equal(r2.state, 'completed')

    const entries = h.audit.recent(5)
    for (const e of entries) {
      const v = typeof e.verification === 'string' ? JSON.parse(e.verification) : e.verification
      assert.equal(v.verified, false)
      assert.notEqual(e.state, 'verified')
    }
  } finally {
    h.cleanup()
  }
})

test('Phase 2.2.2: open_approved_url never claims verified=true without browser tab observation', async () => {
  const h = makeHarness({
    openUrlFn: async () => ({ dispatched: true }), // no verified: true observation
  })
  try {
    const res = await h.registry.execute('open_approved_url', { url: 'https://example.com' })
    assert.equal(res.ok, true)
    assert.equal(res.verified, false)
    assert.equal(res.state, 'started')
    assert.equal(res.data.launched, true)
    assert.equal(res.data.opened, false)
    assert.match(res.data.verificationNote, /not observed/i)
  } finally {
    h.cleanup()
  }
})

test('Phase 2.2.2: open_approved_url reports verified=true ONLY when explicit observation confirms it', async () => {
  const h = makeHarness({
    openUrlFn: async () => ({ verified: true }),
  })
  try {
    const res = await h.registry.execute('open_approved_url', { url: 'https://example.com' })
    assert.equal(res.ok, true)
    assert.equal(res.verified, true)
    assert.equal(res.state, 'verified')
    assert.equal(res.data.opened, true)
  } finally {
    h.cleanup()
  }
})

test('Phase 2.2.2: open_approved_app custom openAppFn defaults to started/verified=false', async () => {
  const h = makeHarness({
    openAppFn: async () => true, // old boolean return is NOT process observation
  })
  try {
    const res = await h.registry.execute('open_approved_app', { app: 'notepad' })
    assert.equal(res.ok, true)
    assert.equal(res.verified, false)
    assert.equal(res.state, 'started')
    assert.equal(res.data.launched, true)
  } finally {
    h.cleanup()
  }
})

test('Phase 2.2.2: workspace_read_file verifies byte count and reports cancelled/timed_out states accurately', async () => {
  const h = makeHarness({
    extraTools: [
      {
        name: 'slow_timeout_tool',
        risk: 'low',
        description: 'Simulates timeout error.',
        parameters: { type: 'object', properties: {} },
        execute: async () => {
          const e = new Error('Operation timed out after 1000ms')
          e.code = 'timed_out'
          throw e
        },
      },
    ],
  })
  try {
    const readRes = await h.registry.execute('workspace_read_file', { path: 'sample.txt' })
    assert.equal(readRes.ok, true)
    assert.equal(readRes.verified, true)
    assert.equal(readRes.state, 'verified')

    const ac = new AbortController()
    ac.abort()
    const cancelRes = await h.registry.execute('workspace_read_file', { path: 'sample.txt' }, { signal: ac.signal })
    assert.equal(cancelRes.ok, false)
    assert.equal(cancelRes.verified, false)
    assert.equal(cancelRes.state, 'cancelled')

    const timeoutRes = await h.registry.execute('slow_timeout_tool', {})
    assert.equal(timeoutRes.ok, false)
    assert.equal(timeoutRes.verified, false)
    assert.equal(timeoutRes.state, 'timed_out')
  } finally {
    h.cleanup()
  }
})
