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

/** Deterministic linear resampling to targetSampleRate (16 kHz). */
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
    const mono = downmixToMono(decoded)
    const resampled = resampleLinear(mono, decoded.sampleRate, TARGET_SAMPLE_RATE)
    const wavBlob = encodeMonoPcmWav(resampled, TARGET_SAMPLE_RATE)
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
