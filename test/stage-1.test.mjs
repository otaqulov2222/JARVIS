import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { useStore, MAX_NOTIFICATIONS } from '../src/store.ts'
import { uiStrings } from '../src/lib/i18n.ts'
import { isValidSystemTelemetry } from '../src/lib/telemetry.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

function collectKeys(obj, prefix = '') {
  const keys = []
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectKeys(v, path))
    } else {
      keys.push(path)
    }
  }
  return keys.sort()
}

describe('Stage 1 — Design Tokens & Orb Preservation', () => {
  it('defines complete token system including 1920x1080 layout vars, focus ring, and z-index layers', () => {
    const css = readFileSync(join(ROOT, 'src', 'styles', 'tokens.css'), 'utf8')
    for (const token of [
      '--jarvis-cyan:',
      '--jarvis-bg:',
      '--surface-panel:',
      '--text-primary:',
      '--status-ok:',
      '--status-warn:',
      '--status-danger:',
      '--font-display:',
      '--font-body:',
      '--font-mono:',
      '--space-4:',
      '--radius-md:',
      '--focus-ring:',
      '--dur-normal:',
      '--z-scene:',
      '--z-modal:',
      '--layout-left-w:',
      '--layout-right-w:',
      'prefers-reduced-motion',
    ]) {
      assert.match(css, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `Missing token ${token}`)
    }
    const main = readFileSync(join(ROOT, 'src', 'main.tsx'), 'utf8')
    assert.match(main, /import '\.\/styles\/tokens\.css'/)
  })
})

describe('Stage 1 — Store Model, Duplicate Protection & Notification Lifecycle', () => {
  it('stores canonical Turn metadata, rejects duplicate IDs/responses, preserves ordering, and updates cleanly', () => {
    useStore.getState().clearScreen('transcript')

    useStore.getState().pushTurn({
      id: 'u1',
      messageId: 'msg_u1',
      taskId: 't1',
      role: 'user',
      text: 'Salom JARVIS',
      rawTranscript: 'salom jarviz',
      normalizedTranscript: 'Salom JARVIS',
      timestamp: 200,
      status: 'requested',
      source: 'voice',
    })
    // Out-of-order earlier message must sort chronologically
    useStore.getState().pushTurn({
      id: 'u0',
      role: 'user',
      text: 'Birinchi',
      timestamp: 100,
    })
    // Duplicate id MUST be ignored
    useStore.getState().pushTurn({
      id: 'u1',
      role: 'user',
      text: 'Duplicate attempt',
      timestamp: 300,
    })
    // Assistant response #1
    useStore.getState().pushTurn({
      id: 'a1',
      taskId: 't1',
      role: 'jarvis',
      text: 'Salom. Qanday yordam beray?',
      timestamp: 400,
      status: 'completed',
      source: 'local-fast',
      verified: false,
    })
    // Duplicate assistant response with DIFFERENT id for same taskId & identical content MUST be suppressed!
    useStore.getState().pushTurn({
      id: 'a1_dup',
      taskId: 't1',
      role: 'jarvis',
      text: 'Salom. Qanday yordam beray?',
      timestamp: 450,
      status: 'completed',
      source: 'local-fast',
    })

    const turns = useStore.getState().turns
    assert.equal(turns.length, 3)
    assert.deepEqual(turns.map((t) => t.id), ['u0', 'u1', 'a1'])
    assert.equal(turns[1].rawTranscript, 'salom jarviz')
    assert.equal(turns[1].normalizedTranscript, 'Salom JARVIS')
    assert.equal(turns[2].verified, false)

    useStore.getState().updateTurn('a1', { status: 'verified', verified: true })
    const updated = useStore.getState().turns.find((t) => t.id === 'a1')
    assert.equal(updated?.status, 'verified')
    assert.equal(updated?.verified, true)
  })

  it('bounds notification history, deduplicates, marks read, clears, and flags untrusted=true', () => {
    useStore.getState().clearNotifications()
    useStore.getState().pushNotification({
      id: 'n1',
      timestamp: 1000,
      source: 'telegram',
      severity: 'info',
      title: 'Test',
      message: 'Xabar',
      read: false,
    })
    // Duplicate notification id ignored
    useStore.getState().pushNotification({
      id: 'n1',
      timestamp: 1001,
      source: 'telegram',
      severity: 'info',
      title: 'Dup',
      message: 'Dup',
      read: false,
    })
    assert.equal(useStore.getState().notifications.length, 1)
    assert.equal(useStore.getState().notifications[0].untrusted, true)
    assert.equal(useStore.getState().notifications[0].read, false)

    useStore.getState().markNotificationRead('n1')
    assert.equal(useStore.getState().notifications[0].read, true)

    // Verify bounded ring cap
    for (let i = 0; i < MAX_NOTIFICATIONS + 20; i++) {
      useStore.getState().pushNotification({
        id: `cap_${i}`,
        timestamp: 2000 + i,
        source: 'system',
        severity: 'info',
        title: `T${i}`,
        message: `M${i}`,
        read: false,
      })
    }
    assert.equal(useStore.getState().notifications.length, MAX_NOTIFICATIONS)
    useStore.getState().markAllNotificationsRead()
    assert.equal(useStore.getState().notifications.every((n) => n.read), true)
    useStore.getState().clearNotifications()
    assert.equal(useStore.getState().notifications.length, 0)
  })
})

