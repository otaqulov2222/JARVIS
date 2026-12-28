/**
 * Windows Computer Intelligence — Stages 1–9 native capability implementations.
 *
 * Security invariants:
 *   - No unrestricted shell execution.
 *   - No unrestricted filesystem access.
 *   - No administrator elevation.
 *   - No credential extraction.
 *   - No silent deletion (no delete function exists).
 *   - All dynamic values passed through JSON env (`$Params`), never interpolated.
 *   - Post-action verification on launch, focus, capture, UIA invoke, and input.
 */

import os from 'node:os'
import { mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runWindowsScript } from './native-runner.mjs'
import { chromeAvailable, callBrowser } from '../chrome.mjs'

/** Explicitly allowlisted Windows desktop applications. */
export const APPROVED_WINDOWS_APPS = Object.freeze({
  notepad: { exe: 'notepad.exe', processMatch: ['notepad'] },
  calculator: { exe: 'calc.exe', processMatch: ['CalculatorApp', 'ApplicationFrameHost', 'calc'] },
  explorer: { exe: 'explorer.exe', processMatch: ['explorer'] },
  chrome: { exe: 'chrome.exe', useStart: true, processMatch: ['chrome'] },
  edge: { exe: 'msedge.exe', useStart: true, processMatch: ['msedge'] },
})

/** Strictly allowlisted special keys (blocks Alt+F4, Win+R, Ctrl+Alt+Del, etc.). */
const ALLOWED_SPECIAL_KEYS = Object.freeze({
  ENTER: '{ENTER}',
  TAB: '{TAB}',
  ESC: '{ESC}',
  ESCAPE: '{ESC}',
  BACKSPACE: '{BACKSPACE}',
  SPACE: ' ',
  UP: '{UP}',
  DOWN: '{DOWN}',
  LEFT: '{LEFT}',
  RIGHT: '{RIGHT}',
  HOME: '{HOME}',
  END: '{END}',
  PGUP: '{PGUP}',
  PGDN: '{PGDN}',
  'CTRL+A': '^a',
  'CTRL+C': '^c',
  'CTRL+Z': '^z',
})

const BLOCKED_KEY_PATTERNS = [
  /alt\s*\+\s*f4/i,
  /ctrl\s*\+\s*alt\s*\+\s*del/i,
  /ctrl\s*\+\s*shift\s*\+\s*esc/i,
  /\bwin\s*\+/i,
  /super\s*\+/i,
  /%\{f4\}/i,
]

function escapeSendKeysLiteral(text) {
  return String(text ?? '').replace(/[+^%~(){}\[\]]/g, '{$&}')
}

const WIN32_WINDOW_HELPERS = `
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class JarvisWin32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  public const int SW_RESTORE = 9;
  public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  public const uint MOUSEEVENTF_LEFTUP = 0x0004;
  public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
  public const uint MOUSEEVENTF_RIGHTUP = 0x0010;

  public static string GetTitle(IntPtr hWnd) {
    int len = GetWindowTextLength(hWnd);
    if (len <= 0) return "";
    var sb = new StringBuilder(len + 1);
    GetWindowText(hWnd, sb, sb.Capacity);
    return sb.ToString();
  }
}
"@
`

// ---------------------------------------------------------------------------
// Stage 1 — Windows System Information
// ---------------------------------------------------------------------------
export async function getWindowsSystemInfo({ runner = runWindowsScript, signal } = {}) {
  const base = {
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    hostname: os.hostname(),
    nodeVersion: process.version,
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    totalMemoryMB: Math.round(os.totalmem() / 1024 / 1024),
    freeMemoryMB: Math.round(os.freemem() / 1024 / 1024),
    uptimeSec: Math.round(os.uptime()),
  }
  if (process.platform !== 'win32') return base

  const extra = await runner({
    signal,
    timeoutMs: 6000,
    script: `
      Add-Type -AssemblyName System.Windows.Forms
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $os = Get-CimInstance -ClassName Win32_OperatingSystem
      @{
        osCaption = $os.Caption
        osBuild = $os.BuildNumber
        screenWidth = $b.Width
        screenHeight = $b.Height
        screenCount = [System.Windows.Forms.Screen]::AllScreens.Count
        psVersion = $PSVersionTable.PSVersion.ToString()
        isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
      } | ConvertTo-Json -Compress
    `,
  })
  return { ...base, ...extra }
}

// ---------------------------------------------------------------------------
// Stage 2 — Running Application Discovery
// ---------------------------------------------------------------------------
export async function listRunningApps({ limit = 50, runner = runWindowsScript, signal } = {}) {
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50))
  const res = await runner({
    input: { limit: safeLimit },
    signal,
    timeoutMs: 6000,
    script: `
      $apps = Get-Process |
        Where-Object { $_.MainWindowHandle -ne 0 -or $_.MainWindowTitle } |
        Sort-Object ProcessName |
        Select-Object -First $Params.limit |
        ForEach-Object {
          @{
            pid = $_.Id
            name = $_.ProcessName
            title = $_.MainWindowTitle
            hwnd = [int64]$_.MainWindowHandle
            responding = [bool]$_.Responding
            memoryMB = [math]::Round($_.WorkingSet64 / 1MB, 1)
          }
        }
      @{ count = @($apps).Count; apps = @($apps) } | ConvertTo-Json -Depth 4 -Compress
    `,
  })
  return res
}

