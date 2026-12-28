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
const CLEANUP_RETRY_DELAYS_MS = [20, 40, 60, 100, 150, 250]
const KILL_CLOSE_GRACE_MS = 1500
const RETRYABLE_UNLINK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])

function tryUnlinkSync(filePath) {
  try {
    unlinkSync(filePath)
    return { removed: true, retryable: false }
  } catch (err) {
    const code = err?.code
    if (code === 'ENOENT') return { removed: true, retryable: false }
    return { removed: false, retryable: RETRYABLE_UNLINK_CODES.has(code) }
  }
}

async function unlinkWithRetry(filePath, delaysMs = CLEANUP_RETRY_DELAYS_MS) {
  const first = tryUnlinkSync(filePath)
  if (first.removed || !first.retryable) return first.removed
  for (const delay of delaysMs) {
    await new Promise((r) => setTimeout(r, delay))
    const attempt = tryUnlinkSync(filePath)
    if (attempt.removed || !attempt.retryable) return attempt.removed
  }
  return false
}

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

  let tempRemoved = false
  const removeTemp = () => {
    if (tempRemoved) return
    if (tryUnlinkSync(tempScriptPath).removed) tempRemoved = true
  }
  const removeTempWithRetry = async () => {
    if (tempRemoved) return true
    const ok = await unlinkWithRetry(tempScriptPath)
    if (ok) tempRemoved = true
    return ok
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
    let closed = false
    let pendingError = null
    let killGraceTimer = null

    const settle = (err, val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killGraceTimer) {
        clearTimeout(killGraceTimer)
        killGraceTimer = null
      }
      if (signal) signal.removeEventListener('abort', onAbort)
      if (err) reject(err)
      else resolve(val)
    }

    const finishAfterCleanup = (err, val) => {
      if (settled) return
      void removeTempWithRetry().finally(() => {
        settle(err, val)
      })
    }

    const startKillGraceTimer = () => {
      if (killGraceTimer || closed) return
      killGraceTimer = setTimeout(() => {
        killGraceTimer = null
        finishAfterCleanup(pendingError)
      }, KILL_CLOSE_GRACE_MS)
      killGraceTimer.unref?.()
    }

    const requestTermination = (err) => {
      if (settled || pendingError) return
      pendingError = err
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      try {
        proc.kill()
      } catch {
        /* process may already have exited */
      }
      if (closed || proc.pid == null) {
        finishAfterCleanup(pendingError)
      } else {
        startKillGraceTimer()
      }
    }

    const timer = setTimeout(() => {
      requestTermination(new Error(`Windows action timed out after ${timeoutMs}ms.`))
    }, timeoutMs)

    const onAbort = () => {
      requestTermination(new Error('Windows action cancelled.'))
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
    proc.on('error', (err) => {
      if (!pendingError) pendingError = err
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      if (closed || proc.pid == null) {
        finishAfterCleanup(pendingError)
      } else {
        startKillGraceTimer()
      }
    })
    proc.on('close', (code) => {
      closed = true
      clearTimeout(timer)
      if (killGraceTimer) {
        clearTimeout(killGraceTimer)
        killGraceTimer = null
      }
      if (signal) signal.removeEventListener('abort', onAbort)

      const errToReport = pendingError
      let parsedVal = {}
      let parseErr = null
      if (!errToReport) {
        const stdout = Buffer.concat(stdoutChunks).toString('utf8').replace(/^\uFEFF/, '')
        const stderr = Buffer.concat(stderrChunks).toString('utf8').replace(/^\uFEFF/, '')
        if (code !== 0) {
          parseErr = new Error((stderr || stdout || `PowerShell exited with code ${code}`).trim().slice(0, 600))
        } else {
          const trimmed = stdout.trim()
          if (trimmed) {
            try {
              parsedVal = JSON.parse(trimmed)
            } catch {
              parseErr = new Error(`Unexpected non-JSON response from Windows helper: ${trimmed.slice(0, 200)}`)
            }
          }
        }
      }

      void removeTempWithRetry().finally(() => {
        if (errToReport) settle(errToReport)
        else if (parseErr) settle(parseErr)
        else settle(null, parsedVal)
      })
    })
  })
}
