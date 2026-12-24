import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { uiStrings } from '../src/lib/i18n.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

describe('Stage 2 — ControlBar Architecture, States & i18n', () => {
  const controlBarSrc = readFileSync(join(ROOT, 'src', 'ui', 'layout', 'ControlBar.tsx'), 'utf8')
  const controlBarCss = readFileSync(join(ROOT, 'src', 'styles', 'control-bar.css'), 'utf8')
  const appSrc = readFileSync(join(ROOT, 'src', 'App.tsx'), 'utf8')
  const hudSrc = readFileSync(join(ROOT, 'src', 'ui', 'Hud.tsx'), 'utf8')

  it('supports all 9 VoiceSessionController states across uz-Latn, uz-Cyrl, and en', () => {
    const required = [
      'IDLE',
      'REQUESTING_PERMISSION',
      'LISTENING',
      'RECORDING',
      'TRANSCRIBING',
      'THINKING',
      'SPEAKING',
      'STOPPING',
      'ERROR',
    ]
    for (const lang of ['uz-Latn', 'uz-Cyrl', 'en']) {
      const tr = uiStrings(lang)
      for (const st of required) {
        assert.ok(tr.voiceStates[st] && tr.voiceStates[st].length > 0, `Missing ${lang}.voiceStates.${st}`)
      }
      assert.ok(tr.buttons.stopSpeaking)
      assert.ok(tr.buttons.stopTask)
      assert.ok(tr.buttons.send)
      assert.ok(tr.mic.on)
      assert.ok(tr.mic.off)
      assert.ok(tr.mic.permissionDenied)
    }
  })

  it('separates Stop Speaking (TTS only) from Stop Task (abort turn/STT without killing mic)', () => {
    assert.match(appSrc, /const handleStopSpeaking = \(\) =>/)
    assert.match(appSrc, /const handleStopTask = \(\) =>/)
    assert.match(appSrc, /onStopSpeaking=\{handleStopSpeaking\}/)
    assert.match(appSrc, /onStopTask=\{handleStopTask\}/)
    assert.match(controlBarSrc, /onClick=\{onStopSpeaking\}/)
    assert.match(controlBarSrc, /onClick=\{onStopTask\}/)
  })

  it('enforces Enter submit, Shift+Enter newline, duplicate submit guard, and real manualStopLatch check', () => {
    assert.match(controlBarSrc, /e\.key === 'Enter' && !e\.shiftKey/)
    assert.match(controlBarSrc, /DUPLICATE_SUBMIT_MS/)
    assert.match(controlBarSrc, /!snap\?\.manualStopLatch/)
    assert.match(controlBarSrc, /const realSignal = mic\.live \?/)
    assert.match(controlBarSrc, /aria-pressed=\{mic\.live\}/)
    assert.match(controlBarSrc, /data-mic-state=\{mic\.state\}/)
    assert.match(hudSrc, /<ControlBar/)
  })

  it('uses design tokens, circular mic control, distinct red stop-task, and responsive breakpoints', () => {
    assert.match(controlBarCss, /var\(--surface-panel\)/)
    assert.match(controlBarCss, /var\(--status-danger\)/)
    assert.match(controlBarCss, /var\(--status-warn\)/)
    assert.match(controlBarCss, /border-radius:\s*var\(--radius-pill\)/)
    assert.match(controlBarCss, /@media\s*\(max-width:\s*1100px\)/)
    assert.match(controlBarCss, /@media\s*\(max-width:\s*768px\)/)
    assert.match(controlBarCss, /focus-visible/)
  })

  it('imports control-bar.css cleanly and keeps ZERO hardcoded Uzbek button labels inside ControlBar.tsx', () => {
    const mainSrc = readFileSync(join(ROOT, 'src', 'main.tsx'), 'utf8')
    assert.match(mainSrc, /import '\.\/styles\/control-bar\.css'/)
    assert.doesNotMatch(controlBarSrc, /MIKROFONNI YOQISH|TO'XTA|YUBORISH|DIAGNOSTIKA/)
  })
})
