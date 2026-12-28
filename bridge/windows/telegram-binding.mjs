/**
 * Canonical Telegram Desktop process & window binding resolver + tray restore helper.
 *
 * Single source of truth shared by InstalledAppRegistry (APP_CONTROL) and
 * TelegramAdapter so both ALWAYS resolve the exact same verified target:
 *   { pid, hwnd, executablePath, normalizedTitle, windowStatus }
 *
 * Security invariants:
 *   - PID comes STRICTLY from the selected HWND via GetWindowThreadProcessId.
 *   - Executable path is verified against the ACTUAL process owning that HWND.
 *   - Never combines a PID from one Telegram process with an HWND from another.
 *   - Enumerates BOTH visible and hidden top-level windows to detect tray-minimized Telegram.
 *   - Identifies the REAL main window via className (Qt*QWindowIcon), owner, exStyle, title & area.
 *   - Excludes tooltips, popups, shadows, IME, tray-icon helper windows, and tool windows.
 *   - Restores hidden/minimized windows via ShowWindowAsync without spawning duplicate processes.
 *   - Reports WINDOW_READY ONLY when HWND exists, PID matches, visible, !minimized, !cloaked, and foreground verified.
 *   - Refuses to guess when multiple Telegram.exe processes own main windows.
 *   - Emits ONLY safe structural metadata (ZERO message texts, chats, or credentials).
 */

import { randomBytes } from 'node:crypto'

export const BINDING_SOURCE = 'canonical_telegram_binding'

export const WINDOW_STATUS = Object.freeze({
  PROCESS_RUNNING: 'PROCESS_RUNNING',
  WINDOW_RESTORED: 'WINDOW_RESTORED',
  WINDOW_READY: 'WINDOW_READY',
  FAILED: 'FAILED',
  DELIVERED_VERIFIED: 'DELIVERED_VERIFIED',
})

export function createCorrelationId(prefix = 'tg') {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
}

/**
 * Shared PowerShell 5.1 canonical resolver + safe tray restore helper.
 * Compiles `TgCanonWin32` idempotently via `if (-not ('TgCanonWin32' -as [type]))`.
 *
 * Functions:
 *   - `Resolve-CanonicalTelegramBinding` (enumerates visible AND hidden main windows)
 *   - `Restore-CanonicalTelegramWindow` (ShowWindowAsync + AttachThreadInput + 6-signal verify)
 */
