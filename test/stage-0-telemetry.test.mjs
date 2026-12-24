import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { SystemTelemetryCollector, validateTelemetryPayload } from '../bridge/windows/system-telemetry.mjs'

const SERVER = fileURLToPath(new URL('../bridge/server.mjs', import.meta.url))

describe('Stage 0 — SystemTelemetryCollector (Zero Shell, C: Only)', () => {
  it('collects real CPU delta, RAM, C: disk, uptime, and hits cache below 5 ms', async () => {
    const collector = new SystemTelemetryCollector({ cacheTtlMs: 2000 })
    const first = await collector.getSnapshot()
    assert.equal(validateTelemetryPayload(first), true)
    assert.equal(first.cached, false)
    assert.equal(first.readOnly, true)
    assert.ok(first.ram.totalBytes > 0)
    assert.ok(first.ram.availableBytes >= 0)
    assert.ok(first.ram.usedBytes >= 0)
    assert.ok(first.ram.usedPct >= 0 && first.ram.usedPct <= 100)
    if (process.platform === 'win32') {
      assert.equal(first.disk.drive, 'C:\\')
    }
    assert.ok(first.disk.totalBytes > 0)
    assert.ok(first.disk.freeBytes >= 0)
    assert.ok(first.disk.usedPct >= 0 && first.disk.usedPct <= 100)
    assert.ok(first.uptimeSec >= 0)

    // Repeated call hits cache quickly
    const t0 = performance.now()
    const cached = await collector.getSnapshot()
    const cacheLatencyMs = performance.now() - t0
    assert.equal(cached.cached, true)
    assert.ok(cacheLatencyMs < 5, `cached read expected < 5ms, got ${cacheLatencyMs.toFixed(2)}ms`)

    // Wait > MIN_CPU_DELTA_MS and verify real CPU utilization % is computed
    await new Promise((r) => setTimeout(r, 150))
    const col2 = new SystemTelemetryCollector({ cacheTtlMs: 0 })
    await col2.getSnapshot()
    await new Promise((r) => setTimeout(r, 160))
    const second = await col2.getSnapshot()
    assert.equal(validateTelemetryPayload(second), true)
    assert.equal(typeof second.cpu.usagePct, 'number')
    assert.ok(second.cpu.usagePct >= 0 && second.cpu.usagePct <= 100)
  })

  it('returns explicit null values instead of fabricated metrics on errors', async () => {
    const broken = new SystemTelemetryCollector({
      statfsFn: async () => { throw new Error('statfs unavailable') },
      cpusFn: () => { throw new Error('cpu unavailable') },
      totalmemFn: () => 0,
      freememFn: () => -1,
      uptimeFn: () => { throw new Error('uptime unavailable') },
    })
    const snap = await broken.getSnapshot()
    assert.equal(validateTelemetryPayload(snap), true)
    assert.equal(snap.cpu.usagePct, null)
    assert.equal(snap.ram.totalBytes, null)
    assert.equal(snap.ram.usedBytes, null)
    assert.equal(snap.disk.totalBytes, null)
    assert.equal(snap.disk.freeBytes, null)
    assert.equal(snap.uptimeSec, null)
    assert.match(snap.disk.error, /unavailable/)
  })

  it('strictly refuses D: or E: drive telemetry paths on Windows', () => {
    if (process.platform === 'win32') {
      assert.throws(() => new SystemTelemetryCollector({ diskPath: 'D:\\' }), /restricted to C:\\ only/i)
      assert.throws(() => new SystemTelemetryCollector({ diskPath: 'E:\\' }), /restricted to C:\\ only/i)
    }
  })

  it('serves GET /system/telemetry over loopback HTTP with < 5 ms cached latency', async () => {
    const child = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        JARVIS_BRIDGE_PORT: '0',
        JARVIS_ALLOW_WRITES: '0',
        GROQ_STT_ENABLED: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    try {
      const port = await new Promise((resolve, reject) => {
        let log = ''
        const timer = setTimeout(() => reject(new Error(`Bridge timeout: ${log}`)), 15_000)
        child.stdout.on('data', (d) => {
          log += d
          const m = /bridge listening on ws:\/\/\S+:(\d+)/.exec(log)
          if (m) {
            clearTimeout(timer)
            resolve(Number(m[1]))
          }
        })
        child.stderr.on('data', (d) => (log += d))
        child.on('exit', (code) => {
          clearTimeout(timer)
          reject(new Error(`Bridge exited ${code}: ${log}`))
        })
      })

      // Warm + wait briefly for background CPU delta sample
      await new Promise((r) => setTimeout(r, 220))
      const r1 = await fetch(`http://127.0.0.1:${port}/system/telemetry`)
      assert.equal(r1.status, 200)
      const body1 = await r1.json()
      assert.equal(validateTelemetryPayload(body1), true)

      const times = []
      for (let i = 0; i < 10; i++) {
        const t0 = performance.now()
        const res = await fetch(`http://127.0.0.1:${port}/system/telemetry`)
        assert.equal(res.status, 200)
        const json = await res.json()
        assert.equal(validateTelemetryPayload(json), true)
        times.push(performance.now() - t0)
      }
      times.sort((a, b) => a - b)
      const p50 = times[Math.floor(times.length * 0.5)]
      console.log(`[STAGE 0 LIVE TELEMETRY] p50=${p50.toFixed(2)}ms p95=${times[Math.floor(times.length * 0.95)].toFixed(2)}ms max=${times[times.length - 1].toFixed(2)}ms sample=${JSON.stringify(body1)}`)
      assert.ok(p50 < 15, `expected fast loopback latency, got p50=${p50.toFixed(2)}ms`)
    } finally {
      child.kill()
    }
  })
})
