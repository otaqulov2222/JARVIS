import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  PS_CANONICAL_TELEGRAM_BINDING_HELPER,
  WINDOW_STATUS,
  buildCanonicalBindingMetadata,
} from '../bridge/windows/telegram-binding.mjs'
import { InstalledAppRegistry } from '../bridge/windows/app-registry.mjs'
import { TelegramAdapter } from '../bridge/windows/telegram-adapter.mjs'

test('Tray restore helper compiles cleanly & exposes Resolve/Restore functions + class/cloak checks in PS 5.1', () => {
  if (process.platform !== 'win32') return
  const tmp = join(tmpdir(), `jarvis-tray-helper-${process.pid}.ps1`)
  const script = [
    '$ErrorActionPreference = "Stop"',
    PS_CANONICAL_TELEGRAM_BINDING_HELPER,
    '$r1 = Test-IsExcludedWindowClass "MSCTFIME UI"',
    '$r2 = Test-IsExcludedWindowClass "Tooltips_class32"',
    '$r3 = Test-IsExcludedWindowClass "QSystemTrayIconMessageWindowClass"',
    '$r4 = Test-IsExcludedWindowClass "Qt51515QWindowIcon"',
    '$r5 = Test-IsExcludedWindowClass "Qt6QWindowIcon"',
    '@{',
    '  hasResolve = [bool](Get-Command Resolve-CanonicalTelegramBinding -ErrorAction SilentlyContinue)',
    '  hasRestore = [bool](Get-Command Restore-CanonicalTelegramWindow -ErrorAction SilentlyContinue)',
    '  exIme = $r1; exTooltip = $r2; exTray = $r3; keepQt5 = (-not $r4); keepQt6 = (-not $r5)',
    '} | ConvertTo-Json -Compress',
  ].join('\n')
  writeFileSync(tmp, `\uFEFF${script}`, 'utf8')
  try {
    const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmp], { encoding: 'utf8' })
    assert.equal(res.status, 0, `PS 5.1 tray helper failed:\nSTDOUT: ${res.stdout}\nSTDERR: ${res.stderr}`)
    const data = JSON.parse(res.stdout.trim())
    assert.equal(data.hasResolve, true)
    assert.equal(data.hasRestore, true)
    assert.equal(data.exIme, true)
    assert.equal(data.exTooltip, true)
    assert.equal(data.exTray, true)
    assert.equal(data.keepQt5, true)
    assert.equal(data.keepQt6, true)
  } finally {
    try { unlinkSync(tmp) } catch {}
  }
})