export const PS_CANONICAL_TELEGRAM_BINDING_HELPER = String.raw`
if (-not ('TgCanonWin32' -as [type])) {
  Add-Type @"
  using System;
  using System.Runtime.InteropServices;
  using System.Text;
  public static class TgCanonWin32 {
    public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint uCmd);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] public static extern int GetWindowLong(IntPtr h, int nIndex);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int dwProcessId);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr hInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextLengthW")] public static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextW")] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetClassNameW")] public static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int dwAttribute, out int pvAttribute, int cbAttribute);
    public struct RECT { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool QueryFullProcessImageNameW(IntPtr hProc, uint flags, StringBuilder exeName, ref uint size);
    public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    public const uint GW_OWNER = 4;
    public const int GWL_EXSTYLE = -20;
    public const int WS_EX_TOOLWINDOW = 0x00000080;
    public const int WS_EX_APPWINDOW = 0x00040000;
    public const int WS_EX_NOACTIVATE = 0x08000000;
    public const int DWMWA_CLOAKED = 14;
    public const int SW_SHOWNORMAL = 1;
    public const int SW_SHOW = 5;
    public const int SW_RESTORE = 9;
    public const int ASFW_ANY = -1;
    public const byte VK_MENU = 0x12;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    public static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);
    public const uint SWP_NOMOVE = 0x0002;
    public const uint SWP_NOSIZE = 0x0001;
    public const uint SWP_SHOWWINDOW = 0x0040;
    public static void TapAltUnlock() {
      keybd_event(VK_MENU, 0x38, 0, UIntPtr.Zero);
      keybd_event(VK_MENU, 0x38, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }
    public static string Title(IntPtr h) {
      int l = GetWindowTextLength(h); if (l <= 0) return "";
      var sb = new StringBuilder(l + 1); GetWindowText(h, sb, sb.Capacity); return sb.ToString();
    }
    public static string ClassName(IntPtr h) {
      var sb = new StringBuilder(256);
      int n = GetClassName(h, sb, sb.Capacity);
      return n > 0 ? sb.ToString() : "";
    }
    public static bool IsCloaked(IntPtr h) {
      try {
        int val = 0;
        int hr = DwmGetWindowAttribute(h, DWMWA_CLOAKED, out val, sizeof(int));
        return hr == 0 && val != 0;
      } catch { return false; }
    }
    public static long Area(IntPtr h) {
      RECT r; if (!GetWindowRect(h, out r)) return 0;
      return Math.Max(0, (long)(r.Right - r.Left) * Math.Max(0, (long)(r.Bottom - r.Top)));
    }
    public static string GetExePath(uint pid) {
      IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
      if (h == IntPtr.Zero) return "";
      try {
        uint cap = 1024;
        var sb = new StringBuilder((int)cap);
        if (QueryFullProcessImageNameW(h, 0, sb, ref cap)) return sb.ToString();
        return "";
      } finally {
        CloseHandle(h);
      }
    }
  }
"@
}

function Test-IsExcludedWindowClass([string]$cls) {
  if (-not $cls) { return $true }
  return ($cls -match '(Tooltip|Popup|DropShadow|IME|MSCTFIME|tooltips_class|TrayIcon|QSystemTray|NotifyIcon|Shadow|Dummy|WorkerW|Chrome_StatusTrayWindow|QEventDispatcherWin32_Internal_Widget)')
}

function Get-TelegramWindowRecord([IntPtr]$h, [int]$ownerInt) {
  $title = [TgCanonWin32]::Title($h)
  $cls = [TgCanonWin32]::ClassName($h)
  $vis = [TgCanonWin32]::IsWindowVisible($h)
  $iconic = [TgCanonWin32]::IsIconic($h)
  $cloaked = [TgCanonWin32]::IsCloaked($h)
  $area = [TgCanonWin32]::Area($h)
  $ownerPtr = [TgCanonWin32]::GetWindow($h, [TgCanonWin32]::GW_OWNER)
  $hasOwner = ($ownerPtr -ne [IntPtr]::Zero)
  $exStyle = [TgCanonWin32]::GetWindowLong($h, [TgCanonWin32]::GWL_EXSTYLE)
  $isToolWin = (($exStyle -band [TgCanonWin32]::WS_EX_TOOLWINDOW) -ne 0)
  $isAppWin = (($exStyle -band [TgCanonWin32]::WS_EX_APPWINDOW) -ne 0)
  $isNoActivate = (($exStyle -band [TgCanonWin32]::WS_EX_NOACTIVATE) -ne 0)
  $hasTitle = [bool]($title -and $title.Trim().Length -gt 0)
  $excludedCls = Test-IsExcludedWindowClass $cls
  $isQtMainCls = ($cls -match 'QWindowIcon')

  $score = 0
  if ($isQtMainCls) { $score += 50 }
  if (-not $hasOwner) { $score += 30 }
  if ($isAppWin) { $score += 20 }
  if ($hasTitle) { $score += 15 }
  if ($area -gt 10000 -or $iconic) { $score += 10 }
  if ($vis) { $score += 5 }
  if ($excludedCls -or $isNoActivate -or ($isToolWin -and -not $isAppWin)) { $score -= 100 }
  # Strong exclusion for tiny invisible zero-title Qt helper windows.
  if (-not $hasTitle -and -not $vis -and $area -lt 10000) { $score -= 60 }

  $isMain = ($score -ge 50 -and -not $excludedCls -and -not $isNoActivate -and (-not $isToolWin -or $isAppWin))
  if (-not $isMain -and $hasTitle -and -not $excludedCls -and -not $isNoActivate -and (-not $isToolWin -or $isAppWin) -and ($area -gt 10000 -or $iconic -or $isQtMainCls)) {
    $isMain = $true
  }

  return @{
    hwnd = [int64]$h
    ownerPid = $ownerInt
    className = $cls
    title = $title
    hasTitle = $hasTitle
    visible = [bool]$vis
    iconic = [bool]$iconic
    cloaked = [bool]$cloaked
    hasOwner = [bool]$hasOwner
    isToolWindow = [bool]$isToolWin
    area = [int64]$area
    mainScore = [int]$score
    isMainCandidate = [bool]$isMain
  }
}

function Resolve-CanonicalTelegramBinding {
  param(
    [string]$WantExe = '',
    [int]$ExpectedPid = 0,
    [int64]$ExpectedHwnd = 0,
    [bool]$CallerExplicitBinding = $false,
    [bool]$IncludeHidden = $true
  )
  $createdAt = [DateTime]::UtcNow.ToString('o')
  $wantExeNorm = if ($WantExe) { $WantExe.Trim().ToLowerInvariant() } else { '' }

  # 1. Discover Telegram.exe processes matching verified executable path.
  $rawProcs = @(Get-Process -Name 'Telegram' -ErrorAction SilentlyContinue)
  $tgProcs = New-Object System.Collections.Generic.List[object]
  $pidExeMap = @{}
  foreach ($p in $rawProcs) {
    $ep = ''
    try { $ep = [string]$p.Path } catch {}
    if (-not $ep) {
      try { $ep = [TgCanonWin32]::GetExePath([uint32]$p.Id) } catch {}
    }
    if ($wantExeNorm -and $ep -and ($ep.ToLowerInvariant() -ne $wantExeNorm)) { continue }
    $tgProcs.Add($p)
    $pidExeMap[[int]$p.Id] = $ep
  }

  if ($tgProcs.Count -eq 0) {
    return @{
      ok = $false
      code = 'telegram_process_not_found'
      windowStatus = 'FAILED'
      pid = 0
      hwnd = [int64]0
      hwndOwnerPid = 0
      selectedHwnd = [int64]0
      expectedPid = $ExpectedPid
      expectedHwnd = $ExpectedHwnd
      executablePath = ''
      windowTitle = ''
      windowClass = ''
      visible = $false
      iconic = $false
      cloaked = $false
      telegramProcessCount = 0
      telegramTopLevelWindowCount = 0
      distinctOwnerPids = @()
      allWindows = @()
      bindingCreatedAt = $createdAt
    }
  }

  # 2. Enumerate ALL top-level windows (BOTH visible AND hidden!) owned by verified Telegram PIDs.
  $script:__canonTgWins = New-Object System.Collections.Generic.List[object]
  $cb = [TgCanonWin32+EnumProc]{
    param($h, $l)
    [uint32]$ownerPid = 0
    [void][TgCanonWin32]::GetWindowThreadProcessId($h, [ref]$ownerPid)
    $ownerInt = [int]$ownerPid
    if ($pidExeMap.ContainsKey($ownerInt) -and [TgCanonWin32]::IsWindow($h)) {
      $rec = Get-TelegramWindowRecord $h $ownerInt
      if ($IncludeHidden -or $rec.visible) {
        $script:__canonTgWins.Add($rec)
      }
    }
    return $true
  }
  [void][TgCanonWin32]::EnumWindows($cb, [IntPtr]::Zero)

  # Safe metadata ONLY (NO chat/message content!).
  $safeWins = @($script:__canonTgWins | ForEach-Object {
    @{
      hwnd = [int64]$_.hwnd
      ownerPid = [int]$_.ownerPid
      className = [string]$_.className
      visible = [bool]$_.visible
      iconic = [bool]$_.iconic
      cloaked = [bool]$_.cloaked
      hasOwner = [bool]$_.hasOwner
      hasTitle = [bool]$_.hasTitle
      isToolWindow = [bool]$_.isToolWindow
      area = [int64]$_.area
      mainScore = [int]$_.mainScore
      isMainCandidate = [bool]$_.isMainCandidate
    }
  })

  # 3. Main window candidates ONLY (prefer visible > higher mainScore > larger area).
  $mainWins = @($script:__canonTgWins | Where-Object { $_.isMainCandidate } | Sort-Object { -$_.mainScore }, { -$_.area })
  if ($mainWins.Count -eq 0 -and -not $IncludeHidden) {
    $mainWins = @($script:__canonTgWins | Where-Object { $_.visible -and $_.hasTitle -and -not $_.isToolWindow } | Sort-Object { -$_.area })
  }
  $distinctPids = @($mainWins | ForEach-Object { [int]$_.ownerPid } | Select-Object -Unique)

  if ($mainWins.Count -eq 0) {
    return @{
      ok = $false
      code = 'telegram_window_unavailable'
      windowStatus = 'PROCESS_RUNNING'
      pid = [int]($tgProcs[0].Id)
      hwnd = [int64]0
      hwndOwnerPid = 0
      selectedHwnd = [int64]0
      expectedPid = $ExpectedPid
      expectedHwnd = $ExpectedHwnd
      executablePath = [string]$pidExeMap[[int]($tgProcs[0].Id)]
      windowTitle = ''
      windowClass = ''
      visible = $false
      iconic = $false
      cloaked = $false
      telegramProcessCount = $tgProcs.Count
      telegramTopLevelWindowCount = $script:__canonTgWins.Count
      distinctOwnerPids = @($tgProcs | ForEach-Object { [int]$_.Id })
      allWindows = $safeWins
      bindingCreatedAt = $createdAt
    }
  }

  # 4. Multiple Telegram processes owning main windows: refuse to guess unless caller explicitly bound PID+HWND!
  if ($distinctPids.Count -gt 1 -and (-not $CallerExplicitBinding -or $ExpectedPid -le 0 -or $ExpectedHwnd -le 0)) {
    return @{
      ok = $false
      code = 'ambiguous_telegram_instances'
      windowStatus = 'FAILED'
      pid = 0
      hwnd = [int64]0
      hwndOwnerPid = 0
      selectedHwnd = [int64]0
      expectedPid = $ExpectedPid
      expectedHwnd = $ExpectedHwnd
      executablePath = ''
      windowTitle = ''
      windowClass = ''
      visible = $false
      iconic = $false
      cloaked = $false
      telegramProcessCount = $tgProcs.Count
      telegramTopLevelWindowCount = $script:__canonTgWins.Count
      distinctOwnerPids = $distinctPids
      allWindows = $safeWins
      bindingCreatedAt = $createdAt
    }
  }

  # 5. Select target strictly: if caller supplied expectedPid/expectedHwnd, require exact match!
  $chosen = $null
  if ($ExpectedPid -gt 0 -and $ExpectedHwnd -gt 0) {
    $chosen = $mainWins | Where-Object { $_.hwnd -eq $ExpectedHwnd -and $_.ownerPid -eq $ExpectedPid } | Select-Object -First 1
    if (-not $chosen) {
      [uint32]$actualExpOwner = 0
      $expExists = [TgCanonWin32]::IsWindow([IntPtr]$ExpectedHwnd)
      if ($expExists) { [void][TgCanonWin32]::GetWindowThreadProcessId([IntPtr]$ExpectedHwnd, [ref]$actualExpOwner) }
      $fallbackMain = $mainWins | Select-Object -First 1
      return @{
        ok = $false
        code = 'target_pid_mismatch'
        windowStatus = 'FAILED'
        pid = 0
        hwnd = [int64]0
        hwndOwnerPid = if ($actualExpOwner -gt 0) { [int]$actualExpOwner } else { [int]$fallbackMain.ownerPid }
        selectedHwnd = [int64]$fallbackMain.hwnd
        expectedPid = $ExpectedPid
        expectedHwnd = $ExpectedHwnd
        expectedHwndExists = [bool]$expExists
        expectedHwndOwnerPid = [int]$actualExpOwner
        executablePath = ''
        windowTitle = ''
        windowClass = ''
        visible = $false
        iconic = $false
        cloaked = $false
        telegramProcessCount = $tgProcs.Count
        telegramTopLevelWindowCount = $script:__canonTgWins.Count
        distinctOwnerPids = $distinctPids
        allWindows = $safeWins
        bindingCreatedAt = $createdAt
      }
    }
  } elseif ($ExpectedPid -gt 0) {
    $chosen = $mainWins | Where-Object { $_.ownerPid -eq $ExpectedPid } | Select-Object -First 1
    if (-not $chosen) {
      $fallbackMain = $mainWins | Select-Object -First 1
      return @{
        ok = $false
        code = 'target_pid_mismatch'
        windowStatus = 'FAILED'
        pid = 0
        hwnd = [int64]0
        hwndOwnerPid = [int]$fallbackMain.ownerPid
        selectedHwnd = [int64]$fallbackMain.hwnd
        expectedPid = $ExpectedPid
        expectedHwnd = $ExpectedHwnd
        executablePath = ''
        windowTitle = ''
        windowClass = ''
        visible = $false
        iconic = $false
        cloaked = $false
        telegramProcessCount = $tgProcs.Count
        telegramTopLevelWindowCount = $script:__canonTgWins.Count
        distinctOwnerPids = $distinctPids
        allWindows = $safeWins
        bindingCreatedAt = $createdAt
      }
    }
  } else {
    $chosen = $mainWins | Select-Object -First 1
  }

  # 6. Final atomic revalidation: PID comes DIRECTLY from selected HWND + exePath verified from that exact PID!
  $chHwnd = [IntPtr]([int64]$chosen.hwnd)
  [uint32]$verifiedOwnerPid = 0
  [void][TgCanonWin32]::GetWindowThreadProcessId($chHwnd, [ref]$verifiedOwnerPid)
  $verifiedPidInt = [int]$verifiedOwnerPid
  $verifiedExe = [TgCanonWin32]::GetExePath($verifiedOwnerPid)
  if (-not $verifiedExe -and $pidExeMap.ContainsKey($verifiedPidInt)) {
    $verifiedExe = [string]$pidExeMap[$verifiedPidInt]
  }
  $exeMatches = (-not $wantExeNorm) -or ($verifiedExe -and $verifiedExe.ToLowerInvariant() -eq $wantExeNorm)
  if (-not [TgCanonWin32]::IsWindow($chHwnd) -or $verifiedPidInt -ne [int]$chosen.ownerPid -or -not $exeMatches) {
    return @{
      ok = $false
      code = 'target_pid_mismatch'
      windowStatus = 'FAILED'
      pid = 0
      hwnd = [int64]0
      hwndOwnerPid = $verifiedPidInt
      selectedHwnd = [int64]$chosen.hwnd
      expectedPid = if ($ExpectedPid -gt 0) { $ExpectedPid } else { [int]$chosen.ownerPid }
      expectedHwnd = $ExpectedHwnd
      executablePath = $verifiedExe
      windowTitle = ''
      windowClass = [string]$chosen.className
      visible = $false
      iconic = $false
      cloaked = $false
      telegramProcessCount = $tgProcs.Count
      telegramTopLevelWindowCount = $script:__canonTgWins.Count
      distinctOwnerPids = $distinctPids
      allWindows = $safeWins
      bindingCreatedAt = $createdAt
    }
  }

  $visNow = [TgCanonWin32]::IsWindowVisible($chHwnd)
  $icoNow = [TgCanonWin32]::IsIconic($chHwnd)
  $clkNow = [TgCanonWin32]::IsCloaked($chHwnd)
  $ws = if ($visNow -and -not $icoNow -and -not $clkNow) { 'WINDOW_READY' } elseif (-not $visNow) { 'PROCESS_RUNNING' } else { 'PROCESS_RUNNING' }

  return @{
    ok = $true
    code = 'bound'
    windowStatus = $ws
    pid = $verifiedPidInt
    hwnd = [int64]$chosen.hwnd
    hwndOwnerPid = $verifiedPidInt
    selectedHwnd = [int64]$chosen.hwnd
    expectedPid = $ExpectedPid
    expectedHwnd = $ExpectedHwnd
    executablePath = $verifiedExe
    windowTitle = [TgCanonWin32]::Title($chHwnd)
    windowClass = [string]$chosen.className
    visible = [bool]$visNow
    iconic = [bool]$icoNow
    cloaked = [bool]$clkNow
    telegramProcessCount = $tgProcs.Count
    telegramTopLevelWindowCount = $script:__canonTgWins.Count
    distinctOwnerPids = $distinctPids
    allWindows = $safeWins
    bindingCreatedAt = $createdAt
  }
}

function Restore-CanonicalTelegramWindow {
  param(
    [int64]$Hwnd,
    [int]$ExpectedPid,
    [string]$ExePath = ''
  )
  $h = [IntPtr]$Hwnd
  if (-not [TgCanonWin32]::IsWindow($h)) {
    return @{ ok = $false; code = 'stale_hwnd'; windowStatus = 'FAILED'; activationResult = 'hwnd_invalid'; restored = $false; visible = $false; iconic = $false; cloaked = $false; isForeground = $false }
  }
  [uint32]$ownerPid = 0
  [void][TgCanonWin32]::GetWindowThreadProcessId($h, [ref]$ownerPid)
  if ([int]$ownerPid -ne $ExpectedPid) {
    return @{ ok = $false; code = 'target_pid_mismatch'; windowStatus = 'FAILED'; activationResult = 'pid_mismatch'; restored = $false; hwndOwnerPid = [int]$ownerPid; visible = $false; iconic = $false; cloaked = $false; isForeground = $false }
  }

  $wasVisible = [TgCanonWin32]::IsWindowVisible($h)
  $wasIconic = [TgCanonWin32]::IsIconic($h)
  $wasCloaked = [TgCanonWin32]::IsCloaked($h)
  $needsRestore = (-not $wasVisible -or $wasIconic -or $wasCloaked)
  $ipcInvoked = $false

  # Attempt 1: Win32 ShowWindowAsync + poll for Qt tray wake-up (up to 1200ms).
  if (-not $wasVisible) {
    [void][TgCanonWin32]::ShowWindowAsync($h, [TgCanonWin32]::SW_SHOW)
  }
  if ($wasIconic -or -not $wasVisible) {
    [void][TgCanonWin32]::ShowWindowAsync($h, [TgCanonWin32]::SW_RESTORE)
  }
  $wakeDeadline = (Get-Date).AddMilliseconds(1200)
  while ((Get-Date) -lt $wakeDeadline) {
    Start-Sleep -Milliseconds 120
    if ([TgCanonWin32]::IsWindowVisible($h) -and -not [TgCanonWin32]::IsIconic($h) -and -not [TgCanonWin32]::IsCloaked($h)) { break }
    [void][TgCanonWin32]::ShowWindowAsync($h, [TgCanonWin32]::SW_SHOWNORMAL)
    Start-Sleep -Milliseconds 80
    [void][TgCanonWin32]::ShowWindowAsync($h, [TgCanonWin32]::SW_RESTORE)
  }

  # Attempt 2: Telegram Desktop single-instance IPC wake-up when Qt keeps the window hidden/cloaked in tray!
  if ((-not [TgCanonWin32]::IsWindowVisible($h) -or [TgCanonWin32]::IsIconic($h) -or [TgCanonWin32]::IsCloaked($h)) -and $ExePath -and (Test-Path $ExePath)) {
    try {
      Start-Process -FilePath $ExePath | Out-Null
      $ipcInvoked = $true
      $ipcDeadline = (Get-Date).AddMilliseconds(1800)
      while ((Get-Date) -lt $ipcDeadline) {
        Start-Sleep -Milliseconds 140
        if ([TgCanonWin32]::IsWindow($h) -and [TgCanonWin32]::IsWindowVisible($h) -and -not [TgCanonWin32]::IsIconic($h) -and -not [TgCanonWin32]::IsCloaked($h)) { break }
      }
    } catch {}
  }

  # Multi-technique foreground unlock (handles Windows 10/11 ForegroundLockTimeout!).
  try { [void][TgCanonWin32]::AllowSetForegroundWindow([TgCanonWin32]::ASFW_ANY) } catch {}
  try { [void][TgCanonWin32]::AllowSetForegroundWindow([int]$ExpectedPid) } catch {}
  [void][TgCanonWin32]::BringWindowToTop($h)
  [void][TgCanonWin32]::SetForegroundWindow($h)
  Start-Sleep -Milliseconds 140
  $fg = [TgCanonWin32]::GetForegroundWindow()
  if ($fg -ne $h) {
    # Technique 2: AttachThreadInput (current + foreground + target threads)
    [uint32]$curTid = [TgCanonWin32]::GetCurrentThreadId()
    [uint32]$tmpPid = 0
    [uint32]$fgTid = if ($fg -ne [IntPtr]::Zero) { [TgCanonWin32]::GetWindowThreadProcessId($fg, [ref]$tmpPid) } else { 0 }
    [uint32]$targetTid = [TgCanonWin32]::GetWindowThreadProcessId($h, [ref]$tmpPid)
    $a1 = $false; $a2 = $false
    try {
      if ($fgTid -ne 0 -and $fgTid -ne $curTid) { $a1 = [TgCanonWin32]::AttachThreadInput($curTid, $fgTid, $true) }
      if ($targetTid -ne 0 -and $targetTid -ne $curTid) { $a2 = [TgCanonWin32]::AttachThreadInput($curTid, $targetTid, $true) }
      [void][TgCanonWin32]::BringWindowToTop($h)
      [void][TgCanonWin32]::SetForegroundWindow($h)
    } finally {
      if ($a2) { [void][TgCanonWin32]::AttachThreadInput($curTid, $targetTid, $false) }
      if ($a1) { [void][TgCanonWin32]::AttachThreadInput($curTid, $fgTid, $false) }
    }
    Start-Sleep -Milliseconds 140
    $fg = [TgCanonWin32]::GetForegroundWindow()
  }
  if ($fg -ne $h) {
    # Technique 3: Harmless Alt tap clears ForegroundLockTimeout + TOPMOST/NOTOPMOST z-order raise.
    try {
      [TgCanonWin32]::TapAltUnlock()
      Start-Sleep -Milliseconds 40
      [void][TgCanonWin32]::SetWindowPos($h, [TgCanonWin32]::HWND_TOPMOST, 0, 0, 0, 0, ([TgCanonWin32]::SWP_NOMOVE -bor [TgCanonWin32]::SWP_NOSIZE -bor [TgCanonWin32]::SWP_SHOWWINDOW))
      [void][TgCanonWin32]::SetWindowPos($h, [TgCanonWin32]::HWND_NOTOPMOST, 0, 0, 0, 0, ([TgCanonWin32]::SWP_NOMOVE -bor [TgCanonWin32]::SWP_NOSIZE -bor [TgCanonWin32]::SWP_SHOWWINDOW))
      [void][TgCanonWin32]::BringWindowToTop($h)
      [void][TgCanonWin32]::SetForegroundWindow($h)
    } catch {}
    $fgDl = (Get-Date).AddMilliseconds(500)
    while ((Get-Date) -lt $fgDl) {
      Start-Sleep -Milliseconds 100
      $fg = [TgCanonWin32]::GetForegroundWindow()
      if ($fg -eq $h) { break }
    }
  }

  # Strict 6-signal post-restore verification!
  $stillExists = [TgCanonWin32]::IsWindow($h)
  [uint32]$postOwner = 0
  if ($stillExists) { [void][TgCanonWin32]::GetWindowThreadProcessId($h, [ref]$postOwner) }
  $ownerOk = ($stillExists -and [int]$postOwner -eq $ExpectedPid)
  $visNow = ($stillExists -and [TgCanonWin32]::IsWindowVisible($h))
  $icoNow = ($stillExists -and [TgCanonWin32]::IsIconic($h))
  $clkNow = ($stillExists -and [TgCanonWin32]::IsCloaked($h))
  [uint32]$fgPid = 0
  if ($fg -ne [IntPtr]::Zero) { [void][TgCanonWin32]::GetWindowThreadProcessId($fg, [ref]$fgPid) }
  $isFg = ($fg -eq $h -and [int]$fgPid -eq $ExpectedPid)

  $ready = ($stillExists -and $ownerOk -and $visNow -and -not $icoNow -and -not $clkNow -and $isFg)
  if ($ready) {
    return @{
      ok = $true
      code = 'window_ready'
      windowStatus = 'WINDOW_READY'
      restored = [bool]$needsRestore
      ipcInvoked = [bool]$ipcInvoked
      wasVisible = [bool]$wasVisible
      wasIconic = [bool]$wasIconic
      wasCloaked = [bool]$wasCloaked
      visible = $true
      iconic = $false
      cloaked = $false
      isForeground = $true
      actualFgHwnd = [int64]$fg
      actualFgPid = [int]$fgPid
      hwndOwnerPid = [int]$postOwner
      activationResult = if ($needsRestore) { 'restored_and_foreground_verified' } else { 'foreground_verified' }
      windowTitle = [TgCanonWin32]::Title($h)
      windowClass = [TgCanonWin32]::ClassName($h)
    }
  }

  if (-not $stillExists -or -not $ownerOk) {
    return @{
      ok = $false
      code = if (-not $stillExists) { 'stale_hwnd' } else { 'target_pid_mismatch' }
      windowStatus = 'FAILED'
      restored = [bool]$needsRestore
      visible = [bool]$visNow
      iconic = [bool]$icoNow
      cloaked = [bool]$clkNow
      isForeground = $false
      hwndOwnerPid = [int]$postOwner
      activationResult = 'binding_invalidated'
    }
  }

  if ($visNow -and -not $icoNow -and -not $clkNow -and -not $isFg) {
    return @{
      ok = $false
      code = 'foreground_activation_denied'
      windowStatus = if ($needsRestore) { 'WINDOW_RESTORED' } else { 'PROCESS_RUNNING' }
      restored = [bool]$needsRestore
      visible = $true
      iconic = $false
      cloaked = $false
      isForeground = $false
      actualFgHwnd = [int64]$fg
      actualFgPid = [int]$fgPid
      hwndOwnerPid = [int]$postOwner
      activationResult = 'foreground_denied'
      windowTitle = [TgCanonWin32]::Title($h)
      windowClass = [TgCanonWin32]::ClassName($h)
    }
  }

  return @{
    ok = $false
    code = 'tray_restore_failed'
    windowStatus = 'PROCESS_RUNNING'
    restored = $false
    wasVisible = [bool]$wasVisible
    wasIconic = [bool]$wasIconic
    wasCloaked = [bool]$wasCloaked
    visible = [bool]$visNow
    iconic = [bool]$icoNow
    cloaked = [bool]$clkNow
    isForeground = [bool]$isFg
    actualFgHwnd = [int64]$fg
    actualFgPid = [int]$fgPid
    hwndOwnerPid = [int]$postOwner
    activationResult = 'restore_failed'
    windowTitle = [TgCanonWin32]::Title($h)
    windowClass = [TgCanonWin32]::ClassName($h)
  }
}
`