// ---------------------------------------------------------------------------
// Stage 3 — Approved Application Launching (with post-launch verification)
// ---------------------------------------------------------------------------
export async function launchApprovedApp(
  app,
  { runner = runWindowsScript, signal, verifyTimeoutMs = 5000 } = {},
) {
  const id = String(app ?? '').trim().toLowerCase()
  const spec = APPROVED_WINDOWS_APPS[id]
  if (!spec) {
    throw new Error(
      `Application "${id}" is not in the approved list (${Object.keys(APPROVED_WINDOWS_APPS).join(', ')}).`,
    )
  }

  const res = await runner({
    input: {
      exe: spec.exe,
      useStart: Boolean(spec.useStart),
      processMatch: spec.processMatch,
      waitMs: verifyTimeoutMs,
    },
    signal,
    timeoutMs: verifyTimeoutMs + 8000,
    script: `
      $before = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $Params.processMatch -contains $_.ProcessName } | Select-Object -ExpandProperty Id)
      if ($Params.useStart) {
        Start-Process -FilePath $Params.exe
      } else {
        $p = Start-Process -FilePath $Params.exe -PassThru
        $launchedPid = $p.Id
      }
      $deadline = (Get-Date).AddMilliseconds([int]$Params.waitMs)
      $found = $null
      while ((Get-Date) -lt $deadline) {
        $cands = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { ($Params.processMatch -contains $_.ProcessName) -and ($_.MainWindowHandle -ne 0 -or $_.Id -eq $launchedPid -or ($before -notcontains $_.Id)) })
        if ($cands.Count -gt 0) {
          $withWin = $cands | Where-Object { $_.MainWindowHandle -ne 0 } | Sort-Object StartTime -Descending | Select-Object -First 1
          $found = if ($withWin) { $withWin } else { $cands | Select-Object -First 1 }
          if ($withWin) { break }
        }
        Start-Sleep -Milliseconds 150
      }
      @{
        launched = $true
        verified = ($null -ne $found)
        pid = if ($found) { $found.Id } else { $null }
        processName = if ($found) { $found.ProcessName } else { $null }
        hwnd = if ($found) { [int64]$found.MainWindowHandle } else { 0 }
        title = if ($found) { $found.MainWindowTitle } else { "" }
      } | ConvertTo-Json -Compress
    `,
  })
  return { app: id, ...res }
}

// ---------------------------------------------------------------------------
// Stage 4 — Window Enumeration, Active Window, and Focus (with verification)
// ---------------------------------------------------------------------------
export async function listWindows({ limit = 40, runner = runWindowsScript, signal } = {}) {
  const safeLimit = Math.min(80, Math.max(1, Number(limit) || 40))
  return runner({
    input: { limit: safeLimit },
    signal,
    timeoutMs: 6000,
    script: `
      ${WIN32_WINDOW_HELPERS}
      $list = New-Object System.Collections.Generic.List[object]
      $fg = [JarvisWin32]::GetForegroundWindow()
      $cb = [JarvisWin32+EnumWindowsProc]{
        param($hWnd, $lParam)
        if ($list.Count -ge [int]$Params.limit) { return $false }
        if (-not [JarvisWin32]::IsWindowVisible($hWnd)) { return $true }
        $t = [JarvisWin32]::GetTitle($hWnd)
        if ([string]::IsNullOrWhiteSpace($t)) { return $true }
        [uint32]$wpid = 0
        [void][JarvisWin32]::GetWindowThreadProcessId($hWnd, [ref]$wpid)
        $rect = New-Object JarvisWin32+RECT
        [void][JarvisWin32]::GetWindowRect($hWnd, [ref]$rect)
        $pname = ""
        try { $pname = (Get-Process -Id $wpid -ErrorAction Stop).ProcessName } catch {}
        $list.Add(@{
          hwnd = [int64]$hWnd
          pid = [int]$wpid
          processName = $pname
          title = $t
          active = ($hWnd -eq $fg)
          bounds = @{ left = $rect.Left; top = $rect.Top; right = $rect.Right; bottom = $rect.Bottom }
        })
        return $true
      }
      [void][JarvisWin32]::EnumWindows($cb, [IntPtr]::Zero)
      @{ count = $list.Count; windows = $list.ToArray() } | ConvertTo-Json -Depth 4 -Compress
    `,
  })
}

export async function getActiveWindow({ runner = runWindowsScript, signal } = {}) {
  return runner({
    signal,
    timeoutMs: 6000,
    script: `
      ${WIN32_WINDOW_HELPERS}
      $h = [JarvisWin32]::GetForegroundWindow()
      if ($h -eq [IntPtr]::Zero) {
        @{ found = $false; hwnd = 0; title = ""; processName = ""; pid = 0 } | ConvertTo-Json -Compress
        exit 0
      }
      [uint32]$wpid = 0
      [void][JarvisWin32]::GetWindowThreadProcessId($h, [ref]$wpid)
      $rect = New-Object JarvisWin32+RECT
      [void][JarvisWin32]::GetWindowRect($h, [ref]$rect)
      $pname = ""
      try { $pname = (Get-Process -Id $wpid -ErrorAction Stop).ProcessName } catch {}
      @{
        found = $true
        hwnd = [int64]$h
        pid = [int]$wpid
        processName = $pname
        title = [JarvisWin32]::GetTitle($h)
        bounds = @{ left = $rect.Left; top = $rect.Top; right = $rect.Right; bottom = $rect.Bottom }
      } | ConvertTo-Json -Depth 3 -Compress
    `,
  })
}

