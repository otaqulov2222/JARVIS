/**
 * Read-only local system telemetry collector (Stage 0 — UX/UI Redesign).
 *
 * Security & Performance invariants:
 *   - Uses strictly built-in Node.js APIs (`node:os`, `node:fs/promises`).
 *   - ZERO PowerShell / shell / child_process spawns.
 *   - Strictly `C:\` disk ONLY on Windows (NEVER accesses D: or E:).
 *   - Non-blocking async `statfs` + cached snapshots for `< 5 ms` GET latency.
 *   - Returns explicit `null` when a metric cannot be measured (never fabricates).
 */

import os from 'node:os'
import { statfs } from 'node:fs/promises'

const BYTES_PER_GB = 1024 ** 3
const DEFAULT_CACHE_TTL_MS = 2000
const MIN_CPU_DELTA_MS = 100
const TARGET_DISK_PATH = process.platform === 'win32' ? 'C:\\' : '/'

function round2(n) {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null
}

function snapshotCpuTimes(cpus) {
  let idle = 0
  let total = 0
  for (const cpu of cpus ?? []) {
    const t = cpu?.times
    if (!t) continue
    const sum = (t.user ?? 0) + (t.nice ?? 0) + (t.sys ?? 0) + (t.idle ?? 0) + (t.irq ?? 0)
    idle += t.idle ?? 0
    total += sum
  }
  return { idle, total, at: Date.now() }
}

/**
 * Validate a telemetry payload strictly matches the Stage 0 contract.
 */
export function validateTelemetryPayload(payload) {
  if (!payload || typeof payload !== 'object') return false
  if (payload.schemaVersion !== 1 || payload.source !== 'node-native') return false
  const hasNumOrNull = (v) => v === null || (typeof v === 'number' && Number.isFinite(v))
  if (!hasNumOrNull(payload.cpu?.usagePct)) return false
  if (payload.cpu?.usagePct !== null && (payload.cpu.usagePct < 0 || payload.cpu.usagePct > 100)) return false
  if (!hasNumOrNull(payload.ram?.totalBytes) || !hasNumOrNull(payload.ram?.usedBytes) || !hasNumOrNull(payload.ram?.availableBytes)) return false
  if (!hasNumOrNull(payload.disk?.totalBytes) || !hasNumOrNull(payload.disk?.freeBytes) || !hasNumOrNull(payload.disk?.usedPct)) return false
  if (payload.disk?.drive && !/^(C:\\|\/)$/i.test(payload.disk.drive)) return false
  if (!hasNumOrNull(payload.uptimeSec)) return false
  if (typeof payload.measuredAt !== 'string' || !payload.measuredAt) return false
  return true
}

export class SystemTelemetryCollector {
  constructor({
    cacheTtlMs = DEFAULT_CACHE_TTL_MS,
    diskPath = TARGET_DISK_PATH,
    statfsFn = statfs,
    cpusFn = os.cpus,
    totalmemFn = os.totalmem,
    freememFn = os.freemem,
    uptimeFn = os.uptime,
  } = {}) {
    // Hard safety guard on Windows: refuse any non-C: drive path!
    if (process.platform === 'win32' && !/^C:\\?$/i.test(String(diskPath))) {
      throw new Error(`Security policy violation: telemetry disk path restricted to C:\\ only (got "${diskPath}").`)
    }
    this.cacheTtlMs = cacheTtlMs
    this.diskPath = process.platform === 'win32' ? 'C:\\' : diskPath
    this.statfsFn = statfsFn
    this.cpusFn = cpusFn
    this.totalmemFn = totalmemFn
    this.freememFn = freememFn
    this.uptimeFn = uptimeFn

    this._prevCpu = null
    this._lastCpuPct = null
    this._lastSampleWindowMs = null
    this._cache = null
    this._cacheAt = 0
    this._inFlight = null
    this._timer = null

    // Capture baseline CPU counters immediately (zero blocking).
    try {
      this._prevCpu = snapshotCpuTimes(this.cpusFn())
    } catch {
      this._prevCpu = null
    }
  }

