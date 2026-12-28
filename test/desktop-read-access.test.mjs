import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import test from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const appRegistry = readFileSync(join(here, '../bridge/windows/app-registry.mjs'), 'utf8')
const capabilities = readFileSync(join(here, '../bridge/windows/capabilities.mjs'), 'utf8')

test('AppRegistry requests read access for input desktop name and fails closed on unreadable names', () => {
  assert.match(appRegistry, /public const uint DESKTOP_READOBJECTS\s*=\s*0x0001\s*;/)
  assert.match(appRegistry, /OpenInputDesktop\(0,\s*\$false,\s*\[JarvisLaunchWin32\]::DESKTOP_READOBJECTS\)/)
  assert.match(appRegistry, /GetUserObjectInformation\(h,\s*2,/)
  assert.match(appRegistry, /IsValidDesktopName\(string name\)/)
  assert.match(appRegistry, /desktopNamesReadable\s*=\s*\[JarvisLaunchWin32\]::IsValidDesktopName/)
  assert.doesNotMatch(appRegistry, /OpenInputDesktop\(0,\s*\$false,\s*0x0100\)/)
})

test('Session diagnostics requests read access for input desktop name and fails closed on unreadable names', () => {
  assert.match(capabilities, /public const uint DESKTOP_READOBJECTS\s*=\s*0x0001\s*;/)
  assert.match(capabilities, /OpenInputDesktop\(0,\s*\$false,\s*\[SessDiag\]::DESKTOP_READOBJECTS\)/)
  assert.match(capabilities, /GetUserObjectInformation\(h,\s*2,/)
  assert.match(capabilities, /IsValidDesktopName\(string name\)/)
  assert.match(capabilities, /desktopNamesReadable\s*=\s*\[SessDiag\]::IsValidDesktopName/)
  assert.doesNotMatch(capabilities, /OpenInputDesktop\(0,\s*\$false,\s*0x0100\)/)
})
