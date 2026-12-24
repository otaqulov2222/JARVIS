import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import test from 'node:test'

import { runWindowsScript } from '../bridge/windows/native-runner.mjs'

function listJarvisPsTemps() {
  return readdirSync(tmpdir()).filter((f) => f.startsWith(`jarvis-ps-${process.pid}-`) && f.endsWith('.ps1'))
}

test('native-runner — short script, >40k-char long script (no ENAMETOOLONG), Unicode/Cyrillic, exit code, timeout, cancel & temp cleanup', async () => {
  if (process.platform !== 'win32') return

  const before = new Set(listJarvisPsTemps())

  // 1. Short script
  const shortRes = await runWindowsScript({
    script: `@{ ok = $true; n = 42 } | ConvertTo-Json -Compress`,
  })
  assert.deepEqual(shortRes, { ok: true, n: 42 })

  // 2. Long script (>40,000 chars — ~106,000+ chars if UTF-16LE base64 encoded!)
  const padding = Array.from({ length: 500 }, (_, i) => `# padding line ${i}: ${'x'.repeat(70)}`).join('\n')
  assert.ok(padding.length > 40_000)
  const longRes = await runWindowsScript({
    script: `${padding}\n@{ ok = $true; len = ${padding.length} } | ConvertTo-Json -Compress`,
    timeoutMs: 10_000,
  })
  assert.equal(longRes.ok, true)
  assert.equal(longRes.len, padding.length)

  // 3. Unicode / Cyrillic / Uzbek apostrophes round-trip (ZERO U+FFFD)
  const uni = {
    uz: 'Telegram PID o‘zgardi — xabar yuborilmadi. G‘alaba!',
    ru: 'Избранное — тест доставки',
    cyrl: 'Сақланган хабарлар — Ўзбекистон',
  }
  const uniRes = await runWindowsScript({
    input: uni,
    script: `@{ uz = [string]$Params.uz; ru = [string]$Params.ru; cyrl = [string]$Params.cyrl } | ConvertTo-Json -Compress`,
  })
  assert.deepEqual(uniRes, uni)
  for (const v of Object.values(uniRes)) assert.equal(v.includes('\uFFFD'), false)

  // 4. Non-zero exit code propagated
  await assert.rejects(
    () => runWindowsScript({ script: `[Console]::Error.WriteLine('boom_err'); exit 7` }),
    /boom_err/,
  )

  // 5. Timeout propagated
  await assert.rejects(
    () => runWindowsScript({ script: `Start-Sleep -Seconds 10`, timeoutMs: 250 }),
    /timed out/i,
  )

  // 6. AbortSignal cancellation propagated
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 120)
  await assert.rejects(
    () => runWindowsScript({ script: `Start-Sleep -Seconds 10`, signal: ac.signal, timeoutMs: 10_000 }),
    /cancelled/i,
  )

  // 7. ZERO leftover temp .ps1 files created by this process!
  const after = listJarvisPsTemps().filter((f) => !before.has(f))
  assert.deepEqual(after, [], `Temp .ps1 files leaked: ${after.join(', ')}`)
})
