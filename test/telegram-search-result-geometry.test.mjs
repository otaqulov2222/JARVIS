import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import test from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(resolve(here, '../bridge/windows/telegram-adapter.mjs'), 'utf8')
const start = source.indexOf('# Scan left-panel search result entries for EXACT normalized match')
const end = source.indexOf('# Deduplicate nested elements representing the same result row', start)
assert.notEqual(start, -1, 'Telegram exact-result scanner must exist')
assert.notEqual(end, -1, 'Telegram exact-result scanner must include row deduplication boundary')
const scanner = source.slice(start, end)

test('compact Telegram result rows are not excluded by the old 55% horizontal cutoff', () => {
  assert.match(scanner, /\$rrx -gt 0\.90 -or \$rry -lt 0\.10 -or \$rry -gt 0\.96/)
  assert.doesNotMatch(scanner, /\$rrx -gt 0\.55/)
})

test('exact normalized recipient matching is preserved', () => {
  assert.match(scanner, /Normalize-TgTitle \$firstLine/)
  assert.match(scanner, /\$allowedSet\.ContainsKey\(\$rNorm\)/)
})

test('result rows remain restricted to visible, named UIA row-like elements', () => {
  assert.match(scanner, /\$rc\.IsOffscreen -or \$rc\.IsPassword/)
  assert.match(scanner, /ListItem.*DataItem.*Button.*Text/)
  assert.match(scanner, /\$rry -lt 0\.10 -or \$rry -gt 0\.96/)
})
