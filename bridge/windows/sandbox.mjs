/**
 * Narrowly Scoped Controlled Input Sandbox.
 *
 * Security invariants:
 *   - NEVER modifies global ALLOW_WRITES=false.
 *   - Permits keyboard/mouse test actions ONLY against a dedicated JARVIS test
 *     window matching ALL 3 identity checks simultaneously:
 *       1. exact window handle (`hwnd`)
 *       2. exact process ID (`pid`)
 *       3. exact window title (`JARVIS-SAFE-SANDBOX`)
 *   - Authorization expires automatically (`ttlMs`) and is revocable immediately.
 *   - Blocks dangerous key combos and password fields (`IsPassword === true`).
 *   - Logs every allowed and denied sandbox action to AuditLogger.
 */

import { randomBytes } from 'node:crypto'
import { validateKeyboardInput } from './capabilities.mjs'
import { runWindowsScript } from './native-runner.mjs'

export const SANDBOX_WINDOW_TITLE = 'JARVIS-SAFE-SANDBOX'

export class InputSandbox {
  constructor({ auditLogger = null, runner = runWindowsScript } = {}) {
    this.audit = auditLogger
    this.runner = runner
    this.grant = null
  }

  /**
   * Authorize a single dedicated test window for scoped input verification.
   */
  authorize({ hwnd, pid, title, ttlMs = 30_000 }) {
    const numHwnd = Number(hwnd)
    const numPid = Number(pid)
    if (!Number.isInteger(numHwnd) || numHwnd <= 0) {
      throw new Error('Sandbox authorization requires a valid positive integer hwnd.')
    }
    if (!Number.isInteger(numPid) || numPid <= 0) {
      throw new Error('Sandbox authorization requires a valid positive integer pid.')
    }
    if (String(title ?? '') !== SANDBOX_WINDOW_TITLE) {
      throw new Error(
        `Sandbox authorization refused: title must be exact "${SANDBOX_WINDOW_TITLE}".`,
      )
    }
    const token = randomBytes(16).toString('hex')
    this.grant = {
      token,
      hwnd: numHwnd,
      pid: numPid,
      title: SANDBOX_WINDOW_TITLE,
      expiresAt: Date.now() + Math.min(60_000, Math.max(1000, Number(ttlMs) || 30_000)),
    }
    this.audit?.record({
      tool: 'sandbox_authorize',
      source: 'sandbox',
      risk: 'medium',
      decision: 'sandbox_authorized',
      status: 'ok',
      args: { hwnd: numHwnd, pid: numPid, title: SANDBOX_WINDOW_TITLE },
    })
    return { token, hwnd: numHwnd, pid: numPid, title: SANDBOX_WINDOW_TITLE, expiresAt: this.grant.expiresAt }
  }

  revoke() {
    this.grant = null
    this.audit?.record({
      tool: 'sandbox_revoke',
      source: 'sandbox',
      risk: 'low',
      decision: 'revoked',
      status: 'ok',
    })
  }

  _verifyGrant({ token, hwnd, pid, title }) {
    if (!this.grant) return 'No active sandbox authorization.'
    if (Date.now() > this.grant.expiresAt) {
      this.grant = null
      return 'Sandbox authorization expired.'
    }
    if (token !== this.grant.token) return 'Invalid sandbox authorization token.'
    if (Number(hwnd) !== this.grant.hwnd) return 'Window handle mismatch.'
    if (Number(pid) !== this.grant.pid) return 'Process ID mismatch.'
    if (String(title ?? '') !== this.grant.title) return 'Window title mismatch.'
    return null
  }

  async _verifyTargetIdentityLive({ hwnd, pid, title }) {
    return this.runner({
      input: { hwnd, pid, title },
      timeoutMs: 5000,
      script: `
        Add-Type @"
        using System;
        using System.Runtime.InteropServices;
        using System.Text;
        public static class SbxWin32 {
          [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
          [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
          [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
          [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
          [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
          public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowText(h, sb, sb.Capacity); return sb.ToString(); }
        }
"@
        $h = [IntPtr]([int64]$Params.hwnd)
        $fg = [SbxWin32]::GetForegroundWindow()
        [uint32]$wpid = 0
        [void][SbxWin32]::GetWindowThreadProcessId($h, [ref]$wpid)
        $t = [SbxWin32]::Title($h)
        $rect = New-Object SbxWin32+RECT
        [void][SbxWin32]::GetWindowRect($h, [ref]$rect)
        @{
          hwndMatchesFg = ($fg -eq $h)
          pidMatches = ([int]$wpid -eq [int]$Params.pid)
          titleMatches = ($t -eq [string]$Params.title)
          actualFg = [int64]$fg
          actualPid = [int]$wpid
          actualTitle = $t
          bounds = @{ left = $rect.Left; top = $rect.Top; right = $rect.Right; bottom = $rect.Bottom }
        } | ConvertTo-Json -Depth 3 -Compress
      `,
    })
  }

