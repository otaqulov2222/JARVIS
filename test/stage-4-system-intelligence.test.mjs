import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { resolve } from 'node:path'

const ROOT = resolve(process.cwd())

test('Stage 4: SystemIntelligencePanel & ActivityFeed exist and wire cleanly into Hud/main', () => {
  const sip = readFileSync(resolve(ROOT, 'src/ui/layout/SystemIntelligencePanel.tsx'), 'utf8')
  const af = readFileSync(resolve(ROOT, 'src/ui/layout/ActivityFeed.tsx'), 'utf8')
  const css = readFileSync(resolve(ROOT, 'src/styles/system-intelligence-panel.css'), 'utf8')
  const hud = readFileSync(resolve(ROOT, 'src/ui/Hud.tsx'), 'utf8')
  const main = readFileSync(resolve(ROOT, 'src/main.tsx'), 'utf8')

  // Uses real endpoints & canonical stores (no fabricated values, no duplicate store)
  assert.ok(sip.includes('fetchSystemTelemetry'))
  assert.ok(sip.includes('/health'))
  assert.ok(sip.includes('/speech/status'))
  assert.ok(sip.includes('/windows/status'))
  assert.ok(sip.includes('/apps'))
  assert.ok(sip.includes('visibilitychange'))
  assert.ok(sip.includes('ac.abort()'))
  assert.ok(sip.includes('removeEventListener'))

  // ActivityFeed never renders raw HTML and preserves untrusted notification tag
  assert.ok(!af.includes('dangerouslySetInnerHTML'))
  assert.ok(af.includes('t.notifications.untrustedTag'))
  assert.ok(af.includes('markNotificationRead'))
  assert.ok(af.includes('markAllNotificationsRead'))
  const helpers = readFileSync(resolve(ROOT, 'src/ui/layout/intel-helpers.ts'), 'utf8')
  assert.ok(helpers.includes('untrusted: true'))

  // Wired into Hud and main.tsx
  assert.ok(hud.includes('<SystemIntelligencePanel'))
  assert.ok(main.includes('./styles/system-intelligence-panel.css'))

  // Responsive clearance breakpoints for 1920x1080, 1600x900, 1280x800 & drawer <= 1220px
  assert.ok(css.includes('min-width: 1760px'))
  assert.ok(css.includes('min-width: 1480px'))
  assert.ok(css.includes('min-width: 1221px'))
  assert.ok(css.includes('max-width: 1220px'))
  assert.ok(css.includes('.rail-right'))
})

test('Stage 4: pure helpers — uptime, active tasks, honest mic signal', async () => {
  const mod = await import('../src/ui/layout/intel-helpers.ts')
  assert.equal(mod.formatUptime(null), '—')
  assert.equal(mod.formatUptime(-5), '—')
  assert.equal(mod.formatUptime(95), '1m 35s')
  assert.equal(mod.formatUptime(3665), '1h 1m')
  assert.equal(mod.formatUptime(90061), '1d 1h 1m')

  const tasks = mod.deriveActiveTasks([
    { id: '1', role: 'user', text: 'a', status: 'requested' },
    { id: '2', role: 'jarvis', text: 'b', status: 'completed' },
    { id: '3', role: 'jarvis', text: 'c', status: 'running' },
    { id: '4', role: 'jarvis', text: 'd', status: 'verified', verified: true },
  ])
  assert.deepEqual(tasks.map((t) => t.id), ['1', '3'])

  // Mic signal MUST be strictly 0 when microphone is NOT live
  const inactive = mod.deriveMicIntel(
    {
      state: 'IDLE',
      sessionActive: false,
      manualStopLatch: true,
      sessionGen: 0,
      lastError: null,
      mic: { active: false, label: 'Default - Realtek', permissionState: 'granted' },
    },
    0.85,
  )
  assert.equal(inactive.live, false)
  assert.equal(inactive.signal, 0)
  assert.equal(inactive.deviceLabel, 'Realtek')

  const active = mod.deriveMicIntel(
    {
      state: 'LISTENING',
      sessionActive: true,
      manualStopLatch: false,
      sessionGen: 1,
      lastError: null,
      mic: { active: true, label: 'Default - Realtek', permissionState: 'granted' },
    },
    0.64,
  )
  assert.equal(active.live, true)
  assert.equal(active.signal, 0.64)
})

