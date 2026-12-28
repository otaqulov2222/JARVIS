import { useEffect, useRef, useState } from 'react'
import { Scene } from './scene/Scene'
import { Hud } from './ui/Hud'
import { Boot } from './ui/Boot'
import { Ignition } from './ui/Ignition'
import { Diagnostics } from './ui/Diagnostics'
import { useStore } from './store'
import { startPttCapture, startVoice, type PttCapture, type Voice } from './lib/voice'
import { createSpeaker, cycleVoice, currentVoiceName, stopAllSpeaking } from './lib/tts'
import * as sfx from './lib/sfx'
import * as music from './lib/music'
import * as hands from './lib/hands'
import { listenForClap } from './lib/clap'
import * as camera from './lib/camera'
import * as kokoro from './lib/kokoro'
import { TTS_ENGINE } from './config'
import { forTool, attention } from './lib/fillers'
import {
  ask,
  warm,
  interrupt,
  resetSession,
  BrainError,
  watchServers,
  watchPanels,
  watchBlades,
  watchCapture,
  watchUi,
  watchConnection,
  watchBrain,
  watchSession,
  watchProviders,
  watchApproval,
  watchSpeech,
  watchDetectedLanguage,
  setProvider,
  setLanguage as sendBridgeLanguage,
  probeProviders,
  respondApproval,
  connectedLabels,
  usingBridge,
  type Msg,
} from './lib/brain'
import { micLevel, releaseMic } from './lib/audio'
import { voiceSession, type VoiceSessionSnapshot } from './lib/voice-session-controller'
import { probeCapabilities, healthSnapshot } from './lib/capabilities'
import { env } from './config'
import { uiStrings } from './lib/i18n'
import { humanizeActionLabel } from './lib/action-labels'

/**
 * The conversation.
 *
 * This used to be a sequential loop — greet, await a capture, await an answer,
 * repeat — with the microphone opened and closed around each step. That shape
 * cannot be interrupted: while it is awaiting the answer, nothing is listening,
 * so there is no way for the user to get a word in.
 *
 * It is an event machine now. The voice loop runs continuously and pushes
 * events at us; every one of them is legal in every phase. Saying anything at
 * all stops him talking, and whatever you say next becomes the new turn.
 */

/** How long to wait for someone to start speaking after he wakes. Generous:
 *  people say his name and *then* think about what they wanted. */
const AWAIT_SPEECH_MS = 14000

/** After an answer, how long the mic stays open for a follow-up before he
 *  drops back to standby. Long enough that you don't have to say the name
 *  again to continue a thought. */
const FOLLOW_UP_MS = 11000

/** crypto.randomUUID needs a secure context, which a LAN address over plain
 *  http is not. Not worth failing a whole turn over an id. */
const newId = () =>
  globalThis.crypto?.randomUUID?.() ??
  `id${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`

/** The same mishearings voice.ts accepts for the wake word — otherwise a turn
 *  that woke him as "travis" gets that word sent on to the model as a question. */
const NAME = "(?:jarvis|jarvys|jervis|jarviz|jarvirus|janriy\\s+aytsa|janriy|travis|jarviss|java's|jarv|жарвис|жарвиз|жарвирус)"
const BARE_NAME = new RegExp(`^(?:hey|hi|ok|okay|yo|хей|эй)?[\\s,]*${NAME}[\\s,.!?]*$`, 'i')
const LEADING_NAME = new RegExp(`^(?:hey|hi|ok|okay|yo|хей|эй)?[\\s,]*${NAME}(?:\\b|(?=[\\s,.:;!?-]|$))[\\s,.:;!?-]*`, 'i')

