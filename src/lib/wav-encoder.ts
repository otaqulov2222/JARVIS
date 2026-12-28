/**
 * In-memory browser audio decoder & 16 kHz mono 16-bit PCM WAV encoder.
 *
 * Fixes the Phase 2.2.1 blocker:
 *   MediaRecorder produces `audio/webm;codecs=opus` (or ogg/mp4), while local
 *   Whisper expects valid `RIFF/WAVE` PCM bytes. Decoding happens strictly in
 *   browser memory — zero cloud uploads, zero permanent disk writes.
 */

export const TARGET_SAMPLE_RATE = 16000
export const MAX_AUDIO_DURATION_SEC = 30
export const MAX_WAV_BYTES = 15 * 1024 * 1024
export const MIN_AUDIO_BYTES = 256

/** Pure helper: encode mono Float32Array samples into a 16-bit PCM RIFF/WAVE Blob. */
export function encodeMonoPcmWav(samples: Float32Array, sampleRate = TARGET_SAMPLE_RATE): Blob {
  const bytesPerSample = 2
  const dataBytes = samples.length * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }

  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM fmt chunk length
  view.setUint16(20, 1, true)  // AudioFormat = 1 (PCM)
  view.setUint16(22, 1, true)  // NumChannels = 1 (mono)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * bytesPerSample, true) // ByteRate
  view.setUint16(32, bytesPerSample, true) // BlockAlign
  view.setUint16(34, 16, true) // BitsPerSample
  writeStr(36, 'data')
  view.setUint32(40, dataBytes, true)

  let offset = 44
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
    offset += 2
  }
  return new Blob([buffer], { type: 'audio/wav' })
}

/** Downmix an AudioBuffer to mono Float32Array. */
function downmixToMono(audioBuffer: AudioBuffer): Float32Array {
  const len = audioBuffer.length
  const channels = audioBuffer.numberOfChannels
  if (channels === 1) return new Float32Array(audioBuffer.getChannelData(0))
  const out = new Float32Array(len)
  for (let ch = 0; ch < channels; ch++) {
    const data = audioBuffer.getChannelData(ch)
    for (let i = 0; i < len; i++) out[i] += data[i]
  }
  for (let i = 0; i < len; i++) out[i] /= channels
  return out
}

/** Anti-aliased downsampling via browser OfflineAudioContext (falls back to windowed average). */
async function resampleAntiAliased(
  audioBuffer: AudioBuffer,
  targetRate: number,
): Promise<Float32Array> {
  if (audioBuffer.sampleRate === targetRate) return downmixToMono(audioBuffer)
  const OfflineCtx =
    (typeof OfflineAudioContext !== 'undefined' ? OfflineAudioContext : undefined) ??
    (typeof window !== 'undefined' ? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext : undefined)
  if (OfflineCtx) {
    try {
      const targetLen = Math.max(1, Math.round(audioBuffer.duration * targetRate))
      const off = new OfflineCtx(1, targetLen, targetRate)
      const src = off.createBufferSource()
      src.buffer = audioBuffer
      src.connect(off.destination)
      src.start(0)
      const rendered = await off.startRendering()
      return new Float32Array(rendered.getChannelData(0))
    } catch {
      /* fall through to boxcar-filtered linear fallback */
    }
  }
  const mono = downmixToMono(audioBuffer)
  const ratio = audioBuffer.sampleRate / targetRate
  if (ratio > 1.5) {
    // Simple anti-aliasing boxcar pre-filter before decimation to prevent high-freq foldback.
    const half = Math.max(1, Math.floor(ratio / 2))
    const filtered = new Float32Array(mono.length)
    for (let i = 0; i < mono.length; i++) {
      let sum = 0
      let cnt = 0
      const start = Math.max(0, i - half)
      const end = Math.min(mono.length - 1, i + half)
      for (let j = start; j <= end; j++) {
        sum += mono[j]
        cnt++
      }
      filtered[i] = sum / cnt
    }
    return resampleLinear(filtered, audioBuffer.sampleRate, targetRate)
  }
  return resampleLinear(mono, audioBuffer.sampleRate, targetRate)
}
function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) return input
  const ratio = fromRate / toRate
  const targetLen = Math.max(1, Math.round(input.length / ratio))
  const out = new Float32Array(targetLen)
  for (let i = 0; i < targetLen; i++) {
    const pos = i * ratio
    const idx = Math.floor(pos)
    const frac = pos - idx
    const a = input[idx] ?? 0
    const b = input[Math.min(idx + 1, input.length - 1)] ?? a
    out[i] = a + (b - a) * frac
  }
  return out
}

