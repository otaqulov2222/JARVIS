import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AUDIO_STATES,
  BrowserController,
  MEDIA_STATES,
  buildManagedBrowserLaunchArgs,
  normalizeVolumePercent,
} from '../bridge/windows/browser-controller.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'

function makePlaybackController({ probeResult, browser = 'edge', muted = false, volume = 0.8, playerMutedApi = false } = {}) {
  let reads = 0
  let played = false
  const fakeClient = {
    connect: async () => {},
    close: () => {},
    send: async () => ({}),
    evaluate: async (expr) => {
      if (expr.includes('ytd-video-renderer a#video-title')) {
        return [{ title: 'Test Track', url: 'https://www.youtube.com/watch?v=AUDIOTEST1' }]
      }
      if (expr.includes('v.muted = false')) return true
      if (expr.includes('v.play()')) { played = true; return 'resolved' }
      if (expr.includes('moviePlayer') && expr.includes('mainVideo')) {
        reads += 1
        return {
          hasVideo: true,
          videoConnected: true,
          hasMoviePlayer: true,
          playerDomReady: true,
          playerInteractable: true,
          videoId: 'AUDIOTEST1',
          href: 'https://www.youtube.com/watch?v=AUDIOTEST1',
          title: 'Test Track - YouTube',
          readyState: played ? 3 : 0,
          networkState: 2,
          paused: !played,
          ended: false,
          muted,
          volume,
          playerMutedApi,
          playerVolumeApi: Math.round(volume * 100),
          currentTime: played ? reads * 0.8 : 0,
        }
      }
      return null
    },
  }
  return new BrowserController({
    fetchJsonFn: async (url) => {
      if (url.endsWith('/json/version')) {
        return {
          webSocketDebuggerUrl: 'ws://127.0.0.1:9222/browser',
          Browser: browser === 'chrome' ? 'Chrome/130' : 'Edg/159',
        }
      }
      if (url.endsWith('/json/list')) {
        return [{ id: 'tab-audio', type: 'page', url: 'about:blank', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/tab-audio' }]
      }
      return null
    },
    detectBrowserFn: async () => ({ browser, executablePath: 'C:\\browser.exe' }),
    activateWindowFn: async () => ({ ok: true, pid: 2222, hwnd: 3333, isForeground: true, activationResult: 'foreground_verified' }),
    probeAudioOutputFn: async (opts) => probeResult(opts),
    createClientFn: () => fakeClient,
  })
}

test('managed browser launch args never contain --mute-audio or --disable-audio flags', () => {
  const args = buildManagedBrowserLaunchArgs({ port: 9222, profileDir: 'C:\\Users\\Test\\.jarvis\\browser-profile' })
  assert.ok(args.includes('--autoplay-policy=no-user-gesture-required'))
  assert.ok(!args.some((a) => /--mute-audio|--disable-audio/i.test(a)))
})

test('AUDIO_OUTPUT_VERIFIED is returned ONLY with active session, non-muted endpoint/session, and signal peak > 0', async () => {
  const seen = []
  const c = makePlaybackController({
    browser: 'edge',
    probeResult: (opts) => {
      seen.push(opts)
      return {
        ok: true,
        audioSessionActive: true,
        audioSignalDetected: true,
        physicalOutputVerified: false,
        defaultEndpoint: { name: 'Headphones', id: 'ep1', masterVolume: 0.8, muted: false, endpointPeak: 0.25 },
        browserSession: { found: true, pid: 2222, processName: 'msedge', active: true, volume: 1, muted: false, peak: 0.18 },
      }
    },
  })
  const res = await c.youtubeSearchAndPlay({ query: 'test', verifyMs: 350 })
  assert.equal(res.mediaState, MEDIA_STATES.PLAYBACK_VERIFIED)
  assert.equal(res.audioOutputState, AUDIO_STATES.AUDIO_OUTPUT_VERIFIED)
  assert.equal(res.audioVerification.audioOutputVerified, true)
  assert.equal(res.audioVerification.physicalOutputVerified, false)
  assert.equal(seen[0].browser, 'edge')
})

test('Video playing WITHOUT Windows audio signal reports PLAYBACK_VERIFIED + AUDIO_OUTPUT_UNVERIFIED (never false AUDIO_OUTPUT_VERIFIED)', async () => {
  const cZero = makePlaybackController({
    probeResult: () => ({
      ok: true,
      audioSessionActive: true,
      audioSignalDetected: false,
      physicalOutputVerified: false,
      defaultEndpoint: { name: 'Headphones', id: 'ep1', masterVolume: 0.8, muted: false, endpointPeak: 0 },
      browserSession: { found: true, pid: 2222, processName: 'msedge', active: true, volume: 1, muted: false, peak: 0 },
    }),
  })
  const rZero = await cZero.youtubeSearchAndPlay({ query: 'test', verifyMs: 350 })
  assert.equal(rZero.mediaState, MEDIA_STATES.PLAYBACK_VERIFIED)
  assert.equal(rZero.audioOutputState, AUDIO_STATES.AUDIO_OUTPUT_UNVERIFIED)
  assert.equal(rZero.audioVerification.audioOutputVerified, false)
  assert.equal(rZero.audioVerification.physicalOutputVerified, false)

  const cMuted = makePlaybackController({
    browser: 'chrome',
    probeResult: () => ({
      ok: true,
      audioSessionActive: true,
      audioSignalDetected: true,
      physicalOutputVerified: false,
      defaultEndpoint: { name: 'Headphones', id: 'ep1', masterVolume: 0.8, muted: false, endpointPeak: 0.2 },
      browserSession: { found: true, pid: 4444, processName: 'chrome', active: true, volume: 1, muted: true, peak: 0 },
    }),
  })
  const rMuted = await cMuted.youtubeSearchAndPlay({ query: 'test', verifyMs: 350 })
  assert.equal(rMuted.audioOutputState, AUDIO_STATES.AUDIO_OUTPUT_UNVERIFIED)
  assert.equal(rMuted.audioVerification.audioOutputVerified, false)

  const cYtMuted = makePlaybackController({
    playerMutedApi: true,
    probeResult: () => ({
      ok: true,
      audioSessionActive: true,
      audioSignalDetected: true,
      physicalOutputVerified: false,
      defaultEndpoint: { name: 'Headphones', id: 'ep1', masterVolume: 0.8, muted: false, endpointPeak: 0.2 },
      browserSession: { found: true, pid: 2222, processName: 'msedge', active: true, volume: 1, muted: false, peak: 0.2 },
    }),
  })
  const rYtMuted = await cYtMuted.youtubeSearchAndPlay({ query: 'test', verifyMs: 350 })
  assert.equal(rYtMuted.audioOutputState, AUDIO_STATES.AUDIO_OUTPUT_UNVERIFIED)
  assert.equal(rYtMuted.audioVerification.audioOutputVerified, false)
})

test('Uzbek absolute and relative volume commands route accurately without falling into media_play', () => {
  const cases = [
    ['ovozni 80 foiz qil', 'media_control', 'set_volume', 80],
    ['ovozni 100 foiz qil', 'media_control', 'set_volume', 100],
    ['100% ga ko\'tar ovozni', 'media_control', 'set_volume', 100],
    ['100% ga kotar ovozni', 'media_control', 'set_volume', 100],
    ['ovozni 10 foiz qil', 'media_control', 'set_volume', 10],
    ['ovozni 50% qil', 'media_control', 'set_volume', 50],
    ['ovozini 80 foiz qil', 'media_control', 'set_volume', 80],
    ['ovozni maksimumga chiqar', 'media_control', 'set_volume', 100],
    ['ovozni minimumga tushir', 'media_control', 'set_volume', 0],
    ['ovozni 150 foiz qil', 'media_control', 'set_volume', 100],
    ['ovozni balandroq qil', 'media_control', 'volume_up', undefined],
    ['ovozni pasaytir', 'media_control', 'volume_down', undefined],
    ['ovozni o‘chir', 'media_control', 'mute', undefined],
    ['ovozni yoq', 'media_control', 'unmute', undefined],
  ]
  for (const [text, intent, action, val] of cases) {
    const turn = resolveLanguageTurn({ userText: text })
    assert.equal(turn.intent, intent, `Intent mismatch for "${text}"`)
    assert.equal(turn.extractedParameters.mediaAction, action, `Action mismatch for "${text}"`)
    if (val !== undefined) {
      assert.equal(turn.extractedParameters.mediaValue, val, `Value mismatch for "${text}"`)
    }
  }
})

test('normalizeVolumePercent treats integer 0..100 canonically and clamps safely', () => {
  assert.equal(normalizeVolumePercent(0), 0)
  assert.equal(normalizeVolumePercent(1), 1)
  assert.equal(normalizeVolumePercent(10), 10)
  assert.equal(normalizeVolumePercent(25), 25)
  assert.equal(normalizeVolumePercent(37), 37)
  assert.equal(normalizeVolumePercent(50), 50)
  assert.equal(normalizeVolumePercent(80), 80)
  assert.equal(normalizeVolumePercent(100), 100)
  assert.equal(normalizeVolumePercent(150), 100)
  assert.equal(normalizeVolumePercent(-5), 0)
  assert.equal(normalizeVolumePercent(0.8), 80)
})

test('Absolute volume matrix (0/10/25/37/50/80/100), idempotent repeats, single gain stage & mismatch failure', async () => {
  const sessionCalls = []
  let playerVol = 22
  let playerMuted = false
  let forceMismatch = false

  const fakeClient = {
    connect: async () => {},
    close: () => {},
    send: async () => ({}),
    evaluate: async (expr) => {
      if (expr.includes('mp.mute()') && expr.includes('alreadyMuted')) {
        playerMuted = true
        return {
          hasPlayerApi: true,
          alreadyMuted: false,
          playerMuted: true,
          videoMuted: true,
          muted: true,
          beforeVolume: playerVol,
          actualVolume: playerVol,
          volume: Number((playerVol / 100).toFixed(2)),
          paused: false,
        }
      }
      if (expr.includes('restorePct')) {
        const rm = /\{"restorePct":(\d+)\}/.exec(expr)
        playerMuted = false
        playerVol = rm ? Number(rm[1]) : 80
        return {
          hasPlayerApi: true,
          playerMuted: false,
          videoMuted: false,
          muted: false,
          restoredVolume: playerVol,
          actualVolume: playerVol,
          volume: Number((playerVol / 100).toFixed(2)),
          paused: false,
        }
      }
      const m = /\{"act":"([^"]+)","requestedPct":([^}]+)\}/.exec(expr)
      if (!m) return null
      const act = m[1]
      const reqPct = m[2] === 'null' ? null : Number(m[2])
      if (act === 'set_volume') {
        playerVol = forceMismatch ? 37 : reqPct
        if (reqPct > 0) playerMuted = false
      }
      // Simulate YouTube loudness normalization: HTMLMediaElement.volume is LOWER than playerVol!
      const normalizedHtmlVol = Number(((playerVol / 100) * 0.46).toFixed(3))
      return {
        hasPlayerApi: true,
        requestedVolume: reqPct,
        actualVolume: playerVol,
        beforePlayerVolume: 22,
        beforeHtmlVolume: 0.1,
        beforeMuted: false,
        playerVolume: playerVol,
        playerMuted,
        htmlVideoVolume: normalizedHtmlVol,
        volume: Number((playerVol / 100).toFixed(2)),
        muted: playerMuted,
        paused: false,
      }
    },
  }

  const c = new BrowserController({
    fetchJsonFn: async (url) => {
      if (url.endsWith('/json/version')) return { webSocketDebuggerUrl: 'ws://127.0.0.1:9222/browser', Browser: 'Edg/159' }
      if (url.endsWith('/json/list')) return [{ id: 'tab-yt', type: 'page', url: 'https://www.youtube.com/watch?v=VOLMATRIX', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/tab-yt' }]
      return null
    },
    setSessionVolumeFn: async (opts) => {
      sessionCalls.push(opts)
      return { ok: true, updated: 1, pid: 15192, volume: opts.volume ?? 1, muted: Boolean(opts.muted) }
    },
    createClientFn: () => fakeClient,
  })
  c.activeTargetId = 'tab-yt'
  c.activePid = 15192

  // Matrix: 0%, 10%, 25%, 37%, 50%, 80%, 100%
  for (const pct of [0, 10, 25, 37, 50, 80, 100]) {
    const res = await c.mediaControl({ action: 'set_volume', value: pct })
    assert.equal(res.ok, true, `Failed for ${pct}%`)
    assert.equal(res.verified, true)
    assert.equal(res.actualVolume, pct, `Read-back mismatch for ${pct}%`)
    assert.equal(res.playerVolume, pct)
    // Browser session volume is NEVER attenuated by requested % or YouTube's htmlVideoVolume!
    if (pct > 0) {
      assert.equal(sessionCalls.at(-1).browser, 'edge')
      assert.equal(sessionCalls.at(-1).pid, 15192)
      assert.equal(sessionCalls.at(-1).volume, 1)
      assert.equal(sessionCalls.at(-1).muted, false)
    }
  }

  // Repeated 80% stays strictly at 80% (no cumulative attenuation)
  const r80a = await c.mediaControl({ action: 'set_volume', value: 80 })
  const r80b = await c.mediaControl({ action: 'set_volume', value: 80 })
  assert.equal(r80a.actualVolume, 80)
  assert.equal(r80b.actualVolume, 80)

  // 80% -> 100% -> 10%
  assert.equal((await c.mediaControl({ action: 'set_volume', value: 100 })).actualVolume, 100)
  assert.equal((await c.mediaControl({ action: 'set_volume', value: 10 })).actualVolume, 10)

  // Mute / unmute
  assert.equal((await c.mediaControl({ action: 'mute' })).muted, true)
  assert.equal(sessionCalls.at(-1).muted, true)
  assert.equal((await c.mediaControl({ action: 'unmute' })).muted, false)
  assert.equal(sessionCalls.at(-1).muted, false)

  // Read-back mismatch MUST fail honestly (NEVER claim 80% when actual is 37%!)
  forceMismatch = true
  const bad = await c.mediaControl({ action: 'set_volume', value: 80 })
  assert.equal(bad.ok, false)
  assert.equal(bad.verified, false)
  assert.equal(bad.code, 'volume_readback_mismatch')
  assert.equal(bad.requestedVolume, 80)
  assert.equal(bad.actualVolume, 37)
})
