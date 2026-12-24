/**
 * Safe fixed-template Windows native PowerShell/.NET runner.
 *
 * Security invariants:
 *   - NEVER executes caller-supplied shell command strings.
 *   - Accepts ONLY internal pre-authored script templates from capabilities.mjs.
 *   - Passes ALL dynamic parameters exclusively via JSON in stdin (`JARVIS_INPUT`),
 *     eliminating string-interpolation / command-injection risks.
 *   - Enforces strict timeout + AbortSignal cancellation + forced kill.
 *   - Runs with `-NoProfile -NonInteractive -ExecutionPolicy Bypass` (no profile
 *     scripts, never requests admin elevation).
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DEFAULT_TIMEOUT_MS = 10_000
const MAX_OUTPUT_BYTES = 1024 * 1024

export function runWindowsScript({
  script,
  input = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal = null,
}) {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('Windows native automation is only supported on Windows.'))
  }
  if (typeof script !== 'string' || !script.trim()) {
    return Promise.reject(new Error('Internal error: missing script template.'))
  }
  if (signal?.aborted) {
    return Promise.reject(new Error('Action cancelled before start.'))
  }

  const envPayload = JSON.stringify(input ?? {})
  // Write UTF-8 WITH BOM to a short-lived temp .ps1 file and invoke via `-File` (`shell: false`).
  // Eliminates Win32 CreateProcess 32,767-char ENAMETOOLONG from base64 -EncodedCommand while
  // preserving full Uzbek/Cyrillic/Unicode fidelity in Windows PowerShell 5.1.
  const wrapped = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::InputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; $ErrorActionPreference = 'Stop'; $InputJson = $env:JARVIS_WIN_INPUT; $Params = if ($InputJson) { $InputJson | ConvertFrom-Json } else { [pscustomobject]@{} };\n${script}`
  const tempScriptPath = join(
    tmpdir(),
    `jarvis-ps-${process.pid}-${randomBytes(6).toString('hex')}.ps1`,
  )

  const removeTemp = () => {
    try {
      unlinkSync(tempScriptPath)
    } catch {
      /* already removed or unavailable */
    }
  }

  try {
    writeFileSync(tempScriptPath, `\uFEFF${wrapped}`, { encoding: 'utf8', mode: 0o600 })
  } catch (err) {
    removeTemp()
    return Promise.reject(err)
  }

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      removeTemp()
      return reject(new Error('Action cancelled before start.'))
    }

    let proc
    try {
      proc = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tempScriptPath],
        {
          shell: false,
          windowsHide: true,
          env: { ...process.env, JARVIS_WIN_INPUT: envPayload },
        },
      )
    } catch (err) {
      removeTemp()
      return reject(err)
    }

    const stdoutChunks = []
    const stderrChunks = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let settled = false

    const finish = (err, val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      removeTemp()
      if (err) reject(err)
      else resolve(val)
    }

    const timer = setTimeout(() => {
      try {
        proc.kill()
      } catch {
        /* ignore */
      }
      finish(new Error(`Windows action timed out after ${timeoutMs}ms.`))
    }, timeoutMs)

    const onAbort = () => {
      try {
        proc.kill()
      } catch {
        /* ignore */
      }
      finish(new Error('Windows action cancelled.'))
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })

    proc.stdout.on('data', (d) => {
      const buf = Buffer.isBuffer(d) ? d : Buffer.from(d)
      if (stdoutBytes < MAX_OUTPUT_BYTES) {
        stdoutChunks.push(buf)
        stdoutBytes += buf.length
      }
    })
    proc.stderr.on('data', (d) => {
      const buf = Buffer.isBuffer(d) ? d : Buffer.from(d)
      if (stderrBytes < 64 * 1024) {
        stderrChunks.push(buf)
        stderrBytes += buf.length
      }
    })
    proc.on('error', (err) => finish(err))
    proc.on('close', (code) => {
      const stdout = Buffer.concat(stdoutChunks).toString('utf8').replace(/^\uFEFF/, '')
      const stderr = Buffer.concat(stderrChunks).toString('utf8').replace(/^\uFEFF/, '')
      if (code !== 0) {
        return finish(
          new Error((stderr || stdout || `PowerShell exited with code ${code}`).trim().slice(0, 600)),
        )
      }
      const trimmed = stdout.trim()
      if (!trimmed) return finish(null, {})
      try {
        finish(null, JSON.parse(trimmed))
      } catch {
        finish(new Error(`Unexpected non-JSON response from Windows helper: ${trimmed.slice(0, 200)}`))
      }
    })
  })
}
