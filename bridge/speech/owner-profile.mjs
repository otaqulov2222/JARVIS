/**
 * Optional Local-Only Owner Voice Profile (Phase 2.2.8).
 *
 * Security & Honesty invariants:
 *   - ZERO audio uploads to external/cloud services.
 *   - ZERO automatic model downloads (speaker embedding model requires separate owner approval).
 *   - NEVER uses arbitrary pitch/frequency heuristics as proof of speaker identity.
 *   - NEVER enrolls bystanders; requires explicit owner consent (`consent: true`).
 *   - Provides reset/delete of local profile data at any time.
 *   - NEVER treats voice identity alone as strong auth for sensitive T3 actions.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const DEFAULT_SPEAKER_PROFILE_PATH = join(
  homedir(),
  '.jarvis',
  'speaker-profile',
  'profile.json',
)

const ALLOWED_POLICIES = new Set(['off', 'warn_only', 'suppress_unmatched'])

export class OwnerVoiceProfile {
  constructor({ filePath = DEFAULT_SPEAKER_PROFILE_PATH } = {}) {
    this.filePath = filePath
    this._state = this._load()
  }

  _defaultState() {
    return {
      version: 1,
      enrolled: false,
      consentGranted: false,
      policy: 'off', // off | warn_only | suppress_unmatched
      embeddingModel: null,
      embeddingModelAvailable: false,
      sampleCount: 0,
      enrolledAt: null,
      updatedAt: null,
    }
  }

  _load() {
    try {
      if (!existsSync(this.filePath)) return this._defaultState()
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8'))
      return { ...this._defaultState(), ...raw, embeddingModelAvailable: false }
    } catch {
      return this._defaultState()
    }
  }

  _save() {
    mkdirSync(dirname(this.filePath), { recursive: true })
    this._state.updatedAt = new Date().toISOString()
    writeFileSync(this.filePath, JSON.stringify(this._state, null, 2), 'utf8')
  }

  getStatus() {
    return {
      ...this._state,
      profilePath: this.filePath,
      status: this._state.enrolled
        ? 'VERIFIED_PROFILE'
        : this._state.embeddingModelAvailable
          ? 'NEEDS_OWNER_ENROLLMENT'
          : 'NEEDS_OWNER_ENROLLMENT',
      honestyNote:
        'Speaker embedding modeli alohida ruxsat bilan o‘rnatilmagan. Pitch/chastota asosida soxta identifikatsiya qilinmaydi.',
      bystanderEnrollmentBlocked: true,
      cloudUploadAllowed: false,
      strongAuthForSensitiveActions: false,
    }
  }

  setPolicy(policy) {
    const p = String(policy ?? '').trim()
    if (!ALLOWED_POLICIES.has(p)) {
      throw new Error(`Invalid speaker policy "${p}". Allowed: ${[...ALLOWED_POLICIES].join(', ')}`)
    }
    this._state.policy = p
    this._save()
    return this.getStatus()
  }

  /**
   * Enrollment gate: refuses enrollment without explicit owner consent AND an
   * approved local neural speaker-embedding model.
   */
  requestEnrollment({ consent = false } = {}) {
    if (!consent) {
      return {
        ok: false,
        code: 'consent_required',
        status: 'NEEDS_OWNER_ENROLLMENT',
        error: 'Ega ovoz profilini yaratish uchun aniq rozilik (consent=true) talab qilinadi.',
      }
    }
    if (!this._state.embeddingModelAvailable) {
      return {
        ok: false,
        code: 'embedding_model_not_approved',
        status: 'MODEL_APPROVAL_REQUIRED',
        error:
          'Mahalliy speaker-embedding modeli (masalan, ECAPA-TDNN / Wespeaker) hali tasdiqlanmagan va yuklanmagan. Pitch/chastota orqali yolg‘on identifikatsiya amalga oshirilmaydi.',
      }
    }
    return { ok: false, status: 'NEEDS_OWNER_ENROLLMENT' }
  }

  /**
   * Evaluate incoming utterance against owner profile.
   * Honestly returns `not_enrolled` / `model_unavailable` instead of fabricating a match score.
   */
  evaluateUtterance() {
    if (!this._state.enrolled) {
      return {
        matched: null,
        status: 'not_enrolled',
        score: null,
        suppressed: false,
        reason: 'Owner voice profile is not enrolled; speaker identity is unverified.',
      }
    }
    return {
      matched: null,
      status: 'model_unavailable',
      score: null,
      suppressed: false,
      reason: 'Local neural speaker-embedding model is not loaded.',
    }
  }

  reset() {
    try {
      if (existsSync(this.filePath)) rmSync(this.filePath, { force: true })
    } catch {
      /* ignore */
    }
    this._state = this._defaultState()
    return this.getStatus()
  }
}

export const defaultOwnerProfile = new OwnerVoiceProfile()
