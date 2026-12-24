// Tests for Phase 2.0.2 sandbox state serialization, UTF-8 BOM handling,
// atomic writes, and malformed state-file rejection.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseSandboxState, readSandboxState } from '../bridge/windows/sandbox-state.mjs'
import { runWindowsScript } from '../bridge/windows/native-runner.mjs'

const VALID_STATE = {
  title: 'JARVIS-SAFE-SANDBOX',
  pid: 20444,
  hwnd: 721742,
  buttonClicks: 0,
  buttonText: 'RunAction',
  checkBoxChecked: false,
  radioSelected: false,
  textValue: '',
  comboSelected: '',
  comboDroppedDown: false,
  treeExpanded: false,
  updatedAt: '2026-12-23T11:05:32.8439687+05:00',
}

test('parseSandboxState parses clean JSON and single leading UTF-8 BOM', () => {
  const clean = JSON.stringify(VALID_STATE)
  assert.deepEqual(parseSandboxState(clean), VALID_STATE)

  const withBom = `\uFEFF${clean}\r\n`
  assert.deepEqual(parseSandboxState(withBom), VALID_STATE)

  // Strips EXACTLY one leading U+FEFF (a double BOM must fail cleanly)
  const doubleBom = `\uFEFF\uFEFF${clean}`
  assert.throws(() => parseSandboxState(doubleBom, { filePath: 'double-bom.json' }), /double-bom\.json.*single JSON object/i)
})

test('parseSandboxState rejects malformed, prefixed, array-wrapped, and incomplete state files', () => {
  // Exact failure shape reported: standalone "1" before JSON array
  assert.throws(() => parseSandboxState('1\n[{"checkBoxChecked":false}]'), /single JSON object/i)
  assert.throws(() => parseSandboxState('[{}]'), /single JSON object/i)
  assert.throws(() => parseSandboxState(''), /empty/i)
  assert.throws(() => parseSandboxState('\uFEFF   '), /empty/i)
  assert.throws(() => parseSandboxState('   \uFEFF  '), /single JSON object/i)
  assert.throws(() => parseSandboxState('{"title":"JARVIS-SAFE-SANDBOX"'), /single JSON object/i)
  assert.throws(() => parseSandboxState('{bad json}'), /invalid JSON/i)

  // Missing / wrong-typed required fields
  const badHwnd = { ...VALID_STATE, hwnd: 0 }
  assert.throws(() => parseSandboxState(JSON.stringify(badHwnd)), /hwnd/i)

  const badCheck = { ...VALID_STATE, checkBoxChecked: 'yes' }
  assert.throws(() => parseSandboxState(JSON.stringify(badCheck)), /checkBoxChecked/i)

  const missingText = { ...VALID_STATE }
  delete missingText.textValue
  assert.throws(() => parseSandboxState(JSON.stringify(missingText)), /textValue/i)
})

test('readSandboxState reads valid state file and rejects malformed file cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-sbx-state-'))
  try {
    const validPath = join(dir, 'ok.json')
    writeFileSync(validPath, `\uFEFF${JSON.stringify(VALID_STATE)}`, 'utf8')
    const parsed = await readSandboxState(validPath)
    assert.equal(parsed.hwnd, 721742)
    assert.equal(parsed.pid, 20444)

    const badPath = join(dir, 'bad.json')
    writeFileSync(badPath, '1\n[{"checkboxChecked":false}]', 'utf8')
    await assert.rejects(
      () => readSandboxState(badPath, { retries: 1, delayMs: 5 }),
      (err) => err.message.includes(badPath) && /single JSON object/i.test(err.message),
    )

    const missingPath = join(dir, 'does-not-exist.json')
    await assert.rejects(
      () => readSandboxState(missingPath, { retries: 1, delayMs: 5 }),
      (err) => err.message.includes(missingPath) && /missing sandbox state file/i.test(err.message),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('PowerShell UTF8Encoding($false) atomic writer emits zero BOM and exactly one JSON object', async () => {
  if (process.platform !== 'win32') return
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-ps-atomic-'))
  try {
    const stateFile = join(dir, 'sandbox-state.json')
    await runWindowsScript({
      input: { stateFile },
      script: `
        $stateFile = [string]$Params.stateFile
        $obj = [ordered]@{
          title            = 'JARVIS-SAFE-SANDBOX'
          pid              = [int]$PID
          hwnd             = [int64]123456
          buttonClicks     = [int]0
          buttonText       = 'RunAction'
          checkBoxChecked  = $false
          radioSelected    = $false
          textValue        = ''
          comboSelected    = ''
          comboDroppedDown = $false
          treeExpanded     = $false
          updatedAt        = (Get-Date).ToString('o')
        }
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        $json = [string]($obj | ConvertTo-Json -Compress -Depth 2)
        $tmpFile = "$stateFile.tmp.$PID.$([guid]::NewGuid().ToString('N'))"
        [System.IO.File]::WriteAllText($tmpFile, $json, $utf8NoBom)
        if (Test-Path $stateFile) {
          [System.IO.File]::Replace($tmpFile, $stateFile, [NullString]::Value, $true)
        } else {
          [System.IO.File]::Move($tmpFile, $stateFile)
        }
        # Also verify atomic overwrite branch (Test-Path is $true)
        $obj.buttonClicks = 1
        $json2 = [string]($obj | ConvertTo-Json -Compress -Depth 2)
        $tmpFile2 = "$stateFile.tmp.$PID.$([guid]::NewGuid().ToString('N'))"
        [System.IO.File]::WriteAllText($tmpFile2, $json2, $utf8NoBom)
        [System.IO.File]::Replace($tmpFile2, $stateFile, [NullString]::Value, $true)
        @{ ok = $true } | ConvertTo-Json -Compress
      `,
    })
    const buf = readFileSync(stateFile)
    // Verify NO UTF-8 BOM (first byte must be 0x7B '{', NOT 0xEF)
    assert.equal(buf[0], 0x7b)
    // Verify atomic replace left no temporary files behind
    assert.deepEqual(readdirSync(dir), ['sandbox-state.json'])
    const parsed = parseSandboxState(buf.toString('utf8'), { filePath: stateFile })
    assert.equal(parsed.title, 'JARVIS-SAFE-SANDBOX')
    assert.equal(parsed.hwnd, 123456)
    assert.equal(parsed.buttonClicks, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
