import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

test('Phase 2.2.6: VoiceSessionController defines all 9 states and explicit ON/OFF lifecycle API', () => {
  const src = readFileSync(join(process.cwd(), 'src', 'lib', 'voice-session-controller.ts'), 'utf8')
  for (const s of [
    'IDLE',
    'REQUESTING_PERMISSION',
    'LISTENING',
    'RECORDING',
    'TRANSCRIBING',
    'THINKING',
    'SPEAKING',
    'STOPPING',
    'ERROR',
  ]) {
    assert.match(src, new RegExp(`'${s}'`), `Missing state: ${s}`)
  }
  for (const fn of ['startSession(', 'stopSession(', 'toggleSession(', 'getSessionState(']) {
    assert.ok(src.includes(fn), `Missing method: ${fn}`)
  }
  assert.match(src, /NotAllowedError/)
  assert.match(src, /NotFoundError/)
  assert.match(src, /releaseMic\(\)/)
  assert.match(src, /hasLiveMicTrack\(\)/)
  assert.match(src, /JARVIS sizni tinglamoqda/)
  assert.match(src, /Mikrofon o‘chirildi/)
})

test('Phase 2.2.6: audio.ts releases all MediaStreamTracks and provides local RMS mic test', () => {
  const src = readFileSync(join(process.cwd(), 'src', 'lib', 'audio.ts'), 'utf8')
  assert.match(src, /export async function listAudioInputs/)
  assert.match(src, /export function releaseMic/)
  assert.match(src, /track\.stop\(\)/)
  assert.match(src, /export async function runLocalMicTest/)
  assert.match(src, /hasLiveMicTrack/)
})

test('Phase 2.2.6: HUD exposes permanent DIAGNOSTIKA button, all Uzbek mic button states, and STOP button', () => {
  const hud = readFileSync(join(process.cwd(), 'src', 'ui', 'Hud.tsx'), 'utf8')
  const cbar = readFileSync(join(process.cwd(), 'src', 'ui', 'layout', 'ControlBar.tsx'), 'utf8')
  const i18n = readFileSync(join(process.cwd(), 'src', 'lib', 'i18n.ts'), 'utf8')
  assert.ok(cbar.includes('onToggleDiagnostics'), 'ControlBar must expose permanent diagnostics toggle')
  assert.ok(cbar.includes('t.nav.diagnostics'), 'ControlBar must use i18n diagnostics label')
  assert.ok(i18n.includes("diagnostics: 'Diagnostika'"), 'Missing diagnostics label in i18n.ts')
  assert.ok(i18n.includes('Siz aytgan matn'), 'Missing Siz aytgan matn in i18n.ts')
  assert.ok(hud.includes('<ConversationPanel'), 'Hud.tsx must render ConversationPanel')
  assert.ok(hud.includes('<ControlBar'), 'Hud.tsx must render ControlBar')
  assert.ok(cbar.includes('data-mic-state={mic.state}'), 'ControlBar must expose real mic state')
  assert.ok(cbar.includes('onStopSpeaking'), 'ControlBar must expose separate stop-speaking button')
  assert.ok(cbar.includes('onStopTask'), 'ControlBar must expose separate stop-task button')
  for (const stateKey of ['IDLE', 'REQUESTING_PERMISSION', 'LISTENING', 'RECORDING', 'TRANSCRIBING', 'THINKING', 'SPEAKING', 'STOPPING', 'ERROR']) {
    assert.ok(i18n.includes(`${stateKey}:`), `Missing i18n voiceStates.${stateKey}`)
  }
  const diag = readFileSync(join(process.cwd(), 'src', 'ui', 'Diagnostics.tsx'), 'utf8')
  assert.match(diag, /MIKROFON QURILMASI VA SESSIYA/)
  assert.match(diag, /MIKROFONNI SINASH \(LOCAL\)/)
  assert.match(diag, /diag-select/)
  assert.match(diag, /track readyState/)
  assert.match(diag, /jonli RMS/)
})

test('Phase 2.2.6: App does NOT auto-open mic on boot and wires voiceSession + probeCapabilities', () => {
  const app = readFileSync(join(process.cwd(), 'src', 'App.tsx'), 'utf8')
  assert.match(app, /await probeCapabilities\(\)/)
  assert.match(app, /voiceSession\.configure\(/)
  assert.match(app, /bypassWake:\s*\(\)\s*=>\s*true/)
  assert.match(app, /voiceSession\.toggleSession\(\)/)
  assert.match(app, /voiceSession\.isActive\(\)\s*\?\s*micLevel\(\)\s*:\s*0/)
  assert.equal(/await startAnalyser\(/.test(app), false, 'App must not auto-start analyser before user clicks MIKROFONNI YOQISH')
})
