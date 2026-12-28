import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BrowserController,
  MEDIA_STATES,
  extractYoutubeVideoId,
} from '../bridge/windows/browser-controller.mjs'

function makeFakeCdpBrowser({ scenario }) {
  const events = []
  let readCount = 0
  let clicked = false
  let playAttempted = false

  const fakeClient = {
    connect: async () => {},
    close: () => {},
    send: async (method, params) => {
      events.push({ method, params })
      if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased') {
        clicked = true
      }
      return {}
    },
    evaluate: async (expr) => {
      if (expr.includes('ytd-video-renderer a#video-title')) {
        return [{ title: 'Jahongir Otajonov - Ayol makri', url: 'https://www.youtube.com/watch?v=ABC123XYZ' }]
      }
      if (expr.includes('v.play()')) {
        playAttempted = true
        if (scenario === 'autoplay_blocked' || scenario === 'autoplay_then_click_ok') {
          return 'rejected:NotAllowedError:play() failed because user did not interact'
        }
        return 'resolved'
      }
      if (expr.includes('v.muted = false')) {
        return true
      }
      if (expr.includes('moviePlayer') && expr.includes('mainVideo')) {
        readCount += 1
        if (scenario === 'captcha_gate') {
          return {
            hasVideo: true,
            hasMoviePlayer: true,
            playerDomReady: true,
            playerInteractable: true,
            overlayBlocker: 'signin_or_bot_check',
            videoId: 'ABC123XYZ',
            href: 'https://www.youtube.com/watch?v=ABC123XYZ',
          }
        }
        if (scenario === 'wrong_video_id') {
          return {
            hasVideo: true,
            hasMoviePlayer: true,
            playerDomReady: true,
            playerInteractable: true,
            videoId: 'STALE999',
            href: 'https://www.youtube.com/watch?v=STALE999',
            readyState: 3,
            paused: false,
            muted: false,
            volume: 0.8,
            currentTime: readCount,
          }
        }
        if (scenario === 'video_error') {
          return {
            hasVideo: true,
            hasMoviePlayer: true,
            playerDomReady: true,
            playerInteractable: true,
            videoId: 'ABC123XYZ',
            href: 'https://www.youtube.com/watch?v=ABC123XYZ',
            readyState: 0,
            error: { code: 4, message: 'MEDIA_ERR_SRC_NOT_SUPPORTED' },
          }
        }
        if (scenario === 'autoplay_blocked') {
          return {
            hasVideo: true,
            hasMoviePlayer: true,
            playerDomReady: true,
            playerInteractable: true,
            videoId: 'ABC123XYZ',
            href: 'https://www.youtube.com/watch?v=ABC123XYZ',
            readyState: 2,
            networkState: 2,
            paused: true,
            ended: false,
            muted: false,
            volume: 0.8,
            currentTime: 0,
          }
        }
        if (scenario === 'autoplay_then_click_ok') {
          const playingNow = clicked
          return {
            hasVideo: true,
            hasMoviePlayer: true,
            playerDomReady: true,
            playerInteractable: true,
            videoId: 'ABC123XYZ',
            href: 'https://www.youtube.com/watch?v=ABC123XYZ',
            readyState: playingNow ? 3 : 0,
            networkState: 2,
            paused: !playingNow,
            ended: false,
            muted: false,
            volume: 0.8,
            currentTime: playingNow ? readCount * 0.7 : 0,
          }
        }
        // Default: cued_poster_then_plays (starts with readyState=0, poster visible -> play() resolves -> readyState=3, currentTime advances!)
        const playingNow = playAttempted
        return {
          hasVideo: true,
          hasMoviePlayer: true,
          hasYtdPlayer: true,
          hasPlayerDiv: true,
          playerDomReady: true,
          playerInteractable: true,
          videoId: 'ABC123XYZ',
          href: 'https://www.youtube.com/watch?v=ABC123XYZ',
          title: 'Jahongir Otajonov - Ayol makri - YouTube',
          readyState: playingNow ? (scenario === 'stuck_buffering' ? 1 : 3) : 0,
          networkState: 2,
          paused: !playingNow,
          ended: false,
          muted: scenario === 'muted_video',
          volume: scenario === 'muted_video' ? 0 : 0.8,
          currentTime: playingNow && scenario !== 'stuck_buffering' ? readCount * 0.6 : 0,
        }
      }
      if (expr.includes('.ytp-large-play-button')) {
        return { x: 420, y: 260, target: 'ytp-large-play-button' }
      }
      return null
    },
  }

  const controller = new BrowserController({
    fetchJsonFn: async (url) => {
      if (url.endsWith('/json/version')) return { webSocketDebuggerUrl: 'ws://127.0.0.1:9222/browser', Browser: 'Edg/130' }
      if (url.endsWith('/json/list')) return [{ id: 'tab1', type: 'page', url: 'about:blank', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/tab1' }]
      if (expr.includes('.ytp-large-play-button')) {
        return { x: 420, y: 260, target: 'ytp-large-play-button' }
      }
      return null
    },
    detectBrowserFn: async () => ({ browser: 'edge', executablePath: 'C:\\msedge.exe' }),
    activateWindowFn: async () => ({ ok: true, pid: 15192, hwnd: 123456, isForeground: true, activationResult: 'foreground_verified' }),
    probeAudioOutputFn: async () => ({
      ok: true,
      audioSessionActive: true,
      audioSignalDetected: true,
      physicalOutputVerified: false,
      defaultEndpoint: { name: 'Mock Speakers', id: 'mock', masterVolume: 0.8, muted: false, endpointPeak: 0.25 },
      browserSession: { found: true, pid: 15192, processName: 'msedge', active: true, volume: 1, muted: false, peak: 0.2 },
    }),
    createClientFn: () => fakeClient,
  })
  return { controller, events }
}

test('extractYoutubeVideoId parses watch & shorts URLs safely', () => {
  assert.equal(extractYoutubeVideoId('https://www.youtube.com/watch?v=ABC123XYZ&list=1'), 'ABC123XYZ')
  assert.equal(extractYoutubeVideoId('https://www.youtube.com/shorts/SHORT99'), 'SHORT99')
  assert.equal(extractYoutubeVideoId('https://www.youtube.com/results?search_query=test'), null)
  assert.equal(extractYoutubeVideoId('https://example.com/watch?v=ABC'), null)
})

test('Cued poster state (readyState=0) transitions cleanly to PLAYBACK_VERIFIED after play()', async () => {
  const { controller } = makeFakeCdpBrowser({ scenario: 'cued_poster_then_plays' })
  const res = await controller.youtubeSearchAndPlay({ query: 'Jahongir Otajonov Ayol makri', verifyMs: 400 })
  assert.equal(res.ok, true)
  assert.equal(res.verified, true)
  assert.equal(res.mediaState, MEDIA_STATES.PLAYBACK_VERIFIED)
  assert.equal(res.playPromiseResult, 'resolved')
  assert.ok(res.lifecycle.includes(MEDIA_STATES.PLAYER_WAITING))
  assert.ok(res.lifecycle.includes(MEDIA_STATES.PLAYER_READY))
  assert.ok(res.lifecycle.includes(MEDIA_STATES.PLAY_REQUESTED))
  assert.ok(res.lifecycle.includes(MEDIA_STATES.PLAYBACK_VERIFIED))
  assert.ok(res.deltaSec > 0.05)
})

test('Autoplay rejected (NotAllowedError) uses real CDP click and reports PLAY_BLOCKED if still paused', async () => {
  // 1. Blocked even after real CDP click -> PLAY_BLOCKED
  const blocked = makeFakeCdpBrowser({ scenario: 'autoplay_blocked' })
  const r1 = await blocked.controller.youtubeSearchAndPlay({ query: 'test', verifyMs: 400 })
  assert.equal(r1.ok, false)
  assert.equal(r1.verified, false)
  assert.equal(r1.mediaState, MEDIA_STATES.PLAY_BLOCKED)
  assert.equal(r1.cdpClickPerformed, true)
  assert.match(r1.playPromiseResult, /NotAllowedError/)
  assert.ok(blocked.events.some((e) => e.method === 'Input.dispatchMouseEvent'))

  // 2. Rejected initially, then real CDP click starts playback -> PLAYBACK_VERIFIED
  const recovered = makeFakeCdpBrowser({ scenario: 'autoplay_then_click_ok' })
  const r2 = await recovered.controller.youtubeSearchAndPlay({ query: 'test', verifyMs: 400 })
  assert.equal(r2.ok, true)
  assert.equal(r2.verified, true)
  assert.equal(r2.mediaState, MEDIA_STATES.PLAYBACK_VERIFIED)
  assert.equal(r2.cdpClickPerformed, true)
})

test('Strict verification rejects readyState<2, muted/vol=0, video error & CAPTCHA/auth blocker', async () => {
  const buf = await makeFakeCdpBrowser({ scenario: 'stuck_buffering' }).controller.youtubeSearchAndPlay({ query: 't', verifyMs: 350 })
  assert.equal(buf.verified, false)
  assert.equal(buf.mediaState, MEDIA_STATES.PLAYER_WAITING)
  assert.ok(buf.failedChecks.some((c) => c.startsWith('readyState=')))

  const muted = await makeFakeCdpBrowser({ scenario: 'muted_video' }).controller.youtubeSearchAndPlay({ query: 't', verifyMs: 350 })
  assert.equal(muted.verified, false)
  assert.ok(muted.failedChecks.some((c) => c.startsWith('audible(')))

  const err = await makeFakeCdpBrowser({ scenario: 'video_error' }).controller.youtubeSearchAndPlay({ query: 't', verifyMs: 350 })
  assert.equal(err.ok, false)
  assert.equal(err.code, 'video_error')

  const auth = await makeFakeCdpBrowser({ scenario: 'captcha_gate' }).controller.youtubeSearchAndPlay({ query: 't', verifyMs: 350 })
  assert.equal(auth.ok, false)
  assert.equal(auth.code, 'auth_or_captcha_required')
})
