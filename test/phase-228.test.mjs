import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { rmSync } from 'node:fs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { InstalledAppRegistry } from '../bridge/windows/app-registry.mjs'
import { OwnerVoiceProfile } from '../bridge/speech/owner-profile.mjs'

function makeFakeRegistry(items, launchResult = null) {
  return new InstalledAppRegistry({
    fileExistsFn: () => true,
    runner: async ({ input }) => {
      if (input?.exePath) {
        return (
          launchResult ?? {
            action: 'focused_existing',
            alreadyRunning: true,
            launched: false,
            processSeen: true,
            windowVisible: true,
            pid: 5192,
            processName: 'Telegram',
            windowTitle: 'Telegram',
            hwnd: 67218,
            desktopMatchesInput: true,
            verified: true,
          }
        )
      }
      return { count: items.length, items }
    },
  })
}

describe('Phase 2.2.8 — Standing T1 App Permission & Single Dispatch', () => {
  const sampleApps = [
    { displayName: 'Telegram Desktop', exePath: 'C:\\Users\\test\\AppData\\Roaming\\Telegram Desktop\\Telegram.exe', installSource: 'StartMenu' },
    { displayName: 'Cursor', exePath: 'C:\\Users\\test\\AppData\\Local\\Programs\\cursor\\Cursor.exe', installSource: 'StartMenu' },
    { displayName: 'Antigravity', exePath: 'C:\\Users\\test\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe', installSource: 'StartMenu' },
    { displayName: 'Google Chrome', exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', installSource: 'AppPaths' },
    { displayName: 'Microsoft Edge', exePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', installSource: 'AppPaths' },
    { displayName: 'Windows PowerShell', exePath: 'C:\\Windows\\SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe', installSource: 'StartMenu' },
    { displayName: 'Windows PowerShell', exePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', installSource: 'StartMenu' },
    { displayName: 'Blocked Drive App', exePath: 'E:\\BadApp\\bad.exe', installSource: 'StartMenu' },
  ]

  it('auto-approves verified T1 installed apps (Telegram, Cursor, Antigravity, Chrome, Edge) with ZERO per-launch prompt', async () => {
    const prompts = []
    const approval = new ApprovalEngine({
      onRequest: (rec) => {
        prompts.push(rec)
        approval.decide(rec.id, true)
      },
    })
    const reg = makeFakeRegistry(sampleApps)
    const tools = new ToolRegistry({
      workspace: tmpdir(),
      roots: [tmpdir()],
      allowWrites: false,
      approvalEngine: approval,
      appRegistry: reg,
    })

    for (const app of ['telegram', 'cursor', 'antigravity', 'chrome', 'edge']) {
      const res = await tools.execute('open_approved_app', { app })
      assert.equal(res.ok, true, `${app} should succeed`)
      assert.equal(res.decision, 'standing_t1_approved', `${app} should use standing T1 approval`)
      assert.equal(res.verified, true)
      assert.equal(res.state, 'verified')
    }
    assert.equal(prompts.length, 0, 'T1 apps must NOT trigger any per-launch approval prompt')
  })

  it('keeps PowerShell (T3) requiring explicit approval and rejects unknown or non-C: apps', async () => {
    const prompts = []
    const approval = new ApprovalEngine({
      onRequest: (rec) => {
        prompts.push(rec)
        approval.decide(rec.id, false, 'owner denied T3')
      },
    })
    const reg = makeFakeRegistry(sampleApps)
    await reg.discover({ force: true })

    // Verify System32 (x64) is preferred over SysWOW64 (x86) for PowerShell
    const ps = reg.resolve('powershell')
    assert.ok(ps)
    assert.match(ps.exePath, /System32/i)
    assert.equal(ps.riskTier, 'T3')

    // Non-C: drive app must never be registered
    assert.equal(reg.resolve('Blocked Drive App'), null)

    const tools = new ToolRegistry({
      workspace: tmpdir(),
      roots: [tmpdir()],
      allowWrites: false,
      approvalEngine: approval,
      appRegistry: reg,
    })

    const psRes = await tools.execute('open_approved_app', { app: 'powershell' })
    assert.equal(psRes.ok, false)
    assert.equal(prompts.length, 1, 'T3 app MUST prompt for explicit approval')
    assert.equal(prompts[0].policyTier, 'T3_EXPLICIT')

    const unknownRes = await tools.execute('win_launch_app', { app: 'random_unregistered_exe' })
    assert.equal(unknownRes.ok, false)
    assert.equal(unknownRes.decision, 'denied_unregistered_app')
  })

  it('keeps high-risk write tools blocked when ALLOW_WRITES=false', async () => {
    const approval = new ApprovalEngine()
    const tools = new ToolRegistry({
      workspace: tmpdir(),
      roots: [tmpdir()],
      allowWrites: false,
      approvalEngine: approval,
      appRegistry: makeFakeRegistry(sampleApps),
    })
    const mouseRes = await tools.execute('win_mouse_action', {
      action: 'left_click',
      x: 10,
      y: 10,
      targetWindowTitle: 'Notepad',
    })
    assert.equal(mouseRes.ok, false)
    assert.equal(mouseRes.decision, 'blocked_read_only')
  })

  it('prevents duplicate approval resolution / double dispatch', async () => {
    let pendingId = null
    const approval = new ApprovalEngine({
      onRequest: (rec) => {
        pendingId = rec.id
      },
    })
    const promise = approval.requestApproval({ tool: 'win_capture_screen', risk: 'medium' })
    assert.ok(pendingId)
    const first = approval.decide(pendingId, true)
    const second = approval.decide(pendingId, true)
    assert.equal(first.ok, true)
    assert.equal(second.ok, false, 'second decide() must be rejected')
    const resolved = await promise
    assert.equal(resolved.approved, true)
    assert.equal(resolved.approvalId, pendingId)
  })

  it('reports verified=false honestly when desktopMismatch prevents window observation', async () => {
    const reg = makeFakeRegistry(sampleApps, {
      action: 'launched',
      alreadyRunning: false,
      launched: true,
      processSeen: true,
      windowVisible: false,
      hwnd: 0,
      desktopMatchesInput: false,
      verified: false,
    })
    const res = await reg.launch('antigravity')
    assert.equal(res.verified, false)
    assert.equal(res.state, 'started')
    assert.equal(res.desktopMatchesInput, false)
  })
})

describe('Phase 2.2.8 — Owner Voice Profile Honesty & Consent Gates', () => {
  it('blocks enrollment without consent and without approved local embedding model, supports policy & reset', () => {
    const profilePath = join(tmpdir(), `jarvis-speaker-test-${Date.now()}.json`)
    try {
      const profile = new OwnerVoiceProfile({ filePath: profilePath })
      const st = profile.getStatus()
      assert.equal(st.enrolled, false)
      assert.equal(st.embeddingModelAvailable, false)
      assert.equal(st.cloudUploadAllowed, false)
      assert.equal(st.strongAuthForSensitiveActions, false)

      const noConsent = profile.requestEnrollment({ consent: false })
      assert.equal(noConsent.ok, false)
      assert.equal(noConsent.code, 'consent_required')

      const noModel = profile.requestEnrollment({ consent: true })
      assert.equal(noModel.ok, false)
      assert.equal(noModel.code, 'embedding_model_not_approved')

      const evalRes = profile.evaluateUtterance()
      assert.equal(evalRes.matched, null, 'must never fabricate speaker match without model')
      assert.equal(evalRes.score, null)

      const pol = profile.setPolicy('suppress_unmatched')
      assert.equal(pol.policy, 'suppress_unmatched')

      const reset = profile.reset()
      assert.equal(reset.policy, 'off')
      assert.equal(reset.enrolled, false)
    } finally {
      try { rmSync(profilePath, { force: true }) } catch {}
    }
  })
})
