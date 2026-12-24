// Phase 2.0.3 tests: WPF sandbox contract, UIA discovery safeguards,
// numeric child HWND rejection, PID/HWND/title enforcement, token expiry,
// password refusal, and audit logging.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isNumericHwndAutomationId, uiaInspectWindow, uiaPerformAction } from '../bridge/windows/capabilities.mjs'
import { InputSandbox, SANDBOX_WINDOW_TITLE } from '../bridge/windows/sandbox.mjs'
import { AuditLogger } from '../bridge/windows/audit-log.mjs'
import { runWindowsScript } from '../bridge/windows/native-runner.mjs'

test('WPF sandbox-window.ps1 defines all required AutomationIds, exact title, and BOM-free atomic write', async () => {
  const src = readFileSync(new URL('../scripts/sandbox-window.ps1', import.meta.url), 'utf8')
  assert.match(src, /Add-Type -AssemblyName PresentationFramework/)
  assert.match(src, /Add-Type -AssemblyName WindowsBase/)
  assert.match(src, /Title="JARVIS-SAFE-SANDBOX"/)

  for (const id of ['btnConfirm', 'chkFeature', 'radOptionA', 'txtInput', 'cmbItems', 'treePanel', 'txtSecret']) {
    assert.match(src, new RegExp(`AutomationProperties\\.AutomationId="${id}"`), `Missing AutomationId=${id}`)
  }
  assert.match(src, /<PasswordBox\b/)
  assert.match(src, /UTF8Encoding\(\$false\)/)
  assert.match(src, /\[NullString\]::Value/)
  assert.match(src, /System\.IO\.File\]::Replace/)

  if (process.platform === 'win32') {
    const res = await runWindowsScript({
      input: { path: join(process.cwd(), 'scripts', 'sandbox-window.ps1') },
      script: `
        $errs = $null
        [System.Management.Automation.Language.Parser]::ParseFile([string]$Params.path, [ref]$null, [ref]$errs) | Out-Null
        @{ ok = ($null -eq $errs -or $errs.Count -eq 0); count = if ($errs) { $errs.Count } else { 0 } } | ConvertTo-Json -Compress
      `,
    })
    assert.equal(res.ok, true, `PowerShell AST parse errors: ${res.count}`)
  }
})

test('uiaPerformAction refuses numeric child HWND strings as stable AutomationIds', async () => {
  assert.equal(isNumericHwndAutomationId('1049336'), true)
  assert.equal(isNumericHwndAutomationId('721800'), true)
  assert.equal(isNumericHwndAutomationId('btnConfirm'), false)
  assert.equal(isNumericHwndAutomationId('treePanel'), false)

  let runnerCalled = false
  await assert.rejects(
    () =>
      uiaPerformAction({
        hwnd: 721742,
        automationId: '1049336',
        pattern: 'invoke',
        runner: async () => {
          runnerCalled = true
          return {}
        },
      }),
    /numeric child hwnd/i,
  )
  assert.equal(runnerCalled, false)
})

test('uiaInspectWindow and uiaPerformAction pass expectedPid, strictTitle, and walker discovery templates', async () => {
  let inspectInput = null
  let inspectScript = ''
  await uiaInspectWindow({
    hwnd: 1234,
    expectedPid: 5678,
    runner: async ({ input, script }) => {
      inspectInput = input
      inspectScript = script
      return { found: true, nodes: [] }
    },
  })
  assert.equal(inspectInput.expectedPid, 5678)
  assert.match(inspectScript, /FromHandle/)
  assert.match(inspectScript, /FindAll/)
  assert.match(inspectScript, /ControlViewWalker/)
  assert.match(inspectScript, /RawViewWalker/)
  assert.match(inspectScript, /automationIdStable/)

  let actionInput = null
  let actionScript = ''
  await uiaPerformAction({
    hwnd: 1234,
    expectedPid: 5678,
    windowTitle: SANDBOX_WINDOW_TITLE,
    strictTitle: true,
    automationId: 'btnConfirm',
    controlType: 'Button',
    pattern: 'invoke',
    runner: async ({ input, script }) => {
      actionInput = input
      actionScript = script
      return { ok: true, verified: true }
    },
  })
  assert.equal(actionInput.expectedPid, 5678)
  assert.equal(actionInput.strictTitle, true)
  assert.match(actionScript, /Target PID mismatch/)
  assert.match(actionScript, /Target window title mismatch/)
  assert.match(actionScript, /IsPassword/)
  assert.match(actionScript, /InvokePattern/)
  assert.match(actionScript, /TogglePattern/)
  assert.match(actionScript, /SelectionItemPattern/)
  assert.match(actionScript, /ValuePattern/)
  assert.match(actionScript, /ExpandCollapsePattern/)
  assert.match(actionScript, /unsupported_pattern/)
})

test('InputSandbox rejects wrong HWND, wrong PID, expired tokens, and logs all audit events', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-p203-sbx-'))
  try {
    const audit = new AuditLogger({ filePath: join(dir, 'audit.jsonl') })
    const sbx = new InputSandbox({ auditLogger: audit, runner: async () => ({}) })
    const grant = sbx.authorize({ hwnd: 111, pid: 222, title: SANDBOX_WINDOW_TITLE, ttlMs: 1000 })

    const wrongHwnd = await sbx.sendKeyboard({ token: grant.token, hwnd: 999, pid: 222, title: SANDBOX_WINDOW_TITLE, mode: 'type', text: 'a' })
    assert.equal(wrongHwnd.ok, false)
    assert.match(wrongHwnd.error, /handle mismatch/i)

    const wrongPid = await sbx.sendKeyboard({ token: grant.token, hwnd: 111, pid: 999, title: SANDBOX_WINDOW_TITLE, mode: 'type', text: 'a' })
    assert.equal(wrongPid.ok, false)
    assert.match(wrongPid.error, /process id mismatch/i)

    // Simulate expiry cleanly by backdating grant expiresAt
    sbx.grant.expiresAt = Date.now() - 10
    const expired = await sbx.sendKeyboard({ token: grant.token, hwnd: 111, pid: 222, title: SANDBOX_WINDOW_TITLE, mode: 'type', text: 'a' })
    assert.equal(expired.ok, false)
    assert.match(expired.error, /expired/i)

    sbx.revoke()
    const recent = audit.recent(20)
    assert.ok(recent.length >= 5)
    assert.ok(recent.some((e) => e.decision === 'denied_sandbox_scope'))
    assert.ok(recent.some((e) => e.decision === 'revoked'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
