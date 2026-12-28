/**
 * Safe Telegram Desktop Voice & Video Call Initiator.
 *
 * Security & honesty invariants:
 *   - Leaves `bridge/windows/telegram-adapter.mjs` completely untouched.
 *   - Uses `Resolve-CanonicalTelegramBinding` + `Restore-CanonicalTelegramWindow` WITH
 *     verified `-ExpectedPid` and `-ExePath` (handles tray wake & ForegroundLockTimeout).
 *   - Strictly blocks bulk/group/channel calls.
 *   - Strictly verifies active chat header matches target contact before touching any Call control.
 *   - Uses Windows UI Automation named button matching ONLY (NEVER clicks blind pixel coordinates!).
 *   - Single-shot Invoke/Click with 10-second per-contact idempotency cooldown (NEVER double-calls!).
 *   - Reports honest state:
 *       CALL_STARTED_VERIFIED     — Call window detected after UIA Invoke/Click.
 *       CALL_BUTTON_CLICKED       — Real Call button invoked cleanly via UIA.
 *       CHAT_OPENED_MANUAL_CALL   — Exact chat verified open & brought to front, but Telegram
 *                                   Qt header did not expose the Video/Audio button to UIA.
 */

import { runWindowsScript } from './native-runner.mjs'
import { PS_CANONICAL_TELEGRAM_BINDING_HELPER } from './telegram-binding.mjs'

const CALL_COOLDOWN_MS = 10_000
const _recentCalls = new Map()

export function clearTelegramCallCooldowns() {
  _recentCalls.clear()
}