  /**
   * Optional background ticker (unref'd so it never keeps Node alive on exit).
   */
  startBackgroundPolling(intervalMs = DEFAULT_CACHE_TTL_MS) {
    if (this._timer) return
    this._timer = setInterval(() => {
      void this._refresh().catch(() => {})
    }, Math.max(500, intervalMs))
    this._timer.unref?.()
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer)
      this._timer = null
    }
  }

  _sampleCpu() {
    try {
      const list = this.cpusFn()
      const curr = snapshotCpuTimes(list)
      const cores = Array.isArray(list) ? list.length : null
      if (this._prevCpu && curr.at - this._prevCpu.at >= MIN_CPU_DELTA_MS) {
        const dTotal = curr.total - this._prevCpu.total
        const dIdle = curr.idle - this._prevCpu.idle
        if (dTotal > 0) {
          const pct = Math.min(100, Math.max(0, ((dTotal - dIdle) / dTotal) * 100))
          this._lastCpuPct = round2(pct)
          this._lastSampleWindowMs = curr.at - this._prevCpu.at
          this._prevCpu = curr
        }
      } else if (!this._prevCpu) {
        this._prevCpu = curr
      }
      return {
        usagePct: this._lastCpuPct,
        cores,
        sampleWindowMs: this._lastSampleWindowMs,
      }
    } catch {
      return { usagePct: null, cores: null, sampleWindowMs: null }
    }
  }

  _sampleRam() {
    try {
      const total = this.totalmemFn()
      const free = this.freememFn()
      if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(free) || free < 0) {
        return {
          totalBytes: null,
          usedBytes: null,
          availableBytes: null,
          totalGB: null,
          usedGB: null,
          availableGB: null,
          usedPct: null,
        }
      }
      const used = Math.max(0, total - free)
      return {
        totalBytes: total,
        usedBytes: used,
        availableBytes: free,
        totalGB: round2(total / BYTES_PER_GB),
        usedGB: round2(used / BYTES_PER_GB),
        availableGB: round2(free / BYTES_PER_GB),
        usedPct: round2((used / total) * 100),
      }
    } catch {
      return {
        totalBytes: null,
        usedBytes: null,
        availableBytes: null,
        totalGB: null,
        usedGB: null,
        availableGB: null,
        usedPct: null,
      }
    }
  }

  async _sampleDisk() {
    try {
      const st = await this.statfsFn(this.diskPath)
      const bsize = Number(st?.bsize)
      const blocks = Number(st?.blocks)
      const bavail = Number(st?.bavail ?? st?.bfree)
      if (!Number.isFinite(bsize) || !Number.isFinite(blocks) || blocks <= 0 || !Number.isFinite(bavail)) {
        return {
          drive: this.diskPath,
          totalBytes: null,
          freeBytes: null,
          usedBytes: null,
          totalGB: null,
          freeGB: null,
          usedGB: null,
          usedPct: null,
          error: 'statfs returned invalid block counts',
        }
      }
      const total = blocks * bsize
      const free = Math.max(0, bavail * bsize)
      const used = Math.max(0, total - free)
      return {
        drive: this.diskPath,
        totalBytes: total,
        freeBytes: free,
        usedBytes: used,
        totalGB: round2(total / BYTES_PER_GB),
        freeGB: round2(free / BYTES_PER_GB),
        usedGB: round2(used / BYTES_PER_GB),
        usedPct: round2((used / total) * 100),
      }
    } catch (err) {
      return {
        drive: this.diskPath,
        totalBytes: null,
        freeBytes: null,
        usedBytes: null,
        totalGB: null,
        freeGB: null,
        usedGB: null,
        usedPct: null,
        error: err?.message ?? 'disk telemetry unavailable',
      }
    }
  }

  async _refresh() {
    if (this._inFlight) return this._inFlight
    this._inFlight = (async () => {
      const cpu = this._sampleCpu()
      const ram = this._sampleRam()
      const disk = await this._sampleDisk()
      let uptimeSec = null
      try {
        const up = this.uptimeFn()
        uptimeSec = Number.isFinite(up) ? Math.round(up) : null
      } catch {
        uptimeSec = null
      }
      const payload = {
        schemaVersion: 1,
        source: 'node-native',
        readOnly: true,
        cpu,
        ram,
        disk,
        uptimeSec,
        measuredAt: new Date().toISOString(),
      }
      this._cache = payload
      this._cacheAt = Date.now()
      return payload
    })().finally(() => {
      this._inFlight = null
    })
    return this._inFlight
  }

  async getSnapshot() {
    const now = Date.now()
    if (this._cache && now - this._cacheAt < this.cacheTtlMs) {
      return {
        ...this._cache,
        cached: true,
        ageMs: now - this._cacheAt,
      }
    }
    const fresh = await this._refresh()
    return {
      ...fresh,
      cached: false,
      ageMs: 0,
    }
  }
}

export const defaultSystemTelemetry = new SystemTelemetryCollector()