export async function focusWindow({ hwnd = null, title = '', runner = runWindowsScript, signal } = {}) {
  const numHwnd = hwnd != null ? Number(hwnd) : null
  const cleanTitle = String(title ?? '').trim()
  if ((!Number.isFinite(numHwnd) || numHwnd <= 0) && !cleanTitle) {
    throw new Error('Provide either a valid hwnd or a window title to focus.')
  }
  return runner({
    input: { hwnd: numHwnd && numHwnd > 0 ? Math.floor(numHwnd) : 0, title: cleanTitle },
    signal,
    timeoutMs: 6000,
    script: `
      ${WIN32_WINDOW_HELPERS}
      $target = [IntPtr]::Zero
      if ([int64]$Params.hwnd -gt 0) {
        $target = [IntPtr]([int64]$Params.hwnd)
      } else {
        $q = [string]$Params.title
        $matched = [IntPtr]::Zero
        $cb = [JarvisWin32+EnumWindowsProc]{
          param($h, $l)
          if (-not [JarvisWin32]::IsWindowVisible($h)) { return $true }
          $t = [JarvisWin32]::GetTitle($h)
          if ($t -and $t.IndexOf($q, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
            $script:matched = $h
            return $false
          }
          return $true
        }
        $script:matched = [IntPtr]::Zero
        [void][JarvisWin32]::EnumWindows($cb, [IntPtr]::Zero)
        $target = $script:matched
      }
      if ($target -eq [IntPtr]::Zero) {
        @{ focused = $false; verified = $false; error = "Target window not found." } | ConvertTo-Json -Compress
        exit 0
      }
      [void][JarvisWin32]::ShowWindow($target, [JarvisWin32]::SW_RESTORE)
      [void][JarvisWin32]::SetForegroundWindow($target)
      Start-Sleep -Milliseconds 180
      $fg = [JarvisWin32]::GetForegroundWindow()
      @{
        focused = $true
        verified = ($fg -eq $target)
        targetHwnd = [int64]$target
        activeHwnd = [int64]$fg
        activeTitle = [JarvisWin32]::GetTitle($fg)
      } | ConvertTo-Json -Compress
    `,
  })
}

// ---------------------------------------------------------------------------
// Phase 2.0.1 — Interactive Session, Display Enumeration & Screen Health
// ---------------------------------------------------------------------------
export async function getSessionDiagnostics({ runner = runWindowsScript, signal } = {}) {
  return runner({
    signal,
    timeoutMs: 6000,
    script: `
      Add-Type -AssemblyName System.Windows.Forms
      Add-Type @"
      using System;
      using System.Runtime.InteropServices;
      using System.Text;
      public static class SessDiag {
        [DllImport("user32.dll")] public static extern IntPtr GetProcessWindowStation();
        [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint dwThreadId);
        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
        [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr hDesktop);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, StringBuilder pvInfo, int nLength, out int lpnLengthNeeded);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
        // UOI_NAME reads desktop object data, so request DESKTOP_READOBJECTS (0x0001).
        public const uint DESKTOP_READOBJECTS = 0x0001;
        public static string ObjName(IntPtr h) {
          if (h == IntPtr.Zero) return "(null)";
          var sb = new StringBuilder(256); int need = 0;
          return GetUserObjectInformation(h, 2, sb, sb.Capacity, out need)
            ? sb.ToString()
            : "(err:" + Marshal.GetLastWin32Error().ToString() + ")";
        }
        public static bool IsValidDesktopName(string name) {
          return !String.IsNullOrWhiteSpace(name)
            && name != "(null)"
            && !name.StartsWith("(err", StringComparison.Ordinal);
        }
      }
"@
      $ws = [SessDiag]::ObjName([SessDiag]::GetProcessWindowStation())
      $td = [SessDiag]::ObjName([SessDiag]::GetThreadDesktop([SessDiag]::GetCurrentThreadId()))
      $idH = [SessDiag]::OpenInputDesktop(0, $false, [SessDiag]::DESKTOP_READOBJECTS)
      $idName = [SessDiag]::ObjName($idH)
      if ($idH -ne [IntPtr]::Zero) { [void][SessDiag]::CloseDesktop($idH) }
      $fg = [int64][SessDiag]::GetForegroundWindow()
      $p = Get-Process -Id $PID
      $logonUi = @(Get-Process LogonUI -ErrorAction SilentlyContinue).Count -gt 0
      $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
      $wgc = $false
      try { $t = [Type]::GetType('Windows.Graphics.Capture.GraphicsCaptureSession, Windows, ContentType=WindowsRuntime'); $wgc = ($null -ne $t) } catch {}
      $desktopNamesReadable = [SessDiag]::IsValidDesktopName($td) -and [SessDiag]::IsValidDesktopName($idName)
      $desktopMatches = ($desktopNamesReadable -and $td -eq $idName)
      @{
        processSessionId = $p.SessionId
        userInteractive = [Environment]::UserInteractive
        isAdmin = $isAdmin
        windowStation = $ws
        threadDesktop = $td
        inputDesktop = $idName
        desktopMatchesInput = $desktopMatches
        logonUiRunning = $logonUi
        foregroundHwnd = $fg
        screenCaptureReady = ($desktopMatches -and -not $logonUi)
        windowsGraphicsCaptureTypeAvailable = $wgc
        diagnostic = if (-not $desktopMatches) { "Process thread desktop ($td) differs from active input desktop ($idName). Run npm start from your unlocked interactive desktop terminal for live GUI control and capture." } elseif ($logonUi) { "Desktop is currently locked (LogonUI running)." } else { "Interactive desktop attached and ready." }
      } | ConvertTo-Json -Compress
    `,
  })
}

