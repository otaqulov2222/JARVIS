#!/usr/bin/env node
/**
 * J.A.R.V.I.S. Phase 2.0.3 — Live WPF UI Automation Sandbox Verifier
 *
 * Run from your unlocked interactive Windows PowerShell while:
 *   1. JARVIS Bridge is running (`npm.cmd start` on ws://127.0.0.1:8787)
 *   2. WPF Sandbox window is open & visible:
 *      powershell -NoProfile -STA -File scripts\sandbox-window.ps1
 *
 * Security invariants:
 *   - Keeps ALLOW_WRITES=false (never enables global keyboard/mouse).
 *   - Registers exact HWND + PID + exact title "JARVIS-SAFE-SANDBOX".
 *   - Passes expectedPid + strictTitle to every UIA action.
 *   - Never interacts with any external application.
 *   - Never treats numeric child HWND as a stable AutomationId.
 *   - Saves full evidence to ~/.jarvis/phase-2-0-3-evidence.json.
 */

import { writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  focusWindow,
  getSessionDiagnostics,
  uiaInspectWindow,
  uiaPerformAction,
} from '../bridge/windows/capabilities.mjs'
import { runWindowsScript } from '../bridge/windows/native-runner.mjs'
import { AuditLogger } from '../bridge/windows/audit-log.mjs'
import { InputSandbox, SANDBOX_WINDOW_TITLE } from '../bridge/windows/sandbox.mjs'
import { readSandboxState } from '../bridge/windows/sandbox-state.mjs'

const JARVIS_HOME = join(homedir(), '.jarvis')
const STATE_FILE = join(JARVIS_HOME, 'sandbox-state.json')
const EVIDENCE_FILE = join(JARVIS_HOME, 'phase-2-0-3-evidence.json')

const readState = () => readSandboxState(STATE_FILE)

const evidence = {
  phase: '2.0.3',
  ranAt: new Date().toISOString(),
  allowWrites: false,
  session: null,
  target: null,
  before: null,
  after: null,
  tests: {},
  auditCount: 0,
  auditEntries: [],
}

function mark(name, status, details) {
  evidence.tests[name] = { status, ...details }
  console.log(`[${status}] ${name}:`, JSON.stringify(details))
}

// 0. Check interactive desktop session
evidence.session = await getSessionDiagnostics()
if (!evidence.session.desktopMatchesInput) {
  mark('desktop_session', 'NOT_TESTED', {
    reason: evidence.session.diagnostic,
    threadDesktop: evidence.session.threadDesktop,
    inputDesktop: evidence.session.inputDesktop,
  })
  writeFileSync(EVIDENCE_FILE, JSON.stringify(evidence, null, 2), 'utf8')
  console.log(`\nRun this script from an unlocked Windows PowerShell terminal (Default desktop).\nEvidence written to: ${EVIDENCE_FILE}`)
  process.exit(2)
}
mark('desktop_session', 'PASS', {
  sessionId: evidence.session.processSessionId,
  threadDesktop: evidence.session.threadDesktop,
  inputDesktop: evidence.session.inputDesktop,
  isAdmin: evidence.session.isAdmin,
})

try {
  const res = await fetch('http://127.0.0.1:8787/windows/status', { signal: AbortSignal.timeout(3000) })
  const wsStatus = await res.json()
  evidence.allowWrites = wsStatus.allowWrites
  mark('bridge_read_only_policy', wsStatus.allowWrites === false ? 'PASS' : 'FAIL', wsStatus)
} catch {
  mark('bridge_read_only_policy', 'NOT_TESTED', { reason: 'Bridge not reachable on 127.0.0.1:8787' })
}

// 1. Read & verify exact target identity (BOM-tolerant strict reader)
const initial = await readState()
evidence.target = { hwnd: initial.hwnd, pid: initial.pid, title: initial.title }
evidence.before = initial
if (initial.title !== SANDBOX_WINDOW_TITLE || !initial.hwnd || !initial.pid) {
  mark('target_identity', 'FAIL', { expectedTitle: SANDBOX_WINDOW_TITLE, actual: evidence.target })
  process.exit(1)
}
mark('target_identity', 'PASS', evidence.target)

