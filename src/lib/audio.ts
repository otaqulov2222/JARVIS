/**
 * Managed microphone stream, device enumeration, local RMS meter, and real
 * resource cleanup.
 *
 * Guarantees:
 *   - Supports explicit audio input device selection (`deviceId`).
 *   - Confirms `track.readyState === 'live'` before reporting active capture.
 *   - `releaseMic()` stops ALL MediaStreamTracks and closes AudioContext so the
 *     OS microphone indicator actually turns OFF.
 *   - Provides a local-only microphone test (`runLocalMicTest`) that measures
 *     peak/RMS strictly in browser memory without calling Whisper/STT.
 */

export type MicDeviceInfo = {
  deviceId: string
  label: string
}

export type ActiveMicInfo = {
  active: boolean
  deviceId: string
  label: string
  readyState: string
  sampleRate: number
  channelCount: number
  permissionState: string
  echoCancellation: boolean | null
  noiseSuppression: boolean | null
  autoGainControl: boolean | null
  latencyMs: number | null
  channelCountCap: { min: number; max: number } | null
  sampleRateCap: { min: number; max: number } | null
  isHardwareArray: boolean
  capabilitiesSupported: boolean
}

let stream: MediaStream | null = null
let activeDeviceId = ''
let ctx: AudioContext | null = null
let srcNode: MediaStreamAudioSourceNode | null = null
let analyser: AnalyserNode | null = null
let buf: Uint8Array | null = null
let timeBuf: Float32Array<ArrayBuffer> | null = null
let permissionState = 'unknown'

export async function queryMicPermission(): Promise<string> {
  try {
    const perm = await navigator.permissions?.query({ name: 'microphone' as PermissionName })
    if (perm) {
      permissionState = perm.state
      return perm.state
    }
  } catch {
    /* unsupported in some browsers */
  }
  return permissionState
}

export async function listAudioInputs(): Promise<MicDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return []
  const devices = await navigator.mediaDevices.enumerateDevices()
  return devices
    .filter((d) => d.kind === 'audioinput')
    .map((d, idx) => ({
      deviceId: d.deviceId,
      label: d.label || `Mikrofon #${idx + 1}`,
    }))
}

export function hasLiveMicTrack(): boolean {
  if (!stream) return false
  return stream.getAudioTracks().some((t) => t.readyState === 'live')
}

export function getActiveMicInfo(): ActiveMicInfo {
  const track = stream?.getAudioTracks()[0] ?? null
  const settings = (track?.getSettings?.() ?? {}) as MediaTrackSettings & { latency?: number }
  const hasCapsFn = typeof track?.getCapabilities === 'function'
  let chMin: number | null = null
  let chMax: number | null = null
  let srMin: number | null = null
  let srMax: number | null = null
  let capabilitiesSupported = false
  if (hasCapsFn && track) {
    try {
      const caps = track.getCapabilities() as MediaTrackCapabilities & {
        channelCount?: { min?: number; max?: number }
        sampleRate?: { min?: number; max?: number }
      }
      capabilitiesSupported = Boolean(caps)
      chMin = typeof caps?.channelCount?.min === 'number' ? caps.channelCount.min : null
      chMax = typeof caps?.channelCount?.max === 'number' ? caps.channelCount.max : null
      srMin = typeof caps?.sampleRate?.min === 'number' ? caps.sampleRate.min : null
      srMax = typeof caps?.sampleRate?.max === 'number' ? caps.sampleRate.max : null
    } catch {
      capabilitiesSupported = false
    }
  }
  const chCount = Number(settings.channelCount ?? 0)
  return {
    active: Boolean(track && track.readyState === 'live'),
    deviceId: settings.deviceId ?? activeDeviceId,
    label: track?.label ?? '',
    readyState: track?.readyState ?? 'none',
    sampleRate: Number(settings.sampleRate ?? ctx?.sampleRate ?? 0),
    channelCount: chCount,
    permissionState,
    echoCancellation: typeof settings.echoCancellation === 'boolean' ? settings.echoCancellation : null,
    noiseSuppression: typeof settings.noiseSuppression === 'boolean' ? settings.noiseSuppression : null,
    autoGainControl: typeof settings.autoGainControl === 'boolean' ? settings.autoGainControl : null,
    latencyMs: typeof settings.latency === 'number' ? Number((settings.latency * 1000).toFixed(1)) : null,
    channelCountCap: chMin !== null && chMax !== null ? { min: chMin, max: chMax } : null,
    sampleRateCap: srMin !== null && srMax !== null ? { min: srMin, max: srMax } : null,
    // Honesty invariant: never infer microphone array from device name!
    isHardwareArray: chCount > 2 || (chMax !== null && chMax > 2),
    capabilitiesSupported,
  }
}