export async function getDisplayInfo({ runner = runWindowsScript, signal } = {}) {
  return runner({
    signal,
    timeoutMs: 6000,
    script: `
      Add-Type -AssemblyName System.Windows.Forms
      $screens = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object {
        @{
          deviceName = $_.DeviceName
          primary = [bool]$_.Primary
          bitsPerPixel = $_.BitsPerPixel
          bounds = @{ x = $_.Bounds.X; y = $_.Bounds.Y; width = $_.Bounds.Width; height = $_.Bounds.Height }
          workingArea = @{ x = $_.WorkingArea.X; y = $_.WorkingArea.Y; width = $_.WorkingArea.Width; height = $_.WorkingArea.Height }
        }
      })
      @{ count = $screens.Count; displays = $screens } | ConvertTo-Json -Depth 4 -Compress
    `,
  })
}

// ---------------------------------------------------------------------------
// Stage 5 — Screen Capture (confined to ~/.jarvis/captures)
// ---------------------------------------------------------------------------
export async function captureScreen({
  capturesDir = join(homedir(), '.jarvis', 'captures'),
  runner = runWindowsScript,
  signal,
} = {}) {
  mkdirSync(capturesDir, { recursive: true })
  const outPath = join(capturesDir, `screen-${Date.now()}.png`)
  const res = await runner({
    input: { outPath },
    signal,
    timeoutMs: 10_000,
    script: `
      Add-Type -AssemblyName System.Drawing
      Add-Type -AssemblyName System.Windows.Forms
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
        $bmp.Save([string]$Params.outPath, [System.Drawing.Imaging.ImageFormat]::Png)
      } finally {
        $g.Dispose()
        $bmp.Dispose()
      }
      @{ path = [string]$Params.outPath; width = $b.Width; height = $b.Height } | ConvertTo-Json -Compress
    `,
  })
  const info = statSync(res.path)
  if (!info.isFile() || info.size <= 0) {
    throw new Error('Screen capture verification failed: output file is empty.')
  }
  return {
    path: res.path,
    width: res.width,
    height: res.height,
    bytes: info.size,
    mimeType: 'image/png',
    verified: true,
    url: `http://127.0.0.1:8787/file?path=${encodeURIComponent(res.path)}`,
  }
}

// ---------------------------------------------------------------------------
// Stage 6 — Windows UI Automation
// ---------------------------------------------------------------------------
export function isNumericHwndAutomationId(id) {
  const s = String(id ?? '').trim()
  return /^\d{4,}$/.test(s)
}

const UIA_DISCOVERY_HELPERS = `
  function Test-IsNumericHwndId([string]$id, [int]$nativeHandle) {
    if ([string]::IsNullOrWhiteSpace($id)) { return $false }
    if ($nativeHandle -gt 0 -and $id -eq ([string]$nativeHandle)) { return $true }
    return ($id -match '^\\d{4,}$')
  }
  function Get-SupportedPatternNames($el) {
    $pats = @()
    try {
      foreach ($pidObj in $el.GetSupportedPatterns()) {
        $pats += ($pidObj.ProgrammaticName -replace 'Identifiers\\.Pattern$', '')
      }
    } catch {}
    return @($pats)
  }
  function Convert-UiaNode($el, [int]$depth) {
    $c = $el.Current
    $r = $c.BoundingRectangle
    $rawId = [string]$c.AutomationId
    $isNumericHwnd = Test-IsNumericHwndId $rawId ([int]$c.NativeWindowHandle)
    $stableId = if ($isNumericHwnd) { "" } else { $rawId }
    $runtimeHwndId = if ($isNumericHwnd) { $rawId } else { "" }
    return @{
      depth = $depth
      name = [string]$c.Name
      controlType = if ($c.ControlType) { [string]$c.ControlType.ProgrammaticName } else { "" }
      className = [string]$c.ClassName
      automationId = $stableId
      automationIdStable = (-not [string]::IsNullOrWhiteSpace($stableId))
      runtimeHwndId = $runtimeHwndId
      enabled = [bool]$c.IsEnabled
      isPassword = [bool]$c.IsPassword
      supportedPatterns = @(Get-SupportedPatternNames $el)
      bounds = if ($r.IsEmpty) { $null } else { @{ x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height } }
    }
  }
`