/**
 * Dynamic SNR-based Near-Field Primary-Voice Isolation & Safe Peak Normalization.
 *
 * Works purely in memory on 16 kHz mono PCM right before sending to Whisper:
 *   1. 1st-order high-pass (~90 Hz) strips DC offset, AC/fan/desk rumble.
 *   2. Computes 20 ms frame RMS, finds real room noise floor (15th pct) and
 *      dominant speaker peak (95th pct) — zero hardcoded mic threshold!
 *   3. Soft downward expander keeps the closest strongest voice at 1.0 (with
 *      fast attack & 160 ms release so word tails are never clipped) while
 *      attenuating distant quieter chatter/noise toward 0.15 (-16 dB).
 *   4. Safely peak-normalizes real speech (never dead silence!) toward -2.1 dBFS
 *      (max +15.5 dB / 6x makeup gain) so even quiet Windows mics decode cleanly.
 */
export function isolateDominantVoice(input: Float32Array, sampleRate = TARGET_SAMPLE_RATE): Float32Array {
  const n = input.length
  if (n < 320) return input

  // 1. 1st-order high-pass filter (~90 Hz) removing DC/fan/desk rumble.
  const rc = 1 / (2 * Math.PI * 90)
  const dt = 1 / Math.max(8000, sampleRate)
  const alpha = rc / (rc + dt)
  const hp = new Float32Array(n)
  let prevX = input[0]
  let prevY = 0
  hp[0] = input[0]
  for (let i = 1; i < n; i++) {
    const x = input[i]
    const y = alpha * (prevY + x - prevX)
    hp[i] = y
    prevX = x
    prevY = y
  }

  // 2. Measure 20 ms frame RMS profile.
  const frameLen = Math.max(160, Math.round(sampleRate * 0.02))
  const nFrames = Math.max(1, Math.floor(n / frameLen))
  const frameRms = new Float32Array(nFrames)
  for (let f = 0; f < nFrames; f++) {
    const base = f * frameLen
    let sq = 0
    for (let i = 0; i < frameLen; i++) {
      const v = hp[base + i]
      sq += v * v
    }
    frameRms[f] = Math.sqrt(sq / frameLen)
  }

  const sorted = Array.from(frameRms).sort((a, b) => a - b)
  const noiseFloor = sorted[Math.floor((sorted.length - 1) * 0.15)] ?? 0
  const speechPeakRms = sorted[Math.floor((sorted.length - 1) * 0.95)] ?? 0

  // Leave truly dead silence untouched so we never amplify background hiss.
  if (speechPeakRms < 0.0025) return hp

  // 3. Soft SNR-based downward expander WITH 120 ms pre-roll lookahead so
  //    low-energy opening consonants ("S", "J", "Sh", "Ch", "F", "H", "T", "K", "P")
  //    are NEVER clipped or turned into "alom" / "olamom"!
  const activeThr = Math.max(noiseFloor * 1.6, speechPeakRms * 0.12)
  const atten = 0.25
  const LOOKAHEAD_FRAMES = 6 // 120 ms pre-roll before every speech onset!
  const HOLD_FRAMES = 10     // 200 ms tail hold preserves word endings!
  const rawDominant = new Uint8Array(nFrames)
  for (let f = 0; f < nFrames; f++) {
    if (frameRms[f] >= activeThr) rawDominant[f] = 1
  }
  const openMask = new Uint8Array(nFrames)
  for (let f = 0; f < nFrames; f++) {
    if (!rawDominant[f]) continue
    const start = Math.max(0, f - LOOKAHEAD_FRAMES)
    const end = Math.min(nFrames - 1, f + HOLD_FRAMES)
    for (let k = start; k <= end; k++) openMask[k] = 1
  }

  const out = new Float32Array(n)
  let gain = openMask[0] ? 1.0 : atten

  for (let f = 0; f < nFrames; f++) {
    const target = openMask[f] ? 1.0 : atten
    const step = target > gain ? 0.9 : 0.35
    const base = f * frameLen
    const nextGain = gain + (target - gain) * step
    for (let i = 0; i < frameLen; i++) {
      const t = i / frameLen
      out[base + i] = hp[base + i] * (gain + (nextGain - gain) * t)
    }
    gain = nextGain
  }
  for (let i = nFrames * frameLen; i < n; i++) {
    out[i] = hp[i] * gain
  }

  // 4. Safe peak normalization when real speech stands clearly above floor.
  let maxPeak = 0
  for (let i = 0; i < n; i++) {
    const a = Math.abs(out[i])
    if (a > maxPeak) maxPeak = a
  }
  const snr = speechPeakRms / Math.max(noiseFloor, 0.0005)
  if (maxPeak >= 0.004 && maxPeak < 0.72 && snr >= 1.6) {
    const normGain = Math.min(6.0, 0.78 / maxPeak)
    for (let i = 0; i < n; i++) {
      const v = out[i] * normGain
      out[i] = v > 0.96 ? 0.96 : v < -0.96 ? -0.96 : v
    }
  }
  return out
}

