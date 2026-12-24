import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { TelegramAdapter } from '../bridge/windows/telegram-adapter.mjs'

function makeAdapter(runner) {
  return new TelegramAdapter({
    appRegistry: {
      discover: async () => [{ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }],
      resolve: () => ({ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }),
      launch: async () => ({
        action: 'focused_existing',
        pid: 25752,
        hwnd: 3933204,
        windowVisible: true,
        desktopMatchesInput: true,
        windowTitle: '\u200EИзбранное – (27)',
      }),
    },
    runner,
  })
}

test('Telegram sendMessage PowerShell 5.1 template parses cleanly & compiles TgWin32 C# class', async () => {
  if (process.platform !== 'win32') return

  let captured = null
  const tg = makeAdapter(async (args) => {
    captured = args
    return {
      ok: true,
      status: 'FOCUS_OK',
      focusVerified: true,
      focusMethod: 'uia_set_focus',
      sentDispatched: false,
    }
  })

  const focusRes = await tg.sendMessage({
    contact: 'Saved Messages',
    isSelfChat: true,
    focusOnly: true,
    message: 'focus-only-probe',
    expectedPid: 25752,
    expectedHwnd: 3933204,
  })
  assert.equal(focusRes.ok, true)
  assert.equal(focusRes.status, 'FOCUS_OK')
  assert.equal(focusRes.verified, false)
  assert.equal(focusRes.sentDispatched, false)
  assert.equal(captured.input.focusOnly, true)
  assert.ok(captured.script.includes('Add-Type -AssemblyName WindowsBase'))
  assert.ok(captured.script.includes('TryGetClickablePoint'))
  assert.ok(captured.script.includes('WindowFromPoint'))
  assert.ok(captured.script.includes('Test-FocusInInput'))
  assert.ok(captured.script.includes('pre_enter_recheck'))
  assert.ok(captured.script.includes('input_not_in_chat_widget'))
  assert.ok(captured.script.includes('ambiguous_chat_widget'))

  // 1. AST syntax check of the EXACT generated PowerShell script.
  const tmpPs = join(tmpdir(), `jarvis-tg-parse-${process.pid}.ps1`)
  writeFileSync(tmpPs, `\uFEFF${captured.script}`, 'utf8')
  try {
    const parseCmd = [
      '$tokens = $null; $errs = $null',
      `[void][System.Management.Automation.Language.Parser]::ParseFile('${tmpPs.replace(/'/g, "''")}', [ref]$tokens, [ref]$errs)`,
      'if ($errs -and $errs.Count -gt 0) { $errs | ForEach-Object { Write-Error $_.ToString() }; exit 2 }',
      'Write-Output ("PARSE_OK:" + $tokens.Count)',
    ].join('; ')
    const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', parseCmd], { encoding: 'utf8' })
    assert.equal(ps.status, 0, `PS 5.1 parse failed:\nSTDOUT: ${ps.stdout}\nSTDERR: ${ps.stderr}`)
    assert.match(ps.stdout, /PARSE_OK:\d+/)
  } finally {
    try { unlinkSync(tmpPs) } catch {}
  }

  // 2. Verify C# TgWin32 compiles cleanly with UIA + WindowsBase + WinForms assemblies.
  const csharpMatch = captured.script.match(/Add-Type @"\s*([\s\S]*?)\s*"@/)
  assert.ok(csharpMatch, 'Expected TgWin32 Add-Type block')
  const tmpCompile = join(tmpdir(), `jarvis-tg-compile-${process.pid}.ps1`)
  const compileScript = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName WindowsBase',
    'Add-Type -AssemblyName UIAutomationClient',
    'Add-Type -AssemblyName UIAutomationTypes',
    'Add-Type @"',
    csharpMatch[1],
    '"@',
    'Write-Output ("COMPILE_OK:" + [TgWin32].FullName)',
  ].join('\n')
  writeFileSync(tmpCompile, `\uFEFF${compileScript}`, 'utf8')
  try {
    const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmpCompile], { encoding: 'utf8' })
    assert.equal(ps.status, 0, `TgWin32 C# compile failed:\nSTDOUT: ${ps.stdout}\nSTDERR: ${ps.stderr}`)
    assert.match(ps.stdout, /COMPILE_OK:TgWin32/)
  } finally {
    try { unlinkSync(tmpCompile) } catch {}
  }
})

test('Telegram focus-only mode does not block subsequent real send & maps focus errors to clean Uzbek', async () => {
  const calls = []
  const tg = makeAdapter(async (args) => {
    calls.push(args.input.focusOnly)
    if (args.input.focusOnly) {
      return { ok: true, status: 'FOCUS_OK', focusVerified: true, focusMethod: 'bounded_click', sentDispatched: false }
    }
    return { ok: false, status: 'FAILED', stage: 'focus_input', code: 'input_focus_failed' }
  })

  const r1 = await tg.sendMessage({ contact: 'Saved Messages', isSelfChat: true, focusOnly: true, message: 'same text' })
  assert.equal(r1.ok, true)
  assert.equal(r1.status, 'FOCUS_OK')
  assert.equal(r1.verified, false)

  // Real send with identical text MUST NOT be blocked by prior focusOnly run!
  const r2 = await tg.sendMessage({ contact: 'Saved Messages', isSelfChat: true, message: 'same text' })
  assert.equal(r2.ok, false)
  assert.equal(r2.status, 'FAILED')
  assert.equal(r2.code, 'input_focus_failed')
  assert.equal(r2.verified, false)
  assert.equal(r2.state, 'failed')
  assert.equal(r2.error.includes('\uFFFD'), false)
  assert.match(r2.error, /fokus/i)
  assert.deepEqual(calls, [true, false])
})

test('Telegram adapter blocks ambiguous ChatWidget, input outside ChatWidget & clipboard mismatch without U+FFFD', async () => {
  for (const code of ['ambiguous_chat_widget', 'input_not_in_chat_widget', 'clipboard_verify_failed', 'search_overlay_active']) {
    const tg = makeAdapter(async () => ({ ok: false, status: 'FAILED', code }))
    const res = await tg.sendMessage({ contact: 'Saved Messages', isSelfChat: true, message: `probe-${code}` })
    assert.equal(res.ok, false)
    assert.equal(res.status, 'FAILED')
    assert.equal(res.verified, false)
    assert.equal(res.state, 'failed')
    assert.equal(res.code, code)
    assert.ok(res.error && res.error.length > 10)
    assert.equal(res.error.includes('\uFFFD'), false)
  }
})