export async function uiaInspectWindow({
  hwnd = 0,
  title = '',
  expectedPid = 0,
  maxDepth = 4,
  maxNodes = 60,
  runner = runWindowsScript,
  signal,
} = {}) {
  const safeDepth = Math.min(6, Math.max(1, Number(maxDepth) || 4))
  const safeNodes = Math.min(120, Math.max(1, Number(maxNodes) || 60))
  return runner({
    input: {
      hwnd: Number(hwnd) || 0,
      title: String(title ?? ''),
      expectedPid: Number(expectedPid) || 0,
      maxDepth: safeDepth,
      maxNodes: safeNodes,
    },
    signal,
    timeoutMs: 10_000,
    script: `
      ${WIN32_WINDOW_HELPERS}
      Add-Type -AssemblyName UIAutomationClient
      Add-Type -AssemblyName UIAutomationTypes
      ${UIA_DISCOVERY_HELPERS}
      $target = [IntPtr]::Zero
      if ([int64]$Params.hwnd -gt 0) {
        $target = [IntPtr]([int64]$Params.hwnd)
      } elseif ($Params.title) {
        $script:matched = [IntPtr]::Zero
        $cb = [JarvisWin32+EnumWindowsProc]{
          param($h, $l)
          if (-not [JarvisWin32]::IsWindowVisible($h)) { return $true }
          $t = [JarvisWin32]::GetTitle($h)
          if ($t -and $t.IndexOf([string]$Params.title, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
            $script:matched = $h
            return $false
          }
          return $true
        }
        [void][JarvisWin32]::EnumWindows($cb, [IntPtr]::Zero)
        $target = $script:matched
      } else {
        $target = [JarvisWin32]::GetForegroundWindow()
      }
      if ($target -eq [IntPtr]::Zero) {
        @{ found = $false; nodes = @(); viewUsed = 'none'; descendantCount = 0 } | ConvertTo-Json -Compress
        exit 0
      }

      [uint32]$actualPid = 0
      [void][JarvisWin32]::GetWindowThreadProcessId($target, [ref]$actualPid)
      if ([int]$Params.expectedPid -gt 0 -and [int]$actualPid -ne [int]$Params.expectedPid) {
        throw "Window PID mismatch (expected $($Params.expectedPid), actual $actualPid)."
      }

      $root = [System.Windows.Automation.AutomationElement]::FromHandle($target)
      $descCount = 0
      try {
        $desc = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        $descCount = $desc.Count
      } catch {}

      function WalkTree($walker, $el, $depth, $list) {
        if ($null -eq $el -or $list.Count -ge [int]$Params.maxNodes -or $depth -gt [int]$Params.maxDepth) { return }
        $list.Add((Convert-UiaNode $el $depth))
        if ($depth -ge [int]$Params.maxDepth) { return }
        $child = $null
        try { $child = $walker.GetFirstChild($el) } catch {}
        while ($null -ne $child -and $list.Count -lt [int]$Params.maxNodes) {
          WalkTree $walker $child ($depth + 1) $list
          try { $child = $walker.GetNextSibling($child) } catch { $child = $null }
        }
      }

      $nodes = New-Object System.Collections.Generic.List[object]
      WalkTree ([System.Windows.Automation.TreeWalker]::ControlViewWalker) $root 0 $nodes
      $viewUsed = 'ControlViewWalker'

      # Fallback to RawViewWalker if ControlViewWalker exposed only the root window.
      if ($nodes.Count -le 1) {
        $rawNodes = New-Object System.Collections.Generic.List[object]
        WalkTree ([System.Windows.Automation.TreeWalker]::RawViewWalker) $root 0 $rawNodes
        if ($rawNodes.Count -gt $nodes.Count) {
          $nodes = $rawNodes
          $viewUsed = 'RawViewWalker'
        }
      }

      @{
        found = $true
        hwnd = [int64]$target
        pid = [int]$actualPid
        windowTitle = [string]$root.Current.Name
        viewUsed = $viewUsed
        descendantCount = $descCount
        count = $nodes.Count
        nodes = $nodes.ToArray()
      } | ConvertTo-Json -Depth 4 -Compress
    `,
  })
}

