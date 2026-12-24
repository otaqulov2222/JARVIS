/**
 * Typed frontend data contract for GET /system/telemetry (Stage 1).
 *
 * Honesty invariant:
 *   - Every measurement may be `null` when unavailable.
 *   - Never fabricates fallback CPU, RAM, or C: disk values.
 *   - Zero Vite/browser-only imports so contract tests run cleanly under Node.
 */

export type CpuTelemetry = {
  usagePct: number | null
  cores: number | null
  sampleWindowMs: number | null
}

export type RamTelemetry = {
  totalBytes: number | null
  usedBytes: number | null
  availableBytes: number | null
  totalGB: number | null
  usedGB: number | null
  availableGB: number | null
  usedPct: number | null
}

export type DiskTelemetry = {
  drive: string
  totalBytes: number | null
  freeBytes: number | null
  usedBytes: number | null
  totalGB: number | null
  freeGB: number | null
  usedGB: number | null
  usedPct: number | null
  error?: string
}

export type SystemTelemetry = {
  schemaVersion: 1
  source: 'node-native'
  readOnly: true
  cpu: CpuTelemetry
  ram: RamTelemetry
  disk: DiskTelemetry
  uptimeSec: number | null
  measuredAt: string
  cached: boolean
  ageMs: number
}

const isNumOrNull = (v: unknown): v is number | null =>
  v === null || (typeof v === 'number' && Number.isFinite(v))

/**
 * Runtime schema validator matching `bridge/windows/system-telemetry.mjs`.
 */
export function isValidSystemTelemetry(raw: unknown): raw is SystemTelemetry {
  if (!raw || typeof raw !== 'object') return false
  const p = raw as Partial<SystemTelemetry>
  if (p.schemaVersion !== 1 || p.source !== 'node-native' || p.readOnly !== true) return false
  if (!p.cpu || !isNumOrNull(p.cpu.usagePct) || !isNumOrNull(p.cpu.cores)) return false
  if (p.cpu.usagePct !== null && (p.cpu.usagePct < 0 || p.cpu.usagePct > 100)) return false
  if (!p.ram || !isNumOrNull(p.ram.totalBytes) || !isNumOrNull(p.ram.usedBytes) || !isNumOrNull(p.ram.availableBytes)) {
    return false
  }
  if (!p.disk || typeof p.disk.drive !== 'string' || !isNumOrNull(p.disk.totalBytes) || !isNumOrNull(p.disk.freeBytes) || !isNumOrNull(p.disk.usedPct)) {
    return false
  }
  if (!isNumOrNull(p.uptimeSec)) return false
  if (typeof p.measuredAt !== 'string' || !p.measuredAt) return false
  return true
}

/**
 * Fetch real read-only telemetry from local Bridge (`GET /system/telemetry`).
 * Returns `null` on network/schema error instead of inventing numbers.
 */
export async function fetchSystemTelemetry(
  baseUrl = 'http://127.0.0.1:8787',
  signal?: AbortSignal,
): Promise<SystemTelemetry | null> {
  try {
    const cleanBase = baseUrl.replace(/\/+$/, '')
    const res = await fetch(`${cleanBase}/system/telemetry`, {
      method: 'GET',
      cache: 'no-store',
      signal,
    })
    if (!res.ok) return null
    const data: unknown = await res.json()
    return isValidSystemTelemetry(data) ? data : null
  } catch {
    return null
  }
}