export default function App() {
  const store = useStore
  const phase = useStore((s) => s.phase)
  const history = useRef<Msg[]>([])
  const speaker = useRef<ReturnType<typeof createSpeaker> | null>(null)
  const voice = useRef<Voice | null>(null)
  const pttRef = useRef<PttCapture | null>(null)
  const spaceHoldingRef = useRef(false)
  const sttAbort = useRef<AbortController | null>(null)
  const [micSnap, setMicSnap] = useState<VoiceSessionSnapshot>(() => voiceSession.getSnapshot())
  const [diagOpen, setDiagOpen] = useState(false)

  /**
   * Monotonic turn counter. Every await in a turn checks it on the way out:
   * if it has moved, that turn was superseded by a barge-in and must not touch
   * the phase, the speaker, or the busy state on its way to the floor.
   */
  const turn = useRef(0)
  const activeTaskRef = useRef<{ taskId: string; userMsgId: string; assistantTurnId: string } | null>(null)
  const booting = useRef(false)
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const voicePoll = useRef<ReturnType<typeof setInterval> | null>(null)

  // -- helpers --------------------------------------------------------------

  const clearIdle = () => {
    if (idleTimer.current) clearTimeout(idleTimer.current)
    idleTimer.current = null
  }

  const silence = () => {
    speaker.current?.cancel()
    speaker.current = null
    stopAllSpeaking()
  }

  const goDormant = () => {
    clearIdle()
    silence()
    turn.current++
    const s = store.getState()
    s.setCaption('')
    s.setActiveTool(null)
    music.working(false)
    music.duck(false)
    sfx.duck(false)
    s.setPhase('dormant')
  }

  /** Open the mic and wait. `window` is how long before he gives up. */
  const listen = (window: number) => {
    clearIdle()
    const s = store.getState()
    s.setCaption('')
    s.setPhase('listening')
    sfx.play('listen')
    idleTimer.current = setTimeout(goDormant, window)
  }

  // -- one turn -------------------------------------------------------------

  const respond = async (said: string, sourceOverride?: 'voice' | 'text'): Promise<void> => {
    const mine = ++turn.current
    const stale = () => mine !== turn.current

    clearIdle()
    const s = store.getState()
    s.setError(null)
    // Last turn's panels and blades go now, before the new answer starts
    // putting its own up. Anything the model marked sticky survives.
    s.clearPanels()
    s.clearBlades()
    s.setCaption('')
    const taskId = `task_${mine}`
    const userMsgId = newId()
    const turnId = newId()
    activeTaskRef.current = { taskId, userMsgId, assistantTurnId: turnId }
    s.pushTurn({
      id: userMsgId,
      messageId: userMsgId,
      taskId,
      role: 'user',
      text: said,
      content: said,
      rawTranscript: said,
      timestamp: Date.now(),
      status: 'requested',
      source: sourceOverride ?? (voiceSession.isActive() ? 'voice' : 'text'),
    })
    s.setPhase('thinking')
    voiceSession.setState('THINKING', said.slice(0, 40))

    silence()
    const spk = createSpeaker({ taskId, messageId: turnId })
    speaker.current = spk
    sfx.duck(true)
    music.duck(true)

    let started = false
    let filled = false
    let streamedToTts = false
    let pendingDelta = ''
    let deltaRaf = 0
    let fillerTimer: ReturnType<typeof setTimeout> | null = null
    const flushPendingDelta = () => {
      if (deltaRaf) {
        cancelAnimationFrame(deltaRaf)
        deltaRaf = 0
      }
      if (pendingDelta) {
        const chunk = pendingDelta
        pendingDelta = ''
        store.getState().appendToLastTurn(chunk)
      }
    }
    const clearFillerTimer = () => {
      if (fillerTimer) {
        clearTimeout(fillerTimer)
        fillerTimer = null
      }
    }
    const turnTools: string[] = []
    let ttsBuf = ''
    const UNSAFE_STREAM_TTS_RE = /<\s*\/?\s*tool_call\b|<\s*function\s*=|\{\s*"|(?:PLAYBACK_VERIFIED|PAUSED_VERIFIED|MUTED_VERIFIED|UNMUTED_VERIFIED|VOLUME_VERIFIED|AUDIO_OUTPUT_|browser_media_control|browser_close|telegram_send_message|youtube_search_and_play|PID\s+\d+|HWND\s+\d+)/i

    try {
      const askResult = await ask(said, history.current, {
        onText: (delta) => {
          if (stale()) return
          clearFillerTimer()
          if (!started) {
            started = true
            store.getState().setPhase('speaking')
            voiceSession.setState('SPEAKING')
            // The answer arriving is what ends the tool phase — a timer would
            // clear the readout while a slow tool was still running.
            store.getState().setActiveTool(null)
            music.working(false)
            store.getState().pushTurn({
              id: turnId,
              messageId: turnId,
              taskId,
              role: 'jarvis',
              text: '',
              content: '',
              timestamp: Date.now(),
              status: 'running',
              verified: false,
              tools: [...turnTools],
            })
          }
          // Batch token deltas per animation frame to prevent React update-depth storms on long streams.
          pendingDelta += delta
          if (!deltaRaf) {
            deltaRaf = requestAnimationFrame(() => {
              deltaRaf = 0
              if (stale() || !pendingDelta) return
              const chunk = pendingDelta
              pendingDelta = ''
              store.getState().appendToLastTurn(chunk)
            })
          }
          // Stream safe conversational sentences immediately for low TTFA; keep tool turns on sanitized spokenText!
          if (!usingBridge) {
            spk.push(delta)
          } else if (turnTools.length === 0) {
            ttsBuf += delta
            const endMatch = /([.!?]["'')\]”’]?\s|\n\n)/.exec(ttsBuf)
            if (endMatch) {
              const cut = endMatch.index + endMatch[0].length
              const sentence = ttsBuf.slice(0, cut).trim()
              ttsBuf = ttsBuf.slice(cut)
              if (sentence && !UNSAFE_STREAM_TTS_RE.test(sentence)) {
                streamedToTts = true
                spk.push(`${sentence} `)
              }
            }
          }
        },
        onTool: (name) => {
          if (stale()) return
          if (!turnTools.includes(name)) turnTools.push(name)
          if (!started) store.getState().setPhase('tooling')
          store.getState().setActiveTool(name)
          store.getState().pushNotification({
            id: `notif_tool_${taskId}_${name}`,
            timestamp: Date.now(),
            source: 'task',
            severity: 'info',
            title: uiStrings(store.getState().language).intel.sections.tasks,
            message: humanizeActionLabel(name, store.getState().language),
            read: false,
          })
          sfx.play('tool')
          music.working(true)
          // Delay filler slightly so fast commands (pause/mute/volume) don't emit two overlapping voices!
          if (!filled && !started && !fillerTimer) {
            fillerTimer = setTimeout(() => {
              fillerTimer = null
              if (!stale() && !started && !filled) {
                filled = true
                spk.say(forTool(name))
              }
            }, 750)
          }
        },
      })

      clearFillerTimer()
      flushPendingDelta()
      const { text } = askResult
      const spokenText = usingBridge ? String(askResult.spokenText ?? '').trim() : ''
      if (usingBridge && !stale()) {
        if (turnTools.length === 0 && streamedToTts) {
          const tail = ttsBuf.trim()
          if (tail && !UNSAFE_STREAM_TTS_RE.test(tail)) spk.push(tail)
        } else if (spokenText) {
          spk.push(spokenText)
        }
      }
      const rawTaskState = String((askResult as { taskState?: string }).taskState ?? '').toUpperCase()
      const isFailed = rawTaskState === 'FAILED'
      const isCancelled = rawTaskState === 'CANCELLED'
      const isClarification = rawTaskState === 'NEEDS_CLARIFICATION' || rawTaskState === 'PENDING'
      const isRunning = rawTaskState === 'RUNNING'
      const isVerified = Boolean((askResult as { verified?: boolean }).verified) && !isFailed && !isCancelled && !isClarification
      const finalUiStatus = isFailed
        ? 'failed'
        : isCancelled
          ? 'cancelled'
          : isClarification
            ? 'requested'
            : isRunning
              ? 'running'
              : isVerified
                ? 'verified'
                : 'completed'
      const finalUiError = isFailed
        ? String((askResult as { error?: string }).error ?? text ?? '')
        : undefined
      if (stale()) return
      if (started) {
        store.getState().updateTurn(turnId, {
          status: finalUiStatus,
          verified: isVerified,
          ...(finalUiError ? { error: finalUiError } : {}),
          tools: [...turnTools],
        })
        store.getState().pushNotification({
          id: `notif_done_${taskId}`,
          timestamp: Date.now(),
          source: 'task',
          severity: isFailed ? 'error' : 'info',
          title: uiStrings(store.getState().language).taskStates[finalUiStatus],
          message: isFailed ? (finalUiError || said).slice(0, 120) : said.slice(0, 80),
          read: false,
        })
      }

      // The bridge keeps conversation state in its own session, so history is
      // only threaded through on the direct path.
      if (!usingBridge) {
        history.current.push({ role: 'user', content: said })
        history.current.push({ role: 'assistant', content: text || '…' })
        if (history.current.length > 16) {
          history.current = history.current.slice(-16)
        }
      }

      await spk.end()
      if (stale()) return
      sfx.play('done')
    } catch (err) {
      if (stale()) return
      console.error(err)
      sfx.play('error')
      const code = err instanceof BrainError ? (err.code ?? null) : null
      const errs = uiStrings(store.getState().language).errors
      const msg = err instanceof Error ? err.message : errs.powerUpFailed
      store.getState().setError(msg, code)
      if (started) {
        store.getState().updateTurn(turnId, { status: 'failed', verified: false, error: msg })
      } else {
        store.getState().updateTurn(userMsgId, { status: 'failed', verified: false, error: msg })
      }
      store.getState().pushNotification({
        id: `notif_err_${taskId}`,
        timestamp: Date.now(),
        source: 'task',
        severity: 'error',
        title: uiStrings(store.getState().language).taskStates.failed,
        message: msg,
        read: false,
      })
      if (code === 'auth_required') {
        store.getState().setConnectionState('auth_required')
        store.getState().setBrainState(false, msg)
      }
    } finally {
      clearFillerTimer()
      if (deltaRaf) {
        cancelAnimationFrame(deltaRaf)
        deltaRaf = 0
      }
      pendingDelta = ''
      if (!stale()) {
        activeTaskRef.current = null
        speaker.current = null
        sfx.duck(false)
        music.duck(false)
        store.getState().setActiveTool(null)
        music.working(false)
        // Stay in continuous LISTENING if the user's mic session is still ON!
        if (voiceSession.isActive()) {
          voiceSession.setState('LISTENING')
          listen(FOLLOW_UP_MS)
        } else {
          store.getState().setPhase('dormant')
        }
      }
    }
  }

  // -- voice events ---------------------------------------------------------

  const onWake = (trailing: string) => {
    const phase = store.getState().phase
    if (phase === 'offline' || phase === 'boot') return

    store.getState().setError(null)
    sfx.play('wake')

    // "Jarvis, what's happening in AI this week" in one breath. Waiting for a
    // greeting he didn't need is the most common way an assistant wastes time.
    if (trailing) {
      void respond(trailing)
      return
    }

    // If already actively listening/waking, repeated bare "Jarvis" stays quiet instead of re-greeting!
    if (phase === 'listening' || phase === 'waking') {
      listen(AWAIT_SPEECH_MS)
      return
    }

    store.getState().setPhase('waking')

    // Always cancel any prior speech before starting the brief wake acknowledgement.
    silence()
    const greeting = createSpeaker({ taskId: `wake_${Date.now().toString(36)}` })
    speaker.current = greeting
    greeting.say(attention())
    void greeting.end()

    listen(AWAIT_SPEECH_MS)
  }

  /**
   * Someone started talking. This is the whole point of the rewrite: he stops,
   * immediately, whatever he was doing.
   */
  const onSpeechStart = () => {
    clearIdle()
    const phase = store.getState().phase
    if (phase === 'offline' || phase === 'boot' || phase === 'dormant') return

    const wasBusy =
      phase === 'thinking' || phase === 'tooling' || phase === 'speaking'

    silence()
    if (wasBusy) {
      // Abandon the answer in flight. The turn counter moves in respond()'s
      // replacement; bumping it here covers the case where nothing replaces it.
      turn.current++
      interrupt()
      store.getState().setActiveTool(null)
      music.working(false)
      sfx.duck(false)
      music.duck(false)
    }
    store.getState().setPhase('listening')
  }

  const onUtterance = (text: string, fromPtt = false) => {
    const phase = store.getState().phase
    if (phase === 'offline' || phase === 'boot') return
    // Push-to-Talk ALWAYS releases the mic before Whisper responds, so
    // `voiceSession.isActive()` is intentionally false by the time the transcript
    // arrives — NEVER drop explicit owner PTT utterances!
    if (!fromPtt && phase === 'dormant' && !voiceSession.isActive()) return

    const trimmed = text.trim()
    if (!trimmed) return

    // Only bare "JARVIS" without greeting re-listens silently in hands-free mode.
    if (BARE_NAME.test(trimmed)) {
      if (fromPtt) {
        void respond(trimmed, 'voice')
        return
      }
      if (voiceSession.isActive()) voiceSession.setState('LISTENING')
      listen(AWAIT_SPEECH_MS)
      return
    }
    const said = trimmed.replace(LEADING_NAME, '').trim()
    if (!said) {
      if (fromPtt) {
        void respond(trimmed, 'voice')
        return
      }
      if (voiceSession.isActive()) voiceSession.setState('LISTENING')
      listen(AWAIT_SPEECH_MS)
      return
    }

    void respond(said, fromPtt ? 'voice' : undefined)
  }

  const submitText = (raw: string) => {
    const text = raw.trim()
    if (!text) return
    const currentPhase = store.getState().phase
    if (currentPhase === 'offline' || currentPhase === 'boot') return

    if (text.toLowerCase() === '/reset') {
      resetChat()
      return
    }

    const wasBusy =
      currentPhase === 'thinking' ||
      currentPhase === 'tooling' ||
      currentPhase === 'speaking'
    if (wasBusy) {
      silence()
      turn.current++
      interrupt()
    } else {
      silence()
    }
    void respond(text)
  }

  const resetChat = () => {
    clearIdle()
    silence()
    turn.current++
    history.current = []
    resetSession()
    const s = store.getState()
    s.clearScreen('all')
    s.setSessionInfo(null, 0)
    s.setError(null)
    if (s.phase !== 'offline' && s.phase !== 'boot') {
      s.setPhase('dormant')
    }
  }

  const onPartial = (text: string) => {
    store.getState().setCaption(text)
  }

  const onVoiceError = (message: string) => {
    store.getState().setError(message)
    store.getState().pushNotification({
      id: `notif_voice_${Date.now().toString(36)}`,
      timestamp: Date.now(),
      source: 'voice',
      severity: 'warning',
      title: uiStrings(store.getState().language).intel.sections.voice,
      message,
      read: false,
    })
  }

  // -- power on -------------------------------------------------------------

  const powerOn = async () => {
    // The ignition button and the space bar can both land here, and the phase
    // only moves after the first await — so without this a double press boots
    // twice, arming two voice loops and two download polls.
    if (booting.current) return
    booting.current = true

    try {
      await ignite()
    } catch (err) {
      // The guard must not outlive a failed boot. Audio unlock can be refused,
      // the microphone prompt dismissed, the bridge unreachable at the wrong
      // moment — and with the flag still latched the ignition button was dead
      // for the rest of the page, recoverable only by reloading. Reset it and
      // put the button back so the user can simply press it again.
      booting.current = false
      console.error('[jarvis] power-up failed:', err)
      store.getState().setPhase('offline')
      store
        .getState()
        .setError(
          err instanceof Error
            ? `${uiStrings(store.getState().language).errors.powerUpFailed} (${err.message})`
            : uiStrings(store.getState().language).errors.powerUpFailed,
        )
    }
  }

  const ignite = async () => {
    const s = store.getState()

    // Must happen inside the click handler — browsers won't start an
    // AudioContext or speech synthesis without a user gesture.
    await sfx.unlockAudio()
    sfx.play('boot')
    // The score. Must be started from inside this click handler for the same
    // reason as the rest of the audio.
    music.enable()
    music.playBoot()
    music.startAmbient()

    s.setPhase('boot')

    watchServers((servers) => store.getState().setConnected(servers))
    watchPanels((panel) => store.getState().pushPanel(panel))
    watchBlades((blade) => store.getState().pushBlade(blade))

    /**
     * JARVIS asking to see something.
     *
     * Announced on screen for as long as it takes, with whatever he said he was
     * looking for. The camera's own light is on too, but a hardware light that
     * appears with no explanation is exactly the thing that makes people
     * distrust an assistant — so the interface says it before they have to ask.
     */
    watchCapture(async (req) => {
      const note =
        req.mode === 'watch'
          ? req.when === 'past'
            ? req.reason || 'reviewing the last few seconds'
            : `${req.reason || 'watching'} · ${req.seconds}s`
          : req.reason || 'taking a look'
      store.getState().setLooking(note)

      // The past is only available if something has been remembering it, and
      // that only happens while the camera is on screen. Answering plainly
      // beats opening the camera and recording the next few seconds instead,
      // which is a different question from the one that was asked.
      if (req.mode === 'watch' && req.when === 'past' && camera.bufferedSeconds() < 1) {
        store.getState().setLooking(null)
        return {
          error:
            'There is no recent footage — the camera has to be open on screen ' +
            'for me to remember what just happened. Ask me to open the camera, ' +
            'and I can watch from then on.',
        }
      }

      // Held for the whole capture. Without this the stream can be torn down by
      // whoever else was using it half way through a six-second watch.
      let held = false
      try {
        await camera.holdCamera()
        held = true
        if (req.mode === 'look') return camera.grabFrame()
        if (req.when === 'past') {
          const grid = camera.recentGrid(req.seconds, 9)
          return grid ?? { error: 'There is not enough recent footage to review.' }
        }
        return await camera.watchAhead(req.seconds, 9)
      } catch (err) {
        return {
          error:
            (err as DOMException)?.name === 'NotAllowedError'
              ? 'The camera is not permitted, so I cannot see anything.'
              : `The camera could not be read: ${(err as Error)?.message ?? err}`,
        }
      } finally {
        if (held) camera.releaseCamera()
        store.getState().setLooking(null)
      }
    })

    // The interface is JARVIS's to drive. These arrive out of band, pushed
    // mid-turn the way panels are, so a command can retint the reactor or put
    // something into orbit while he is still speaking the sentence about it.
    watchUi((op, args) => {
      const s = store.getState()
      const a = (args ?? {}) as Record<string, never>
      switch (op) {
        case 'patch':
          s.applyUi(args)
          break
        case 'orbit':
          if (a.action === 'add') s.addOrbit(args)
          else if (a.action === 'remove') s.removeOrbit(String(a.id))
          else s.clearOrbits()
          break
        case 'effect':
          s.fireEffect(a.kind)
          break
        case 'reset':
          s.resetUi()
          break
        case 'screen':
          s.clearScreen(a.what ?? 'all')
          break
        default:
          console.warn('[jarvis] unknown ui op:', op, args)
      }
    })
    watchBrain((brain, session) => {
      const s = store.getState()
      s.setBrainState(brain.ready, brain.message)
      s.setSessionInfo(session.sessionId, session.turnCount)
      if (!brain.ready && brain.authState === 'unauthenticated') {
        s.setConnectionState('auth_required')
        s.setError(brain.message, 'auth_required')
      } else if (brain.ready) {
        if (s.errorCode === 'auth_required') s.setError(null)
        if (s.connectionState === 'auth_required') s.setConnectionState('open')
      }
      const prev = s.health
      if (prev) {
        s.setHealth({
          ...prev,
          model: brain.model,
          effort: brain.effort,
          authState: brain.authState,
          authSource: brain.authSource,
          allowWrites: brain.allowWrites,
        })
      }
    })
    watchSession((session) => {
      store.getState().setSessionInfo(session.sessionId, session.turnCount)
    })
    watchProviders((snapshot) => {
      store.getState().setProviders(snapshot)
    })
    watchApproval((req) => {
      store.getState().pushApproval(req)
    })
    watchSpeech((sp) => {
      store.getState().setSpeechStatus(sp)
    })
    watchDetectedLanguage((lang) => {
      store.getState().setDetectedLanguage(lang)
    })
    // In bridge mode the conversation lives in the agent session, which is tied
    // to the socket — so a drop silently wipes his memory while the transcript
    // on screen still shows it. Better to say so than to let him quietly forget.
    watchConnection((state) => {
      const s = store.getState()
      s.setConnectionState(state)
      const errs = uiStrings(s.language).errors
      if (state === 'lost') {
        s.setError(errs.bridgeLost, 'connection_lost')
      } else if (state === 'reconnected') {
        s.setSessionInfo(null, 0)
        s.setError(errs.bridgeReconnected, 'reconnected')
      } else if (state === 'error') {
        s.setError(errs.bridgeOffline, 'connection_error')
      } else if (state === 'open') {
        if (s.errorCode === 'connection_lost' || s.errorCode === 'connection_error') {
          s.setError(null)
        }
      }
    })
    const warming = warm().catch((err: Error) => s.setError(err.message))

    if (!usingBridge && !env.anthropicKey) {
      s.setError(
        'No Anthropic API key — copy .env.example to .env.local and set VITE_ANTHROPIC_API_KEY.',
      )
    }

    // Pull the neural voice down during the boot sequence so the first
    // "Hey Jarvis" isn't waiting on an 86MB download. Deliberately not awaited
    // — if it's slow, JARVIS comes up on the system voice and swaps over the
    // moment the model is ready.
    if (TTS_ENGINE === 'kokoro') {
      void kokoro.load()
      voicePoll.current = setInterval(() => {
        const p = kokoro.loadProgress()
        if (kokoro.isReady() || kokoro.isUnavailable()) {
          store.getState().setBootNote('')
          if (voicePoll.current) clearInterval(voicePoll.current)
          voicePoll.current = null
        } else if (p > 0 && p < 1) {
          store.getState().setBootNote(`voice ${Math.round(p * 100)}%`)
        }
      }, 200)
    }

    // Long enough for the four-beat start-up sequence in Boot.tsx to play —
    // status bar, rings, suit schematic, reactor power-up — before the live
    // interface takes over. Kept a touch under the boot cue so the music is
    // still rising as the reactor lands.
    await new Promise((r) => setTimeout(r, 9200)) // boot sequence
    await warming
    store.getState().setConnected(connectedLabels())

    // Probe Bridge speech & AI capabilities during boot (NO auto mic capture!).
    await probeCapabilities()
    const snap = healthSnapshot()
    store.getState().setHealth({
      reachable: snap.reachable,
      ttsEngine: snap.ttsEngine,
      sttEngine: snap.sttEngine,
      elevenlabsConfigured: snap.elevenlabsConfigured,
      model: snap.brain?.model ?? 'unknown',
      effort: snap.brain?.effort ?? 'unknown',
      authState: snap.brain?.authState ?? 'unknown',
      authSource: snap.brain?.authSource ?? 'none',
      allowWrites: Boolean(snap.brain?.allowWrites),
    })
    if (snap.speech) store.getState().setSpeechStatus(snap.speech)
    if (snap.providers) store.getState().setProviders(snap.providers)
    if (snap.brain) {
      store.getState().setBrainState(snap.brain.ready, snap.brain.message)
      if (!snap.brain.ready && snap.brain.authState === 'unauthenticated') {
        store.getState().setConnectionState('auth_required')
        store.getState().setError(snap.brain.message, 'auth_required')
      }
    }
    store.getState().setVoice(currentVoiceName())

    // Do NOT silently open the microphone during boot. Configure the single
    // central VoiceSessionController so the owner explicitly controls ON/OFF.
    voiceSession.configure({
      onStartVoiceLoop: async (deviceId, gen) => {
        if (voice.current) {
          voice.current.stop()
          voice.current = null
        }
        if (sttAbort.current) sttAbort.current.abort()
        sttAbort.current = new AbortController()
        voice.current = await startVoice({
          mode: () => 'command',
          bypassWake: () => true,
          deviceId,
          signal: sttAbort.current.signal,
          onRecordingStart: () => {
            if (gen !== voiceSession.getSessionGen() || voiceSession.isManualStopLatched()) return
            store.getState().setError(null)
            store.getState().setPhase('listening')
            voiceSession.setState('RECORDING', undefined, gen)
          },
          onRecordingEnd: () => {
            /* transitions to TRANSCRIBING or back to LISTENING */
          },
          onTranscribing: () => {
            if (gen !== voiceSession.getSessionGen() || voiceSession.isManualStopLatched()) return
            voiceSession.setState('TRANSCRIBING', undefined, gen)
          },
          onTranscriptRejected: (uzMessage) => {
            if (gen !== voiceSession.getSessionGen() || voiceSession.isManualStopLatched()) return
            store.getState().setError(uzMessage)
            if (voiceSession.isActive()) voiceSession.setState('LISTENING', undefined, gen)
          },
          onWake,
          onSpeechStart,
          onPartial,
          onUtterance: (text) => {
            if (gen !== voiceSession.getSessionGen() || voiceSession.isManualStopLatched()) return
            onUtterance(text)
          },
          onError: onVoiceError,
        })
      },
      onStopVoiceLoop: () => {
        if (sttAbort.current) {
          sttAbort.current.abort()
          sttAbort.current = null
        }
        pttRef.current?.cancel()
        pttRef.current = null
        voice.current?.stop()
        voice.current = null
      },
      onStartHoldToTalk: async (deviceId, gen) => {
        if (voice.current) {
          voice.current.stop()
          voice.current = null
        }
        if (pttRef.current) {
          pttRef.current.cancel()
          pttRef.current = null
        }
        if (sttAbort.current) sttAbort.current.abort()
        sttAbort.current = new AbortController()
        store.getState().setError(null)
        store.getState().setPhase('listening')
        pttRef.current = await startPttCapture({
          deviceId,
          signal: sttAbort.current.signal,
          onPartial,
          onTranscribing: () => {
            if (gen !== voiceSession.getSessionGen()) return
            store.getState().setPhase('thinking')
            voiceSession.setState('TRANSCRIBING', undefined, gen)
          },
          onTranscriptRejected: (uzMessage) => {
            store.getState().setError(uzMessage)
            if (store.getState().phase === 'listening' || store.getState().phase === 'thinking') {
              store.getState().setPhase('dormant')
            }
          },
          onUtterance: (text) => {
            onUtterance(text, true)
          },
          onError: (msg) => {
            onVoiceError(msg)
            if (store.getState().phase === 'listening' || store.getState().phase === 'thinking') {
              store.getState().setPhase('dormant')
            }
          },
        })
      },
      onEndHoldToTalk: async () => {
        const cap = pttRef.current
        pttRef.current = null
        if (cap) await cap.stopAndSubmit()
        // Never leave UI stuck in 'listening' after an ultra-short tap (< 200 ms) or empty release.
        if (store.getState().phase === 'listening') {
          store.getState().setPhase('dormant')
        }
      },
      onCancelHoldToTalk: () => {
        pttRef.current?.cancel()
        pttRef.current = null
      },
      onCancelActiveWork: () => {
        clearIdle()
        silence()
        turn.current++
        interrupt()
        store.getState().setActiveTool(null)
        store.getState().setCaption('')
        music.working(false)
        sfx.duck(false)
        music.duck(false)
        if (store.getState().phase !== 'offline' && store.getState().phase !== 'boot') {
          store.getState().setPhase('dormant')
        }
      },
      onStatus: (msg, isError) => {
        if (isError) {
          store.getState().setError(msg)
          if (store.getState().phase === 'listening') {
            store.getState().setPhase('dormant')
          }
        } else {
          store.getState().setError(null)
          store.getState().setCaption(msg)
        }
      },
    })

    store.getState().setPhase('dormant')
  }

  // -- clap to start --------------------------------------------------------

  /**
   * A clap brings him up, as an alternative to the button.
   *
   * Only while the ignition screen is showing, and torn down the moment he
   * boots — the microphone is about to belong to the voice loop, and two
   * analysers arguing over the same stream is how you get an assistant that
   * hears half of what you say.
   *
   * Deliberately silent about failure. If the microphone is refused, or has not
   * been granted yet, the button is still right there; announcing an error
   * about a feature nobody asked for would be worse than quietly doing without.
   */
  useEffect(() => {
    if (phase !== 'offline') return
    let live: { stop: () => void } | null = null
    let gone = false
    void listenForClap(() => {
      if (!gone) void powerOn()
    }).then((l) => {
      if (gone) l.stop()
      else live = l
    })
    return () => {
      gone = true
      live?.stop()
      // Ensure Ignition's clap listener does not leave a live mic track open after boot.
      if (!voiceSession.isActive()) releaseMic()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase])

  // -- level pump + keys ----------------------------------------------------

  useEffect(() => voiceSession.subscribe(setMicSnap), [])

  useEffect(() => {
    let raf = 0
    let lastLevel = -1

    const pump = () => {
      const st = store.getState()
      // Honesty rule: orb ONLY pulses from microphone when a real live track is active!
      const lvl =
        st.phase === 'speaking' && speaker.current
          ? speaker.current.level()
          : voiceSession.isActive()
            ? micLevel()
            : 0
      // Skip redundant 60fps Zustand commits when audio level hasn't meaningfully moved.
      if (Math.abs(lvl - lastLevel) >= 0.015 || (lvl === 0 && lastLevel !== 0)) {
        lastLevel = lvl
        st.setLevel(lvl)
      }
      raf = requestAnimationFrame(pump)
    }
    pump()

    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      const tag = el?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return

      // V auditions the next British voice installed on this machine. Which
      // ones exist varies per Mac, so hearing them beats trusting a ranking.
      // Bare V only — ⌘V and ⌃V are paste, and swallowing those was rude.
      if (
        e.key === 'v' &&
        !e.repeat &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault()
        const name = cycleVoice()
        store.getState().setVoice(name)
        silence()
        const demo = createSpeaker()
        speaker.current = demo
        demo.say(`${uiStrings(store.getState().language).errors.voiceChanged} ${name.replace(/\(.*?\)/g, '').trim()}.`)
        void demo.end()
        return
      }

      // G puts the camera on and starts tracking hands. Off by default and
      // never implicit: a webcam that turns itself on because an interface
      // thought it might be useful is not a trade anyone agreed to.
      if (e.key === 'g' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        const on = store.getState().gestures
        if (on) {
          hands.disableHands()
          store.getState().setGestures(false)
        } else {
          store.getState().setError(null)
          void hands
            .enableHands()
            .then(() => store.getState().setGestures(true))
            .catch((err: Error) => {
              store.getState().setGestures(false)
              const errs = uiStrings(store.getState().language).errors
              store
                .getState()
                .setError(
                  err?.name === 'NotAllowedError'
                    ? errs.cameraDenied
                    : `${errs.cameraFailed}: ${err?.message ?? err}`,
                )
            })
        }
        return
      }

      // T speaks a fixed line, bypassing the wake word, the recogniser and the
      // model entirely. When "I can't hear him" is the report, this is the one
      // keypress that separates a broken voice engine from a broken voice loop
      // — and it prints the verdict rather than making you infer it.
      if (e.key === 't' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        silence()
        const t = createSpeaker()
        speaker.current = t
        const tr = uiStrings(store.getState().language).errors
        t.say(tr.audioTest)
        void t.end().then(() => {
          const d = (window as unknown as Record<string, Record<string, unknown>>).__tts
          console.info('[jarvis] audio test →', d)
          if (d && d.started === 0 && d.rescued === 0) {
            store.getState().setError(
              `${tr.noSound} (${d.engine} / ${d.voice} / ${d.lastError || '—'})`,
            )
          }
        })
        return
      }

      // Escape stands the whole thing down — the one thing the old build had
      // no key for at all.
      if (e.key === 'd' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        setDiagOpen((o) => !o)
        return
      }

      if (e.key === 'Escape') {
        e.preventDefault()
        if (voiceSession.isActive()) {
          void voiceSession.stopSession()
        } else if (store.getState().phase !== 'offline') {
          goDormant()
        }
        return
      }

      if (e.code !== 'Space' || e.repeat) return
      e.preventDefault()

      const phase = store.getState().phase
      if (phase === 'offline') {
        void powerOn()
      } else if (phase === 'boot') {
        /* ignore — the boot sequence owns the phase until it finishes */
      } else {
        spaceHoldingRef.current = true
        silence()
        void voiceSession.startHoldToTalk()
      }
    }
    const onKeyUp = (e: globalThis.KeyboardEvent) => {
      if (e.code !== 'Space' || !spaceHoldingRef.current) return
      spaceHoldingRef.current = false
      void voiceSession.endHoldToTalk()
    }
    const onBlur = () => {
      if (!spaceHoldingRef.current && !pttRef.current) return
      spaceHoldingRef.current = false
      void voiceSession.endHoldToTalk()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      clearIdle()
      if (voicePoll.current) clearInterval(voicePoll.current)
      pttRef.current?.cancel()
      voice.current?.stop()
      speaker.current?.cancel()
      // The camera must not outlive the page that turned it on.
      hands.disableHands()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleApprove = (id: string, approved: boolean) => {
    respondApproval(id, approved)
    store.getState().removeApproval(id)
  }

  const handlePushToTalk = () => {
    const p = store.getState().phase
    if (p === 'offline') {
      void powerOn()
      return
    }
    if (p === 'boot') return
    void voiceSession.toggleSession()
  }

  const handlePttStart = () => {
    const p = store.getState().phase
    if (p === 'offline') {
      void powerOn()
      return
    }
    if (p === 'boot') return
    // Immediately silence JARVIS while user holds mic so echo never pollutes capture.
    silence()
    void voiceSession.startHoldToTalk()
  }

  const handlePttEnd = () => {
    spaceHoldingRef.current = false
    void voiceSession.endHoldToTalk()
  }

  // Stops ONLY TTS playback via singleton AudioPlaybackManager (does NOT cancel active tasks or mic!).
  const handleStopSpeaking = () => {
    silence()
    if (store.getState().phase === 'speaking') {
      store.getState().setPhase(voiceSession.isActive() ? 'listening' : 'dormant')
    }
    if (voiceSession.isActive() && voiceSession.getSessionState() === 'SPEAKING') {
      voiceSession.setState('LISTENING')
    }
  }

  // Cancels active task / STT / LLM turn WITHOUT turning off the owner's microphone session!
  const handleStopTask = () => {
    const active = activeTaskRef.current
    activeTaskRef.current = null
    if (sttAbort.current) {
      sttAbort.current.abort()
      sttAbort.current = null
    }
    silence()
    turn.current++
    interrupt()
    store.getState().setActiveTool(null)
    music.working(false)
    if (active) {
      store.getState().updateTurn(active.assistantTurnId, { status: 'cancelled', verified: false })
      store.getState().updateTurn(active.userMsgId, { status: 'cancelled', verified: false })
      store.getState().pushNotification({
        id: `notif_cancel_${active.taskId}`,
        timestamp: Date.now(),
        source: 'task',
        severity: 'warning',
        title: uiStrings(store.getState().language).taskStates.cancelled,
        message: active.taskId,
        read: false,
      })
    }
    if (voiceSession.isActive()) {
      voiceSession.setState('LISTENING')
      store.getState().setPhase('listening')
    } else {
      store.getState().setPhase('dormant')
    }
  }

  return (
    <>
      <Scene />
      <Hud
        onSubmitText={submitText}
        onResetSession={resetChat}
        onApproval={handleApprove}
        onPushToTalk={handlePushToTalk}
        onPttStart={handlePttStart}
        onPttEnd={handlePttEnd}
        onStopSpeaking={handleStopSpeaking}
        onStopTask={handleStopTask}
        onToggleDiagnostics={() => setDiagOpen((o) => !o)}
        diagnosticsOpen={diagOpen}
        voiceSession={micSnap}
      />
      <Boot />
      <Diagnostics
        open={diagOpen}
        onClose={() => setDiagOpen(false)}
        voiceSession={micSnap}
        onSelectProvider={(id) => setProvider(id)}
        onProbeProviders={() => probeProviders()}
        onSelectLanguage={(lang) => {
          store.getState().setLanguage(lang)
          sendBridgeLanguage(lang)
        }}
      />
      <Ignition onStart={() => void powerOn()} />
    </>
  )
}