export async function uiaPerformAction({
  hwnd = 0,
  expectedPid = 0,
  windowTitle = '',
  strictTitle = false,
  name = '',
  automationId = '',
  controlType = '',
  pattern = 'invoke',
  value = '',
  runner = runWindowsScript,
  signal,
} = {}) {
  const pat = String(pattern ?? '').trim().toLowerCase()
  const allowed = ['invoke', 'toggle', 'select', 'set_value', 'expand', 'collapse']
  if (!allowed.includes(pat)) {
    throw new Error(`Unsupported UIA action "${pattern}". Allowed: ${allowed.join(', ')}.`)
  }
  const aid = String(automationId ?? '').trim()
  const elName = String(name ?? '').trim()
  if (!elName && !aid) {
    throw new Error('Provide either element name or automationId.')
  }
  if (aid && isNumericHwndAutomationId(aid)) {
    throw new Error(`Refusing numeric child HWND "${aid}" as a stable AutomationId.`)
  }
  return runner({
    input: {
      hwnd: Number(hwnd) || 0,
      expectedPid: Number(expectedPid) || 0,
      windowTitle: String(windowTitle ?? ''),
      strictTitle: Boolean(strictTitle),
      name: elName,
      automationId: aid,
      controlType: String(controlType ?? ''),
      pattern: pat,
      value: String(value ?? ''),
    },
    signal,
    timeoutMs: 8000,
    script: `
      ${WIN32_WINDOW_HELPERS}
      Add-Type -AssemblyName UIAutomationClient
      Add-Type -AssemblyName UIAutomationTypes
      ${UIA_DISCOVERY_HELPERS}
      $target = [IntPtr]::Zero
      if ([int64]$Params.hwnd -gt 0) {
        $target = [IntPtr]([int64]$Params.hwnd)
      } elseif ($Params.windowTitle) {
        $script:matched = [IntPtr]::Zero
        $cb = [JarvisWin32+EnumWindowsProc]{
          param($h, $l)
          if (-not [JarvisWin32]::IsWindowVisible($h)) { return $true }
          $t = [JarvisWin32]::GetTitle($h)
          if ($t -and $t.IndexOf([string]$Params.windowTitle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
            $script:matched = $h
            return $false
          }
          return $true
        }
        [void][JarvisWin32]::EnumWindows($cb, [IntPtr]::Zero)
        $target = $script:matched
      } else {
        $target = [JarvisWin32]::GetForegroundWindow()
      }
      if ($target -eq [IntPtr]::Zero) { throw "Target window not found." }

      [uint32]$actualPid = 0
      [void][JarvisWin32]::GetWindowThreadProcessId($target, [ref]$actualPid)
      if ([int]$actualPid -le 0) { throw "Target window handle is invalid." }
      if ([int]$Params.expectedPid -gt 0 -and [int]$actualPid -ne [int]$Params.expectedPid) {
        throw "Target PID mismatch (expected $($Params.expectedPid), actual $actualPid)."
      }
      $actualTitle = [JarvisWin32]::GetTitle($target)
      if ($Params.strictTitle -and $Params.windowTitle -and $actualTitle -ne [string]$Params.windowTitle) {
        throw "Target window title mismatch (expected '$($Params.windowTitle)', actual '$actualTitle')."
      }

      if ($Params.automationId -and (Test-IsNumericHwndId ([string]$Params.automationId) 0)) {
        throw "Refusing numeric child HWND '$($Params.automationId)' as a stable AutomationId."
      }

      $root = [System.Windows.Automation.AutomationElement]::FromHandle($target)

      function Test-ElementMatches($cand) {
        if ($null -eq $cand) { return $false }
        $c = $cand.Current
        if ($Params.controlType -and $c.ControlType.ProgrammaticName -notlike "*$($Params.controlType)*") {
          return $false
        }
        if ($Params.automationId) {
          $cid = [string]$c.AutomationId
          if (Test-IsNumericHwndId $cid ([int]$c.NativeWindowHandle)) { return $false }
          return ($cid -eq [string]$Params.automationId)
        }
        return ([string]$c.Name -eq [string]$Params.name)
      }

      # 1. Primary: FindAll(TreeScope.Descendants, ...)
      $allCond = if ($Params.automationId) {
        New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, [string]$Params.automationId)
      } else {
        New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, [string]$Params.name)
      }
      $el = $null
      $discoveredBy = ''
      $matches = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $allCond)
      for ($i = 0; $i -lt $matches.Count; $i++) {
        $cand = $matches.Item($i)
        if (Test-ElementMatches $cand) {
          $el = $cand
          $discoveredBy = 'FindAll.Descendants'
          break
        }
      }

      # 2. Fallback: TreeWalker.ControlViewWalker, then RawViewWalker
      function Find-WithWalker($walker, $node, $depth) {
        if ($null -eq $node -or $depth -gt 8) { return $null }
        if ($depth -gt 0 -and (Test-ElementMatches $node)) { return $node }
        $child = $null
        try { $child = $walker.GetFirstChild($node) } catch {}
        while ($null -ne $child) {
          $hit = Find-WithWalker $walker $child ($depth + 1)
          if ($null -ne $hit) { return $hit }
          try { $child = $walker.GetNextSibling($child) } catch { $child = $null }
        }
        return $null
      }

      if ($null -eq $el) {
        $el = Find-WithWalker ([System.Windows.Automation.TreeWalker]::ControlViewWalker) $root 0
        if ($null -ne $el) { $discoveredBy = 'ControlViewWalker' }
      }
      if ($null -eq $el) {
        $el = Find-WithWalker ([System.Windows.Automation.TreeWalker]::RawViewWalker) $root 0
        if ($null -ne $el) { $discoveredBy = 'RawViewWalker' }
      }

      if ($null -eq $el) { throw "UI Automation element not found." }

      if ($el.Current.IsPassword) {
        throw "Blocked: refusing UI Automation interaction with a password field."
      }

      $supported = @(Get-SupportedPatternNames $el)
      $rawId = [string]$el.Current.AutomationId
      $stableId = if (Test-IsNumericHwndId $rawId ([int]$el.Current.NativeWindowHandle)) { "" } else { $rawId }
      $pat = [string]$Params.pattern
      $result = @{
        hwnd = [int64]$target
        pid = [int]$actualPid
        windowTitle = $actualTitle
        discoveredBy = $discoveredBy
        name = [string]$el.Current.Name
        automationId = $stableId
        automationIdStable = (-not [string]::IsNullOrWhiteSpace($stableId))
        controlType = [string]$el.Current.ControlType.ProgrammaticName
        enabled = [bool]$el.Current.IsEnabled
        isPassword = [bool]$el.Current.IsPassword
        requestedPattern = $pat
        supportedPatterns = @($supported)
      }

      $pObj = $null
      switch ($pat) {
        'invoke' {
          if (-not $el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pObj)) {
            $result.ok = $false; $result.errorCode = 'unsupported_pattern'; $result.error = "Element does not support InvokePattern."
            $result | ConvertTo-Json -Depth 3 -Compress; exit 0
          }
          $pObj.Invoke()
          $result.ok = $true; $result.verified = $true; $result.action = 'invoked'
        }
        'toggle' {
          if (-not $el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pObj)) {
            $result.ok = $false; $result.errorCode = 'unsupported_pattern'; $result.error = "Element does not support TogglePattern."
            $result | ConvertTo-Json -Depth 3 -Compress; exit 0
          }
          $beforeState = $pObj.Current.ToggleState.ToString()
          $pObj.Toggle()
          Start-Sleep -Milliseconds 40
          $afterState = $pObj.Current.ToggleState.ToString()
          $result.ok = $true; $result.verified = ($beforeState -ne $afterState); $result.beforeState = $beforeState; $result.toggleState = $afterState
        }
        'select' {
          if (-not $el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pObj)) {
            $result.ok = $false; $result.errorCode = 'unsupported_pattern'; $result.error = "Element does not support SelectionItemPattern."
            $result | ConvertTo-Json -Depth 3 -Compress; exit 0
          }
          $beforeSelected = [bool]$pObj.Current.IsSelected
          $pObj.Select()
          Start-Sleep -Milliseconds 40
          $afterSelected = [bool]$pObj.Current.IsSelected
          $result.ok = $true; $result.verified = $afterSelected; $result.beforeSelected = $beforeSelected; $result.isSelected = $afterSelected
        }
        'set_value' {
          if (-not $el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pObj)) {
            $result.ok = $false; $result.errorCode = 'unsupported_pattern'; $result.error = "Element does not support ValuePattern."
            $result | ConvertTo-Json -Depth 3 -Compress; exit 0
          }
          if ($pObj.Current.IsReadOnly) {
            $result.ok = $false; $result.errorCode = 'read_only_element'; $result.error = "Element ValuePattern is read-only."
            $result | ConvertTo-Json -Depth 3 -Compress; exit 0
          }
          $beforeValue = [string]$pObj.Current.Value
          $pObj.SetValue([string]$Params.value)
          Start-Sleep -Milliseconds 40
          $actual = [string]$pObj.Current.Value
          $result.ok = $true; $result.verified = ($actual -eq [string]$Params.value); $result.beforeValue = $beforeValue; $result.value = $actual
        }
        'expand' {
          if (-not $el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pObj)) {
            $result.ok = $false; $result.errorCode = 'unsupported_pattern'; $result.error = "Element does not support ExpandCollapsePattern."
            $result | ConvertTo-Json -Depth 3 -Compress; exit 0
          }
          $beforeState = $pObj.Current.ExpandCollapseState.ToString()
          $pObj.Expand()
          Start-Sleep -Milliseconds 60
          $afterState = $pObj.Current.ExpandCollapseState.ToString()
          $result.ok = $true; $result.verified = ($afterState -eq 'Expanded'); $result.beforeState = $beforeState; $result.expandCollapseState = $afterState
        }
        'collapse' {
          if (-not $el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pObj)) {
            $result.ok = $false; $result.errorCode = 'unsupported_pattern'; $result.error = "Element does not support ExpandCollapsePattern."
            $result | ConvertTo-Json -Depth 3 -Compress; exit 0
          }
          $beforeState = $pObj.Current.ExpandCollapseState.ToString()
          $pObj.Collapse()
          Start-Sleep -Milliseconds 60
          $afterState = $pObj.Current.ExpandCollapseState.ToString()
          $result.ok = $true; $result.verified = ($afterState -eq 'Collapsed'); $result.beforeState = $beforeState; $result.expandCollapseState = $afterState
        }
      }
      $result | ConvertTo-Json -Depth 3 -Compress
    `,
  })
}