export async function getMic(deviceId?: string): Promise<MediaStream> {
  const wantId = deviceId ?? activeDeviceId
  if (stream && hasLiveMicTrack() && (!wantId || getActiveMicInfo().deviceId === wantId)) {
    return stream
  }
  // Cleanly release any dead or previously selected stream first.
  releaseMic()

  const audioConstraint: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    ...(wantId ? { deviceId: { exact: wantId } } : {}),
  }

  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotAllowedError') {
      permissionState = 'denied'
    }
    throw err
  }
  permissionState = 'granted'
  const track = stream.getAudioTracks()[0]
  if (!track || track.readyState !== 'live') {
    releaseMic()
    throw new Error("Mikrofon treki faol emas (readyState != live).")
  }
  activeDeviceId = track.getSettings?.().deviceId ?? wantId ?? ''
  return stream
}

export async function startAnalyser(deviceId?: string): Promise<void> {
  const s = await getMic(deviceId)
  if (analyser && ctx && ctx.state !== 'closed') {
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    return
  }
  ctx = new AudioContext()
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
  srcNode = ctx.createMediaStreamSource(s)
  analyser = ctx.createAnalyser()
  analyser.fftSize = 512
  analyser.smoothingTimeConstant = 0.65
  srcNode.connect(analyser)
  buf = new Uint8Array(analyser.frequencyBinCount)
  timeBuf = new Float32Array(analyser.fftSize)
}

/** Fully stop ALL MediaStreamTracks and close AudioContext so OS mic turns OFF. */
export function releaseMic(): void {
  if (srcNode) {
    try {
      srcNode.disconnect()
    } catch {
      /* noop */
    }
    srcNode = null
  }
  analyser = null
  buf = null
  timeBuf = null
  if (ctx) {
    try {
      void ctx.close()
    } catch {
      /* noop */
    }
    ctx = null
  }
  if (stream) {
    for (const track of stream.getTracks()) {
      try {
        track.stop()
      } catch {
        /* noop */
      }
    }
    stream = null
  }
}

/** 0..1 loudness. Returns 0 whenever mic track is NOT live. */
export function micLevel(): number {
  if (!analyser || !buf || !hasLiveMicTrack()) return 0
  analyser.getByteFrequencyData(buf as Uint8Array<ArrayBuffer>)
  let sum = 0
  for (let i = 4; i < buf.length; i++) sum += buf[i]
  const avg = sum / (buf.length - 4) / 255
  return Math.min(1, avg * 3.2)
}

/** Real waveform RMS (0..1) for diagnostics. */
export function micRms(): number {
  if (!analyser || !timeBuf || !hasLiveMicTrack()) return 0
  analyser.getFloatTimeDomainData(timeBuf)
  let sum = 0
  for (let i = 0; i < timeBuf.length; i++) sum += timeBuf[i] * timeBuf[i]
  return Math.sqrt(sum / timeBuf.length)
}

/** Local-only microphone hardware test (never sends audio to STT/cloud). */
export async function runLocalMicTest(
  durationMs = 1800,
  deviceId?: string,
): Promise<{ peak: number; rms: number; sampleRate: number; channelCount: number; label: string; ok: boolean; note: string }> {
  const wasActive = hasLiveMicTrack()
  await startAnalyser(deviceId)
  const info = getActiveMicInfo()
  let maxPeak = 0
  let sumRms = 0
  let samples = 0
  const started = Date.now()
  await new Promise<void>((resolve) => {
    const id = setInterval(() => {
      if (analyser && timeBuf) {
        analyser.getFloatTimeDomainData(timeBuf)
        let sq = 0
        for (let i = 0; i < timeBuf.length; i++) {
          const a = Math.abs(timeBuf[i])
          if (a > maxPeak) maxPeak = a
          sq += timeBuf[i] * timeBuf[i]
        }
        sumRms += Math.sqrt(sq / timeBuf.length)
        samples++
      }
      if (Date.now() - started >= durationMs) {
        clearInterval(id)
        resolve()
      }
    }, 60)
  })
  if (!wasActive) releaseMic()
  const avgRms = samples ? sumRms / samples : 0
  const ok = maxPeak >= 0.02
  return {
    peak: Number(maxPeak.toFixed(4)),
    rms: Number(avgRms.toFixed(4)),
    sampleRate: info.sampleRate,
    channelCount: info.channelCount,
    label: info.label,
    ok,
    note: ok
      ? 'Mikrofon signali aniqlandi (local test PASS).'
      : 'Signal juda past yoki mikrofon jim. Qurilma va ovoz balandligini tekshiring.',
  }
}

/** Analyser fed from an <audio> element, so the orb reacts while JARVIS talks. */
export function attachOutputAnalyser(el: HTMLAudioElement): () => number {
  const c = new AudioContext()
  const src = c.createMediaElementSource(el)
  const a = c.createAnalyser()
  a.fftSize = 512
  a.smoothingTimeConstant = 0.7
  src.connect(a)
  a.connect(c.destination)
  const b = new Uint8Array(a.frequencyBinCount)
  return () => {
    a.getByteFrequencyData(b as Uint8Array<ArrayBuffer>)
    let sum = 0
    for (let i = 2; i < b.length; i++) sum += b[i]
    return Math.min(1, ((sum / (b.length - 2) / 255) * 3))
  }
}
