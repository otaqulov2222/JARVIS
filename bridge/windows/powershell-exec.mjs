/**
 * Two-tier safe Windows PowerShell executor for JARVIS.
 *
 * Tier 1 — `powershell_diag` (Read-only diagnostics, runs immediately without modal):
 *   - Strictly allowlisted safe single commands ONLY (zero `;`, `&&`, `||`, `|`, `$(`, backticks,
 *     redirection `>`, or arbitrary code!).
 *   - Network targets (`Test-NetConnection`, `ping`, `nslookup`) strictly reject private/loopback
 *     IPs & hostnames (SSRF guard).
 *   - `Get-Volume` confined strictly to `C:`.
 *
 * Tier 2 — `powershell_run_approved` (Custom command, ALWAYS requires explicit owner confirmation):
 *   - Permanently hard-blocks catastrophic/forbidden patterns: `D:`/`E:`, `.env`, `.jarvis` secrets,
 *     `.claude`, registry edits, firewall changes, `Remove-Item -Recurse`, `rm -rf`, `Format-Volume`,
 *     `diskpart`, `taskkill /F`, `Stop-Process -Force`, `Invoke-Expression`/`iex`, `-EncodedCommand`,
 *     `DownloadString`, piped remote installers.
 *   - Executes ONCE only after owner confirms the EXACT displayed command (`ownerConfirmed=true`).
 *   - Runs with `shell: false`, `windowsHide: true`, strict timeout, capped output, and `redactSecrets()`.
 */

import { spawn } from 'node:child_process'
import { redactSecrets } from '../ai/errors.mjs'

const MAX_OUTPUT_CHARS = 5_000
const DEFAULT_DIAG_TIMEOUT_MS = 15_000
const DEFAULT_APPROVED_TIMEOUT_MS = 20_000