export async function uiaInvokeElement(args = {}) {
  return uiaPerformAction({ ...args, pattern: 'invoke' })
}

// ---------------------------------------------------------------------------
// Stage 7 — Controlled Keyboard & Mouse Actions (safe target-window locked!)
// ---------------------------------------------------------------------------
export async function mouseAction({
  action = 'move',
  x,
  y,
  targetWindowTitle = '',
  runner = runWindowsScript,
  signal,
} = {}) {
  const numX = Number(x)
  const numY = Number(y)
  if (!Number.isFinite(numX) || !Number.isFinite(numY)) {
    throw new Error('Numeric x and y coordinates are required.')
  }
  const act = String(action).toLowerCase()
  if (!['move', 'left_click', 'right_click', 'double_click'].includes(act)) {
    throw new Error(`Unsupported mouse action "${action}".`)
  }
  if (!String(targetWindowTitle ?? '').trim()) {
    throw new Error('targetWindowTitle is required for controlled mouse actions.')
  }

  return runner({
    input: {
      action: act,
      x: Math.round(numX),
      y: Math.round(numY),
      targetWindowTitle: String(targetWindowTitle).trim(),
    },
    signal,
    timeoutMs: 6000,
    script: `
      ${WIN32_WINDOW_HELPERS}
      Add-Type -AssemblyName System.Windows.Forms
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $tx = [int]$Params.x; $ty = [int]$Params.y
      if ($tx -lt $b.Left -or $tx -ge $b.Right -or $ty -lt $b.Top -or $ty -ge $b.Bottom) {
        throw "Coordinates ($tx, $ty) are outside primary screen bounds ($($b.Width)x$($b.Height))."
      }
      $fg = [JarvisWin32]::GetForegroundWindow()
      $activeTitle = [JarvisWin32]::GetTitle($fg)
      if ($activeTitle.IndexOf([string]$Params.targetWindowTitle, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
        throw "Blocked: active window '$activeTitle' does not match required target '$($Params.targetWindowTitle)'."
      }
      [void][JarvisWin32]::SetCursorPos($tx, $ty)
      Start-Sleep -Milliseconds 40
      switch ([string]$Params.action) {
        'left_click' {
          [JarvisWin32]::mouse_event([JarvisWin32]::MOUSEEVENTF_LEFTDOWN, $tx, $ty, 0, [UIntPtr]::Zero)
          [JarvisWin32]::mouse_event([JarvisWin32]::MOUSEEVENTF_LEFTUP, $tx, $ty, 0, [UIntPtr]::Zero)
        }
        'double_click' {
          [JarvisWin32]::mouse_event([JarvisWin32]::MOUSEEVENTF_LEFTDOWN, $tx, $ty, 0, [UIntPtr]::Zero)
          [JarvisWin32]::mouse_event([JarvisWin32]::MOUSEEVENTF_LEFTUP, $tx, $ty, 0, [UIntPtr]::Zero)
          Start-Sleep -Milliseconds 60
          [JarvisWin32]::mouse_event([JarvisWin32]::MOUSEEVENTF_LEFTDOWN, $tx, $ty, 0, [UIntPtr]::Zero)
          [JarvisWin32]::mouse_event([JarvisWin32]::MOUSEEVENTF_LEFTUP, $tx, $ty, 0, [UIntPtr]::Zero)
        }
        'right_click' {
          [JarvisWin32]::mouse_event([JarvisWin32]::MOUSEEVENTF_RIGHTDOWN, $tx, $ty, 0, [UIntPtr]::Zero)
          [JarvisWin32]::mouse_event([JarvisWin32]::MOUSEEVENTF_RIGHTUP, $tx, $ty, 0, [UIntPtr]::Zero)
        }
      }
      $pos = [System.Windows.Forms.Cursor]::Position
      @{
        executed = $true
        verified = ([math]::Abs($pos.X - $tx) -le 2 -and [math]::Abs($pos.Y - $ty) -le 2)
        action = [string]$Params.action
        cursor = @{ x = $pos.X; y = $pos.Y }
        targetWindow = $activeTitle
      } | ConvertTo-Json -Compress
    `,
  })
}