/**
 * Freeze a canonical binding metadata object containing ONLY safe structural fields.
 */
export function buildCanonicalBindingMetadata({
  correlationId,
  appRegistryPid = null,
  adapterExpectedPid = null,
  rawBinding = null,
  normalizedTitle = '',
  validatedAt = new Date().toISOString(),
}) {
  const b = rawBinding ?? {}
  const hwndOwnerPid = b.hwndOwnerPid ?? b.pid ?? null
  return Object.freeze({
    correlationId: correlationId ?? createCorrelationId(),
    pid: Number(b.pid || 0) || null,
    hwnd: Number(b.hwnd || b.selectedHwnd || 0) || null,
    executablePath: b.executablePath || null,
    normalizedTitle: String(normalizedTitle ?? ''),
    windowClass: b.windowClass || null,
    windowStatus: b.windowStatus || null,
    visible: typeof b.visible === 'boolean' ? b.visible : null,
    iconic: typeof b.iconic === 'boolean' ? b.iconic : null,
    cloaked: typeof b.cloaked === 'boolean' ? b.cloaked : null,
    activationResult: b.activationResult || null,
    appRegistryPid: appRegistryPid != null ? Number(appRegistryPid) || null : null,
    adapterExpectedPid: adapterExpectedPid != null ? Number(adapterExpectedPid) || null : null,
    hwndOwnerPid: hwndOwnerPid != null ? Number(hwndOwnerPid) || null : null,
    processPid: Number(b.pid || hwndOwnerPid || 0) || null,
    processExecutablePath: b.executablePath || null,
    selectedHwnd: Number(b.selectedHwnd || b.hwnd || 0) || null,
    selectedWindowTitleNormalized: String(normalizedTitle ?? ''),
    expectedHwnd: b.expectedHwnd != null ? Number(b.expectedHwnd) || null : null,
    expectedHwndExists: typeof b.expectedHwndExists === 'boolean' ? b.expectedHwndExists : null,
    expectedHwndOwnerPid: b.expectedHwndOwnerPid != null ? Number(b.expectedHwndOwnerPid) || null : null,
    telegramProcessCount: Number(b.telegramProcessCount ?? 0),
    telegramTopLevelWindowCount: Number(b.telegramTopLevelWindowCount ?? 0),
    distinctOwnerPids: Array.isArray(b.distinctOwnerPids) ? b.distinctOwnerPids.map(Number) : [],
    bindingSource: BINDING_SOURCE,
    bindingCreatedAt: b.bindingCreatedAt || validatedAt,
    bindingValidatedAt: validatedAt,
  })
}