// Permanent hard-block patterns (NEVER allowed even with owner confirmation!).
const HARD_BLOCK_PATTERNS = [
  [/(?:^|[\s"'(=,;])([de]):[\\/]/i, 'D: va E: disklariga kirish qat’iyan bloklangan.'],
  [/\.(?:env)(?:\b|\.)/i, '.env fayllariga kirish bloklangan.'],
  [/\.jarvis[\\/](?:gmail|telegram)/i, 'Maxfiy Gmail/Telegram sessiya papkalariga kirish bloklangan.'],
  [/\.claude\b/i, 'Maxfiy .claude sozlamalariga kirish bloklangan.'],
  [/\b(?:remove-item|rm|del|erase|rd|rmdir)\b[\s\S]*(?:-recurse|\s\/s\b|-rf\b|-r\b)/i, 'Rekursiv fayl o‘chirish qat’iyan bloklangan.'],
  [/\b(?:format-volume|format-disk|clear-disk|diskpart|bcdedit|cipher\s+\/w|sdelete)\b/i, 'Disk/tizimni buzuvchi buyruqlar bloklangan.'],
  [/\b(?:reg\s+(?:delete|add)|set-itemproperty[\s\S]*hklm|remove-itemproperty[\s\S]*hklm)\b/i, 'Windows Registry o‘zgartirish bloklangan.'],
  [/\b(?:new-netfirewallrule|set-netfirewallprofile|remove-netfirewallrule|netsh\s+advfirewall)\b/i, 'Firewall sozlamalarini o‘zgartirish bloklangan.'],
  [/\b(?:taskkill\s+\/f|taskkill\s+.*\/f|stop-process\s+.*-force)\b/i, 'Majburiy process o‘ldirish (force kill) bloklangan.'],
  [/\b(?:invoke-expression|iex)\b/i, 'Dinamik kod bajarish (Invoke-Expression / iex) bloklangan.'],
  [/(?:-encodedcommand|-enc\b|-ec\b)/i, 'Kodlangan PowerShell buyruqlari (-EncodedCommand) bloklangan.'],
  [/downloadstring|downloadfile/i, 'Internetdan to‘g‘ridan-to‘g‘ri kod yuklab bajarish bloklangan.'],
  [/\b(?:invoke-webrequest|iwr|curl|wget)\b[\s\S]*\|/i, 'Internetdan yuklangan natijani pipe orqali bajarish bloklangan.'],
]

export function checkHardBlockedCommand(rawCmd) {
  const s = String(rawCmd ?? '').trim()
  if (!s) return { blocked: true, reason: 'PowerShell buyrug‘i bo‘sh.' }
  if (s.length > 500) return { blocked: true, reason: 'PowerShell buyrug‘i juda uzun (maksimal 500 belgi).' }
  for (const [re, reason] of HARD_BLOCK_PATTERNS) {
    if (re.test(s)) return { blocked: true, reason }
  }
  return { blocked: false, reason: null }
}

function isSafePublicHost(rawHost) {
  const h = String(rawHost ?? '').trim().replace(/^["']|["']$/g, '').toLowerCase()
  if (!h || h.length > 120) return false
  if (!/^[a-z0-9.-]+$/.test(h)) return false
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return false
  // Reject loopback, RFC1918 private, and link-local IPv4 ranges (SSRF protection)
  if (/^(?:127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(h)) return false
  return true
}

/**
 * Validate a command against the strict Tier 1 read-only diagnostic allowlist.
 * Returns { allowed: true, script: string, label: string } or { allowed: false }.
 */
export function buildSafeDiagnosticScript(rawCmd) {
  const s = String(rawCmd ?? '').trim()
  if (!s || s.length > 200) return { allowed: false }
  const block = checkHardBlockedCommand(s)
  if (block.blocked) return { allowed: false, reason: block.reason }
  // Reject chaining, piping, subexpressions, backticks, redirection in Tier 1!
  if (/[;&|`$<>]/.test(s)) return { allowed: false }

  const lower = s.toLowerCase()

  // Test-NetConnection [-ComputerName] <host> [-Port <port>]
  const tnc = /^test-netconnection(?:\s+(?:-computername\s+)?([^\s]+))?(?:\s+-port\s+(\d{1,5}))?$/i.exec(s)
  if (tnc) {
    const host = tnc[1] || 'google.com'
    if (!isSafePublicHost(host)) return { allowed: false, reason: 'Faqat ochiq internet manzillarini tekshirish mumkin.' }
    const port = tnc[2] ? Number(tnc[2]) : null
    if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) return { allowed: false }
    const portArg = port ? ` -Port ${port}` : ''
    return {
      allowed: true,
      label: `Test-NetConnection ${host}${portArg}`,
      script: `Test-NetConnection -ComputerName '${host}'${portArg} | Format-List ComputerName,RemoteAddress,PingSucceeded,PingReplyDetails,TcpTestSucceeded | Out-String`,
    }
  }

  // ping [-n <1..4>] <host>
  const pingM = /^ping(?:\s+-n\s+([1-4]))?\s+([^\s]+)$/i.exec(s)
  if (pingM) {
    const cnt = pingM[1] ? Number(pingM[1]) : 2
    const host = pingM[2]
    if (!isSafePublicHost(host)) return { allowed: false, reason: 'Faqat ochiq internet manzillarini tekshirish mumkin.' }
    return {
      allowed: true,
      label: `ping -n ${cnt} ${host}`,
      script: `ping.exe -n ${cnt} '${host}' | Out-String`,
    }
  }

  // nslookup <host>
  const nsM = /^nslookup\s+([^\s]+)$/i.exec(s)
  if (nsM) {
    const host = nsM[1]
    if (!isSafePublicHost(host)) return { allowed: false, reason: 'Faqat ochiq internet manzillarini tekshirish mumkin.' }
    return {
      allowed: true,
      label: `nslookup ${host}`,
      script: `nslookup.exe '${host}' | Out-String`,
    }
  }

  if (/^ipconfig(?:\s+\/all)?$/i.test(lower)) {
    const allFlag = /\/all/i.test(lower) ? ' /all' : ''
    return {
      allowed: true,
      label: `ipconfig${allFlag}`,
      script: `ipconfig.exe${allFlag} | Out-String`,
    }
  }
  if (/^get-netadapter$/i.test(lower)) {
    return {
      allowed: true,
      label: 'Get-NetAdapter',
      script: `Get-NetAdapter | Select-Object Name,InterfaceDescription,Status,LinkSpeed | Format-Table -AutoSize | Out-String`,
    }
  }
  if (/^get-netipaddress$/i.test(lower)) {
    return {
      allowed: true,
      label: 'Get-NetIPAddress',
      script: `Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -ne '127.0.0.1' } | Select-Object InterfaceAlias,IPAddress,PrefixLength | Format-Table -AutoSize | Out-String`,
    }
  }
  if (/^get-process$/i.test(lower)) {
    return {
      allowed: true,
      label: 'Get-Process (Top 12 RAM)',
      script: `Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 12 Name,Id,@{N='RAM_MB';E={[math]::Round($_.WorkingSet64/1MB,1)}} | Format-Table -AutoSize | Out-String`,
    }
  }
  if (/^get-service$/i.test(lower)) {
    return {
      allowed: true,
      label: 'Get-Service (Running top 15)',
      script: `Get-Service | Where-Object { $_.Status -eq 'Running' } | Select-Object -First 15 Name,DisplayName,Status | Format-Table -AutoSize | Out-String`,
    }
  }
  if (/^get-volume(?:\s+(?:-driveletter\s+)?c:?)?$/i.test(lower)) {
    return {
      allowed: true,
      label: 'Get-Volume C:',
      script: `Get-Volume -DriveLetter C | Select-Object DriveLetter,FileSystemLabel,@{N='FreeGB';E={[math]::Round($_.SizeRemaining/1GB,2)}},@{N='SizeGB';E={[math]::Round($_.Size/1GB,2)}} | Format-Table -AutoSize | Out-String`,
    }
  }
  if (/^get-date$/i.test(lower)) {
    return { allowed: true, label: 'Get-Date', script: `Get-Date -Format 'yyyy-MM-dd HH:mm:ss dddd'` }
  }
  if (/^get-location$/i.test(lower)) {
    return { allowed: true, label: 'Get-Location', script: `(Get-Location).Path` }
  }
  if (/^hostname$/i.test(lower)) {
    return { allowed: true, label: 'hostname', script: `hostname.exe` }
  }
  if (/^whoami$/i.test(lower)) {
    return { allowed: true, label: 'whoami', script: `whoami.exe` }
  }
  return { allowed: false }
}

/**
 * Extract an explicit PowerShell command from natural Uzbek/Russian/English user text.
 * Returns { command: string | null } (leaves "yangi powershell och" untouched as null!).
 */
export function extractPowerShellCommand(rawText) {
  const s = String(rawText ?? '').trim()
  if (!s) return null
  // Pure app-open commands MUST NOT be hijacked into shell execution.
  if (/^\s*(?:yangi\s+)?powershell(?:ni)?\s+(?:och|yop|ishga\s+tushir)[\s!.]*$/i.test(s)) return null

  // Form 1: "powershell: <cmd>" or "ps: <cmd>"
  const colonM = /^(?:powershell|ps)\s*:\s*([\s\S]+)$/i.exec(s)
  if (colonM && colonM[1].trim()) return colonM[1].trim()

  // Form 2: "powershellda <cmd> [bajar|ishga tushir|tekshir|ko'rsat]"
  const inPsM = /^(?:yangi\s+)?powershell(?:da|dan)?\s+([\s\S]+?)(?:\s+(?:buyrug['ʼʻ’`]?ini\s+)?(?:bajar\w*|ishga\s+tushir\w*|run|execute|tekshir\w*|ko['ʼʻ’`]?rsat\w*|chiqar\w*))?[\s.!?]*$/i.exec(s)
  if (inPsM) {
    let cmd = inPsM[1].trim().replace(/^["'“”`]+|["'“”`]+$/g, '').replace(/\s+ni$/i, '').trim()
    // Only treat as explicit PS command when it looks like a real PowerShell cmdlet or CLI command
    if (/^(?:test-netconnection|get-\w+|ipconfig|ping|nslookup|hostname|whoami|dir\b|ls\b|netstat|systeminfo|node\b|npm\b|git\b|python\b|echo\b|write-output|measure-object|resolve-dnsname|tracert)\b/i.test(cmd)) {
      return cmd
    }
    // Or explicit quoted command inside "powershellda "..." bajar"
    const quoted = /^["'“”`]([^"'“”`]{2,400})["'“”`]$/.exec(inPsM[1].trim())
    if (quoted) return quoted[1].trim()
  }

  // Form 3: bare allowlisted diagnostic cmdlet ("Test-NetConnection google.com", "ipconfig /all", "Get-Volume")
  if (/^(?:test-netconnection|get-netadapter|get-netipaddress|get-volume|ipconfig|nslookup)\b/i.test(s)) {
    return s.replace(/[.!?]+$/, '').trim()
  }
  return null
}

function runRawPowerShell(script, { timeoutMs = DEFAULT_DIAG_TIMEOUT_MS, signal = null, spawnImpl = spawn } = {}) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      return resolve({ ok: false, exitCode: -1, stdout: '', stderr: 'PowerShell faqat Windows tizimida ishlaydi.', timedOut: false })
    }
    if (signal?.aborted) {
      return resolve({ ok: false, exitCode: -1, stdout: '', stderr: 'Buyruq bekor qilindi.', timedOut: false, cancelled: true })
    }
    const child = spawnImpl(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ' + script],
      { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    const finish = (res) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      resolve(res)
    }
    const onAbort = () => {
      try { child.kill() } catch { /* ignore */ }
      finish({ ok: false, exitCode: -1, stdout: redactSecrets(stdout.trim()), stderr: 'Buyruq bekor qilindi.', timedOut: false, cancelled: true })
    }
    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill() } catch { /* ignore */ }
      finish({
        ok: false,
        exitCode: -1,
        stdout: redactSecrets(stdout.slice(0, MAX_OUTPUT_CHARS).trim()),
        stderr: `PowerShell buyruq vaqti tugadi (${Math.round(timeoutMs / 1000)} s).`,
        timedOut: true,
      })
    }, timeoutMs)
    signal?.addEventListener?.('abort', onAbort, { once: true })
    child.stdout.on('data', (d) => {
      if (stdout.length < MAX_OUTPUT_CHARS) stdout += d.toString('utf8')
    })
    child.stderr.on('data', (d) => {
      if (stderr.length < 2_000) stderr += d.toString('utf8')
    })
    child.on('error', (err) => finish({ ok: false, exitCode: -1, stdout: '', stderr: redactSecrets(String(err?.message ?? err)), timedOut: false }))
    child.on('close', (code) => {
      const cleanOut = redactSecrets(stdout.slice(0, MAX_OUTPUT_CHARS).trim())
      const cleanErr = redactSecrets(stderr.slice(0, 1_500).trim())
      finish({
        ok: code === 0,
        exitCode: code ?? 0,
        stdout: cleanOut,
        stderr: cleanErr,
        timedOut,
      })
    })
  })
}

export async function runSafePowerShellDiag({ command, signal = null, timeoutMs = DEFAULT_DIAG_TIMEOUT_MS, spawnImpl = spawn } = {}) {
  const check = buildSafeDiagnosticScript(command)
  if (!check.allowed) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: check.reason ? 'blocked_command' : 'not_allowlisted_diag',
      error: check.reason || 'Bu buyruq avtomatik read-only ro‘yxatda yo‘q — tasdiq talab qilinadi.',
    }
  }
  const res = await runRawPowerShell(check.script, { timeoutMs, signal, spawnImpl })
  return {
    ok: res.ok,
    verified: res.ok,
    state: res.ok ? 'verified' : 'failed',
    tier: 'read_only_diag',
    command: check.label,
    exitCode: res.exitCode,
    output: res.stdout || res.stderr || '(bo‘sh natija)',
    error: res.ok ? null : (res.stderr || `PowerShell xatosi (code=${res.exitCode})`),
  }
}

export async function runApprovedPowerShell({
  command,
  ownerConfirmed = false,
  signal = null,
  timeoutMs = DEFAULT_APPROVED_TIMEOUT_MS,
  spawnImpl = spawn,
} = {}) {
  const cmd = String(command ?? '').trim()
  const block = checkHardBlockedCommand(cmd)
  if (block.blocked) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: 'hard_blocked',
      error: block.reason,
    }
  }
  if (!ownerConfirmed) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: 'confirmation_required',
      command: cmd,
      error: 'Custom PowerShell buyrug‘ini bajarish uchun aniq tasdiq kerak.',
    }
  }
  const res = await runRawPowerShell(cmd, { timeoutMs, signal, spawnImpl })
  return {
    ok: res.ok,
    verified: res.ok,
    state: res.ok ? 'verified' : 'failed',
    tier: 'owner_approved',
    command: cmd,
    exitCode: res.exitCode,
    output: res.stdout || res.stderr || '(bo‘sh natija)',
    error: res.ok ? null : (res.stderr || `PowerShell xatosi (code=${res.exitCode})`),
  }
}