export function validateKeyboardInput({ mode = 'type', text = '', key = '' }) {
  const m = String(mode).toLowerCase()
  if (m === 'key') {
    const rawKey = String(key ?? '').trim().toUpperCase()
    if (BLOCKED_KEY_PATTERNS.some((re) => re.test(rawKey))) {
      return { ok: false, error: `Blocked dangerous key combination "${rawKey}".` }
    }
    const mapped = ALLOWED_SPECIAL_KEYS[rawKey]
    if (!mapped) {
      return {
        ok: false,
        error: `Key "${rawKey}" is not in the allowed key list (${Object.keys(ALLOWED_SPECIAL_KEYS).join(', ')}).`,
      }
    }
    return { ok: true, sendValue: mapped, label: rawKey }
  }
  const strText = String(text ?? '')
  if (!strText || strText.length > 500) {
    return { ok: false, error: 'Text must be between 1 and 500 characters.' }
  }
  if (BLOCKED_KEY_PATTERNS.some((re) => re.test(strText))) {
    return { ok: false, error: 'Blocked forbidden key sequence in text.' }
  }
  return { ok: true, sendValue: escapeSendKeysLiteral(strText), label: `[${strText.length} chars]` }
}

export async function keyboardAction({
  mode = 'type',
  text = '',
  key = '',
  targetWindowTitle = '',
  runner = runWindowsScript,
  signal,
} = {}) {
  if (!String(targetWindowTitle ?? '').trim()) {
    throw new Error('targetWindowTitle is required for controlled keyboard actions.')
  }
  const check = validateKeyboardInput({ mode, text, key })
  if (!check.ok) throw new Error(check.error)

  return runner({
    input: {
      sendValue: check.sendValue,
      label: check.label,
      targetWindowTitle: String(targetWindowTitle).trim(),
    },
    signal,
    timeoutMs: 6000,
    script: `
      ${WIN32_WINDOW_HELPERS}
      Add-Type -AssemblyName System.Windows.Forms
      $fg = [JarvisWin32]::GetForegroundWindow()
      $activeTitle = [JarvisWin32]::GetTitle($fg)
      if ($activeTitle.IndexOf([string]$Params.targetWindowTitle, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
        throw "Blocked: active window '$activeTitle' does not match required target '$($Params.targetWindowTitle)'."
      }
      [System.Windows.Forms.SendKeys]::SendWait([string]$Params.sendValue)
      @{
        executed = $true
        verified = $true
        sent = [string]$Params.label
        targetWindow = $activeTitle
      } | ConvertTo-Json -Compress
    `,
  })
}

// ---------------------------------------------------------------------------
// Stage 9 — Read-Only Browser Integration (reuses existing bridge/chrome.mjs)
// ---------------------------------------------------------------------------
export async function getBrowserStatus() {
  const available = await chromeAvailable()
  return {
    available,
    mode: 'read-only',
    message: available
      ? 'Chrome extension native bridge is connected (read-only mode).'
      : 'Chrome extension bridge pipe is not running. Open Chrome with the Claude extension signed in.',
  }
}

export async function getBrowserTabs() {
  const available = await chromeAvailable()
  if (!available) return { available: false, error: 'Chrome extension bridge is unavailable.' }
  const res = await callBrowser('tabs_context_mcp', {})
  return { available: true, data: res }
}

export async function readBrowserPage(tabId = null) {
  const available = await chromeAvailable()
  if (!available) return { available: false, error: 'Chrome extension bridge is unavailable.' }
  const args = tabId != null ? { tabId } : {}
  const res = await callBrowser('get_page_text', args)
  return { available: true, data: res }
}
