// Security & unit tests for Phase 2.0 Windows Computer Intelligence.
// Tests policy enforcement, approval gating, secret redaction, audit logging,
// key/coordinate safety, SSRF protection, and cancellation without altering
// user files or running destructive actions.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { AuditLogger } from '../bridge/windows/audit-log.mjs'
import {
  APPROVED_WINDOWS_APPS,
  launchApprovedApp,
  mouseAction,
  validateKeyboardInput,
} from '../bridge/windows/capabilities.mjs'
import { runWindowsScript } from '../bridge/windows/native-runner.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'

test('AuditLogger persists redacted JSONL records', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-audit-'))
  try {
    const file = join(dir, 'audit.jsonl')
    const logger = new AuditLogger({
      filePath: file,
      extraSecrets: () => ['MY_SUPER_SECRET_TOKEN'],
    })
    logger.record({
      tool: 'workspace_read_file',
      risk: 'low',
      decision: 'auto_approved',
      status: 'ok',
      durationMs: 12,
      args: { path: 'notes.txt', token: 'MY_SUPER_SECRET_TOKEN' },
      verification: { verified: true },
    })
    const disk = readFileSync(file, 'utf8')
    assert.doesNotMatch(disk, /MY_SUPER_SECRET_TOKEN/)
    assert.match(disk, /\[REDACTED\]/)
    const parsed = JSON.parse(disk.trim())
    assert.equal(parsed.tool, 'workspace_read_file')
    assert.equal(parsed.status, 'ok')
    assert.equal(logger.count(), 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('validateKeyboardInput blocks dangerous combos and escapes literal SendKeys chars', () => {
  assert.equal(validateKeyboardInput({ mode: 'key', key: 'ENTER' }).ok, true)
  assert.equal(validateKeyboardInput({ mode: 'key', key: 'CTRL+A' }).ok, true)
  assert.equal(validateKeyboardInput({ mode: 'key', key: 'ALT+F4' }).ok, false)
  assert.equal(validateKeyboardInput({ mode: 'key', key: 'CTRL+ALT+DEL' }).ok, false)
  assert.equal(validateKeyboardInput({ mode: 'key', key: 'WIN+R' }).ok, false)
  assert.equal(validateKeyboardInput({ mode: 'key', key: 'CTRL+SHIFT+ESC' }).ok, false)

  const lit = validateKeyboardInput({ mode: 'type', text: 'Hello (JARVIS)+100%!' })
  assert.equal(lit.ok, true)
  assert.equal(lit.sendValue, 'Hello {(}JARVIS{)}{+}100{%}!')

  assert.equal(validateKeyboardInput({ mode: 'type', text: '' }).ok, false)
  assert.equal(validateKeyboardInput({ mode: 'type', text: 'a'.repeat(501) }).ok, false)
})

test('launchApprovedApp rejects unapproved executables', async () => {
  assert.ok('notepad' in APPROVED_WINDOWS_APPS)
  for (const bad of ['powershell', 'cmd', 'regedit', 'taskkill', 'curl']) {
    await assert.rejects(() => launchApprovedApp(bad), /not in the approved list/i)
  }
})

test('mouseAction requires targetWindowTitle and valid coordinates', async () => {
  await assert.rejects(
    () => mouseAction({ action: 'left_click', x: 100, y: 100, targetWindowTitle: '' }),
    /targetWindowTitle is required/i,
  )
  await assert.rejects(
    () => mouseAction({ action: 'left_click', x: 'bad', y: 100, targetWindowTitle: 'Test' }),
    /Numeric x and y/i,
  )
  await assert.rejects(
    () => mouseAction({ action: 'destroy', x: 10, y: 10, targetWindowTitle: 'Test' }),
    /Unsupported mouse action/i,
  )
})

test('ToolRegistry enforces read-only policy, no shell/delete tools, approvals, SSRF, and audit logs', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'jarvis-win-tools-'))
  writeFileSync(join(ws, 'ok.txt'), 'safe content')
  writeFileSync(join(ws, '.env'), 'SECRET_KEY=sk-ant-should-never-read')
  try {
    const audit = new AuditLogger()
    const pending = []
    const approval = new ApprovalEngine({ onRequest: (r) => pending.push(r) })
    const registry = new ToolRegistry({
      workspace: ws,
      roots: [ws],
      allowWrites: false,
      approvalEngine: approval,
      auditLogger: audit,
    })

    // No unrestricted shell, bash, exec, cmd, remove, or file-delete tools exposed
    // (only explicitly scoped telegram_delete_message and 2-tier safe PowerShell tools).
    const SCOPED_SAFE_TOOLS = new Set(['telegram_delete_message', 'powershell_diag', 'powershell_run_approved'])
    const names = registry.getPublicList().map((t) => t.name)
    const forbidden = names.filter((n) => !SCOPED_SAFE_TOOLS.has(n))
    assert.equal(forbidden.some((n) => /shell|bash|exec|cmd|delete|remove/i.test(n)), false)

    // High-risk actions hard-blocked in read-only mode
    for (const highTool of ['win_mouse_action', 'win_keyboard_action', 'workspace_write_file']) {
      const res = await registry.execute(highTool, {
        action: 'left_click',
        x: 10,
        y: 10,
        mode: 'type',
        text: 'x',
        targetWindowTitle: 'Sandbox',
        path: 'out.txt',
        content: 'nope',
      })
      assert.equal(res.ok, false)
      assert.equal(res.decision, 'blocked_read_only')
    }

    // Medium-risk denial verified
    const denyPromise = registry.execute('win_capture_screen', {})
    assert.equal(pending.length, 1)
    approval.decide(pending[0].id, false, 'User declined screenshot')
    const denied = await denyPromise
    assert.equal(denied.ok, false)
    assert.equal(denied.decision, 'denied')

    // SSRF loopback URL is blocked immediately by policy (before any approval prompt)
    const ssrfRes = await registry.execute('open_approved_url', { url: 'http://127.0.0.1:8787/health' })
    assert.equal(ssrfRes.ok, false)
    assert.equal(ssrfRes.decision, 'denied_ssrf')
    assert.equal(pending.length, 1)
    assert.match(ssrfRes.error, /blocked host/i)

    // Workspace read allowed, traversal and .env blocked
    const readOk = await registry.execute('workspace_read_file', { path: 'ok.txt' })
    assert.equal(readOk.ok, true)
    assert.equal(readOk.data.content, 'safe content')

    const readEnv = await registry.execute('workspace_read_file', { path: '.env' })
    assert.equal(readEnv.ok, false)
    assert.match(readEnv.error, /credentials/i)

    const readEsc = await registry.execute('workspace_read_file', { path: '../outside.txt' })
    assert.equal(readEsc.ok, false)
    assert.match(readEsc.error, /outside/i)

    // Unknown tool denied & audited
    const unk = await registry.execute('arbitrary_powershell', { cmd: 'whoami' })
    assert.equal(unk.ok, false)

    // Audit captured every single attempt
    assert.ok(audit.count() >= 9)
    const decisions = audit.recent(20).map((e) => e.decision)
    assert.ok(decisions.includes('blocked_read_only'))
    assert.ok(decisions.includes('denied'))
    assert.ok(decisions.includes('auto_approved'))
    assert.ok(decisions.includes('denied_unknown_tool'))
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('runWindowsScript honours AbortSignal cancellation cleanly', async () => {
  if (process.platform !== 'win32') return
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 80)
  await assert.rejects(
    () => runWindowsScript({ script: 'Start-Sleep -Seconds 10', signal: ac.signal }),
    /cancelled/i,
  )
})
