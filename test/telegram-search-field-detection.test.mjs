import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import test from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const adapterPath = resolve(here, '../bridge/windows/telegram-adapter.mjs')
const source = readFileSync(adapterPath, 'utf8')
const start = source.indexOf('function Find-GlobalSearchInput')
const endMarker = 'return $best'
const end = source.indexOf(endMarker, start)

assert.notEqual(start, -1, 'Find-GlobalSearchInput must exist in the send pipeline')
assert.notEqual(end, -1, 'Find-GlobalSearchInput must return its selected UIA element')
const searchFinder = source.slice(start, end + endMarker.length)

test('global search finder does not reject SearchWidget descendants', () => {
  assert.match(searchFinder, /if \(\$said -match 'HistoryView::ChatWidget'\) \{ continue \}/)
  assert.doesNotMatch(searchFinder, /HistoryView::ChatWidget'\s*-or\s*\$said -match 'SearchWidget'/)
  assert.match(searchFinder, /\$said -match 'SearchWidget' -or \$scls -match 'SearchWidget'\) \{ \$score \+= 20 \}/)
})

test('global search finder accepts the compact Telegram top search field geometry', () => {
  assert.match(searchFinder, /\$rx -lt 0\.80 -and \$ry -lt 0\.25/)
  assert.match(searchFinder, /\$sct -like '\*Edit\*'/)
})

test('message ChatWidget remains excluded from global search candidates', () => {
  assert.match(searchFinder, /HistoryView::ChatWidget/)
  assert.match(searchFinder, /if \(\$said -match 'HistoryView::ChatWidget'\) \{ continue \}/)
})