export function extractTelegramCallRequest(rawText = '') {
  const s = String(rawText ?? '').trim()
  if (!s) return { contact: null, callType: 'audio', isGroupOrBulk: false }
  const lower = s.toLowerCase()
  const isVideo = /(?:video\s*(?:qo['ʼʻ’`]?ng['ʼʻ’`]?iroq|qong['ʼʻ’`]?iroq|call|aloqa)|по\s+видео|видео\s*(?:звон|қўнғироқ|вызов)|videocall|videozvonok)/iu.test(lower)
  const isGroupOrBulk = /(?:hammaga|barchaga|guruhga|kanalga|barcha\s+kontakt|group\s+call|channel|broadcast|всем|групп|канал)/i.test(lower)

  let c = s
    .replace(/^(?:(?:jarvis|iltimos|hozir|endi|menga|men\s+uchun|теперь|сейчас|пожалуйста)[,:\s]+)+/iu, '')
    .replace(/^(?:(?:telegram(?:['ʼʻ’`]?(?:da|dan|ga|ni|orqali))?|телеграм\w*)\s+)+/iu, '')
    .replace(/^(?:(?:dasturi\w*|ilovasi\w*|orqali|ochib|och)\s+)+/iu, '')
    // Remove call phrase and trailing verbs
    .replace(/\s*(?:video\s*(?:qo['ʼʻ’`]?ng['ʼʻ’`]?iroq|qong['ʼʻ’`]?iroq|call)|ovozli\s*(?:qo['ʼʻ’`]?ng['ʼʻ’`]?iroq|qong['ʼʻ’`]?iroq|call)|audio\s*(?:qo['ʼʻ’`]?ng['ʼʻ’`]?iroq|qong['ʼʻ’`]?iroq|call)|qo['ʼʻ’`]?ng['ʼʻ’`]?iroq|qong['ʼʻ’`]?iroq|telefon|видео\s*(?:звон\w*|қўнғироқ\w*)|звон\w*|қўнғироқ\w*|call)(?:\s+(?:qil\w*|boshla\w*|yubor\w*|och\w*|ber\w*|et\w*|сделай|начни|позвони|қил\w*|бошла\w*))?[\s.!?]*$/iu, '')
    // Leading Russian/English verbs ("позвони X", "call X")
    .replace(/^(?:позвони(?:ть)?(?:\s+по\s+видео)?|сделай\s+(?:видео)?звонок|call|video\s+call)\s+/iu, '')
    // Remove Uzbek contact suffixes
    .replace(/\s+(?:k[ao]ntaktig[ae]|kontaktinga|kontaktini|kontaktga|контактга|контактыга|контактига|контакт)\s*$/iu, '')
    .replace(/(?:['ʼʻ’`]?(?:ga|ni)|га|ни)\s*$/iu, '')
    .replace(/^["'“”«»]+|["'“”«»]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!c || /^(?:qo['ʼʻ’`]?ng['ʼʻ’`]?iroq|qongiroq|video|audio|ovozli|telegram|call|boshla|qil)$/i.test(c)) {
    return { contact: null, callType: isVideo ? 'video' : 'audio', isGroupOrBulk }
  }
  return { contact: c, callType: isVideo ? 'video' : 'audio', isGroupOrBulk }
}

export const PS_TELEGRAM_CALL_SCRIPT = String.raw`
${PS_CANONICAL_TELEGRAM_BINDING_HELPER}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

if (-not ('TgCallInput' -as [type])) {
  Add-Type @"
  using System;
  using System.Runtime.InteropServices;
  public static class TgCallInput {
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);
    public const byte VK_CONTROL = 0x11;
    public const byte VK_RETURN = 0x0D;
    public const byte VK_ESCAPE = 0x1B;
    public const byte VK_DOWN = 0x28;
    public const byte VK_A = 0x41;
    public const byte VK_F = 0x46;
    public const byte VK_V = 0x56;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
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
    public static void ClickAt(int x, int y) {
      SetCursorPos(x, y);
      System.Threading.Thread.Sleep(60);
      mouse_event(MOUSEEVENTF_LEFTDOWN, x, y, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(45);
      mouse_event(MOUSEEVENTF_LEFTUP, x, y, 0, UIntPtr.Zero);
    }
  }
"@
}

$contact = [string]$Params.contact
$callType = [string]$Params.callType
$wantVideo = ($callType -eq 'video')

function Emit-Result($obj) {
  $obj | ConvertTo-Json -Depth 4 -Compress
  exit 0
}

function Normalize-Title([string]$t) {
  if (-not $t) { return '' }
  $c = ($t -replace '[\u200E\u200F\u202A-\u202E\uFEFF]', '').Trim().ToLowerInvariant()
  $c = ($c -replace '\s*[\-\u2013\u2014]\s*\(\d+\)\s*$', '').Trim()
  $c = ($c -replace '\s*\(\d+\)\s*$', '').Trim()
  $c = ($c -replace '\s*[\-\u2013\u2014]\s*telegram.*$', '').Trim()
  return $c
}

function Invoke-UiaElement($el) {
  try {
    $pat = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pat)) {
      $pat.Invoke()
      return 'invoke_pattern'
    }
  } catch {}
  try {
    $rc = $el.Current.BoundingRectangle
    if ($rc.Width -gt 2 -and $rc.Height -gt 2) {
      $cx = [int]($rc.X + $rc.Width / 2)
      $cy = [int]($rc.Y + $rc.Height / 2)
      [TgCallInput]::ClickAt($cx, $cy)
      return 'uia_rect_click'
    }
  } catch {}
  return ''
}

function Count-VisibleTelegramWindows([int]$tgPid) {
  $script:__tgVisCnt = 0
  $script:__tgCallWin = $false
  $cb = [TgCanonWin32+EnumProc]{
    param($h, $l)
    [uint32]$wp = 0
    [void][TgCanonWin32]::GetWindowThreadProcessId($h, [ref]$wp)
    if ([int]$wp -eq $tgPid -and [TgCanonWin32]::IsWindowVisible($h)) {
      $script:__tgVisCnt++
      $ttl = [TgCanonWin32]::Title($h)
      if ($ttl -match '(Call|Звонок|Видеозвонок|Calling|Вызов|Соединение|Qo.?ng.?iroq)') {
        $script:__tgCallWin = $true
      }
    }
    return $true
  }
  [void][TgCanonWin32]::EnumWindows($cb, [IntPtr]::Zero)
  return @{ count = $script:__tgVisCnt; callTitle = $script:__tgCallWin }
}

# 1. Canonical Telegram binding + robust tray/foreground restore (WITH ExpectedPid & ExePath!).
$bind = Resolve-CanonicalTelegramBinding
if (-not $bind.ok -and [int64]$bind.hwnd -eq 0) {
  Emit-Result @{ ok = $false; verified = $false; state = 'FAILED'; code = 'telegram_not_running'; error = 'Telegram Desktop ochiq emas.' }
}

$rob = $null
for ($attempt = 0; $attempt -lt 2; $attempt++) {
  $bNow = if ($attempt -eq 0) { $bind } else { Start-Sleep -Milliseconds 300; Resolve-CanonicalTelegramBinding }
  if (-not $bNow -or [int64]$bNow.hwnd -eq 0) { continue }
  $rNow = Restore-CanonicalTelegramWindow -Hwnd ([int64]$bNow.hwnd) -ExpectedPid ([int]$bNow.pid) -ExePath ([string]$bNow.executablePath)
  $rob = @{ bind = $bNow; restore = $rNow }
  if ($rNow.ok) { break }
}
if (-not $rob -or -not $rob.restore.ok) {
  $fc = if ($rob -and $rob.restore -and $rob.restore.code) { [string]$rob.restore.code } else { 'focus_failed' }
  $fm = if ($fc -eq 'tray_restore_failed') {
    "Telegram jarayoni ishlamoqda, lekin tray'dan asosiy oynasini tiklab bo'lmadi."
  } else {
    "Telegram oynasini oldinga chiqarib bo'lmadi."
  }
  Emit-Result @{ ok = $false; verified = $false; state = 'FAILED'; code = $fc; error = $fm }
}

$hwnd = [IntPtr]([int64]$rob.bind.hwnd)
$tgPid = [int]$rob.bind.pid
$normTarget = Normalize-Title $contact
$titleBefore = [TgCanonWin32]::Title($hwnd)
$winStatsBefore = Count-VisibleTelegramWindows $tgPid

# 2. Navigate to exact contact chat & verify title strictly BEFORE touching any Call control!
$chatVerified = $false
$tAfter = $titleBefore
if ((Normalize-Title $titleBefore) -eq $normTarget) {
  $chatVerified = $true
} else {
  $prevClip = $null
  try { $prevClip = [System.Windows.Forms.Clipboard]::GetText() } catch {}
  try {
    [TgCallInput]::Tap([TgCallInput]::VK_ESCAPE)
    Start-Sleep -Milliseconds 140
    [TgCallInput]::Tap([TgCallInput]::VK_ESCAPE)
    Start-Sleep -Milliseconds 140
    [TgCallInput]::CtrlKey([TgCallInput]::VK_F)
    Start-Sleep -Milliseconds 250
    [TgCallInput]::CtrlKey([TgCallInput]::VK_A)
    Start-Sleep -Milliseconds 80
    [System.Windows.Forms.Clipboard]::SetText($contact)
    Start-Sleep -Milliseconds 80
    [TgCallInput]::CtrlKey([TgCallInput]::VK_V)
    Start-Sleep -Milliseconds 850
    [TgCallInput]::Tap([TgCallInput]::VK_DOWN)
    Start-Sleep -Milliseconds 160
    [TgCallInput]::Tap([TgCallInput]::VK_RETURN)
    Start-Sleep -Milliseconds 500
    $tAfter = [TgCanonWin32]::Title($hwnd)
    $normAfter = Normalize-Title $tAfter
    if ($normAfter -and ($normAfter -eq $normTarget -or $normAfter.Contains($normTarget))) {
      $chatVerified = $true
    }
  } finally {
    try { if ($null -ne $prevClip) { [System.Windows.Forms.Clipboard]::SetText($prevClip) } } catch {}
  }
}

if (-not $chatVerified) {
  Emit-Result @{
    ok = $false
    verified = $false
    state = 'FAILED'
    code = 'contact_not_found'
    titleAfter = $tAfter
    error = "Telegram ichida '$contact' chati aniq ochilmadi — xavfsizlik uchun qo'ng'iroq boshlanmadi."
  }
}

# Re-verify foreground right before UIA inspection.
if ([TgCanonWin32]::GetForegroundWindow() -ne $hwnd) {
  Emit-Result @{
    ok = $false
    verified = $false
    state = 'FAILED'
    code = 'focus_lost'
    titleAfter = $tAfter
    error = "Telegram oynasi oldinda emas — xavfsizlik uchun qo'ng'iroq boshlanmadi."
  }
}

# 3. Inspect Telegram Desktop top chat header via Windows UI Automation (named controls ONLY!).
$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$rRect = $root.Current.BoundingRectangle
$btnCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
$btns = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $btnCond)

$videoBtn = $null
$callBtn = $null
$moreBtn = $null

for ($i = 0; $i -lt $btns.Count; $i++) {
  $b = $btns[$i]
  $rc = $b.Current.BoundingRectangle
  if ($rc.Width -le 0 -or $rc.Height -le 0) { continue }
  $relY = $rc.Y - $rRect.Y
  $relX = $rc.X - $rRect.X
  if ($relY -gt 120 -or $relX -lt ($rRect.Width * 0.42)) { continue }
  $nm = [string]$b.Current.Name
  if (-not $nm) { continue }
  if ($nm -match '(video\s*call|видеозвон|video\s*qo.?ng.?iroq|видео\s*қўнғироқ)') {
    $videoBtn = $b
  } elseif ($nm -match '^(call|audio\s*call|позвонить|звонок|вызов|аудиозвонок|qo.?ng.?iroq|қўнғироқ)$') {
    $callBtn = $b
  } elseif ($nm -match '(more\s*options|more|ещ[её]|дополнительно|menu|меню|boshqa)') {
    $moreBtn = $b
  }
}

$clickedMethod = ''
$clickedControl = ''

if ($wantVideo -and $videoBtn) {
  $clickedMethod = Invoke-UiaElement $videoBtn
  $clickedControl = 'header_video_button'
} elseif ($wantVideo -and $moreBtn) {
  # Try opening the 3-dot chat menu and locating the REAL named "Видеозвонок" / "Video call" item.
  $openedMenu = Invoke-UiaElement $moreBtn
  if ($openedMenu) {
    Start-Sleep -Milliseconds 320
    $miCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::MenuItem)
    $items = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $miCond)
    $videoItem = $null
    for ($j = 0; $j -lt $items.Count; $j++) {
      $nm = [string]$items[$j].Current.Name
      if ($nm -match '(video\s*call|видеозвон|video\s*qo.?ng.?iroq|видео\s*қўнғироқ)') {
        $videoItem = $items[$j]
        break
      }
    }
    if ($videoItem) {
      $clickedMethod = Invoke-UiaElement $videoItem
      $clickedControl = 'menu_video_item'
    } else {
      # Close menu cleanly so we leave Telegram neat.
      [TgCallInput]::Tap([TgCallInput]::VK_ESCAPE)
    }
  }
} elseif (-not $wantVideo -and $callBtn) {
  $clickedMethod = Invoke-UiaElement $callBtn
  $clickedControl = 'header_call_button'
}

if (-not $clickedMethod) {
  Emit-Result @{
    ok = $true
    verified = $false
    state = 'CHAT_OPENED_MANUAL_CALL'
    code = 'call_button_not_exposed'
    callType = $callType
    titleAfter = $tAfter
    headerButtonsSeen = [int]$btns.Count
    error = "Telegram chat ochildi, lekin qo'ng'iroq tugmasi avtomatik bosish uchun ko'rinmadi."
  }
}

# 4. Wait briefly and check if a real Telegram call window/popup appeared!
Start-Sleep -Milliseconds 900
$winStatsAfter = Count-VisibleTelegramWindows $tgPid
$callWindowDetected = ($winStatsAfter.callTitle -or ($winStatsAfter.count -gt $winStatsBefore.count))

Emit-Result @{
  ok = $true
  verified = [bool]$callWindowDetected
  state = if ($callWindowDetected) { 'CALL_STARTED_VERIFIED' } else { 'CALL_BUTTON_CLICKED' }
  code = if ($callWindowDetected) { 'call_started' } else { 'call_clicked_unconfirmed' }
  callType = $callType
  titleAfter = $tAfter
  clickedControl = $clickedControl
  clickedMethod = $clickedMethod
  callWindowDetected = [bool]$callWindowDetected
}
`

export async function startTelegramCall({
  contact,
  callType = 'audio',
  isGroupOrBulk = false,
  signal,
  runner = runWindowsScript,
} = {}) {
  const cleanContact = String(contact ?? '').trim()
  const type = callType === 'video' ? 'video' : 'audio'

  if (isGroupOrBulk) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: 'bulk_or_group_blocked',
      error: 'Guruh yoki kanalga qo‘ng‘iroq qilish bloklangan.',
    }
  }
  if (!cleanContact) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: 'missing_recipient',
      error: 'Qo‘ng‘iroq qilish uchun kontakt nomi ko‘rsatilmadi.',
    }
  }

  // Idempotency cooldown prevents accidental double-calling the same person.
  const key = cleanContact.toLowerCase()
  const lastAt = _recentCalls.get(key) ?? 0
  if (Date.now() - lastAt < CALL_COOLDOWN_MS) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: 'duplicate_call_blocked',
      error: `${cleanContact} kontaktiga qo‘ng‘iroq yaqinda boshlangan — takroriy qo‘ng‘iroq bloklandi.`,
    }
  }

  try {
    const res = await runner({
      script: PS_TELEGRAM_CALL_SCRIPT,
      input: { contact: cleanContact, callType: type },
      timeoutMs: 22_000,
      signal,
    })
    if (res?.state === 'CALL_STARTED_VERIFIED' || res?.state === 'CALL_BUTTON_CLICKED') {
      _recentCalls.set(key, Date.now())
      return {
        ok: true,
        verified: Boolean(res.verified),
        state: res.state === 'CALL_STARTED_VERIFIED' ? 'verified' : 'completed',
        callStatus: res.state,
        callType: type,
        contact: cleanContact,
        titleAfter: res.titleAfter || cleanContact,
        callWindowDetected: Boolean(res.callWindowDetected),
      }
    }
    if (res?.state === 'CHAT_OPENED_MANUAL_CALL') {
      return {
        ok: true,
        verified: false,
        state: 'completed',
        callStatus: 'CHAT_OPENED_MANUAL_CALL',
        callType: type,
        contact: cleanContact,
        titleAfter: res.titleAfter || cleanContact,
        code: res.code || 'call_button_not_exposed',
        error: res.error || "Telegram chat ochildi, lekin qo‘ng‘iroq tugmasi avtomatik ko‘rinmadi.",
      }
    }
    return {
      ok: false,
      verified: false,
      state: 'failed',
      callStatus: 'FAILED',
      code: res?.code || 'call_failed',
      titleAfter: res?.titleAfter || '',
      error: res?.error || `Telegram orqali ${cleanContact}ga qo‘ng‘iroq boshlab bo‘lmadi.`,
    }
  } catch (err) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      callStatus: 'FAILED',
      code: 'call_error',
      error: String(err?.message ?? err).slice(0, 140),
    }
  }
}