describe('Stage 1 — i18n Key Parity & Fallback', () => {
  it('maintains identical key sets across uz-Latn, uz-Cyrl, and en', () => {
    const lat = collectKeys(uiStrings('uz-Latn'))
    const cyr = collectKeys(uiStrings('uz-Cyrl'))
    const en = collectKeys(uiStrings('en'))
    const auto = collectKeys(uiStrings('auto'))

    assert.deepEqual(cyr, lat, 'uz-Cyrl keys must match uz-Latn')
    assert.deepEqual(en, lat, 'en keys must match uz-Latn')
    assert.deepEqual(auto, lat, 'auto must fall back cleanly to uz-Latn')
    assert.ok(uiStrings('uz-Latn').taskStates.verified)
    assert.ok(uiStrings('uz-Latn').voiceStates.LISTENING)
    assert.ok(uiStrings('uz-Latn').telemetry.diskC)
    assert.ok(uiStrings('uz-Latn').notifications.untrustedTag)
  })
})

describe('Stage 1 — Telemetry Data Contract Validation', () => {
  it('accepts valid live & null telemetry payloads and rejects invalid values', () => {
    const valid = {
      schemaVersion: 1,
      source: 'node-native',
      readOnly: true,
      cpu: { usagePct: 5.27, cores: 36, sampleWindowMs: 2008 },
      ram: { totalBytes: 1000, usedBytes: 300, availableBytes: 700, totalGB: 1, usedGB: 0.3, availableGB: 0.7, usedPct: 30 },
      disk: { drive: 'C:\\', totalBytes: 2000, freeBytes: 900, usedBytes: 1100, totalGB: 2, freeGB: 0.9, usedGB: 1.1, usedPct: 55 },
      uptimeSec: 1234,
      measuredAt: '2026-12-24T07:23:01.380Z',
      cached: true,
      ageMs: 100,
    }
    assert.equal(isValidSystemTelemetry(valid), true)

    const withNulls = {
      ...valid,
      cpu: { usagePct: null, cores: 36, sampleWindowMs: null },
      ram: { totalBytes: null, usedBytes: null, availableBytes: null, totalGB: null, usedGB: null, availableGB: null, usedPct: null },
      disk: { drive: 'C:\\', totalBytes: null, freeBytes: null, usedBytes: null, totalGB: null, freeGB: null, usedGB: null, usedPct: null },
      uptimeSec: null,
    }
    assert.equal(isValidSystemTelemetry(withNulls), true)

    assert.equal(isValidSystemTelemetry({ ...valid, cpu: { usagePct: 150, cores: 36, sampleWindowMs: 100 } }), false)
    assert.equal(isValidSystemTelemetry({ ...valid, schemaVersion: 2 }), false)
    assert.equal(isValidSystemTelemetry(null), false)
  })
})