test('Stage 4: ActivityFeed merges notifications + turns, deduplicates, separates completed vs verified, enforces untrusted', async () => {
  const { buildActivityEvents, filterActivityEvents } = await import('../src/ui/layout/intel-helpers.ts')
  const events = buildActivityEvents(
    [
      { id: 't1', role: 'jarvis', text: 'Done unverified', status: 'completed', verified: false, timestamp: 100 },
      { id: 't2', role: 'jarvis', text: 'Inflated check', status: 'verified', verified: false, timestamp: 200 },
      { id: 't3', role: 'jarvis', text: 'Verified check', status: 'verified', verified: true, timestamp: 300 },
      { id: 't4', role: 'jarvis', text: 'Cancelled run', status: 'cancelled', verified: false, timestamp: 400 },
    ],
    [
      { id: 'n1', timestamp: 500, source: 'telegram', severity: 'warning', title: 'External alert', message: '<script>alert(1)</script>', read: false, untrusted: true },
      { id: 'n1', timestamp: 500, source: 'telegram', severity: 'warning', title: 'Dup alert', message: 'dup', read: false, untrusted: true },
    ],
  )

  // Duplicate notification id 'n1' collapsed
  assert.equal(events.filter((e) => e.id === 'n1').length, 1)
  const ext = events.find((e) => e.id === 'n1')
  assert.equal(ext.untrusted, true)
  assert.equal(ext.read, false)
  assert.equal(ext.message, '<script>alert(1)</script>')

  // Honest completed vs verified distinction (verified=false MUST downgrade 'verified' -> 'completed')
  assert.equal(events.find((e) => e.id === 'turn-ev:t1:completed').status, 'completed')
  assert.equal(events.find((e) => e.id === 'turn-ev:t2:verified').status, 'completed')
  assert.equal(events.find((e) => e.id === 'turn-ev:t2:verified').verified, false)
  assert.equal(events.find((e) => e.id === 'turn-ev:t3:verified').status, 'verified')
  assert.equal(events.find((e) => e.id === 'turn-ev:t3:verified').verified, true)
  assert.equal(events.find((e) => e.id === 'turn-ev:t4:cancelled').severity, 'warning')

  // Filtering
  assert.equal(filterActivityEvents(events, 'warning', 'all').length, 2)
  assert.equal(filterActivityEvents(events, 'all', 'telegram').length, 1)
  assert.equal(filterActivityEvents(events, 'error', 'all').length, 0)
})

test('Stage 4: i18n intel keys exist symmetrically across uz-Latn, uz-Cyrl, and en', async () => {
  const { uiStrings } = await import('../src/lib/i18n.ts')
  const keys = (obj) => Object.keys(obj).sort()
  const latn = uiStrings('uz-Latn').intel
  const cyrl = uiStrings('uz-Cyrl').intel
  const en = uiStrings('en').intel

  assert.deepEqual(keys(latn), keys(cyrl))
  assert.deepEqual(keys(latn), keys(en))
  assert.deepEqual(keys(latn.sections), keys(cyrl.sections))
  assert.deepEqual(keys(latn.sections), keys(en.sections))
  assert.deepEqual(keys(latn.labels), keys(cyrl.labels))
  assert.deepEqual(keys(latn.labels), keys(en.labels))
  assert.deepEqual(keys(latn.activity), keys(cyrl.activity))
  assert.deepEqual(keys(latn.activity), keys(en.activity))
})

test('Stage 4: fetchSystemTelemetry returns null honestly on unreachable Bridge', async () => {
  const { fetchSystemTelemetry } = await import('../src/lib/telemetry.ts')
  const ac = new AbortController()
  const res = await fetchSystemTelemetry('http://127.0.0.1:1', ac.signal)
  assert.equal(res, null)
})
