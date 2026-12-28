/**
 * Safe Telegram Desktop chat / channel / Saved Messages navigator.
 *
 * Strictly navigation-only (NEVER sends, edits, or deletes messages!).
 * Leaves `bridge/windows/telegram-adapter.mjs` completely untouched.
 */

import { runWindowsScript } from './native-runner.mjs'
import { PS_CANONICAL_TELEGRAM_BINDING_HELPER } from './telegram-binding.mjs'
import { normalizeTelegramChatTitle, isSelfChatRecipient } from './telegram-adapter.mjs'

export const SELF_CHAT_NORMALIZED_TITLES = new Set([
  'saved messages',
  'избранное',
  'saqlangan xabarlar',
  'saralangan xabarlar',
  'сақланган хабарлар',
  'сараланган хабарлар',
])

export function isSavedMessagesOrSaralangan(query = '') {
  const norm = normalizeTelegramChatTitle(query)
  if (!norm) return false
  if (SELF_CHAT_NORMALIZED_TITLES.has(norm)) return true
  if (/^(?:saralangan|saqlangan|saved)\s+(?:xabar\w*|messages?)(?:\s+(?:kanali|chati|bo['ʼʻ’`]?limi))?$/i.test(norm)) {
    return true
  }
  return isSelfChatRecipient(query)
}

export function extractTelegramChatOpenQuery(rawText = '') {
  const s = String(rawText ?? '').trim()
  if (!s) return { query: null, isSelfChat: false }
  const cleaned = s
    .replace(/^(?:telegram(?:['ʼʻ’`]?(?:da|dan|ni))?\s+(?:ochib\s+|orqali\s+)?)+/i, '')
    .replace(/^(?:meng?a\s+|iltimos\s+|hozir\s+|endi\s+)/i, '')
    .replace(/\s+(?:kanal(?:i|ini|ni)?|chat(?:i|ini|ni)?|guruh(?:i|ini|ni)?|kontakt(?:i|ini|ni)?|bo['ʼʻ’`]?lim(?:i|ini|ni)?)(?:\s+(?:och\w*|top\w*|qidir\w*|tanla\w*))*[\s.!]*$/i, '')
    .replace(/\s+(?:ochib\s+ber|och\w*|top\w*|qidir\w*|tanla\w*)[\s.!]*$/i, '')
    .replace(/^["'“”«»]+|["'“”«»]+$/g, '')
    .trim()
  if (!cleaned) return { query: null, isSelfChat: false }
  const isSelf = isSavedMessagesOrSaralangan(cleaned)
  return { query: cleaned, isSelfChat: isSelf }
}

const PS_OPEN_CHAT_SCRIPT = String.raw`
${PS_CANONICAL_TELEGRAM_BINDING_HELPER}

Add-Type -AssemblyName System.Windows.Forms
if (-not ('TgNavInput' -as [type])) {
  Add-Type @"
  using System;
  using System.Runtime.InteropServices;
  public static class TgNavInput {
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    public const byte VK_CONTROL = 0x11;
    public const byte VK_RETURN = 0x0D;
    public const byte VK_ESCAPE = 0x1B;
    public const byte VK_DOWN = 0x28;
    public const byte VK_A = 0x41;
    public const byte VK_F = 0x46;
    public const byte VK_V = 0x56;
    public const byte VK_0 = 0x30;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public static void Tap(byte vk) {
      keybd_event(vk, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(35);
      keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }
    public static void CtrlKey(byte vk) {
      keybd_event(VK_CONTROL, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(35);
      keybd_event(vk, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(35);
      keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
      System.Threading.Thread.Sleep(25);
      keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }
  }
"@
}

$rawQuery = [string]$Params.query
$isSelf = [bool]$Params.isSelfChat
$candidates = @($Params.candidates | Where-Object { $_ -and [string]$_ -ne '' })

function Emit-Result($obj) {
  $obj | ConvertTo-Json -Depth 4 -Compress
  exit 0
}

$bind = Resolve-CanonicalTelegramBinding
if (-not $bind.ok -and [int64]$bind.hwnd -eq 0) {
  Emit-Result @{ ok = $false; verified = $false; code = 'telegram_not_running'; error = 'Telegram Desktop ochiq emas.' }
}

function Invoke-RobustTelegramRestore($initialBind) {
  $b = $initialBind
  $r = Restore-CanonicalTelegramWindow -Hwnd ([int64]$b.hwnd) -ExpectedPid ([int]$b.pid) -ExePath ([string]$b.executablePath)
  if ($r.ok) {
    return @{ ok = $true; bind = $b; restore = $r }
  }
  # Retry once after short pause & re-bind (handles tray wake HWND recreation and Windows ForegroundLockTimeout).
  Start-Sleep -Milliseconds 300
  $b2 = Resolve-CanonicalTelegramBinding
  if ($b2.ok -and [int64]$b2.hwnd -ne 0) {
    $r2 = Restore-CanonicalTelegramWindow -Hwnd ([int64]$b2.hwnd) -ExpectedPid ([int]$b2.pid) -ExePath ([string]$b2.executablePath)
    if ($r2.ok) {
      return @{ ok = $true; bind = $b2; restore = $r2 }
    }
    return @{ ok = $false; bind = $b2; restore = $r2 }
  }
  return @{ ok = $false; bind = $b; restore = $r }
}

$rob = Invoke-RobustTelegramRestore $bind
if (-not $rob.ok) {
  $failCode = if ($rob.restore -and $rob.restore.code) { [string]$rob.restore.code } else { 'focus_failed' }
  $failMsg = if ($failCode -eq 'tray_restore_failed') {
    "Telegram jarayoni ishlamoqda, lekin tray'dan asosiy oynasini tiklab bo'lmadi."
  } else {
    "Telegram oynasini oldinga chiqarib bo'lmadi."
  }
  Emit-Result @{ ok = $false; verified = $false; code = $failCode; error = $failMsg }
}
$hwnd = [IntPtr]([int64]$rob.bind.hwnd)

Start-Sleep -Milliseconds 180
$titleBefore = [TgCanonWin32]::Title($hwnd)

function Test-SelfTitle([string]$t) {
  if (-not $t) { return $false }
  $clean = ($t -replace '[\u200E\u200F\u202A-\u202E\uFEFF]', '').Trim().ToLowerInvariant()
  $clean = ($clean -replace '\s*[\-\u2013\u2014]\s*\(\d+\)\s*$', '').Trim()
  $clean = ($clean -replace '\s*\(\d+\)\s*$', '').Trim()
  $clean = ($clean -replace '\s*[\-\u2013\u2014]\s*telegram.*$', '').Trim()
  return @('saved messages', 'избранное', 'saqlangan xabarlar', 'saralangan xabarlar', 'сақланган хабарлар', 'сараланган хабарлар') -contains $clean
}

# Saved Messages shortcut (Ctrl+0) is the fastest, cleanest native path.
if ($isSelf) {
  [TgNavInput]::Tap([TgNavInput]::VK_ESCAPE)
  Start-Sleep -Milliseconds 120
  [TgNavInput]::CtrlKey([TgNavInput]::VK_0)
  Start-Sleep -Milliseconds 420
  $tNow = [TgCanonWin32]::Title($hwnd)
  if (Test-SelfTitle $tNow) {
    Emit-Result @{ ok = $true; verified = $true; titleBefore = $titleBefore; titleAfter = $tNow; method = 'ctrl_0'; isSelfChat = $true }
  }
}

$prevClip = $null
try { $prevClip = [System.Windows.Forms.Clipboard]::GetText() } catch {}

try {
  foreach ($cand in $candidates) {
    $qText = [string]$cand
    [TgNavInput]::Tap([TgNavInput]::VK_ESCAPE)
    Start-Sleep -Milliseconds 150
    [TgNavInput]::Tap([TgNavInput]::VK_ESCAPE)
    Start-Sleep -Milliseconds 150
    [TgNavInput]::CtrlKey([TgNavInput]::VK_F)
    Start-Sleep -Milliseconds 260
    [TgNavInput]::CtrlKey([TgNavInput]::VK_A)
    Start-Sleep -Milliseconds 80
    [System.Windows.Forms.Clipboard]::SetText($qText)
    Start-Sleep -Milliseconds 80
    [TgNavInput]::CtrlKey([TgNavInput]::VK_V)
    Start-Sleep -Milliseconds 850
    [TgNavInput]::Tap([TgNavInput]::VK_DOWN)
    Start-Sleep -Milliseconds 160
    [TgNavInput]::Tap([TgNavInput]::VK_RETURN)
    Start-Sleep -Milliseconds 500
    $tAfter = [TgCanonWin32]::Title($hwnd)
    if ($isSelf -and (Test-SelfTitle $tAfter)) {
      Emit-Result @{ ok = $true; verified = $true; titleBefore = $titleBefore; titleAfter = $tAfter; method = 'search'; matchedCandidate = $qText; isSelfChat = $true }
    }
    $normAfter = ($tAfter -replace '[\u200E\u200F\u202A-\u202E\uFEFF]', '').Trim().ToLowerInvariant()
    $normCand = $qText.Trim().ToLowerInvariant()
    if ($normAfter -and ($normAfter.Contains($normCand) -or ($tAfter -ne $titleBefore -and -not $isSelf))) {
      Emit-Result @{ ok = $true; verified = $normAfter.Contains($normCand); titleBefore = $titleBefore; titleAfter = $tAfter; method = 'search'; matchedCandidate = $qText; isSelfChat = $isSelf }
    }
  }
} finally {
  try {
    if ($null -ne $prevClip) { [System.Windows.Forms.Clipboard]::SetText($prevClip) }
  } catch {}
}

$tFinal = [TgCanonWin32]::Title($hwnd)
Emit-Result @{
  ok = $false
  verified = $false
  code = 'chat_not_found'
  titleBefore = $titleBefore
  titleAfter = $tFinal
  error = "Telegram ichida '$rawQuery' chati/kanali topilmadi yoki ochilgani tasdiqlanmadi."
}
`

export async function openTelegramChat({
  query,
  isSelfChat = false,
  signal,
  runner = runWindowsScript,
} = {}) {
  const cleanQuery = String(query ?? '').trim()
  const self = Boolean(isSelfChat) || isSavedMessagesOrSaralangan(cleanQuery)
  if (!cleanQuery && !self) {
    return { ok: false, verified: false, state: 'failed', code: 'missing_query', error: 'Ochish uchun chat yoki kanal nomi ko‘rsatilmadi.' }
  }
  const candidates = self
    ? [...new Set(['Избранное', 'Saved Messages', cleanQuery].filter(Boolean))]
    : [cleanQuery]

  try {
    const res = await runner({
      script: PS_OPEN_CHAT_SCRIPT,
      input: { query: cleanQuery || 'Saved Messages', isSelfChat: self, candidates },
      timeoutMs: 18_000,
      signal,
    })
    if (res?.ok && res?.verified) {
      return {
        ok: true,
        verified: true,
        state: 'verified',
        isSelfChat: self,
        titleAfter: res.titleAfter || cleanQuery,
        method: res.method || 'search',
      }
    }
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: res?.code || 'chat_not_found',
      titleAfter: res?.titleAfter || '',
      error: res?.error || `Telegram ichida "${cleanQuery}" ochilgani tasdiqlanmadi.`,
    }
  } catch (err) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: 'open_chat_error',
      error: String(err?.message ?? err).slice(0, 140),
    }
  }
}
