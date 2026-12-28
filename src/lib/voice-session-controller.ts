/**
 * Central Voice Session Controller (Phase 2.2.7) — HARDENED with explicit
 * `manualStopLatch` and monotonic `sessionGen` generation token.
 *
 * Guarantees:
 *   - After explicit owner OFF: `manualStopLatch = true`, `sessionGen` advances,
 *     all pending `getUserMedia` / `startAnalyser` / `onStartVoiceLoop` promises
 *     are invalidated and immediately release any late-arriving MediaStreamTracks!
 *   - NO React effect, wake callback, timer, or late async callback may turn the
 *     microphone back ON while `manualStopLatch === true`.
 *   - ONLY a fresh explicit owner ON click (`startSession()` / `toggleSession()`)
 *     clears `manualStopLatch`.
 */

import {
  getActiveMicInfo,
  getMic,
  hasLiveMicTrack,
  listAudioInputs,
  queryMicPermission,
  releaseMic,
  startAnalyser,
  type ActiveMicInfo,
  type MicDeviceInfo,
} from './audio'

export type VoiceSessionState =
  | 'IDLE'
  | 'REQUESTING_PERMISSION'
  | 'LISTENING'
  | 'RECORDING'
  | 'TRANSCRIBING'
  | 'THINKING'
  | 'SPEAKING'
  | 'STOPPING'
  | 'ERROR'

export type VoiceSessionSnapshot = {
  state: VoiceSessionState
  sessionActive: boolean
  manualStopLatch: boolean
  sessionGen: number
  sessionId: string | null
  selectedDeviceId: string
  devices: MicDeviceInfo[]
  mic: ActiveMicInfo
  activeTrackCount: number
  lastError: string | null
  statusMessage: string
  events: Array<{ at: number; state: VoiceSessionState; detail?: string }>
}

const DEVICE_PREF_KEY = 'jarvis.micDeviceId'

function readSavedDeviceId(): string {
  try {
    return localStorage.getItem(DEVICE_PREF_KEY) ?? ''
  } catch {
    return ''
  }
}

export type SessionCallbacks = {
  onStartVoiceLoop: (deviceId: string, gen: number) => Promise<void>
  onStopVoiceLoop: () => void
  onCancelActiveWork: () => void
  onStartHoldToTalk?: (deviceId: string, gen: number) => Promise<void>
  onEndHoldToTalk?: (gen: number) => Promise<void>
  onCancelHoldToTalk?: () => void
  onStatus?: (msg: string, isError?: boolean) => void
}

class VoiceSessionController {
  private state: VoiceSessionState = 'IDLE'
  private sessionId: string | null = null
  private sessionActive = false
  private manualStopLatch = true // Starts latched OFF until explicit owner ON click!
  private sessionGen = 0
  private pendingStartAbort: AbortController | null = null
  private selectedDeviceId = readSavedDeviceId()
  private devices: MicDeviceInfo[] = []
  private lastError: string | null = null
  private statusMessage = ''
  private events: Array<{ at: number; state: VoiceSessionState; detail?: string }> = []
  private listeners = new Set<(snap: VoiceSessionSnapshot) => void>()
  private callbacks: SessionCallbacks | null = null
  private busyTransition = false

  configure(cb: SessionCallbacks) {
    this.callbacks = cb
  }

  private pushEvent(state: VoiceSessionState, detail?: string) {
    this.events.push({ at: Date.now(), state, ...(detail ? { detail } : {}) })
    if (this.events.length > 40) this.events.shift()
  }

  private emit() {
    const snap = this.getSnapshot()
    if (typeof window !== 'undefined') {
      ;(window as unknown as Record<string, unknown>).__voiceSession = snap
    }
    for (const fn of this.listeners) fn(snap)
  }

  subscribe(fn: (snap: VoiceSessionSnapshot) => void): () => void {
    this.listeners.add(fn)
    fn(this.getSnapshot())
    return () => {
      this.listeners.delete(fn)
    }
  }

  getSessionState(): VoiceSessionState {
    return this.state
  }

  getSessionGen(): number {
    return this.sessionGen
  }

  isManualStopLatched(): boolean {
    return this.manualStopLatch
  }

  isActive(): boolean {
    return !this.manualStopLatch && this.sessionActive && hasLiveMicTrack()
  }

  getSelectedDeviceId(): string {
    return this.selectedDeviceId
  }

  getSnapshot(): VoiceSessionSnapshot {
    const mic = getActiveMicInfo()
    return {
      state: this.state,
      sessionActive: this.sessionActive,
      manualStopLatch: this.manualStopLatch,
      sessionGen: this.sessionGen,
      sessionId: this.sessionId,
      selectedDeviceId: this.selectedDeviceId,
      devices: this.devices,
      mic,
      activeTrackCount: mic.active ? 1 : 0,
      lastError: this.lastError,
      statusMessage: this.statusMessage,
      events: this.events.slice(-12),
    }
  }

