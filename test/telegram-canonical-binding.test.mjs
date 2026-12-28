import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  BINDING_SOURCE,
  PS_CANONICAL_TELEGRAM_BINDING_HELPER,
  buildCanonicalBindingMetadata,
  createCorrelationId,
} from '../bridge/windows/telegram-binding.mjs'
import { TelegramAdapter } from '../bridge/windows/telegram-adapter.mjs'

test('Canonical Telegram binding helper parses cleanly & compiles TgCanonWin32 in PowerShell 5.1', () => {
  if (process.platform !== 'win32') return
  const tmp = join(tmpdir(), `jarvis-canon-binding-${process.pid}.ps1`)
  const script = [
    '$ErrorActionPreference = "Stop"',
    PS_CANONICAL_TELEGRAM_BINDING_HELPER,
    'Write-Output ("CANON_OK:" + [TgCanonWin32].FullName + ":" + (Get-Command Resolve-CanonicalTelegramBinding).Name)',
  ].join('\n')
  writeFileSync(tmp, `\uFEFF${script}`, 'utf8')
  try {
    const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmp], { encoding: 'utf8' })
    assert.equal(res.status, 0, `Canonical helper failed:\nSTDOUT: ${res.stdout}\nSTDERR: ${res.stderr}`)
    assert.match(res.stdout, /CANON_OK:TgCanonWin32:Resolve-CanonicalTelegramBinding/)
  } finally {
    try { unlinkSync(tmp) } catch {}
  }
})

test('Canonical binding metadata is immutable, complete & excludes message contents', () => {
  const cid = createCorrelationId('tg')
  const meta = buildCanonicalBindingMetadata({
    correlationId: cid,
    appRegistryPid: 25752,
    adapterExpectedPid: 25752,
    rawBinding: {
      pid: 25752,
      hwnd: 3933204,
      hwndOwnerPid: 25752,
      selectedHwnd: 3933204,
      executablePath: 'C:\\Users\\VAKSINA\\AppData\\Roaming\\Telegram Desktop\\Telegram.exe',
      telegramProcessCount: 1,
      telegramTopLevelWindowCount: 2,
      distinctOwnerPids: [25752],
      bindingCreatedAt: '2026-12-24T13:00:00.000Z',
    },
    normalizedTitle: 'избранное',
  })
  assert.equal(Object.isFrozen(meta), true)
  assert.equal(meta.correlationId, cid)
  assert.equal(meta.bindingSource, BINDING_SOURCE)
  assert.equal(meta.pid, 25752)
  assert.equal(meta.hwnd, 3933204)
  assert.equal(meta.appRegistryPid, 25752)
  assert.equal(meta.adapterExpectedPid, 25752)
  assert.equal(meta.hwndOwnerPid, 25752)
  assert.equal(meta.selectedWindowTitleNormalized, 'избранное')
  assert.equal(meta.telegramProcessCount, 1)
  assert.equal(meta.telegramTopLevelWindowCount, 2)
  assert.equal('message' in meta, false)
})

test('TelegramAdapter normal send passes callerExplicitBinding=false & expectedHwnd=0 (no helper-window split-brain), while preserving exact PID/ambiguity diagnostics', async () => {
  const seen = []
  const tg = new TelegramAdapter({
    appRegistry: {
      discover: async () => [{ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }],
      resolve: () => ({ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }),
      launch: async () => ({ action: 'focused_existing', pid: 25752, hwnd: 3933204, windowVisible: true, desktopMatchesInput: true, windowTitle: 'Telegram' }),
    },
    runner: async ({ input }) => {
      seen.push(input)
      if (input.contact === 'Ambiguous') {
        return {
          ok: false,
          code: 'ambiguous_telegram_instances',
          distinctOwnerPids: [1111, 2222],
          telegramProcessCount: 2,
          telegramTopLevelWindowCount: 2,
        }
      }
      return {
        ok: false,
        code: 'target_pid_mismatch',
        expectedPid: 25752,
        hwndOwnerPid: 99999,
        selectedHwnd: 55555,
        telegramProcessCount: 1,
        telegramTopLevelWindowCount: 1,
      }
    },
  })

  // 1. Production send (no caller expectedPid/expectedHwnd) uses canonical binding with expectedPid=appRegistryPid, expectedHwnd=0.
  const mismatch = await tg.sendMessage({ contact: 'Kozim aka SHERIK', message: 'Salom' })
  assert.equal(seen[0].callerExplicitBinding, false)
  assert.equal(seen[0].expectedPid, 25752)
  assert.equal(seen[0].expectedHwnd, 0)
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.code, 'target_pid_mismatch')
  assert.equal(mismatch.binding.appRegistryPid, 25752)
  assert.equal(mismatch.binding.hwndOwnerPid, 99999)
  assert.equal(mismatch.binding.selectedHwnd, 55555)
  assert.match(mismatch.error, /25752/)
  assert.match(mismatch.error, /99999/)
  assert.equal(mismatch.error.includes('\uFFFD'), false)

  // 2. Multiple Telegram instances refused cleanly with PIDs.
  const ambig = await tg.sendMessage({ contact: 'Ambiguous', message: 'Salom' })
  assert.equal(ambig.ok, false)
  assert.equal(ambig.code, 'ambiguous_telegram_instances')
  assert.deepEqual(ambig.binding.distinctOwnerPids, [1111, 2222])
  assert.match(ambig.error, /1111/)
  assert.match(ambig.error, /2222/)

  // 3. Explicit caller binding requires exact PID + HWND.
  const stale = await tg.sendMessage({
    contact: 'Saved Messages',
    isSelfChat: true,
    message: 'test',
    expectedPid: 25752,
    expectedHwnd: 1111111,
  })
  assert.equal(stale.ok, false)
  assert.equal(stale.code, 'stale_window_binding')
  assert.equal(stale.binding.bindingSource, BINDING_SOURCE)
  assert.equal(stale.binding.expectedHwnd, 1111111)
})
