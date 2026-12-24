/**
 * Strict server-side WAV/audio validator for local offline Whisper STT.
 *
 * Returns structured error codes so callers never receive ambiguous failures
 * or silent fallbacks to cloud transcription:
 *   - empty_audio
 *   - oversized_audio
 *   - unsupported_format
 *   - corrupt_audio
 *   - invalid_audio
 */

export const MAX_STT_BYTES = 15 * 1024 * 1024
export const MAX_STT_DURATION_SEC = 30
export const ALLOWED_AUDIO_MIMES = Object.freeze([
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/vnd.wave',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
])

export function makeAudioError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

export function normalizeMime(mimeType) {
  return String(mimeType ?? '').split(';')[0].trim().toLowerCase()
}

/**
 * Strictly inspect RIFF/WAVE header, PCM format tag, channel count, sample rate,
 * and duration bounds without loading external decoders or writing to disk.
 */
export function validateWavBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw makeAudioError('invalid_audio', 'Audio payload must be a Buffer.')
  }
  if (buffer.length === 0) {
    throw makeAudioError('empty_audio', 'Audio buffer is empty.')
  }
  if (buffer.length > MAX_STT_BYTES) {
    throw makeAudioError(
      'oversized_audio',
      `Audio exceeds ${Math.round(MAX_STT_BYTES / 1024 / 1024)} MB maximum (${buffer.length} bytes).`,
    )
  }
  if (buffer.length < 44) {
    throw makeAudioError('corrupt_audio', `WAV buffer too short (${buffer.length} bytes; expected >= 44).`)
  }
  if (
    buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buffer.subarray(8, 12).toString('ascii') !== 'WAVE'
  ) {
    throw makeAudioError('corrupt_audio', 'Invalid WAV header: missing RIFF/WAVE magic bytes.')
  }

  // Walk subchunks safely to support optional LIST/INFO metadata chunks.
  let offset = 12
  let fmt = null
  let dataSize = null

  while (offset + 8 <= buffer.length) {
    const id = buffer.subarray(offset, offset + 4).toString('ascii')
    const size = buffer.readUInt32LE(offset + 4)
    const bodyStart = offset + 8
    if (bodyStart + size > buffer.length && id !== 'data') {
      throw makeAudioError('corrupt_audio', `Truncated WAV chunk "${id}" (declared ${size} bytes).`)
    }
    if (id === 'fmt ') {
      if (size < 16) {
        throw makeAudioError('corrupt_audio', `Invalid WAV fmt chunk size (${size}).`)
      }
      fmt = {
        audioFormat: buffer.readUInt16LE(bodyStart),
        channels: buffer.readUInt16LE(bodyStart + 2),
        sampleRate: buffer.readUInt32LE(bodyStart + 4),
        byteRate: buffer.readUInt32LE(bodyStart + 8),
        blockAlign: buffer.readUInt16LE(bodyStart + 12),
        bitsPerSample: buffer.readUInt16LE(bodyStart + 14),
      }
    } else if (id === 'data') {
      dataSize = Math.min(size, buffer.length - bodyStart)
      if (size > buffer.length - bodyStart) {
        throw makeAudioError('corrupt_audio', `Truncated WAV data chunk (declared ${size}, available ${buffer.length - bodyStart}).`)
      }
    }
    offset = bodyStart + size + (size % 2)
  }

  if (!fmt) {
    throw makeAudioError('corrupt_audio', 'WAV missing required fmt chunk.')
  }
  if (dataSize === null || dataSize === 0) {
    throw makeAudioError('empty_audio', 'WAV contains no audio samples.')
  }
  // Allow PCM (1) and IEEE float (3).
  if (fmt.audioFormat !== 1 && fmt.audioFormat !== 3) {
    throw makeAudioError('unsupported_format', `Unsupported WAV encoding format tag ${fmt.audioFormat} (expected PCM=1 or float=3).`)
  }
  if (fmt.channels < 1 || fmt.channels > 2) {
    throw makeAudioError('unsupported_format', `Unsupported WAV channel count ${fmt.channels} (expected 1 or 2).`)
  }
  if (fmt.sampleRate < 8000 || fmt.sampleRate > 48000) {
    throw makeAudioError('unsupported_format', `Unsupported WAV sample rate ${fmt.sampleRate} Hz (expected 8000-48000 Hz).`)
  }
  if (fmt.byteRate <= 0) {
    throw makeAudioError('corrupt_audio', 'Invalid WAV byteRate (<= 0).')
  }
  const durationSec = dataSize / fmt.byteRate
  if (durationSec > MAX_STT_DURATION_SEC) {
    throw makeAudioError(
      'oversized_audio',
      `WAV duration ${durationSec.toFixed(1)}s exceeds ${MAX_STT_DURATION_SEC}s limit.`,
    )
  }

  return {
    ...fmt,
    dataSize,
    durationSec: Number(durationSec.toFixed(3)),
  }
}

/**
 * Detect whether a buffer is a compressed WebM/Opus, Ogg, or MP4 container.
 * Used to produce an actionable error if a client sends undecoded bytes to a
 * local-only WAV Whisper backend.
 */
export function detectContainerKind(buffer, mimeType = '') {
  const mime = normalizeMime(mimeType)
  if (buffer && buffer.length >= 12) {
    if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WAVE') {
      return 'wav'
    }
    if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
      return 'webm'
    }
    if (buffer.subarray(0, 4).toString('ascii') === 'OggS') {
      return 'ogg'
    }
    if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
      return 'mp4'
    }
  }
  if (mime.includes('wav') || mime.includes('wave')) return 'wav'
  if (mime.includes('webm')) return 'webm'
  if (mime.includes('ogg')) return 'ogg'
  if (mime.includes('mp4') || mime.includes('mpeg')) return 'mp4'
  return 'unknown'
}
