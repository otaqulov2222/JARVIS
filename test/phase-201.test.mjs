// Automated unit & security tests for Phase 2.0.1:
//   - Narrowly scoped InputSandbox (exact hwnd + pid + JARVIS-SAFE-SANDBOX title)
//   - Sandbox window bounds enforcement & dangerous-key blocking
//   - Explicit unsupported UIA pattern handling
//   - Audit logging of every allowed/denied sandbox action

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AuditLogger } from '../bridge/windows/audit-log.mjs'
import { InputSandbox, SANDBOX_WINDOW_TITLE } from '../bridge/windows/sandbox.mjs'
import { uiaPerformAction } from '../bridge/windows/capabilities.mjs'

test('InputSandbox refuses authorization for any unrelated window title or bad IDs', () => {
  const audit = new AuditLogger()
  const sbx = new InputSandbox({ auditLogger: audit })
  assert.throws(() => sbx.authorize({ hwnd: 100, pid: 200, title: 'Notepad' }), /must be exact/)
  assert.throws(() => sbx.authorize({ hwnd: 0, pid: 200, title: SANDBOX_WINDOW_TITLE }), /hwnd/)
  assert.throws(() => sbx.authorize({ hwnd: 100, pid: -1, title: SANDBOX_WINDOW_TITLE }), /pid/)
  assert.equal(audit.count(), 0)
})

test('InputSandbox enforces token, identity match, window bounds, dangerous keys, and audit logs', async () => {
  const audit = new AuditLogger()
  let liveState = {
    hwndMatchesFg: true,
    pidMatches: true,
    titleMatches: true,
    bounds: { left: 100, top: 100, right: 400, bottom: 300 },
  }
  const fakeRunner = async ({ input }) => {
    if (input?.hwnd && input?.pid && input?.title) return liveState
    return { executed: true, verified: true, sent: input?.label, cursor: { x: input?.x, y: input?.y } }
  }
  const sbx = new InputSandbox({ auditLogger: audit, runner: fakeRunner })
  const grant = sbx.authorize({ hwnd: 12345, pid: 6789, title: SANDBOX_WINDOW_TITLE, ttlMs: 10_000 })

  // Bad token denied
  const badTok = await sbx.sendKeyboard({
    token: 'wrong',
    hwnd: 12345,
    pid: 6789,
    title: SANDBOX_WINDOW_TITLE,
    mode: 'type',
    text: 'hello',
  })
  assert.equal(badTok.ok, false)
  assert.equal(badTok.decision, 'denied_sandbox_scope')

  // Dangerous key denied even with valid grant
  const badKey = await sbx.sendKeyboard({
    token: grant.token,
    hwnd: 12345,
    pid: 6789,
    title: SANDBOX_WINDOW_TITLE,
    mode: 'key',
    key: 'ALT+F4',
  })
  assert.equal(badKey.ok, false)
  assert.equal(badKey.decision, 'denied_blocked_key')

  // Out-of-bounds mouse click denied
  const oob = await sbx.sendMouse({
    token: grant.token,
    hwnd: 12345,
    pid: 6789,
    title: SANDBOX_WINDOW_TITLE,
    action: 'left_click',
    x: 900,
    y: 900,
  })
  assert.equal(oob.ok, false)
  assert.equal(oob.decision, 'denied_out_of_bounds')

  // Valid in-bounds mouse & keyboard succeed
  const okMouse = await sbx.sendMouse({
    token: grant.token,
    hwnd: 12345,
    pid: 6789,
    title: SANDBOX_WINDOW_TITLE,
    action: 'left_click',
    x: 200,
    y: 200,
  })
  assert.equal(okMouse.ok, true)

  const okKey = await sbx.sendKeyboard({
    token: grant.token,
    hwnd: 12345,
    pid: 6789,
    title: SANDBOX_WINDOW_TITLE,
    mode: 'type',
    text: 'JARVIS-OK',
  })
  assert.equal(okKey.ok, true)

  // Live identity mismatch (e.g., user switched focus) denied
  liveState = { ...liveState, hwndMatchesFg: false }
  const mismatch = await sbx.sendKeyboard({
    token: grant.token,
    hwnd: 12345,
    pid: 6789,
    title: SANDBOX_WINDOW_TITLE,
    mode: 'type',
    text: 'nope',
  })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.decision, 'denied_identity_mismatch')

  // Revoke blocks further calls
  sbx.revoke()
  const afterRevoke = await sbx.sendKeyboard({
    token: grant.token,
    hwnd: 12345,
    pid: 6789,
    title: SANDBOX_WINDOW_TITLE,
    mode: 'type',
    text: 'nope',
  })
  assert.equal(afterRevoke.ok, false)

  // All attempts audited
  const decisions = audit.recent(20).map((e) => e.decision)
  assert.ok(decisions.includes('sandbox_authorized'))
  assert.ok(decisions.includes('denied_sandbox_scope'))
  assert.ok(decisions.includes('denied_blocked_key'))
  assert.ok(decisions.includes('denied_out_of_bounds'))
  assert.ok(decisions.includes('denied_identity_mismatch'))
  assert.ok(decisions.includes('revoked'))
})

test('uiaPerformAction validates allowed pattern names and element selectors', async () => {
  await assert.rejects(
    () => uiaPerformAction({ name: 'OK', pattern: 'destroy_everything' }),
    /Unsupported UIA action/i,
  )
  await assert.rejects(
    () => uiaPerformAction({ pattern: 'invoke' }),
    /Provide either element name or automationId/i,
  )
})
