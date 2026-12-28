/**
 * Free, zero-API-key, read-only real internet speed measurement
 * via Cloudflare's public speedtest endpoints (`speed.cloudflare.com`).
 *
 * Security invariants:
 *   - Strict HTTPS allowlist (`speed.cloudflare.com` only).
 *   - Zero shell/PowerShell calls, zero extra packages, zero fabricated metrics.
 *   - Bounded timeouts and AbortSignal cancellation support.
 */

export const ALLOWED_SPEEDTEST_HOSTS = new Set(['speed.cloudflare.com'])
export const SPEEDTEST_DOWN_URL = 'https://speed.cloudflare.com/__down'
export const SPEEDTEST_UP_URL = 'https://speed.cloudflare.com/__up'
export const DEFAULT_SPEEDTEST_TIMEOUT_MS = 10_000
export const DEFAULT_DOWNLOAD_BYTES = 5_000_000
export const DEFAULT_UPLOAD_BYTES = 1_000_000

export function isAllowedSpeedtestUrl(rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl ?? ''))
  } catch {
    return false
  }
  if (u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  return ALLOWED_SPEEDTEST_HOSTS.has(u.hostname.toLowerCase())
}

export function classifySpeedQualityUz(downloadMbps) {
  const n = Number(downloadMbps)
  if (!Number.isFinite(n) || n <= 0) return null
  if (n >= 100) return 'juda yuqori'
  if (n >= 25) return 'yaxshi'
  if (n >= 10) return 'o‘rtacha'
  return 'past'
}

function makeTimeoutSignal(timeoutMs, externalSignal) {
  const tSig = AbortSignal.timeout(timeoutMs)
  if (externalSignal && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([tSig, externalSignal])
  }
  return externalSignal || tSig
}

/**
 * Measure actual warm RTT ping (ms), download speed (Mbps), and upload speed (Mbps).
 */
export async function fetchInternetSpeed({
  downloadBytes = DEFAULT_DOWNLOAD_BYTES,
  uploadBytes = DEFAULT_UPLOAD_BYTES,
  timeoutMs = DEFAULT_SPEEDTEST_TIMEOUT_MS,
  signal = undefined,
  fetchFn = null,
} = {}) {
  const downPingUrl = `${SPEEDTEST_DOWN_URL}?bytes=0`
  const downUrl = `${SPEEDTEST_DOWN_URL}?bytes=${downloadBytes}`
  if (
    !isAllowedSpeedtestUrl(downPingUrl) ||
    !isAllowedSpeedtestUrl(downUrl) ||
    !isAllowedSpeedtestUrl(SPEEDTEST_UP_URL)
  ) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: 'blocked_host',
      error: 'Tezlik sinovi manzili bloklandi.',
    }
  }

  const doFetch = fetchFn ?? ((url, opts) => fetch(url, opts))
  const sig = makeTimeoutSignal(timeoutMs, signal)

  try {
    // 1. Warm RTT ping (discard cold TLS handshake sample)
    const warmPings = []
    for (let i = 0; i < 4; i++) {
      const t0 = performance.now()
      const r = await doFetch(downPingUrl, { method: 'GET', cache: 'no-store', signal: sig })
      if (!r.ok) throw new Error(`Ping HTTP ${r.status}`)
      await r.arrayBuffer()
      const elapsed = Math.round(performance.now() - t0)
      if (i > 0) warmPings.push(elapsed)
    }
    const pingMs = warmPings.length > 0 ? Math.min(...warmPings) : null

    // 2. Download throughput
    const dStart = performance.now()
    const dRes = await doFetch(downUrl, { method: 'GET', cache: 'no-store', signal: sig })
    if (!dRes.ok) throw new Error(`Download HTTP ${dRes.status}`)
    const dBuf = await dRes.arrayBuffer()
    const dSec = Math.max(0.001, (performance.now() - dStart) / 1000)
    const actualDownBytes = dBuf.byteLength
    if (actualDownBytes <= 0) {
      throw new Error('Download payload empty')
    }
    const downloadMbps = Number(((actualDownBytes * 8) / 1e6 / dSec).toFixed(1))

    // 3. Upload throughput (best effort: do not fail verified download if upload is blocked)
    let uploadMbps = null
    let uploadBytesSent = 0
    if (uploadBytes > 0) {
      try {
        const payload = new Uint8Array(uploadBytes)
        const uStart = performance.now()
        const uRes = await doFetch(SPEEDTEST_UP_URL, {
          method: 'POST',
          body: payload,
          cache: 'no-store',
          signal: sig,
        })
        if (uRes.ok) {
          await uRes.arrayBuffer()
          const uSec = Math.max(0.001, (performance.now() - uStart) / 1000)
          uploadMbps = Number(((payload.byteLength * 8) / 1e6 / uSec).toFixed(1))
          uploadBytesSent = payload.byteLength
        }
      } catch {
        uploadMbps = null
      }
    }

    return {
      ok: true,
      verified: true,
      state: 'verified',
      source: 'Cloudflare',
      pingMs,
      downloadMbps,
      uploadMbps,
      downloadBytes: actualDownBytes,
      uploadBytes: uploadBytesSent,
      qualityUz: classifySpeedQualityUz(downloadMbps),
      measuredAt: new Date().toISOString(),
    }
  } catch (err) {
    const aborted = signal?.aborted || err?.name === 'AbortError' || err?.name === 'TimeoutError'
    return {
      ok: false,
      verified: false,
      state: aborted ? 'timeout' : 'failed',
      code: aborted ? 'speedtest_timeout' : 'speedtest_unavailable',
      error: aborted
        ? 'Internet tezligini o‘lchash vaqti tugadi.'
        : 'Hozir internet tezligini o‘lchab bo‘lmadi (tarmoq uzilgan yoki server javob bermadi).',
      detail: String(err?.message ?? err).slice(0, 120),
    }
  }
}
