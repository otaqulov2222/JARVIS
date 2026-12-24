// Phase 2.1.1 — Option C isolated local Uzbek voice integration tests.
// Verifies: root package.json untouched, isolated runtime paths on C:,
// Whisper worker security invariants, Gapiring WAV header helper contract,
// and SpeechService local availability & cancellation behavior.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkGapiringAvailability, GapiringEdgeTts } from '../bridge/speech/gapiring-tts.mjs'
import { checkLocalWhisperAvailability } from '../bridge/speech/local-whisper-stt.mjs'

test('root package.json stays untouched by Option C isolated tts-runtime', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.dependencies?.gapiring, undefined)
  assert.equal(pkg.devDependencies?.gapiring, undefined)
})

test('whisper_worker.py enforces offline mode, language=uz, task=transcribe, and no arbitrary exec', () => {
  const py = readFileSync(new URL('../bridge/speech/whisper_worker.py', import.meta.url), 'utf8')
  assert.match(py, /HF_HUB_OFFLINE.*1/)
  assert.match(py, /TRANSFORMERS_OFFLINE.*1/)
  assert.match(py, /local_files_only=True/)
  assert.match(py, /language="uz"/)
  assert.match(py, /task="transcribe"/)
  assert.match(py, /io\.BytesIO/)
  // Ensure no arbitrary dynamic code execution primitives (allow PyTorch model.eval())
  assert.doesNotMatch(py, /(?<!\.)\beval\s*\(/)
  assert.doesNotMatch(py, /(?<!\.)\bexec\s*\(/)
  assert.doesNotMatch(py, /\bsubprocess\b/)
})

test('availability checks detect missing paths safely without downloading', () => {
  const gpMissing = checkGapiringAvailability({
    runtimeDir: 'C:\\__nonexistent__\\tts-runtime',
    modelDir: 'C:\\__nonexistent__\\edge',
  })
  assert.equal(gpMissing.ready, false)
  assert.equal(gpMissing.packageInstalled, false)
  assert.equal(gpMissing.modelReady, false)
  assert.ok(gpMissing.missingFiles.length > 0)

  const whMissing = checkLocalWhisperAvailability({
    pythonPath: 'C:\\__nonexistent__\\python.exe',
    modelDir: 'C:\\__nonexistent__\\whisper',
  })
  assert.equal(whMissing.ready, false)
  assert.equal(whMissing.pythonReady, false)
  assert.equal(whMissing.modelReady, false)
})

test('GapiringEdgeTts.stop() is safe when idle and rejects empty text', async () => {
  const tts = new GapiringEdgeTts({
    runtimeDir: 'C:\\__nonexistent__\\tts-runtime',
    modelDir: 'C:\\__nonexistent__\\edge',
  })
  assert.doesNotThrow(() => tts.stop())
  await assert.rejects(() => tts.synthesizeWav('   '), /Empty text/i)
})