test('InstalledAppRegistry Telegram launch template parses cleanly & compiles with embedded canonical tray restore', async () => {
  if (process.platform !== 'win32') return
  let captured = null
  const reg = new InstalledAppRegistry({
    fileExistsFn: () => true,
    runner: async (args) => {
      if (args.script.includes('JarvisLaunchWin32')) {
        captured = args.script
        return {
          action: 'restored_from_tray',
          windowStatus: WINDOW_STATUS.WINDOW_READY,
          pid: 25752,
          hwnd: 3933204,
          windowVisible: true,
          verified: true,
        }
      }
      return { items: [{ displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe' }] }
    },
  })
  await reg.discover({ force: true })
  const res = await reg.launch('telegram', { focusExisting: true })
  assert.equal(res.windowStatus, 'WINDOW_READY')
  assert.equal(res.verified, true)
  assert.ok(captured.includes('Restore-CanonicalTelegramWindow'))
  assert.ok(captured.includes('restored_from_tray'))
  assert.ok(captured.includes('ShowWindowAsync'))

  const tmp = join(tmpdir(), `jarvis-appreg-tray-${process.pid}.ps1`)
  writeFileSync(tmp, `\uFEFF${captured}`, 'utf8')
  try {
    const cmd = `$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${tmp.replace(/'/g, "''")}',[ref]$t,[ref]$e);if($e.Count -gt 0){$e|%{$_.ToString()};exit 2};Write-Output ('AST_OK:'+$t.Count)`
    const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8' })
    assert.equal(ps.status, 0, `app-registry AST failed:\nSTDOUT: ${ps.stdout}\nSTDERR: ${ps.stderr}`)
    assert.match(ps.stdout, /AST_OK:\d+/)
  } finally {
    try { unlinkSync(tmp) } catch {}
  }
})

test('TelegramAdapter handles tray-hidden launch, foreground denial, stale HWND & DELIVERED_VERIFIED honestly', async () => {
  const makeTg = (launchOut, runnerOut) =>
    new TelegramAdapter({
      appRegistry: {
        discover: async () => [{ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }],
        resolve: () => ({ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }),
        launch: async () => launchOut,
      },
      runner: async () => runnerOut,
    })

  // 1. Launch reports PROCESS_RUNNING (hidden in tray) on Default desktop -> adapter proceeds to canonical tray restore and succeeds ONLY with bubble verification!
  const delivered = await makeTg(
    { action: 'raised_existing', pid: 25752, hwnd: 0, windowVisible: false, windowStatus: 'PROCESS_RUNNING', desktopMatchesInput: true, verified: false },
    { ok: true, status: 'SUCCESS', windowStatus: 'WINDOW_READY', verified: true, sentBubbleObserved: true, pid: 25752, hwnd: 3933204, windowClass: 'Qt51515QWindowIcon', activationResult: 'restored_and_foreground_verified' },
  ).sendMessage({ contact: 'Kozim aka SHERIK', message: 'Salom' })
  assert.equal(delivered.ok, true)
  assert.equal(delivered.status, 'SUCCESS')
  assert.equal(delivered.deliveryStatus, 'DELIVERED_VERIFIED')
  assert.equal(delivered.windowStatus, 'WINDOW_READY')
  assert.equal(delivered.verified, true)
  assert.equal(delivered.binding.windowClass, 'Qt51515QWindowIcon')
  assert.equal(delivered.binding.activationResult, 'restored_and_foreground_verified')

  // 2. Foreground denied after restore -> WINDOW_RESTORED, verified=false, clean Uzbek error (NO U+FFFD).
  const fgDenied = await makeTg(
    { action: 'restored_from_tray', pid: 25752, hwnd: 3933204, windowVisible: true, windowStatus: 'WINDOW_RESTORED', desktopMatchesInput: true, verified: false },
    { ok: false, status: 'FAILED', windowStatus: 'WINDOW_RESTORED', code: 'foreground_activation_denied', activationResult: 'foreground_denied' },
  ).sendMessage({ contact: 'Kozim aka SHERIK', message: 'Salom' })
  assert.equal(fgDenied.ok, false)
  assert.equal(fgDenied.windowStatus, 'WINDOW_RESTORED')
  assert.equal(fgDenied.deliveryStatus, 'FAILED')
  assert.equal(fgDenied.verified, false)
  assert.equal(fgDenied.error.includes('\uFFFD'), false)

  // 3. Stale HWND -> FAILED, verified=false, clean Uzbek error.
  const stale = await makeTg(
    { action: 'focused_existing', pid: 25752, hwnd: 3933204, windowVisible: true, windowStatus: 'WINDOW_READY', desktopMatchesInput: true, verified: true },
    { ok: false, status: 'FAILED', windowStatus: 'FAILED', code: 'stale_hwnd' },
  ).sendMessage({ contact: 'Kozim aka SHERIK', message: 'Salom' })
  assert.equal(stale.ok, false)
  assert.equal(stale.windowStatus, 'FAILED')
  assert.equal(stale.code, 'stale_hwnd')
  assert.equal(stale.error.includes('\uFFFD'), false)

  // 4. Tray restore completely failed -> PROCESS_RUNNING, verified=false.
  const trayFail = await makeTg(
    { action: 'raised_existing', pid: 25752, hwnd: 0, windowVisible: false, windowStatus: 'PROCESS_RUNNING', desktopMatchesInput: true, verified: false },
    { ok: false, status: 'FAILED', windowStatus: 'PROCESS_RUNNING', code: 'tray_restore_failed' },
  ).sendMessage({ contact: 'Kozim aka SHERIK', message: 'Salom' })
  assert.equal(trayFail.ok, false)
  assert.equal(trayFail.windowStatus, 'PROCESS_RUNNING')
  assert.equal(trayFail.verified, false)
  assert.equal(trayFail.error.includes('\uFFFD'), false)

  // 5. buildCanonicalBindingMetadata includes safe window metadata and excludes message text.
  const meta = buildCanonicalBindingMetadata({
    correlationId: 'tg_test',
    appRegistryPid: 25752,
    adapterExpectedPid: 25752,
    rawBinding: { pid: 25752, hwnd: 3933204, windowClass: 'Qt51515QWindowIcon', windowStatus: 'WINDOW_READY', visible: true, iconic: false, cloaked: false, activationResult: 'restored_and_foreground_verified' },
    normalizedTitle: 'kozim aka sherik',
  })
  assert.equal(meta.windowStatus, 'WINDOW_READY')
  assert.equal(meta.windowClass, 'Qt51515QWindowIcon')
  assert.equal(meta.visible, true)
  assert.equal(meta.iconic, false)
  assert.equal(meta.cloaked, false)
  assert.equal('message' in meta, false)
})