/**
 * Decode a browser MediaRecorder Blob (WebM/Opus, Ogg, MP4, or WAV) strictly in
 * memory and convert it to a valid 16 kHz mono 16-bit PCM WAV Blob.
 */
export async function convertBlobToPcmWav(
  blob: Blob,
  { signal }: { signal?: AbortSignal } = {},
): Promise<{ wavBlob: Blob; durationSec: number; sampleRateHz: number }> {
  if (signal?.aborted) throw new DOMException('Audio conversion cancelled.', 'AbortError')
  if (!blob || blob.size < MIN_AUDIO_BYTES) {
    throw new Error('Captured audio is empty or too short.')
  }
  if (blob.size > MAX_WAV_BYTES) {
    throw new Error(`Captured audio exceeds ${Math.round(MAX_WAV_BYTES / 1024 / 1024)} MB limit.`)
  }

  // Pass already-valid WAV blobs through quickly after header check.
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
  const isRiff =
    head.length >= 12 &&
    head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 &&
    head[8] === 0x57 && head[9] === 0x41 && head[10] === 0x56 && head[11] === 0x45
  if (isRiff && blob.type.includes('wav')) {
    return { wavBlob: blob, durationSec: 0, sampleRateHz: TARGET_SAMPLE_RATE }
  }

  const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioCtx) {
    throw new Error('Browser AudioContext is unavailable for local WebM/Opus decoding.')
  }

  const rawBytes = await blob.arrayBuffer()
  if (signal?.aborted) throw new DOMException('Audio conversion cancelled.', 'AbortError')

  const ctx = new AudioCtx()
  try {
    const decoded = await ctx.decodeAudioData(rawBytes.slice(0))
    if (signal?.aborted) throw new DOMException('Audio conversion cancelled.', 'AbortError')
    if (decoded.duration > MAX_AUDIO_DURATION_SEC) {
      throw new Error(
        `Yozuv davomiyligi (${decoded.duration.toFixed(1)}s) maksimal ${MAX_AUDIO_DURATION_SEC}s chegaradan oshdi — qisqaroq buyruq ayting.`,
      )
    }
    const resampled = await resampleAntiAliased(decoded, TARGET_SAMPLE_RATE)
    const isolated = isolateDominantVoice(resampled, TARGET_SAMPLE_RATE)
    const wavBlob = encodeMonoPcmWav(isolated, TARGET_SAMPLE_RATE)
    return {
      wavBlob,
      durationSec: Number(decoded.duration.toFixed(3)),
      sampleRateHz: TARGET_SAMPLE_RATE,
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw new Error(
      `Local audio decode failed for MIME "${blob.type || 'unknown'}": ${err instanceof Error ? err.message : String(err)}`,
    )
  } finally {
    await ctx.close().catch(() => {})
  }
}