  async refreshDevices(): Promise<MicDeviceInfo[]> {
    await queryMicPermission()
    this.devices = await listAudioInputs()
    this.emit()
    return this.devices
  }

  async setSelectedDeviceId(deviceId: string): Promise<void> {
    this.selectedDeviceId = deviceId
    try {
      if (deviceId) localStorage.setItem(DEVICE_PREF_KEY, deviceId)
      else localStorage.removeItem(DEVICE_PREF_KEY)
    } catch {
      /* ignore */
    }
    if (this.sessionActive && !this.manualStopLatch) {
      await this.stopSession()
      await this.startSession()
      return
    }
    this.emit()
  }

  setState(next: VoiceSessionState, detail?: string, expectedGen?: number) {
    // Reject late async callbacks from an invalidated/stopped session generation!
    if (expectedGen !== undefined && expectedGen !== this.sessionGen) return
    if (this.manualStopLatch && next !== 'IDLE' && next !== 'ERROR' && next !== 'STOPPING') {
      return
    }
    if (next === 'LISTENING' && !this.sessionActive) {
      this.state = 'IDLE'
      this.emit()
      return
    }
    this.state = next
    if (next === 'ERROR' && detail) this.lastError = detail
    else if (next === 'LISTENING') this.lastError = null
    this.pushEvent(next, detail)
    this.emit()
  }

