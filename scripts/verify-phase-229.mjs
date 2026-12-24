/**
 * Phase 2.2.9 — Real Interactive Desktop (Default) Application Acceptance Verifier.
 *
 * Run from a NORMAL unlocked Windows PowerShell terminal (NOT an isolated exebox shell):
 *   node scripts/verify-phase-229.mjs
 *
 * Security invariants:
 *   - ALLOW_WRITES=false (no keyboard/mouse/file writes).
 *   - GROQ_STT_ENABLED=false, FREE_ONLY=true.
 *   - C:\ only (never accesses D: or E:).
 *   - Refuses to claim PASS unless desktopMatchesInput === true && inputDesktop === 'Default'.
 *   - Saves factual evidence JSON to C:\Users\VAKSINA\.jarvis\phase-2-2-9-evidence.json.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { getSessionDiagnostics } from '../bridge/windows/capabilities.mjs'
import { defaultAppRegistry } from '../bridge/windows/app-registry.mjs'

const TARGET_APPS = ['telegram', 'cursor', 'antigravity', 'chrome', 'edge', 'word', 'excel']
const EVIDENCE_PATH = join(homedir(), '.jarvis', 'phase-2-2-9-evidence.json')

const session = await getSessionDiagnostics()
console.log('=== INTERACTIVE DESKTOP PREFLIGHT ===')
console.log(JSON.stringify(session, null, 2))

const onDefaultDesktop =
  session.desktopMatchesInput === true && session.inputDesktop === 'Default' && !session.logonUiRunning

// Also inspect currently running Bridge on 8787 if reachable.
let bridgeSession = null
try {
  const res = await fetch('http://127.0.0.1:8787/windows/diagnostics')
  if (res.ok) bridgeSession = (await res.json())?.session ?? null
} catch {
  bridgeSession = null
}

const apps = await defaultAppRegistry.discover({ force: true })
const results = []

if (!onDefaultDesktop) {
  console.log('\n[BLOCKED] Current terminal is NOT on the unlocked Default interactive desktop.')
  console.log(`  threadDesktop=${session.threadDesktop} inputDesktop=${session.inputDesktop}`)
  console.log('  Run this script from a normal unlocked Windows PowerShell window.')
} else {
  for (const appId of TARGET_APPS) {
    const rec = defaultAppRegistry.resolve(appId)
    if (!rec) {
      results.push({ app: appId, status: 'FAIL', reason: 'not_found_in_registry' })
      continue
    }
    let prompts = 0
    const approval = new ApprovalEngine({
      onRequest: () => {
        prompts += 1
      },
    })
    const tools = new ToolRegistry({
      workspace: process.cwd(),
      allowWrites: false,
      approvalEngine: approval,
      appRegistry: defaultAppRegistry,
    })

    const out = await tools.execute('open_approved_app', { app: appId })
    const d = out.data ?? {}
    const pass =
      out.ok === true &&
      prompts === 0 &&
      out.decision === 'standing_t1_approved' &&
      d.desktopMatchesInput === true &&
      d.processSeen === true &&
      Number(d.hwnd) > 0 &&
      d.windowVisible === true &&
      out.verified === true &&
      out.state === 'verified'

    results.push({
      app: appId,
      displayName: rec.displayName,
      exePath: rec.exePath,
      riskTier: rec.riskTier,
      prompts,
      decision: out.decision,
      action: d.action ?? null,
      alreadyRunning: Boolean(d.alreadyRunning),
      processSeen: Boolean(d.processSeen),
      pid: d.pid ?? null,
      hwnd: d.hwnd ?? 0,
      windowTitle: d.windowTitle ?? '',
      windowVisible: Boolean(d.windowVisible),
      desktopMatchesInput: Boolean(d.desktopMatchesInput),
      state: out.state,
      verified: Boolean(out.verified),
      status: pass ? 'PASS' : 'FAIL',
      ...(d.desktopNote ? { desktopNote: d.desktopNote } : {}),
    })
    console.log(
      `[${pass ? 'PASS' : 'FAIL'}] ${appId} tier=${rec.riskTier} prompts=${prompts} action=${d.action} pid=${d.pid} hwnd=${d.hwnd} verified=${out.verified}`,
    )
  }
}

const evidence = {
  generatedAt: new Date().toISOString(),
  phase: '2.2.9',
  allowWrites: false,
  groqSttEnabled: false,
  onDefaultDesktop,
  verifierSession: session,
  bridgeSession,
  discoveredAppsCount: apps.length,
  results,
  summary: onDefaultDesktop
    ? {
        total: TARGET_APPS.length,
        passed: results.filter((r) => r.status === 'PASS').length,
        failed: results.filter((r) => r.status !== 'PASS').length,
      }
    : { status: 'BLOCKED_DESKTOP_ISOLATION', total: TARGET_APPS.length, passed: 0, failed: 0 },
}

mkdirSync(join(homedir(), '.jarvis'), { recursive: true })
writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 2), 'utf8')
console.log(`\nSaved evidence: ${EVIDENCE_PATH}`)
if (!onDefaultDesktop) process.exit(2)
if (results.some((r) => r.status !== 'PASS')) process.exit(1)
