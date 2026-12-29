/**
 * Human Approval Engine.
 *
 * Risk tiers:
 *   - low:         auto-approved within local read-only policy scope
 *   - T1_STANDING: one-time standing permission for owner-installed verified T1
 *                  desktop apps (launch / focus / switch — NO per-launch prompt)
 *   - medium:      requires explicit user confirmation before execution
 *   - high:        requires explicit authorization + clear explanation
 *
 * Security invariant: an AI provider can never bypass or self-approve a
 * pending request. Decisions arrive exclusively from the local UI user (or
 * pre-authorized standing T1 desktop-app policy).
 */

import { redactSecrets } from './errors.mjs'

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_AUDIT = 100

export class ApprovalEngine {
  constructor({
    onRequest = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    standingT1Apps = true,
    telegramDirectSend = false,
    permissionStore = null,
  } = {}) {
    this.onRequest = onRequest
    this.timeoutMs = timeoutMs
    this.standingT1Apps = Boolean(standingT1Apps)
    this.telegramDirectSend = Boolean(telegramDirectSend)
    this.permissionStore = permissionStore
    this.seq = 0
    this.pending = new Map()
    this.resolvedIds = new Set()
    this.audit = []
  }

  _recordAudit(entry) {
    this.audit.push({ ...entry, at: Date.now() })
    if (this.audit.length > MAX_AUDIT) this.audit.shift()
  }

  setStandingT1Apps(enabled) {
    this.standingT1Apps = Boolean(enabled)
  }

  setTelegramDirectSend(enabled) {
    this.telegramDirectSend = Boolean(enabled)
  }

  _isStandingT1Allowed() {
    return this.permissionStore
      ? this.permissionStore.isStandingT1Enabled()
      : this.standingT1Apps
  }

  _isTelegramDirectSendAllowed() {
    return this.permissionStore
      ? this.permissionStore.isTelegramDirectSendEnabled()
      : this.telegramDirectSend
  }

  /**
   * Evaluate whether an action may execute. Resolves `{ approved, decision, reason, policyTier }`.
   */
  async requestApproval({
    tool,
    risk = 'low',
    policyTier = null,
    reason = '',
    args = {},
    allowWrites = false,
    ownerConfirmed = false,
  }) {
    const safeArgs = redactSecrets(JSON.stringify(args ?? {})).slice(0, 400)

    // Independently revocable capability permissions (Phase 2.3.4):
    // NEVER require toggling unrestricted global ALLOW_WRITES!
    const SCOPED_FILE_TIERS = new Set([
      'FILE_READ',
      'FILE_CREATE',
      'FILE_EDIT',
      'FILE_OVERWRITE',
      'FILE_RENAME',
      'FILE_MOVE',
      'FILE_DELETE_RECOVERABLE',
      'WORKSPACE_EDIT',
    ])
    if (policyTier && SCOPED_FILE_TIERS.has(policyTier) && this.permissionStore?.hasCapability?.(policyTier)) {
      const result = {
        approved: true,
        decision: 'capability_approved',
        policyTier,
        reason: `Scoped owner permission ${policyTier} enabled (global ALLOW_WRITES remains ${Boolean(allowWrites)}).`,
      }
      this._recordAudit({ tool, risk, policyTier, argsPreview: safeArgs, decision: result.decision })
      return result
    }

    // Independently revocable opt-in permission for direct Telegram messaging (never enables global ALLOW_WRITES!).
    if (policyTier === 'TELEGRAM_DIRECT_SEND' && this._isTelegramDirectSendAllowed() && risk !== 'high') {
      const result = {
        approved: true,
        decision: 'telegram_direct_send_approved',
        policyTier: 'TELEGRAM_DIRECT_SEND',
        reason: 'Scoped owner permission TELEGRAM_DIRECT_SEND enabled (ALLOW_WRITES remains false).',
      }
      this._recordAudit({ tool, risk, policyTier: 'TELEGRAM_DIRECT_SEND', argsPreview: safeArgs, decision: result.decision })
      return result
    }

    // Two-step owner preview-and-confirm Gmail send/modify: ONLY unforgeable runtime context flag
    // (never an LLM-supplied tool argument!) satisfies this gate.
    if ((policyTier === 'GMAIL_SEND' || policyTier === 'GMAIL_MODIFY') && ownerConfirmed === true && risk !== 'high') {
      const result = {
        approved: true,
        decision: 'gmail_owner_confirmed',
        policyTier,
        reason: 'Owner explicitly confirmed exact Gmail action in conversation.',
      }
      this._recordAudit({ tool, risk, policyTier, argsPreview: safeArgs, decision: result.decision })
      return result
    }

    // Two-step owner preview-and-confirm custom PowerShell command (global ALLOW_WRITES remains false!).
    if (policyTier === 'POWERSHELL_APPROVED' && ownerConfirmed === true && risk !== 'high') {
      const result = {
        approved: true,
        decision: 'powershell_owner_confirmed',
        policyTier,
        reason: 'Owner explicitly confirmed exact PowerShell command in conversation.',
      }
      this._recordAudit({ tool, risk, policyTier, argsPreview: safeArgs, decision: result.decision })
      return result
    }

    // Hard block: write-class / high-risk destructive actions are refused when ALLOW_WRITES=false.
    if (risk === 'high' && !allowWrites) {
      const result = {
        approved: false,
        decision: 'blocked_read_only',
        policyTier: policyTier ?? 'HIGH_BLOCKED',
        reason: `Blocked: "${tool}" is a high-risk action and JARVIS is running in read-only mode (ALLOW_WRITES=false).`,
      }
      this._recordAudit({ tool, risk, policyTier: result.policyTier, argsPreview: safeArgs, decision: result.decision })
      return result
    }

    // Standing APP_CONTROL / T1 permission for verified installed apps, public URLs & ordinary browser media playback.
    if (
      (policyTier === 'APP_CONTROL' || policyTier === 'T1_STANDING') &&
      (this.permissionStore?.hasCapability?.('APP_CONTROL') ?? this._isStandingT1Allowed()) &&
      risk !== 'high'
    ) {
      const result = {
        approved: true,
        decision: policyTier === 'APP_CONTROL' ? 'app_control_approved' : 'standing_t1_approved',
        policyTier,
        reason: 'Persistent APP_CONTROL permission enabled for routine app launch, browser navigation, and media playback.',
      }
      this._recordAudit({ tool, risk, policyTier, argsPreview: safeArgs, decision: result.decision })
      return result
    }

    if (risk === 'low') {
      this._recordAudit({ tool, risk, policyTier: policyTier ?? 'LOW_READ_ONLY', argsPreview: safeArgs, decision: 'auto_approved' })
      return {
        approved: true,
        decision: 'auto_approved',
        policyTier: policyTier ?? 'LOW_READ_ONLY',
        reason: 'Low-risk approved read-only action.',
      }
    }

    // Medium (including T3_EXPLICIT) or high (when writes enabled) require explicit human confirmation.
    const id = `apr_${Date.now().toString(36)}_${++this.seq}`
    const record = {
      id,
      tool,
      risk,
      ...(policyTier ? { policyTier } : {}),
      reason: redactSecrets(reason || `Approve execution of ${tool}?`).slice(0, 300),
      argsPreview: safeArgs,
      createdAt: Date.now(),
      expiresAt: Date.now() + this.timeoutMs,
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this._recordAudit({ id, tool, risk, policyTier, argsPreview: safeArgs, decision: 'timed_out' })
        resolve({
          approved: false,
          decision: 'timed_out',
          policyTier: policyTier ?? risk.toUpperCase(),
          reason: `Approval for "${tool}" timed out.`,
        })
      }, this.timeoutMs)