  async startSession(): Promise<boolean> {
    if (this.busyTransition) return false
    if (this.sessionActive && !this.manualStopLatch && hasLiveMicTrack()) {
      this.setState('LISTENING', 'already_active')
      return true
    }

    // Only an explicit owner start clears manualStopLatch!
    this.manualStopLatch = false
    const gen = ++this.sessionGen
    this.pendingStartAbort = new AbortController()
    this.busyTransition = true
    this.lastError = null
    this.statusMessage = 'Mikrofon ruxsati so‘ralmoqda…'
    this.state = 'REQUESTING_PERMISSION'
    this.pushEvent('REQUESTING_PERMISSION', `gen=${gen}`)
    this.emit()

    const aborted = () => gen !== this.sessionGen || this.manualStopLatch

    try {
      await getMic(this.selectedDeviceId || undefined)
      // Late permission resolution after owner pressed OFF -> IMMEDIATELY release tracks!
      if (aborted()) {
        releaseMic()
        return false
      }
      if (!hasLiveMicTrack()) {
        throw new Error('Mikrofon treki faol bo‘lmadi.')
      }
      await startAnalyser(this.selectedDeviceId || undefined)
      if (aborted()) {
        releaseMic()
        return false
      }
      await this.refreshDevices()
      if (aborted()) {
        releaseMic()
        return false
      }

      this.sessionId = `vs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
      this.sessionActive = true
      await this.callbacks?.onStartVoiceLoop(this.selectedDeviceId, gen)
      if (aborted()) {
        this.callbacks?.onStopVoiceLoop()
        releaseMic()
        this.sessionActive = false
        this.sessionId = null
        return false
      }

      this.state = 'LISTENING'
      this.statusMessage = 'JARVIS sizni tinglamoqda'
      this.pushEvent('LISTENING', this.sessionId)
      this.callbacks?.onStatus?.(this.statusMessage, false)
      this.emit()
      return true
    } catch (err) {
      if (aborted()) {
        releaseMic()
        return false
      }
      releaseMic()
      this.sessionActive = false
      this.sessionId = null
      let msg = 'Mikrofonni ishga tushirib bo‘lmadi.'
      if (err instanceof DOMException) {
        if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
          msg = 'Mikrofonga ruxsat rad etildi — brauzer sozlamalaridan ruxsat bering.'
        } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
          msg = 'Mikrofon qurilmasi topilmadi — qurilma ulanganini tekshiring.'
        } else if (err.name === 'NotReadableError') {
          msg = 'Mikrofon boshqa dastur tomonidan band qilingan.'
        } else {
          msg = `Mikrofon xatosi: ${err.message}`
        }
      } else if (err instanceof Error && err.message) {
        msg = err.message
      }
      this.state = 'ERROR'
      this.manualStopLatch = true
      this.lastError = msg
      this.statusMessage = msg
      this.pushEvent('ERROR', msg)
      this.callbacks?.onStatus?.(msg, true)
      this.emit()
      return false
    } finally {
      this.busyTransition = false
      if (this.pendingStartAbort) this.pendingStartAbort = null
    }
  }

  /**
   * ABSOLUTE STOP — may ALWAYS interrupt even while `startSession()` is awaiting
   * microphone permission (`busyTransition === true`)!
   */
  async stopSession(): Promise<void> {
    this.manualStopLatch = true
    this.sessionGen++
    this.sessionActive = false
    this.sessionId = null
    if (this.pendingStartAbort) {
      this.pendingStartAbort.abort()
      this.pendingStartAbort = null
    }
    this.state = 'STOPPING'
    this.pushEvent('STOPPING', `gen=${this.sessionGen}`)
    this.emit()

    try {
      this.callbacks?.onStopVoiceLoop()
      this.callbacks?.onCancelActiveWork()
      releaseMic()
      this.state = 'IDLE'
      this.lastError = null
      this.statusMessage = 'Mikrofon o‘chirildi'
      this.pushEvent('IDLE', 'manual_stop_latched')
      this.callbacks?.onStatus?.(this.statusMessage, false)
    } finally {
      this.busyTransition = false
      this.emit()
    }
  }

  async startHoldToTalk(): Promise<boolean> {
    if (this.busyTransition) return false
    if (this.sessionActive && this.state === 'RECORDING') return true
    this.manualStopLatch = false
    const gen = ++this.sessionGen
    this.busyTransition = true
    this.lastError = null
    this.statusMessage = 'Buyruq yozilmoqda…'
    this.state = 'REQUESTING_PERMISSION'
    this.pushEvent('REQUESTING_PERMISSION', `ptt_gen=${gen}`)
    this.emit()

    const aborted = () => gen !== this.sessionGen || this.manualStopLatch
    try {
      await getMic(this.selectedDeviceId || undefined)
      if (aborted()) {
        releaseMic()
        return false
      }
      if (!hasLiveMicTrack()) throw new Error('Mikrofon treki faol bo‘lmadi.')
      await startAnalyser(this.selectedDeviceId || undefined)
      if (aborted()) {
        releaseMic()
        return false
      }
      this.sessionId = `ptt_${Date.now().toString(36)}`
      this.sessionActive = true
      await this.callbacks?.onStartHoldToTalk?.(this.selectedDeviceId, gen)
      if (aborted()) {
        this.callbacks?.onCancelHoldToTalk?.()
        releaseMic()
        this.sessionActive = false
        this.sessionId = null
        return false
      }
      this.state = 'RECORDING'
      this.statusMessage = 'Gapiring — qo‘yib yuborilsa bajariladi'
      this.pushEvent('RECORDING', this.sessionId)
      this.emit()
      return true
    } catch (err) {
      if (aborted()) {
        releaseMic()
        return false
      }
      releaseMic()
      this.sessionActive = false
      this.sessionId = null
      this.manualStopLatch = true
      const msg =
        err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')
          ? 'Mikrofonga ruxsat rad etildi — brauzer sozlamalaridan ruxsat bering.'
          : err instanceof DOMException && (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError')
            ? 'Mikrofon qurilmasi topilmadi — qurilma ulanganini tekshiring.'
            : err instanceof Error && err.message
              ? err.message
              : 'Mikrofonni ishga tushirib bo‘lmadi.'
      this.state = 'ERROR'
      this.lastError = msg
      this.statusMessage = msg
      this.pushEvent('ERROR', msg)
      this.callbacks?.onStatus?.(msg, true)
      this.emit()
      return false
    } finally {
      this.busyTransition = false
    }
  }

  /** Stop hold-to-talk capture immediately, turn OS mic OFF, and transcribe/execute the heard segment. */
  async endHoldToTalk(): Promise<void> {
    if (!this.sessionActive && this.state !== 'RECORDING' && this.state !== 'REQUESTING_PERMISSION') return
    const gen = this.sessionGen
    this.manualStopLatch = true
    this.sessionActive = false
    this.sessionId = null
    this.state = 'TRANSCRIBING'
    this.statusMessage = 'Ovoz tahlil qilinmoqda…'
    this.pushEvent('TRANSCRIBING', `ptt_end=${gen}`)
    this.emit()
    try {
      await this.callbacks?.onEndHoldToTalk?.(gen)
    } finally {
      releaseMic()
      if (
        this.sessionGen === gen &&
        (this.state === 'TRANSCRIBING' || this.state === 'RECORDING' || this.state === 'REQUESTING_PERMISSION')
      ) {
        this.state = 'IDLE'
        this.statusMessage = 'Mikrofon o‘chirildi'
        this.pushEvent('IDLE', 'ptt_submitted')
      }
      this.busyTransition = false
      this.emit()
    }
  }

  async toggleSession(): Promise<boolean> {
    if (
      !this.manualStopLatch &&
      (this.sessionActive ||
        this.state === 'LISTENING' ||
        this.state === 'RECORDING' ||
        this.state === 'TRANSCRIBING' ||
        this.state === 'REQUESTING_PERMISSION')
    ) {
      await this.stopSession()
      return false
    }
    return this.startSession()
  }
}

export const voiceSession = new VoiceSessionController()

if (typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__voiceSession = voiceSession.getSnapshot()
}