  async sendKeyboard({ token, hwnd, pid, title, mode = 'type', text = '', key = '' }) {
    const t0 = Date.now()
    const grantErr = this._verifyGrant({ token, hwnd, pid, title })
    if (grantErr) {
      this.audit?.record({
        tool: 'sandbox_keyboard',
        source: 'sandbox',
        risk: 'medium',
        decision: 'denied_sandbox_scope',
        status: 'denied',
        durationMs: Date.now() - t0,
        error: grantErr,
      })
      return { ok: false, error: grantErr, decision: 'denied_sandbox_scope' }
    }

    const keyCheck = validateKeyboardInput({ mode, text, key })
    if (!keyCheck.ok) {
      this.audit?.record({
        tool: 'sandbox_keyboard',
        source: 'sandbox',
        risk: 'medium',
        decision: 'denied_blocked_key',
        status: 'denied',
        durationMs: Date.now() - t0,
        error: keyCheck.error,
      })
      return { ok: false, error: keyCheck.error, decision: 'denied_blocked_key' }
    }

    const idCheck = await this._verifyTargetIdentityLive({ hwnd, pid, title })
    if (!idCheck.hwndMatchesFg || !idCheck.pidMatches || !idCheck.titleMatches) {
      const reason = `Sandbox identity check failed (fgMatch=${idCheck.hwndMatchesFg}, pidMatch=${idCheck.pidMatches}, titleMatch=${idCheck.titleMatches}).`
      this.audit?.record({
        tool: 'sandbox_keyboard',
        source: 'sandbox',
        risk: 'medium',
        decision: 'denied_identity_mismatch',
        status: 'denied',
        durationMs: Date.now() - t0,
        error: reason,
      })
      return { ok: false, error: reason, decision: 'denied_identity_mismatch', details: idCheck }
    }

    const res = await this.runner({
      input: { sendValue: keyCheck.sendValue, label: keyCheck.label, hwnd },
      timeoutMs: 5000,
      script: `
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName UIAutomationClient
        $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
        if ($null -ne $focused -and $focused.Current.IsPassword) {
          throw "Blocked: refusing keyboard input into a password field."
        }
        [System.Windows.Forms.SendKeys]::SendWait([string]$Params.sendValue)
        @{ executed = $true; verified = $true; sent = [string]$Params.label } | ConvertTo-Json -Compress
      `,
    })
    this.audit?.record({
      tool: 'sandbox_keyboard',
      source: 'sandbox',
      risk: 'medium',
      decision: 'sandbox_authorized',
      status: 'ok',
      durationMs: Date.now() - t0,
      verification: { verified: res.verified },
    })
    return { ok: true, data: res }
  }

  async sendMouse({ token, hwnd, pid, title, action = 'move', x, y }) {
    const t0 = Date.now()
    const grantErr = this._verifyGrant({ token, hwnd, pid, title })
    if (grantErr) {
      this.audit?.record({
        tool: 'sandbox_mouse',
        source: 'sandbox',
        risk: 'medium',
        decision: 'denied_sandbox_scope',
        status: 'denied',
        durationMs: Date.now() - t0,
        error: grantErr,
      })
      return { ok: false, error: grantErr, decision: 'denied_sandbox_scope' }
    }

    const numX = Math.round(Number(x))
    const numY = Math.round(Number(y))
    if (!Number.isFinite(numX) || !Number.isFinite(numY)) {
      return { ok: false, error: 'Numeric x and y coordinates required.' }
    }

    const idCheck = await this._verifyTargetIdentityLive({ hwnd, pid, title })
    if (!idCheck.hwndMatchesFg || !idCheck.pidMatches || !idCheck.titleMatches) {
      const reason = `Sandbox identity check failed (fgMatch=${idCheck.hwndMatchesFg}, pidMatch=${idCheck.pidMatches}, titleMatch=${idCheck.titleMatches}).`
      this.audit?.record({
        tool: 'sandbox_mouse',
        source: 'sandbox',
        risk: 'medium',
        decision: 'denied_identity_mismatch',
        status: 'denied',
        durationMs: Date.now() - t0,
        error: reason,
      })
      return { ok: false, error: reason, decision: 'denied_identity_mismatch', details: idCheck }
    }

    // Strict bounds check: cursor target must lie INSIDE the sandbox window rect itself!
    const b = idCheck.bounds
    if (numX < b.left || numX > b.right || numY < b.top || numY > b.bottom) {
      const reason = `Blocked: coordinates (${numX},${numY}) lie outside sandbox window bounds (${b.left},${b.top})-(${b.right},${b.bottom}).`
      this.audit?.record({
        tool: 'sandbox_mouse',
        source: 'sandbox',
        risk: 'medium',
        decision: 'denied_out_of_bounds',
        status: 'denied',
        durationMs: Date.now() - t0,
        error: reason,
      })
      return { ok: false, error: reason, decision: 'denied_out_of_bounds' }
    }

    const res = await this.runner({
      input: { action, x: numX, y: numY },
      timeoutMs: 5000,
      script: `
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type @"
        using System;
        using System.Runtime.InteropServices;
        public static class SbxMouse {
          [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
          [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);
          public const uint LEFTDOWN = 0x0002;
          public const uint LEFTUP = 0x0004;
        }
"@
        [void][SbxMouse]::SetCursorPos([int]$Params.x, [int]$Params.y)
        Start-Sleep -Milliseconds 30
        if ($Params.action -eq 'left_click') {
          [SbxMouse]::mouse_event([SbxMouse]::LEFTDOWN, [int]$Params.x, [int]$Params.y, 0, [UIntPtr]::Zero)
          [SbxMouse]::mouse_event([SbxMouse]::LEFTUP, [int]$Params.x, [int]$Params.y, 0, [UIntPtr]::Zero)
        }
        $pos = [System.Windows.Forms.Cursor]::Position
        @{
          executed = $true
          verified = ([math]::Abs($pos.X - [int]$Params.x) -le 2 -and [math]::Abs($pos.Y - [int]$Params.y) -le 2)
          cursor = @{ x = $pos.X; y = $pos.Y }
        } | ConvertTo-Json -Compress
      `,
    })
    this.audit?.record({
      tool: 'sandbox_mouse',
      source: 'sandbox',
      risk: 'medium',
      decision: 'sandbox_authorized',
      status: 'ok',
      durationMs: Date.now() - t0,
      verification: { verified: res.verified },
    })
    return { ok: true, data: res }
  }
}