      this.pending.set(id, { record, timer, resolve })
      if (this.onRequest) {
        this.onRequest(record)
      } else {
        // No UI attached to confirm — fail closed!
        clearTimeout(timer)
        this.pending.delete(id)
        this._recordAudit({ id, tool, risk, policyTier, argsPreview: safeArgs, decision: 'no_ui_denied' })
        resolve({
          approved: false,
          decision: 'no_ui_denied',
          policyTier: policyTier ?? risk.toUpperCase(),
          reason: `Approval required for "${tool}", but no user interface is attached to confirm.`,
        })
      }
    })
  }

  hasPending() {
    return this.pending.size > 0
  }

  /** Return the most recent pending approval record (read-only metadata). */
  getLatestPending() {
    let latest = null
    for (const { record } of this.pending.values()) {
      if (!latest || record.createdAt >= latest.createdAt) latest = record
    }
    return latest
  }

  decide(id, approved, note = '') {
    if (this.resolvedIds.has(id)) {
      return { ok: false, reason: 'Approval request already dispatched/resolved.' }
    }
    const slot = this.pending.get(id)
    if (!slot) return { ok: false, reason: 'Approval request not found or already resolved.' }
    if (Date.now() >= slot.record.expiresAt) {
      clearTimeout(slot.timer)
      this.pending.delete(id)
      this.resolvedIds.add(id)
      this._recordAudit({ id, tool: slot.record.tool, risk: slot.record.risk, policyTier: slot.record.policyTier, decision: 'timed_out', note })
      slot.resolve({
        approved: false,
        decision: 'timed_out',
        policyTier: slot.record.policyTier ?? slot.record.risk.toUpperCase(),
        reason: `Approval for "${slot.record.tool}" expired.`,
      })
      return { ok: false, reason: 'Approval request expired.' }
    }
    this.pending.delete(id)
    this.resolvedIds.add(id)
    if (this.resolvedIds.size > 500) {
      const first = this.resolvedIds.values().next().value
      this.resolvedIds.delete(first)
    }
    clearTimeout(slot.timer)
    const decision = approved ? 'approved' : 'denied'
    this._recordAudit({
      id,
      tool: slot.record.tool,
      risk: slot.record.risk,
      ...(slot.record.policyTier ? { policyTier: slot.record.policyTier } : {}),
      argsPreview: slot.record.argsPreview,
      decision,
      note: redactSecrets(note).slice(0, 120),
    })
    slot.resolve({
      approved: Boolean(approved),
      decision,
      approvalId: id,
      policyTier: slot.record.policyTier ?? slot.record.risk.toUpperCase(),
      reason: approved ? 'Approved by user.' : note || 'Denied by user.',
    })
    return { ok: true, id, decision }
  }

  getPending() {
    return [...this.pending.values()].map((s) => s.record)
  }

  getAudit(limit = 20) {
    return this.audit.slice(-limit)
  }

  cancelAll() {
    for (const [id, slot] of this.pending) {
      clearTimeout(slot.timer)
      this._recordAudit({ id, tool: slot.record.tool, risk: slot.record.risk, decision: 'cancelled' })
      slot.resolve({ approved: false, decision: 'cancelled', reason: 'Session closed.' })
    }
    this.pending.clear()
  }
}