// 2. Audit logger + narrowly scoped InputSandbox (ALLOW_WRITES remains false!)
const audit = new AuditLogger({ filePath: join(JARVIS_HOME, 'audit-phase-203.jsonl') })
const sandbox = new InputSandbox({ auditLogger: audit })
const grant = sandbox.authorize({
  hwnd: initial.hwnd,
  pid: initial.pid,
  title: initial.title,
  ttlMs: 45_000,
})

const targetScope = {
  hwnd: initial.hwnd,
  expectedPid: initial.pid,
  windowTitle: SANDBOX_WINDOW_TITLE,
  strictTitle: true,
}

const ensureSameTarget = async () => {
  const now = await readState()
  if (now.hwnd !== initial.hwnd || now.pid !== initial.pid || now.title !== SANDBOX_WINDOW_TITLE) {
    throw new Error('Target window identity changed — aborting all further actions!')
  }
  return now
}

try {
  await focusWindow({ hwnd: initial.hwnd })
  const tree = await uiaInspectWindow({
    hwnd: initial.hwnd,
    expectedPid: initial.pid,
    maxDepth: 5,
    maxNodes: 80,
  })
  const expectedIds = ['btnConfirm', 'chkFeature', 'radOptionA', 'txtInput', 'cmbItems', 'treePanel', 'txtSecret']
  const foundIds = new Set((tree.nodes ?? []).filter((n) => n.automationIdStable).map((n) => n.automationId))
  const missingIds = expectedIds.filter((id) => !foundIds.has(id))
  const pwNode = (tree.nodes ?? []).find((n) => n.automationId === 'txtSecret')
  mark('uia_inspect_wpf', tree.found && missingIds.length === 0 && pwNode?.isPassword === true ? 'PASS' : 'FAIL', {
    viewUsed: tree.viewUsed,
    descendantCount: tree.descendantCount,
    count: tree.count,
    foundStableIds: [...foundIds],
    missingIds,
    passwordNodeIsPassword: pwNode?.isPassword ?? null,
    nodes: (tree.nodes ?? []).map((n) => ({
      type: n.controlType,
      id: n.automationId,
      stable: n.automationIdStable,
      runtimeHwndId: n.runtimeHwndId,
      name: n.name,
      enabled: n.enabled,
      pw: n.isPassword,
      patterns: n.supportedPatterns,
    })),
  })

  // 3. InvokePattern (btnConfirm)
  const bInv = await ensureSameTarget()
  const invRes = await uiaPerformAction({ ...targetScope, automationId: 'btnConfirm', controlType: 'Button', pattern: 'invoke' })
  await new Promise((r) => setTimeout(r, 200))
  const aInv = await ensureSameTarget()
  audit.record({ tool: 'uia_invoke', source: 'sandbox', risk: 'medium', decision: 'sandbox_authorized', status: invRes.ok ? 'ok' : 'error', verification: { beforeClicks: bInv.buttonClicks, afterClicks: aInv.buttonClicks, discoveredBy: invRes.discoveredBy } })
  mark('invoke_pattern', invRes.ok && aInv.buttonClicks > bInv.buttonClicks ? 'PASS' : 'FAIL', { beforeClicks: bInv.buttonClicks, afterClicks: aInv.buttonClicks, buttonText: aInv.buttonText, result: invRes })

  // 4. TogglePattern (chkFeature)
  const bTog = await ensureSameTarget()
  const togRes = await uiaPerformAction({ ...targetScope, automationId: 'chkFeature', controlType: 'CheckBox', pattern: 'toggle' })
  await new Promise((r) => setTimeout(r, 200))
  const aTog = await ensureSameTarget()
  audit.record({ tool: 'uia_toggle', source: 'sandbox', risk: 'medium', decision: 'sandbox_authorized', status: togRes.ok ? 'ok' : 'error', verification: { before: bTog.checkBoxChecked, after: aTog.checkBoxChecked } })
  mark('toggle_pattern', togRes.ok && togRes.verified && bTog.checkBoxChecked !== aTog.checkBoxChecked ? 'PASS' : 'FAIL', { before: bTog.checkBoxChecked, after: aTog.checkBoxChecked, result: togRes })

  // 5. SelectionItemPattern (radOptionA)
  const bSel = await ensureSameTarget()
  const selRes = await uiaPerformAction({ ...targetScope, automationId: 'radOptionA', controlType: 'RadioButton', pattern: 'select' })
  await new Promise((r) => setTimeout(r, 200))
  const aSel = await ensureSameTarget()
  audit.record({ tool: 'uia_select', source: 'sandbox', risk: 'medium', decision: 'sandbox_authorized', status: selRes.ok ? 'ok' : 'error', verification: { before: bSel.radioSelected, after: aSel.radioSelected } })
  mark('selection_item_pattern', selRes.ok && selRes.verified && aSel.radioSelected === true ? 'PASS' : 'FAIL', { before: bSel.radioSelected, after: aSel.radioSelected, result: selRes })

  // 6. ValuePattern (txtInput)
  const bVal = await ensureSameTarget()
  const valRes = await uiaPerformAction({ ...targetScope, automationId: 'txtInput', controlType: 'Edit', pattern: 'set_value', value: 'JARVIS-WPF-UIA-OK' })
  await new Promise((r) => setTimeout(r, 200))
  const aVal = await ensureSameTarget()
  audit.record({ tool: 'uia_set_value', source: 'sandbox', risk: 'medium', decision: 'sandbox_authorized', status: valRes.ok ? 'ok' : 'error', verification: { before: bVal.textValue, after: aVal.textValue } })
  mark('value_pattern', valRes.ok && valRes.verified && aVal.textValue === 'JARVIS-WPF-UIA-OK' ? 'PASS' : 'FAIL', { before: bVal.textValue, after: aVal.textValue, result: valRes })

  // 7. ExpandCollapsePattern (cmbItems + treePanel)
  const expCombo = await uiaPerformAction({ ...targetScope, automationId: 'cmbItems', controlType: 'ComboBox', pattern: 'expand' })
  await new Promise((r) => setTimeout(r, 200))
  const colCombo = await uiaPerformAction({ ...targetScope, automationId: 'cmbItems', controlType: 'ComboBox', pattern: 'collapse' })
  const bTree = await ensureSameTarget()
  const expTree = await uiaPerformAction({ ...targetScope, automationId: 'treePanel', controlType: 'TreeItem', pattern: 'expand' })
  await new Promise((r) => setTimeout(r, 200))
  const aTree = await ensureSameTarget()
  const colTree = await uiaPerformAction({ ...targetScope, automationId: 'treePanel', controlType: 'TreeItem', pattern: 'collapse' })
  await new Promise((r) => setTimeout(r, 200))
  const aTreeCol = await ensureSameTarget()
  audit.record({ tool: 'uia_expand_collapse', source: 'sandbox', risk: 'medium', decision: 'sandbox_authorized', status: expCombo.ok && colCombo.ok && expTree.ok && colTree.ok ? 'ok' : 'error', verification: { comboExpanded: expCombo.expandCollapseState, comboCollapsed: colCombo.expandCollapseState, treeBefore: bTree.treeExpanded, treeExpanded: aTree.treeExpanded, treeCollapsed: aTreeCol.treeExpanded } })
  mark('expand_collapse_pattern', expCombo.ok && colCombo.ok && expTree.ok && aTree.treeExpanded === true && aTreeCol.treeExpanded === false ? 'PASS' : 'FAIL', {
    comboExpand: expCombo,
    comboCollapse: colCombo,
    treeExpand: expTree,
    treeCollapse: colTree,
    treeState: { before: bTree.treeExpanded, afterExpand: aTree.treeExpanded, afterCollapse: aTreeCol.treeExpanded },
  })

  // 8. Unsupported pattern refusal (toggle on Button)
  const unsup = await uiaPerformAction({ ...targetScope, automationId: 'btnConfirm', controlType: 'Button', pattern: 'toggle' })
  mark('unsupported_pattern_refusal', unsup.ok === false && unsup.errorCode === 'unsupported_pattern' ? 'PASS' : 'FAIL', unsup)

  // 9. PasswordBox refusal (txtSecret)
  let pwBlocked = false
  let pwErr = ''
  try {
    await uiaPerformAction({ ...targetScope, automationId: 'txtSecret', pattern: 'set_value', value: 'should-block' })
  } catch (e) {
    pwBlocked = /password/i.test(e.message)
    pwErr = e.message
  }
  mark('password_field_refusal', pwBlocked ? 'PASS' : 'FAIL', { blocked: pwBlocked, error: pwErr })

  // 10. Numeric child HWND rejection
  let numericBlocked = false
  let numericErr = ''
  try {
    await uiaPerformAction({ ...targetScope, automationId: '1049336', pattern: 'invoke' })
  } catch (e) {
    numericBlocked = /numeric child hwnd/i.test(e.message)
    numericErr = e.message
  }
  mark('numeric_hwnd_id_refusal', numericBlocked ? 'PASS' : 'FAIL', { blocked: numericBlocked, error: numericErr })

  // 11. Incorrect HWND / PID / title rejected
  const wrongHwnd = await sandbox.sendKeyboard({ token: grant.token, hwnd: initial.hwnd + 1, pid: initial.pid, title: initial.title, mode: 'type', text: 'x' })
  const wrongPid = await sandbox.sendKeyboard({ token: grant.token, hwnd: initial.hwnd, pid: initial.pid + 1, title: initial.title, mode: 'type', text: 'x' })
  let wrongUiaPidBlocked = false
  try {
    await uiaPerformAction({ hwnd: initial.hwnd, expectedPid: initial.pid + 1, windowTitle: initial.title, strictTitle: true, automationId: 'btnConfirm', pattern: 'invoke' })
  } catch (e) {
    wrongUiaPidBlocked = /pid mismatch/i.test(e.message)
  }
  mark('wrong_hwnd_pid_rejected', !wrongHwnd.ok && !wrongPid.ok && wrongUiaPidBlocked ? 'PASS' : 'FAIL', { wrongHwnd: wrongHwnd.decision, wrongPid: wrongPid.decision, wrongUiaPidBlocked })

  // 12. Authorization expiration check
  const expSandbox = new InputSandbox({ auditLogger: audit })
  const shortGrant = expSandbox.authorize({ hwnd: initial.hwnd, pid: initial.pid, title: initial.title, ttlMs: 1000 })
  await new Promise((r) => setTimeout(r, 1100))
  const expiredRes = await expSandbox.sendKeyboard({ token: shortGrant.token, hwnd: initial.hwnd, pid: initial.pid, title: initial.title, mode: 'type', text: 'x' })
  mark('authorization_expiration', !expiredRes.ok && /expired/i.test(expiredRes.error ?? '') ? 'PASS' : 'FAIL', expiredRes)

  // 13. Cancellation check
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 80)
  let cancelOk = false
  try {
    await runWindowsScript({ script: 'Start-Sleep -Seconds 10', signal: ac.signal })
  } catch (e) {
    cancelOk = /cancelled/i.test(e.message)
  }
  mark('cancellation_check', cancelOk ? 'PASS' : 'FAIL', { cancelledCleanly: cancelOk })

  evidence.after = await readState()
} finally {
  sandbox.revoke()
  evidence.auditCount = audit.count()
  evidence.auditEntries = audit.recent(60)
  writeFileSync(EVIDENCE_FILE, JSON.stringify(evidence, null, 2), 'utf8')
  console.log(`\nEvidence written to: ${EVIDENCE_FILE}`)
  console.log(`Audit entries recorded: ${evidence.auditCount}`)
}
