#!/usr/bin/env node
/**
 * Opt-in local Uzbek microphone evaluation workflow.
 *
 * Privacy invariants:
 *   - Does NOT upload audio unless an STT provider is explicitly enabled and
 *     the user confirms via `--allow-cloud`.
 *   - Never permanently stores raw audio recordings by default.
 *   - Computes WER and CER locally against a user-supplied reference transcript.
 *
 * Usage:
 *   node scripts/eval-uzbek-mic.mjs --audio sample.wav --ref "JARVIS, Chrome'ni och."
 *   node scripts/eval-uzbek-mic.mjs --audio sample.wav --ref "..." --allow-cloud
 */

import { readFileSync } from 'node:fs'
import { computeCER, computeWER } from '../bridge/language/text-normalizer.mjs'
import { detectLanguage } from '../bridge/language/language-detection.mjs'
import { detectMultilingualIntent } from '../bridge/language/language-router.mjs'
import { loadEnvFile, loadProviderConfig } from '../bridge/ai/provider-config.mjs'
import { loadLanguageConfig } from '../bridge/language/language-profile.mjs'
import { SpeechService } from '../bridge/speech/speech-service.mjs'

loadEnvFile('.env')
const args = process.argv.slice(2)
const getArg = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : null
}

const audioPath = getArg('--audio')
const ref = getArg('--ref') ?? ''
const allowCloud = args.includes('--allow-cloud')

const langCfg = loadLanguageConfig(process.env)
const aiCfg = loadProviderConfig(process.env)
const speech = new SpeechService({
  languageConfig: langCfg,
  groqApiKey: aiCfg.providers.groq?.apiKey ?? null,
})

const status = speech.getStatus()
console.log('STT STATUS:', JSON.stringify(status.stt, null, 2))
console.log('TTS STATUS:', JSON.stringify(status.tts, null, 2))

if (!audioPath) {
  console.log('\nNo --audio file provided. Showing readiness only (no recording uploaded).')
  process.exit(0)
}

if (status.stt.provider !== 'local-whisper' && !allowCloud) {
  console.error('\nBLOCKED: Cloud audio upload refused without explicit --allow-cloud consent.')
  process.exit(2)
}

const buffer = readFileSync(audioPath)
const mimeType = audioPath.endsWith('.wav') ? 'audio/wav' : audioPath.endsWith('.ogg') ? 'audio/ogg' : 'audio/webm'
const res = await speech.transcribeAudio({ buffer, mimeType, requestedLanguage: 'uz' })
const detected = detectLanguage(res.text)
const intent = detectMultilingualIntent(res.text)

console.log('\nTRANSCRIPT:', res)
console.log('DETECTED:', detected)
console.log('INTENT:', intent)
if (ref) {
  console.log('WER:', computeWER(ref, res.text))
  console.log('CER:', computeCER(ref, res.text))
}
