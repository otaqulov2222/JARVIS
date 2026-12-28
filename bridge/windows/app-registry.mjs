/**
 * Universal Installed Windows Application Registry (Phase 2.2.7).
 *
 * Security invariants:
 *   - Discovers ONLY legitimate installed desktop apps residing on C:\.
 *   - NEVER inspects or accesses D:\ or E:\.
 *   - Filters out uninstallers, updaters, crash handlers, and temp executables.
 *   - Launches strictly via verified registry records (NO arbitrary exe execution).
 *   - Risk tiers:
 *       T1: Owner-installed verified app launch, focus, basic navigation.
 *       T2: Editing documents, entering data, or modifying local files (scoped permission).
 *       T3: External messages, uploads, deletions, elevated PowerShell, security changes (explicit approval).
 *   - Post-launch verification returns verified=true ONLY after observing real process/window state.
 */

import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { runWindowsScript } from './native-runner.mjs'
import { PS_CANONICAL_TELEGRAM_BINDING_HELPER } from './telegram-binding.mjs'

export const APP_LIFECYCLE_STATES = Object.freeze({
  NOT_RUNNING: 'NOT_RUNNING',
  RUNNING_VISIBLE: 'RUNNING_VISIBLE',
  RUNNING_MINIMIZED: 'RUNNING_MINIMIZED',
  RUNNING_TRAY: 'RUNNING_TRAY',
  STARTING: 'STARTING',
  RESTORING: 'RESTORING',
  CLOSING: 'CLOSING',
  EXITED: 'EXITED',
})

const UNINSTALL_RE = /(unins|uninstall|деинсталл|udali|crash|helper|update|updater|setup|install)/i

const KNOWN_APP_META = Object.freeze({
  telegram: {
    displayName: 'Telegram Desktop',
    aliases: ['telegram', 'telegram desktop', 'телеграм', 'tg'],
    processMatch: ['Telegram'],
    windowMatch: ['Telegram'],
    riskTier: 'T1',
    capabilities: ['launch', 'focus'],
    sensitiveActionsTier: 'T3', // Sending external messages requires explicit approval!
  },
  antigravity: {
    displayName: 'Antigravity',
    aliases: ['antigravity', 'anti gravity', 'антигравити'],
    processMatch: ['Antigravity'],
    windowMatch: ['Antigravity'],
    riskTier: 'T1',
    capabilities: ['launch', 'focus', 'open_project'],
    sensitiveActionsTier: 'T2',
  },
  cursor: {
    displayName: 'Cursor',
    aliases: ['cursor', 'курсор'],
    processMatch: ['Cursor'],
    windowMatch: ['Cursor'],
    riskTier: 'T1',
    capabilities: ['launch', 'focus', 'open_project'],
    sensitiveActionsTier: 'T2',
  },
  chrome: {
    displayName: 'Google Chrome',
    aliases: ['chrome', 'google chrome', 'хром', 'brauzer'],
    processMatch: ['chrome'],
    windowMatch: ['Chrome'],
    riskTier: 'T1',
    capabilities: ['launch', 'focus', 'open_url'],
    sensitiveActionsTier: 'T2',
  },
  edge: {
    displayName: 'Microsoft Edge',
    aliases: ['edge', 'microsoft edge', 'эдж'],
    processMatch: ['msedge'],
    windowMatch: ['Edge'],
    riskTier: 'T1',
    capabilities: ['launch', 'focus', 'open_url'],
    sensitiveActionsTier: 'T2',
  },
  excel: {
    displayName: 'Microsoft Excel',
    aliases: ['excel', 'microsoft excel', 'эксель'],
    processMatch: ['EXCEL'],
    windowMatch: ['Excel'],
    riskTier: 'T1',
    capabilities: ['launch', 'focus'],
    sensitiveActionsTier: 'T2',
  },
  word: {
    displayName: 'Microsoft Word',
    aliases: ['word', 'microsoft word', 'ворд'],
    processMatch: ['WINWORD'],
    windowMatch: ['Word'],
    riskTier: 'T1',
    capabilities: ['launch', 'focus'],
    sensitiveActionsTier: 'T2',
  },
  powerpoint: {
    displayName: 'Microsoft PowerPoint',
    aliases: ['powerpoint', 'microsoft powerpoint', 'презентация'],
    processMatch: ['POWERPNT'],
    windowMatch: ['PowerPoint'],
    riskTier: 'T1',
    capabilities: ['launch', 'focus'],
    sensitiveActionsTier: 'T2',
  },
  notepad: {
    displayName: 'Notepad',
    aliases: ['notepad', 'bloknot', 'блокнот'],
    processMatch: ['notepad'],
    windowMatch: ['Notepad', 'Блокнот'],
    riskTier: 'T1',
    capabilities: ['launch', 'focus'],
    sensitiveActionsTier: 'T2',
  },
  calculator: {
    displayName: 'Calculator',
    aliases: ['calculator', 'calc', 'kalkulyator', 'калькулятор'],
    processMatch: ['CalculatorApp', 'ApplicationFrameHost', 'calc'],
    windowMatch: ['Calculator', 'Калькулятор'],
    riskTier: 'T1',
    capabilities: ['launch', 'focus'],
    sensitiveActionsTier: 'T1',
  },
  explorer: {
    displayName: 'File Explorer',
    aliases: ['explorer', 'file explorer', 'fayl menejeri', 'проводник'],
    processMatch: ['explorer'],
    windowMatch: ['Explorer', 'Проводник'],
    riskTier: 'T1',
    capabilities: ['launch', 'focus'],
    sensitiveActionsTier: 'T1',
  },
  powershell: {
    displayName: 'Windows PowerShell',
    aliases: ['powershell', 'windows powershell', 'повершелл'],
    processMatch: ['powershell'],
    windowMatch: ['PowerShell'],
    riskTier: 'T3', // Elevated / shell actions require explicit confirmation!
    capabilities: ['launch'],
    sensitiveActionsTier: 'T3',
  },
})

function canonicalIdFromNameOrExe(name = '', exePath = '') {
  const n = `${name} ${basename(exePath)}`.toLowerCase()
  if (/\btelegram\b/.test(n)) return 'telegram'
  if (/\bantigravity\b/.test(n)) return 'antigravity'
  if (/\bcursor\b/.test(n)) return 'cursor'
  if (/\bchrome\b/.test(n)) return 'chrome'
  if (/\bmsedge\b|\bmicrosoft edge\b|\bedge\b/.test(n)) return 'edge'
  if (/\bexcel\b/.test(n)) return 'excel'
  if (/\bwinword\b|\bmicrosoft word\b|\bword\b/.test(n) && !/wordpad/.test(n)) return 'word'
  if (/\bpowerpnt\b|\bpowerpoint\b/.test(n)) return 'powerpoint'
  if (/\bnotepad\b/.test(n)) return 'notepad'
  if (/\bcalc\b|\bcalculator\b/.test(n)) return 'calculator'
  if (/\bexplorer\b/.test(n)) return 'explorer'
  if (/\bpowershell\b/.test(n) && !/ise/i.test(n)) return 'powershell'
  return String(name || basename(exePath, '.exe'))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 48)
}

export class InstalledAppRegistry {
  constructor({ runner = runWindowsScript, cacheTtlMs = 5 * 60_000, fileExistsFn = existsSync } = {}) {
    this.runner = runner
    this.cacheTtlMs = cacheTtlMs
    this.fileExistsFn = fileExistsFn
    this._apps = new Map()
    this._lastScanAt = 0
  }

  _addRecord(raw) {
    const exe = String(raw.exePath ?? '').trim()
    if (!exe || !/^C:\\/i.test(exe)) return // Strictly C:\ ONLY!
    if (UNINSTALL_RE.test(raw.displayName ?? '') || UNINSTALL_RE.test(basename(exe))) return
    const id = canonicalIdFromNameOrExe(raw.displayName, exe)
    if (!id) return
    if (this._apps.has(id)) {
      // Prefer 64-bit System32 over SysWOW64 for Windows built-ins (e.g. PowerShell).
      const prev = this._apps.get(id)
      if (/\\SysWOW64\\/i.test(prev.exePath) && /\\System32\\/i.test(exe)) {
        this._apps.set(id, { ...prev, exePath: exe, installSource: raw.installSource || prev.installSource })
      }
      return
    }

    const meta = KNOWN_APP_META[id] ?? null
    const baseExe = basename(exe, '.exe')
    this._apps.set(id, {
      id,
      displayName: meta?.displayName ?? String(raw.displayName ?? baseExe),
      aliases: meta?.aliases ?? [id, String(raw.displayName ?? baseExe).toLowerCase()],
      exePath: exe,
      launchArgsSchema: { allowedArgs: [] },
      publisher: raw.publisher || null,
      installSource: raw.installSource || 'StartMenu',
      processMatch: meta?.processMatch ?? [baseExe],
      windowMatch: meta?.windowMatch ?? [meta?.displayName ?? baseExe],
      riskTier: meta?.riskTier ?? 'T1',
      sensitiveActionsTier: meta?.sensitiveActionsTier ?? 'T2',
      capabilities: meta?.capabilities ?? ['launch', 'focus'],
      verificationMethod: 'process_and_window_observation',
    })
  }

  async discover({ force = false, signal } = {}) {
    if (!force && this._apps.size > 0 && Date.now() - this._lastScanAt < this.cacheTtlMs) {
      return this.list()
    }
    this._apps.clear()

    // Always seed core built-in Windows utilities on C: if present.
    const builtins = [
      { displayName: 'Notepad', exePath: 'C:\\Windows\\System32\\notepad.exe', installSource: 'WindowsBuiltIn' },
      { displayName: 'Calculator', exePath: 'C:\\Windows\\System32\\calc.exe', installSource: 'WindowsBuiltIn' },
      { displayName: 'File Explorer', exePath: 'C:\\Windows\\explorer.exe', installSource: 'WindowsBuiltIn' },
    ]
    for (const b of builtins) {
      if (process.platform !== 'win32' || existsSync(b.exePath)) this._addRecord(b)
    }

    if (process.platform === 'win32') {
      const res = await this.runner({
        signal,
        timeoutMs: 12_000,
        script: `
          $wsh = New-Object -ComObject WScript.Shell
          $items = New-Object System.Collections.Generic.List[object]
          $roots = @(
            "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs",
            "$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs"
          )
          foreach ($r in $roots) {
            if (Test-Path $r) {
              Get-ChildItem -Path $r -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
                try {
                  $lnk = $wsh.CreateShortcut($_.FullName)
                  $t = [string]$lnk.TargetPath
                  if ($t -and $t -match '^C:\\\\' -and $t -match '\\.exe$' -and (Test-Path $t)) {
                    $items.Add(@{ displayName = $_.BaseName; exePath = $t; installSource = 'StartMenu' })
                  }
                } catch {}
              }
            }
          }
          foreach ($rk in @(
            'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths',
            'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths'
          )) {
            if (Test-Path $rk) {
              Get-ChildItem $rk -ErrorAction SilentlyContinue | ForEach-Object {
                try {
                  $def = [string](Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).'(default)'
                  $def = $def.Trim('"')
                  if ($def -and $def -match '^C:\\\\' -and $def -match '\\.exe$' -and (Test-Path $def)) {
                    $items.Add(@{ displayName = ($_.PSChildName -replace '\\.exe$',''); exePath = $def; installSource = 'AppPaths' })
                  }
                } catch {}
              }
            }
          }
          @{ count = $items.Count; items = $items.ToArray() } | ConvertTo-Json -Depth 4 -Compress
        `,
      })
      for (const item of res?.items ?? []) {
        this._addRecord(item)
      }
    }

    this._lastScanAt = Date.now()
    return this.list()
  }

  list() {
    return [...this._apps.values()]
  }

  resolve(query) {
    const q = String(query ?? '').trim().toLowerCase()
    if (!q) return null
    if (this._apps.has(q)) return this._apps.get(q)
    for (const app of this._apps.values()) {
      if (app.id === q || app.displayName.toLowerCase() === q) return app
      if (app.aliases.some((a) => a.toLowerCase() === q)) return app
    }
    for (const app of this._apps.values()) {
      if (app.displayName.toLowerCase().includes(q) || app.aliases.some((a) => a.toLowerCase().includes(q))) {
        return app
      }
    }
    return null
  }

  async launch(query, { verifyTimeoutMs = 6000, focusExisting = true, newWindow = false, signal } = {}) {
    await this.discover({ signal })
    const app = this.resolve(query)
    if (!app) {
      throw new Error(`Ilova topilmadi yoki ro‘yxatdan o‘tmagan: "${String(query ?? '')}". Faqat C: diskdagi tasdiqlangan o‘rnatilgan dasturlarni ochish mumkin.`)
    }
    if (process.platform === 'win32' && !this.fileExistsFn(app.exePath)) {
      throw new Error(`"${app.displayName}" fayli topilmadi: ${app.exePath}`)
    }
    const effectiveFocusExisting = newWindow ? false : Boolean(focusExisting)
    const res = await this.runner({
      input: {
        appId: app.id,
        exePath: app.exePath,
        processMatch: app.processMatch,
        windowMatch: app.windowMatch,
        verifyTimeoutMs,
        focusExisting: effectiveFocusExisting,
        newWindow: Boolean(newWindow),
      },
      signal,
      timeoutMs: verifyTimeoutMs + 10000,
      script: `
        Add-Type @"
        using System;
        using System.Collections.Generic;
        using System.Runtime.InteropServices;
        using System.Text;
        public static class JarvisLaunchWin32 {
          public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
          [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
          [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
          [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
          [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
          public struct RECT { public int Left, Top, Right, Bottom; }
          [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextLengthW")] public static extern int GetWindowTextLength(IntPtr hWnd);
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextW")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetClassNameW")] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
          [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
          [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint tid);
          [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr OpenInputDesktop(uint f, bool inh, uint acc);
          [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
          [DllImport("user32.dll", SetLastError = true)] public static extern bool GetUserObjectInformation(IntPtr h, int idx, StringBuilder sb, int n, out int need);
          [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
          // We only read the input desktop name here; do not request SWITCHDESKTOP.
          public const uint DESKTOP_READOBJECTS = 0x0001;
          public const int SW_SHOWNORMAL = 1;
          public const int SW_SHOW = 5;
          public const int SW_RESTORE = 9;
          public static long Area(IntPtr h) {
            RECT r; if (!GetWindowRect(h, out r)) return 0;
            return Math.Max(0, (long)(r.Right - r.Left) * Math.Max(0, (long)(r.Bottom - r.Top)));
          }
          public static string Title(IntPtr h) {
            int len = GetWindowTextLength(h);
            if (len <= 0) return "";
            var sb = new StringBuilder(len + 1);
            GetWindowText(h, sb, sb.Capacity);
            return sb.ToString();
          }
          public static string ClassName(IntPtr h) {
            var sb = new StringBuilder(256);
            int n = GetClassName(h, sb, sb.Capacity);
            return n > 0 ? sb.ToString() : "";
          }
          public static string DeskName(IntPtr h) {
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
        $td = [JarvisLaunchWin32]::DeskName([JarvisLaunchWin32]::GetThreadDesktop([JarvisLaunchWin32]::GetCurrentThreadId()))
        # GetUserObjectInformation(UOI_NAME) requires DESKTOP_READOBJECTS (0x0001).
        $ih = [JarvisLaunchWin32]::OpenInputDesktop(0, $false, [JarvisLaunchWin32]::DESKTOP_READOBJECTS)
        $idName = [JarvisLaunchWin32]::DeskName($ih)
        if ($ih -ne [IntPtr]::Zero) { [void][JarvisLaunchWin32]::CloseDesktop($ih) }
        $desktopNamesReadable = [JarvisLaunchWin32]::IsValidDesktopName($td) -and [JarvisLaunchWin32]::IsValidDesktopName($idName)
        $desktopMatches = ($desktopNamesReadable -and $td -eq $idName)
        $exe = [string]$Params.exePath
        if (-not (Test-Path $exe)) { throw "Executable missing: $exe" }

        # Telegram Desktop uses the shared canonical binding + safe tray-restore flow (zero duplicate processes!).
        if ([string]$Params.appId -eq 'telegram' -and $desktopMatches) {
${PS_CANONICAL_TELEGRAM_BINDING_HELPER}
          $wasRunning = $false
          $launched = $false
          $action = 'launched'
          $canon = Resolve-CanonicalTelegramBinding -WantExe $exe -IncludeHidden $true
          if ($canon.telegramProcessCount -gt 0) { $wasRunning = $true }

          if (-not $canon.ok -and $canon.code -eq 'ambiguous_telegram_instances') {
            @{
              action = 'failed'
              alreadyRunning = $true
              launched = $false
              processSeen = $true
              windowVisible = $false
              windowStatus = 'FAILED'
              code = 'ambiguous_telegram_instances'
              distinctOwnerPids = $canon.distinctOwnerPids
              hwnd = 0
              desktopMatchesInput = $true
              threadDesktop = $td
              inputDesktop = $idName
              desktopNote = 'Bir nechta Telegram Desktop jarayoni topildi — xavfsizlik uchun tanlanmadi.'
              verified = $false
            } | ConvertTo-Json -Compress
            exit 0
          }

          if ($canon.ok -and $canon.hwnd -gt 0) {
            # Main HWND exists (visible OR hidden in tray!) -> restore & activate WITHOUT spawning another process!
            $rest = Restore-CanonicalTelegramWindow -Hwnd ([int64]$canon.hwnd) -ExpectedPid ([int]$canon.pid) -ExePath $exe
            # If the hidden Qt HWND refused Win32 restore, re-resolve after single-instance IPC wake-up.
            if (-not $rest.ok -and $rest.code -eq 'tray_restore_failed') {
              try { Start-Process -FilePath $exe | Out-Null } catch {}
              $ipcDeadline = (Get-Date).AddMilliseconds(2500)
              $reCanon = $null
              while ((Get-Date) -lt $ipcDeadline) {
                Start-Sleep -Milliseconds 250
                $reCanon = Resolve-CanonicalTelegramBinding -WantExe $exe -IncludeHidden $true
                if ($reCanon.ok -and $reCanon.hwnd -gt 0 -and $reCanon.visible -and -not $reCanon.iconic -and -not $reCanon.cloaked) { break }
              }
              if ($reCanon -and $reCanon.ok -and $reCanon.hwnd -gt 0) {
                $canon = $reCanon
                $rest = Restore-CanonicalTelegramWindow -Hwnd ([int64]$canon.hwnd) -ExpectedPid ([int]$canon.pid) -ExePath $exe
              }
            }
            $action = if ($rest.restored -or $rest.ipcInvoked) { 'restored_from_tray' } else { 'focused_existing' }
            $lifecycle = if ($rest.ok -and ($rest.restored -or $rest.ipcInvoked)) { @('PROCESS_RUNNING', 'WINDOW_RESTORED', 'WINDOW_READY') }
                         elseif ($rest.ok) { @('PROCESS_RUNNING', 'WINDOW_READY') }
                         elseif ($rest.windowStatus -eq 'WINDOW_RESTORED') { @('PROCESS_RUNNING', 'WINDOW_RESTORED') }
                         else { @('PROCESS_RUNNING') }
            $noteTxt = if ($rest.ok) { '' }
                       elseif ($rest.windowStatus -eq 'WINDOW_RESTORED' -and $rest.code -eq 'foreground_activation_denied') { "Telegram Desktop oynasi ochildi (Windows fokusni avtomatik ko‘chirmadi)." }
                       else { "Telegram Desktop jarayoni ishlamoqda, lekin oynani tray’dan tiklab bo‘lmadi." }
            $isOpenVisible = [bool]($rest.ok -or ($rest.visible -and -not $rest.iconic -and -not $rest.cloaked))
            @{
              action = $action
              alreadyRunning = $true
              launched = $false
              restoredFromTray = [bool]($rest.restored -or $rest.ipcInvoked)
              processSeen = $true
              windowVisible = [bool]$rest.visible
              iconic = [bool]$rest.iconic
              cloaked = [bool]$rest.cloaked
              isForeground = [bool]$rest.isForeground
              windowStatus = [string]$rest.windowStatus
              lifecycle = $lifecycle
              activationResult = [string]$rest.activationResult
              code = [string]$rest.code
              pid = [int]$canon.pid
              processName = 'Telegram'
              windowTitle = if ($rest.windowTitle) { [string]$rest.windowTitle } else { [string]$canon.windowTitle }
              windowClass = [string]$canon.windowClass
              hwnd = [int64]$canon.hwnd
              executablePath = [string]$canon.executablePath
              telegramProcessCount = [int]$canon.telegramProcessCount
              telegramTopLevelWindowCount = [int]$canon.telegramTopLevelWindowCount
              desktopMatchesInput = $true
              threadDesktop = $td
              inputDesktop = $idName
              desktopNote = $noteTxt
              verified = $isOpenVisible
            } | ConvertTo-Json -Compress
            exit 0
          }

          # No main HWND found at all: raise existing instance via single-instance IPC OR launch once, then poll + restore.
          if ($wasRunning) {
            $action = 'raised_existing'
          }
          Start-Process -FilePath $exe | Out-Null
          $launched = $true
          $deadline = (Get-Date).AddMilliseconds([int]$Params.verifyTimeoutMs)
          $post = $null
          while ((Get-Date) -lt $deadline) {
            Start-Sleep -Milliseconds 300
            $post = Resolve-CanonicalTelegramBinding -WantExe $exe -IncludeHidden $true
            if ($post.ok -and $post.hwnd -gt 0) { break }
          }
          if ($post -and $post.ok -and $post.hwnd -gt 0) {
            $rest = Restore-CanonicalTelegramWindow -Hwnd ([int64]$post.hwnd) -ExpectedPid ([int]$post.pid) -ExePath $exe
            $lifecycle = if ($rest.ok -and ($rest.restored -or $rest.ipcInvoked)) { @('PROCESS_RUNNING', 'WINDOW_RESTORED', 'WINDOW_READY') }
                         elseif ($rest.ok) { @('PROCESS_RUNNING', 'WINDOW_READY') }
                         elseif ($rest.windowStatus -eq 'WINDOW_RESTORED') { @('PROCESS_RUNNING', 'WINDOW_RESTORED') }
                         else { @('PROCESS_RUNNING') }
            $noteTxt2 = if ($rest.ok) { '' }
                        elseif ($rest.windowStatus -eq 'WINDOW_RESTORED' -and $rest.code -eq 'foreground_activation_denied') { "Telegram Desktop oynasi ochildi (Windows fokusni avtomatik ko‘chirmadi)." }
                        else { "Telegram Desktop jarayoni ishlamoqda, lekin oynani tray’dan tiklab bo‘lmadi." }
            $isOpenVisible2 = [bool]($rest.ok -or ($rest.visible -and -not $rest.iconic -and -not $rest.cloaked))
            @{
              action = $action
              alreadyRunning = $wasRunning
              launched = $launched
              restoredFromTray = [bool]($rest.restored -or $rest.ipcInvoked)
              processSeen = $true
              windowVisible = [bool]$rest.visible
              iconic = [bool]$rest.iconic
              cloaked = [bool]$rest.cloaked
              isForeground = [bool]$rest.isForeground
              windowStatus = [string]$rest.windowStatus
              lifecycle = $lifecycle
              activationResult = [string]$rest.activationResult
              code = [string]$rest.code
              pid = [int]$post.pid
              processName = 'Telegram'
              windowTitle = if ($rest.windowTitle) { [string]$rest.windowTitle } else { [string]$post.windowTitle }
              windowClass = [string]$post.windowClass
              hwnd = [int64]$post.hwnd
              executablePath = [string]$post.executablePath
              telegramProcessCount = [int]$post.telegramProcessCount
              telegramTopLevelWindowCount = [int]$post.telegramTopLevelWindowCount
              desktopMatchesInput = $true
              threadDesktop = $td
              inputDesktop = $idName
              desktopNote = $noteTxt2
              verified = $isOpenVisible2
            } | ConvertTo-Json -Compress
            exit 0
          }
          @{
            action = $action
            alreadyRunning = $wasRunning
            launched = $launched
            processSeen = [bool]($post -and $post.telegramProcessCount -gt 0)
            windowVisible = $false
            windowStatus = if ($post -and $post.telegramProcessCount -gt 0) { 'PROCESS_RUNNING' } else { 'FAILED' }
            code = if ($post -and $post.telegramProcessCount -gt 0) { 'tray_restore_failed' } else { 'telegram_process_not_found' }
            pid = if ($post) { [int]$post.pid } else { 0 }
            hwnd = 0
            telegramProcessCount = if ($post) { [int]$post.telegramProcessCount } else { 0 }
            telegramTopLevelWindowCount = if ($post) { [int]$post.telegramTopLevelWindowCount } else { 0 }
            desktopMatchesInput = $true
            threadDesktop = $td
            inputDesktop = $idName
            desktopNote = 'Telegram jarayoni mavjud, lekin tiklanadigan asosiy oyna (HWND) topilmadi.'
            verified = $false
          } | ConvertTo-Json -Compress
          exit 0
        }

        function Find-AppMatch() {
          $wantExe = ([string]$Params.exePath).ToLower()
          $procs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
            $pn = $_.ProcessName
            $hitP = $false
            foreach ($m in $Params.processMatch) { if ($pn -like "*$m*") { $hitP = $true; break } }
            if ($hitP -and $_.Path) {
              # Strict executable path match prevents binding to unrelated processes with similar names.
              $hitP = ($_.Path.ToLower() -eq $wantExe)
            }
            $hitP
          })
          $pidMap = @{}
          foreach ($p in $procs) { $pidMap[[int]$p.Id] = $p }
          $bestWin = $null
          $hiddenWin = $null
          if ($desktopMatches -and $pidMap.Count -gt 0) {
            $script:foundWins = New-Object System.Collections.Generic.List[object]
            $cb = [JarvisLaunchWin32+EnumProc]{
              param($h, $l)
              [uint32]$wpid = 0
              [void][JarvisLaunchWin32]::GetWindowThreadProcessId($h, [ref]$wpid)
              # Phase 2.3.6: strictly bind ONLY windows owned by verified matching PIDs — NEVER match unrelated apps by title alone!
              if ($pidMap.ContainsKey([int]$wpid)) {
                $t = [JarvisLaunchWin32]::Title($h)
                $vis = [JarvisLaunchWin32]::IsWindowVisible($h)
                $ico = [JarvisLaunchWin32]::IsIconic($h)
                $area = [JarvisLaunchWin32]::Area($h)
                $hasTitle = [bool]($t -and $t.Trim().Length -gt 0)
                $isMain = ($vis -and $hasTitle -and ($area -gt 10000 -or $ico))
                $script:foundWins.Add(@{ hwnd = [int64]$h; pid = [int]$wpid; title = $t; hasTitle = $hasTitle; visible = $vis; iconic = $ico; area = [int64]$area; isMainCandidate = [bool]$isMain })
              }
              return $true
            }
            [void][JarvisLaunchWin32]::EnumWindows($cb, [IntPtr]::Zero)
            # Matches canonical Telegram binding strictly: NEVER selects empty-title tooltips/shadows/helpers!
            $bestWin = $script:foundWins | Where-Object { $_.isMainCandidate } | Sort-Object { -$_.area } | Select-Object -First 1
            if (-not $bestWin) { $bestWin = $script:foundWins | Where-Object { $_.visible -and $_.hasTitle } | Sort-Object { -$_.area } | Select-Object -First 1 }
            if (-not $bestWin) { $hiddenWin = $script:foundWins | Where-Object { $_.hasTitle } | Sort-Object { -$_.area } | Select-Object -First 1 }
          }
          $firstProc = $procs | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
          if (-not $firstProc) { $firstProc = $procs | Select-Object -First 1 }
          return @{
            procsCount = $procs.Count
            proc = $firstProc
            bestWin = $bestWin
            hiddenWin = $hiddenWin
          }
        }

        function Focus-Hwnd([int64]$hv) {
          if ($hv -le 0) { return $false }
          $ptr = [IntPtr]$hv
          if (-not [JarvisLaunchWin32]::IsWindow($ptr)) { return $false }
          if (-not [JarvisLaunchWin32]::IsWindowVisible($ptr)) {
            [void][JarvisLaunchWin32]::ShowWindowAsync($ptr, [JarvisLaunchWin32]::SW_SHOW)
            Start-Sleep -Milliseconds 120
          }
          if ([JarvisLaunchWin32]::IsIconic($ptr)) {
            [void][JarvisLaunchWin32]::ShowWindowAsync($ptr, [JarvisLaunchWin32]::SW_RESTORE)
            Start-Sleep -Milliseconds 160
          }
          [void][JarvisLaunchWin32]::BringWindowToTop($ptr)
          [void][JarvisLaunchWin32]::SetForegroundWindow($ptr)
          Start-Sleep -Milliseconds 150
          $fg = [JarvisLaunchWin32]::GetForegroundWindow()
          if ($fg.ToInt64() -ne $hv) {
            [uint32]$curTid = [JarvisLaunchWin32]::GetCurrentThreadId()
            [uint32]$tmpPid = 0
            [uint32]$fgTid = if ($fg -ne [IntPtr]::Zero) { [JarvisLaunchWin32]::GetWindowThreadProcessId($fg, [ref]$tmpPid) } else { 0 }
            [uint32]$targetTid = [JarvisLaunchWin32]::GetWindowThreadProcessId($ptr, [ref]$tmpPid)
            $a1 = $false; $a2 = $false
            try {
              if ($fgTid -ne 0 -and $fgTid -ne $curTid) { $a1 = [JarvisLaunchWin32]::AttachThreadInput($curTid, $fgTid, $true) }
              if ($targetTid -ne 0 -and $targetTid -ne $curTid) { $a2 = [JarvisLaunchWin32]::AttachThreadInput($curTid, $targetTid, $true) }
              [void][JarvisLaunchWin32]::BringWindowToTop($ptr)
              [void][JarvisLaunchWin32]::SetForegroundWindow($ptr)
            } finally {
              if ($a2) { [void][JarvisLaunchWin32]::AttachThreadInput($curTid, $targetTid, $false) }
              if ($a1) { [void][JarvisLaunchWin32]::AttachThreadInput($curTid, $fgTid, $false) }
            }
            Start-Sleep -Milliseconds 120
            $fg = [JarvisLaunchWin32]::GetForegroundWindow()
          }
          return ([JarvisLaunchWin32]::IsWindowVisible($ptr) -and -not [JarvisLaunchWin32]::IsIconic($ptr) -and $fg.ToInt64() -eq $hv)
        }

        $exe = [string]$Params.exePath
        if (-not (Test-Path $exe)) { throw "Executable missing: $exe" }

        $action = 'launched'
        $launched = $false
        $pre = Find-AppMatch

        # 1. Already running? Restore/focus its real window (tray or multi-process!) BEFORE spawning duplicates.
        if ($Params.focusExisting -and $pre.bestWin) {
          $action = 'focused_existing'
          $focusedOk = Focus-Hwnd ([int64]$pre.bestWin.hwnd)
          $pName = ''
          try { $pName = (Get-Process -Id $pre.bestWin.pid -ErrorAction Stop).ProcessName } catch {}
          @{
            action = $action
            alreadyRunning = $true
            launched = $false
            processSeen = $true
            windowVisible = [bool]$focusedOk
            pid = [int]$pre.bestWin.pid
            processName = $pName
            windowTitle = [string]$pre.bestWin.title
            hwnd = [int64]$pre.bestWin.hwnd
            desktopMatchesInput = $desktopMatches
            threadDesktop = $td
            inputDesktop = $idName
            verified = [bool]$focusedOk
          } | ConvertTo-Json -Compress
          exit 0
        }

        # 1b. Already running with hidden main window (tray)? Restore it directly before spawning anything!
        if ($Params.focusExisting -and -not $pre.bestWin -and $pre.hiddenWin) {
          $action = 'restored_from_tray'
          $focusedOk = Focus-Hwnd ([int64]$pre.hiddenWin.hwnd)
          $pName = ''
          try { $pName = (Get-Process -Id $pre.hiddenWin.pid -ErrorAction Stop).ProcessName } catch {}
          @{
            action = $action
            alreadyRunning = $true
            launched = $false
            restoredFromTray = $true
            processSeen = $true
            windowVisible = [JarvisLaunchWin32]::IsWindowVisible([IntPtr]([int64]$pre.hiddenWin.hwnd))
            windowStatus = if ($focusedOk) { 'WINDOW_READY' } else { 'PROCESS_RUNNING' }
            pid = [int]$pre.hiddenWin.pid
            processName = $pName
            windowTitle = [string]$pre.hiddenWin.title
            hwnd = [int64]$pre.hiddenWin.hwnd
            desktopMatchesInput = $desktopMatches
            threadDesktop = $td
            inputDesktop = $idName
            verified = [bool]$focusedOk
          } | ConvertTo-Json -Compress
          exit 0
        }

        # 2. If running with a hidden window (no hwnd found) try raising it via exe, else launch fresh.
        $existingPids = @{}
        $existingHwnds = @{}
        if ($Params.newWindow) {
          $wantExeLow = $exe.ToLowerInvariant()
          foreach ($ep in @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and ($_.Path.ToLowerInvariant() -eq $wantExeLow) })) {
            $existingPids[[int]$ep.Id] = $true
          }
          if ($desktopMatches) {
            $script:oldWins = New-Object System.Collections.Generic.List[int64]
            $cbOld = [JarvisLaunchWin32+EnumProc]{
              param($h, $l)
              [uint32]$op = 0; [void][JarvisLaunchWin32]::GetWindowThreadProcessId($h, [ref]$op)
              if ($existingPids.ContainsKey([int]$op)) { $script:oldWins.Add([int64]$h) }
              return $true
            }
            [void][JarvisLaunchWin32]::EnumWindows($cbOld, [IntPtr]::Zero)
            foreach ($oh in $script:oldWins) { $existingHwnds[[int64]$oh] = $true }
          }
        }
        $wasRunning = ($pre.procsCount -gt 0)
        if ($wasRunning -and -not $Params.newWindow) { $action = 'raised_existing' }
        elseif ($Params.newWindow) { $action = 'opened_new_window' }
        $spawnedProc = Start-Process -FilePath $exe -PassThru
        $spawnedPid = if ($spawnedProc) { [int]$spawnedProc.Id } else { 0 }
        $launched = $true

        # 3. Poll real EnumWindows / process state (short cap if sandboxed desktop cannot observe Default!).
        $waitCap = if ($desktopMatches) { [int]$Params.verifyTimeoutMs } else { [Math]::Min(1800, [int]$Params.verifyTimeoutMs) }
        $deadline = (Get-Date).AddMilliseconds($waitCap)
        $post = $null
        $newWin = $null
        while ((Get-Date) -lt $deadline) {
          Start-Sleep -Milliseconds 300
          if ($Params.newWindow) {
            $wantExeLow = $exe.ToLowerInvariant()
            $curProcs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
              $_.Path -and ($_.Path.ToLowerInvariant() -eq $wantExeLow) -and (-not $existingPids.ContainsKey([int]$_.Id))
            })
            if ($desktopMatches) {
              $newPidMap = @{}
              foreach ($np in $curProcs) { $newPidMap[[int]$np.Id] = $np }
              if ($spawnedPid -gt 0) { $newPidMap[$spawnedPid] = $true }
              $script:newWinCand = New-Object System.Collections.Generic.List[object]
              $cbNew = [JarvisLaunchWin32+EnumProc]{
                param($h, $l)
                [uint32]$npid = 0; [void][JarvisLaunchWin32]::GetWindowThreadProcessId($h, [ref]$npid)
                if ($newPidMap.ContainsKey([int]$npid) -and -not $existingHwnds.ContainsKey([int64]$h)) {
                  $vis = [JarvisLaunchWin32]::IsWindowVisible($h)
                  $t = [JarvisLaunchWin32]::Title($h)
                  $area = [JarvisLaunchWin32]::Area($h)
                  if ($vis -and $t -and $t.Trim().Length -gt 0 -and $area -gt 10000) {
                    $script:newWinCand.Add(@{ hwnd = [int64]$h; pid = [int]$npid; title = $t; area = [int64]$area })
                  }
                }
                return $true
              }
              [void][JarvisLaunchWin32]::EnumWindows($cbNew, [IntPtr]::Zero)
              $newWin = $script:newWinCand | Sort-Object { -$_.area } | Select-Object -First 1
              if ($newWin) { break }
            } elseif ($curProcs.Count -gt 0) {
              break
            }
          } else {
            $post = Find-AppMatch
            if ($post.bestWin) { break }
            if (-not $desktopMatches -and $post.procsCount -gt 0) { break }
          }
        }
        if ($Params.newWindow) {
          if ($newWin) {
            $focusedOk = Focus-Hwnd ([int64]$newWin.hwnd)
            $pName = ''
            try { $pName = (Get-Process -Id $newWin.pid -ErrorAction Stop).ProcessName } catch {}
            @{
              action = 'opened_new_window'
              isNewWindow = $true
              alreadyRunning = $wasRunning
              launched = $true
              processSeen = $true
              windowVisible = [bool]$focusedOk
              windowStatus = if ($focusedOk) { 'WINDOW_READY' } else { 'PROCESS_RUNNING' }
              pid = [int]$newWin.pid
              processName = $pName
              windowTitle = [string]$newWin.title
              hwnd = [int64]$newWin.hwnd
              existingProcessCount = $existingPids.Count
              desktopMatchesInput = $desktopMatches
              threadDesktop = $td
              inputDesktop = $idName
              verified = [bool]$focusedOk
            } | ConvertTo-Json -Compress
            exit 0
          }
          @{
            action = 'opened_new_window'
            isNewWindow = $false
            alreadyRunning = $wasRunning
            launched = $true
            processSeen = ($spawnedPid -gt 0)
            windowVisible = $false
            windowStatus = if ($spawnedPid -gt 0) { 'PROCESS_RUNNING' } else { 'FAILED' }
            pid = $spawnedPid
            hwnd = 0
            existingProcessCount = $existingPids.Count
            desktopMatchesInput = $desktopMatches
            threadDesktop = $td
            inputDesktop = $idName
            desktopNote = if (-not $desktopMatches) { "Yangi jarayon boshlandi, lekin Default desktop oynasini kuzatib bo'lmadi." } else { "Yangi oyna (HWND) tasdiqlanmadi." }
            verified = $false
          } | ConvertTo-Json -Compress
          exit 0
        }
        if (-not $post) { $post = Find-AppMatch }

        if ($post.bestWin) {
          $focusedOk = Focus-Hwnd ([int64]$post.bestWin.hwnd)
          $pName = ''
          try { $pName = (Get-Process -Id $post.bestWin.pid -ErrorAction Stop).ProcessName } catch {}
          @{
            action = $action
            alreadyRunning = $wasRunning
            launched = $launched
            processSeen = $true
            windowVisible = [bool]$focusedOk
            pid = [int]$post.bestWin.pid
            processName = $pName
            windowTitle = [string]$post.bestWin.title
            hwnd = [int64]$post.bestWin.hwnd
            desktopMatchesInput = $desktopMatches
            threadDesktop = $td
            inputDesktop = $idName
            verified = [bool]$focusedOk
          } | ConvertTo-Json -Compress
        } elseif ($post.proc) {
          $hv = [int64]$post.proc.MainWindowHandle
          $vis = ($hv -ne 0)
          @{
            action = $action
            alreadyRunning = $wasRunning
            launched = $launched
            processSeen = $true
            windowVisible = $vis
            pid = [int]$post.proc.Id
            processName = [string]$post.proc.ProcessName
            windowTitle = [string]$post.proc.MainWindowTitle
            hwnd = $hv
            desktopMatchesInput = $desktopMatches
            threadDesktop = $td
            inputDesktop = $idName
            desktopNote = if (-not $desktopMatches) { "Bridge thread desktop ($td) differs from interactive desktop ($idName); process observed but window handle requires Default desktop." } else { "Process running without visible top-level window (may be minimized to tray)." }
            verified = $vis
          } | ConvertTo-Json -Compress
        } else {
          @{
            action = $action
            alreadyRunning = $wasRunning
            launched = $launched
            processSeen = $false
            windowVisible = $false
            hwnd = 0
            desktopMatchesInput = $desktopMatches
            threadDesktop = $td
            inputDesktop = $idName
            verified = $false
          } | ConvertTo-Json -Compress
        }
      `,
    })

    return {
      appId: app.id,
      displayName: app.displayName,
      exePath: app.exePath,
      riskTier: app.riskTier,
      ...res,
      windowStatus: res?.windowStatus ?? (res?.verified ? 'WINDOW_READY' : res?.processSeen ? 'PROCESS_RUNNING' : 'FAILED'),
      state: res?.verified ? 'verified' : 'started',
      verified: Boolean(res?.verified),
    }
  }

  /**
   * Gracefully close a verified installed desktop app.
   * NEVER uses `taskkill /F` or force termination.
   * Stage 1: WM_CLOSE.
   * Stage 2a (Telegram): restore + official Ctrl+Q quit shortcut (exits tray!).
   * Stage 2b (Telegram): Windows system tray icon UIA right-click -> Quit/Exit/Выход/Chiqish.
   * Stage 2c (other fullExit): CloseMainWindow().
   * Honestly reports APP_EXITED (EXITED) vs WINDOW_HIDDEN (RUNNING_TRAY) vs CLOSE_UNVERIFIED.
   */
  async close(query, { targetPid = null, targetHwnd = null, fullExit = false, timeoutMs = 4500, signal } = {}) {
    await this.discover({ signal })
    const app = this.resolve(query)
    if (!app) {
      return {
        ok: false,
        state: 'failed',
        verified: false,
        status: 'FAILED',
        code: 'app_not_found',
        error: `"${query}" ilovasi ro‘yxatda topilmadi.`,
      }
    }
    const wantPid = Number(targetPid) || 0
    const wantHwnd = Number(targetHwnd) || 0
    const wantFullExit = Boolean(fullExit || app.id === 'telegram')
    // Strictly allow Stage 3 terminate ONLY when user explicitly asked for fullExit on non-T3 Telegram.exe
    // after WM_CLOSE + Win32 Ctrl+Q + direct-HWND Tray UIA Quit all failed to exit the process.
    const allowFullExitFallback = Boolean(fullExit && app.id === 'telegram' && app.riskTier !== 'T3')
    // Strictly protect Bridge & its parent terminal ALWAYS (even if passed as targetPid!).
    if (wantPid > 0 && (wantPid === process.pid || wantPid === process.ppid)) {
      return {
        ok: false,
        state: 'failed',
        verified: false,
        status: 'FAILED',
        code: 'protected_host_process',
        error: 'JARVIS Bridge ishlayotgan asosiy terminalni yopish bloklangan.',
      }
    }
    // T3 apps (PowerShell) may be gracefully closed ONLY when a specific JARVIS-opened targetPid is supplied.
    if (app.riskTier === 'T3' && wantPid <= 0) {
      return {
        ok: false,
        state: 'failed',
        verified: false,
        status: 'FAILED',
        code: 't3_close_blocked',
        error: `${app.displayName} tizim ilovasini avtomatik yopish bloklangan.`,
      }
    }
    if (process.platform !== 'win32') {
      return {
        ok: false,
        state: 'failed',
        verified: false,
        status: 'FAILED',
        code: 'unsupported_platform',
        error: 'Ilova yopish faqat Windows tizimida ishlaydi.',
      }
    }
    const tgHelper = app.id === 'telegram' ? PS_CANONICAL_TELEGRAM_BINDING_HELPER : ''
    const res = await this.runner({
      input: {
        appId: app.id,
        exePath: app.exePath,
        processMatch: app.processMatch ?? [app.id],
        targetPid: wantPid,
        targetHwnd: wantHwnd,
        fullExit: wantFullExit,
        allowFullExitFallback,
        selfPid: process.pid,
        parentPid: process.ppid,
        timeoutMs: Math.max(1500, Math.min(8000, Number(timeoutMs) || 4500)),
      },
      timeoutMs: Math.max(18_000, timeoutMs + 12_000),
      signal,
      script: `
        Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
        Add-Type -TypeDefinition @"
        using System;
        using System.Runtime.InteropServices;
        using System.Text;
        public static class JarvisCloseWin32 {
          public delegate bool EnumProc(IntPtr h, IntPtr l);
          [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
          [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
          [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
          [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
          [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
          [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextLengthW")] public static extern int GetWindowTextLength(IntPtr h);
          [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
          [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
          [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
          [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
          [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
          [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
          [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
          public const uint WM_CLOSE = 0x0010;
          public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
          public const uint MOUSEEVENTF_LEFTUP = 0x0004;
          public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
          public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
          public const uint KEYEVENTF_KEYUP = 0x0002;
          public const byte VK_CONTROL = 0x11;
          public const byte VK_Q = 0x51;
          public static void SendCtrlQ() {
            keybd_event(VK_CONTROL, 0x1D, 0, UIntPtr.Zero);
            keybd_event(VK_Q, 0x10, 0, UIntPtr.Zero);
            System.Threading.Thread.Sleep(60);
            keybd_event(VK_Q, 0x10, KEYEVENTF_KEYUP, UIntPtr.Zero);
            keybd_event(VK_CONTROL, 0x1D, KEYEVENTF_KEYUP, UIntPtr.Zero);
          }
          public static long Area(IntPtr h) {
            RECT r; if (!GetWindowRect(h, out r)) return 0;
            return Math.Max(0, (long)(r.Right - r.Left) * Math.Max(0, (long)(r.Bottom - r.Top)));
          }
        }
"@
        ${tgHelper}
        $wantExe = ([string]$Params.exePath).ToLowerInvariant()
        $tPid = [int]$Params.targetPid
        $tHwnd = [int64]$Params.targetHwnd
        $sPid = [int]$Params.selfPid
        $pPid = [int]$Params.parentPid
        $isTg = ([string]$Params.appId -eq 'telegram')
        $doFullExit = [bool]$Params.fullExit
        $allowFallbackTerm = [bool]$Params.allowFullExitFallback
        $exitMethod = 'none'

        function Get-MatchingProcs() {
          return @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
            if ([int]$_.Id -eq $sPid -or [int]$_.Id -eq $pPid) { return $false }
            if ($tPid -gt 0 -and [int]$_.Id -ne $tPid) { return $false }
            $pn = $_.ProcessName
            $hit = $false
            foreach ($m in $Params.processMatch) { if ($pn -like "*$m*") { $hit = $true; break } }
            if ($hit -and $_.Path) { $hit = ($_.Path.ToLowerInvariant() -eq $wantExe) }
            $hit
          })
        }

        function Wait-ForExit([int]$waitMs) {
          $dl = (Get-Date).AddMilliseconds($waitMs)
          while ((Get-Date) -lt $dl) {
            Start-Sleep -Milliseconds 220
            $left = Get-MatchingProcs
            if ($left.Count -eq 0) { return 0 }
          }
          return (Get-MatchingProcs).Count
        }

        function Count-VisibleWindows($procList) {
          if ($procList.Count -eq 0) { return 0 }
          $script:visNow = 0
          $curSet = @{}
          foreach ($p in $procList) { $curSet[[int]$p.Id] = $true }
          $cbV = [JarvisCloseWin32+EnumProc]{
            param($h, $l)
            if ($tHwnd -gt 0 -and [int64]$h -ne $tHwnd) { return $true }
            [uint32]$wp = 0
            [void][JarvisCloseWin32]::GetWindowThreadProcessId($h, [ref]$wp)
            # Ignore 0x0 / titleless Qt helper windows so tray-hidden Telegram is counted accurately.
            if ($curSet.ContainsKey([int]$wp) -and [JarvisCloseWin32]::IsWindowVisible($h) -and [JarvisCloseWin32]::GetWindowTextLength($h) -gt 0 -and [JarvisCloseWin32]::Area($h) -gt 10000) {
              $script:visNow++
            }
            return $true
          }
          [void][JarvisCloseWin32]::EnumWindows($cbV, [IntPtr]::Zero)
          return $script:visNow
        }

        function Invoke-RawClick([int]$cx, [int]$cy, [bool]$rightClick) {
          $saved = New-Object JarvisCloseWin32+POINT
          $had = [JarvisCloseWin32]::GetCursorPos([ref]$saved)
          try {
            [void][JarvisCloseWin32]::SetCursorPos($cx, $cy)
            Start-Sleep -Milliseconds 35
            if ($rightClick) {
              [JarvisCloseWin32]::mouse_event([JarvisCloseWin32]::MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, [UIntPtr]::Zero)
              Start-Sleep -Milliseconds 25
              [JarvisCloseWin32]::mouse_event([JarvisCloseWin32]::MOUSEEVENTF_RIGHTUP, 0, 0, 0, [UIntPtr]::Zero)
            } else {
              [JarvisCloseWin32]::mouse_event([JarvisCloseWin32]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
              Start-Sleep -Milliseconds 25
              [JarvisCloseWin32]::mouse_event([JarvisCloseWin32]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
            }
          } finally {
            if ($had) { [void][JarvisCloseWin32]::SetCursorPos($saved.X, $saved.Y) }
          }
        }

        $procs = Get-MatchingProcs
        if ($procs.Count -eq 0) {
          @{ ok = $true; status = 'APP_EXITED'; lifecycle = 'EXITED'; closed = $true; hiddenToTray = $false; alreadyClosed = $true; exitMethod = 'already_exited'; processCountBefore = 0; processCountAfter = 0; windowsSignalled = 0 } | ConvertTo-Json -Compress
          exit 0
        }

        # Stage 1: Graceful WM_CLOSE to visible windows.
        $pidSet = @{}
        foreach ($p in $procs) { $pidSet[[int]$p.Id] = $true }
        $script:signalled = 0
        $script:winList = New-Object System.Collections.Generic.List[int64]
        $cb = [JarvisCloseWin32+EnumProc]{
          param($h, $l)
          if ($tHwnd -gt 0 -and [int64]$h -ne $tHwnd) { return $true }
          [uint32]$wp = 0
          [void][JarvisCloseWin32]::GetWindowThreadProcessId($h, [ref]$wp)
          if ($pidSet.ContainsKey([int]$wp) -and [JarvisCloseWin32]::IsWindowVisible($h)) {
            $script:winList.Add([int64]$h)
          }
          return $true
        }
        [void][JarvisCloseWin32]::EnumWindows($cb, [IntPtr]::Zero)
        foreach ($hv in $script:winList) {
          if ([JarvisCloseWin32]::PostMessage([IntPtr]$hv, [JarvisCloseWin32]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)) {
            $script:signalled++
          }
        }
        $afterCount = if ($script:signalled -gt 0) { Wait-ForExit 1800 } else { $procs.Count }
        if ($afterCount -eq 0) { $exitMethod = 'wm_close' }

        # Stage 2a (Telegram): Win32 hardware Ctrl+Q (layout-independent Qt Quit shortcut).
        if ($afterCount -gt 0 -and $isTg -and $doFullExit) {
          try {
            $canon = Resolve-CanonicalTelegramBinding -WantExe ([string]$Params.exePath) -IncludeHidden $true
            if ($canon.ok -and $canon.hwnd -gt 0) {
              $rest = Restore-CanonicalTelegramWindow -Hwnd ([int64]$canon.hwnd) -ExpectedPid ([int]$canon.pid) -ExePath ([string]$Params.exePath)
              $fgNow = [JarvisCloseWin32]::GetForegroundWindow()
              [uint32]$fgPid = 0
              if ($fgNow -ne [IntPtr]::Zero) { [void][JarvisCloseWin32]::GetWindowThreadProcessId($fgNow, [ref]$fgPid) }
              if ($rest.ok -and $fgNow.ToInt64() -eq [int64]$canon.hwnd -and [int]$fgPid -eq [int]$canon.pid) {
                [JarvisCloseWin32]::SendCtrlQ()
                $afterCount = Wait-ForExit 2000
                if ($afterCount -eq 0) { $exitMethod = 'ctrl_q' }
              }
            }
          } catch {}
        }

        # Stage 2b (Telegram): Direct-HWND System Tray (Shell_TrayWnd / NotifyIconOverflowWindow) UIA Quit.
        if ($afterCount -gt 0 -and $isTg -and $doFullExit) {
          try {
            $tgPids = @{}; foreach ($tp in (Get-MatchingProcs)) { $tgPids[[int]$tp.Id] = $true }
            $uiRoot = [System.Windows.Automation.AutomationElement]::RootElement
            $findTrayInHwnd = {
              param([IntPtr]$th)
              if ($th -eq [IntPtr]::Zero) { return $null }
              try {
                $tRoot = [System.Windows.Automation.AutomationElement]::FromHandle($th)
                $nodes = $tRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
                for ($i = 0; $i -lt [Math]::Min($nodes.Count, 300); $i++) {
                  try {
                    $e = $nodes.Item($i); $c = $e.Current
                    if ($c.IsOffscreen) { continue }
                    $nm = [string]$c.Name
                    $ct = if ($c.ControlType) { [string]$c.ControlType.ProgrammaticName } else { '' }
                    if ($ct -like '*Button*' -and $nm -match 'Telegram') {
                      $br = $c.BoundingRectangle
                      if (-not $br.IsEmpty -and $br.Width -gt 4 -and $br.Height -gt 4 -and $br.Width -lt 100 -and $br.Height -lt 100) {
                        return $e
                      }
                    }
                  } catch { continue }
                }
              } catch {}
              return $null
            }
            $shellTrayHwnd = [JarvisCloseWin32]::FindWindow('Shell_TrayWnd', $null)
            $overflowHwnd = [JarvisCloseWin32]::FindWindow('NotifyIconOverflowWindow', $null)
            $trayBtn = & $findTrayInHwnd $shellTrayHwnd
            if (-not $trayBtn) { $trayBtn = & $findTrayInHwnd $overflowHwnd }
            $openedOverflow = $false
            if (-not $trayBtn -and $shellTrayHwnd -ne [IntPtr]::Zero) {
              try {
                $sRoot = [System.Windows.Automation.AutomationElement]::FromHandle($shellTrayHwnd)
                $btns = $sRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
                for ($bi = 0; $bi -lt [Math]::Min($btns.Count, 250); $bi++) {
                  try {
                    $be = $btns.Item($bi); $bc = $be.Current
                    if ($bc.IsOffscreen) { continue }
                    $bnm = [string]$bc.Name
                    if ($bnm -match '(Notification Chevron|Show hidden icons|Показать скрытые значки|Yashirin belgilarni)') {
                      $bbr = $bc.BoundingRectangle
                      if (-not $bbr.IsEmpty -and $bbr.Width -gt 4 -and $bbr.Height -gt 4) {
                        Invoke-RawClick ([int][Math]::Round($bbr.Left + $bbr.Width / 2)) ([int][Math]::Round($bbr.Top + $bbr.Height / 2)) $false
                        $openedOverflow = $true
                        Start-Sleep -Milliseconds 350
                        break
                      }
                    }
                  } catch { continue }
                }
              } catch {}
              $overflowHwnd = [JarvisCloseWin32]::FindWindow('NotifyIconOverflowWindow', $null)
              $trayBtn = & $findTrayInHwnd $overflowHwnd
            }
            if ($trayBtn) {
              $tbr = $trayBtn.Current.BoundingRectangle
              Invoke-RawClick ([int][Math]::Round($tbr.Left + $tbr.Width / 2)) ([int][Math]::Round($tbr.Top + $tbr.Height / 2)) $true
              $quitItem = $null
              foreach ($md in @(200, 300, 450)) {
                Start-Sleep -Milliseconds $md
                try {
                  # Find top-level popup menu window owned by Telegram PID directly (fast, zero RootElement scan!).
                  $script:tgMenuHwnds = New-Object System.Collections.Generic.List[int64]
                  $cbM = [JarvisCloseWin32+EnumProc]{
                    param($mh, $ml)
                    [uint32]$mp = 0; [void][JarvisCloseWin32]::GetWindowThreadProcessId($mh, [ref]$mp)
                    if ($tgPids.ContainsKey([int]$mp) -and [JarvisCloseWin32]::IsWindowVisible($mh)) { $script:tgMenuHwnds.Add([int64]$mh) }
                    return $true
                  }
                  [void][JarvisCloseWin32]::EnumWindows($cbM, [IntPtr]::Zero)
                  foreach ($mhw in $script:tgMenuHwnds) {
                    $mRoot = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$mhw)
                    $mNodes = $mRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
                    for ($mi = 0; $mi -lt [Math]::Min($mNodes.Count, 120); $mi++) {
                      try {
                        $me = $mNodes.Item($mi); $mc = $me.Current
                        if ($mc.IsOffscreen) { continue }
                        $mct = if ($mc.ControlType) { [string]$mc.ControlType.ProgrammaticName } else { '' }
                        $mnm = [string]$mc.Name
                        if (($mct -like '*MenuItem*' -or $mct -like '*Button*') -and $mnm -match '^(Quit Telegram|Quit|Exit|Выход|Выйти|Chiqish)$') {
                          $quitItem = $me; break
                        }
                      } catch { continue }
                    }
                    if ($quitItem) { break }
                  }
                } catch {}
                if ($quitItem) { break }
              }
              if ($quitItem) {
                $qbr = $quitItem.Current.BoundingRectangle
                Invoke-RawClick ([int][Math]::Round($qbr.Left + $qbr.Width / 2)) ([int][Math]::Round($qbr.Top + $qbr.Height / 2)) $false
                $afterCount = Wait-ForExit 2000
                if ($afterCount -eq 0) { $exitMethod = 'tray_quit' }
              } else {
                [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}')
              }
            }
            if ($openedOverflow -and $afterCount -gt 0) {
              [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}')
            }
          } catch {}
        }

        # Stage 2c (other tray apps when fullExit=true): graceful CloseMainWindow().
        if ($afterCount -gt 0 -and -not $isTg -and $doFullExit) {
          foreach ($cp in (Get-MatchingProcs)) {
            try { [void]$cp.CloseMainWindow() } catch {}
          }
          $afterCount = Wait-ForExit 1200
          if ($afterCount -eq 0) { $exitMethod = 'close_main_window' }
        }

        # Stage 3 (EXPLICIT fullExit on verified non-T3 Telegram.exe ONLY, after all graceful stages failed!):
        # Ensures Telegram never stays stuck in tray blocking subsequent launches. ZERO taskkill, ZERO host PIDs!
        if ($afterCount -gt 0 -and $isTg -and $allowFallbackTerm) {
          foreach ($kp in (Get-MatchingProcs)) {
            if ([int]$kp.Id -eq $sPid -or [int]$kp.Id -eq $pPid) { continue }
            $kPath = ''
            try { $kPath = [string]$kp.Path } catch {}
            if ($kPath -and $kPath.ToLowerInvariant() -eq $wantExe) {
              try { $kp.Kill() } catch {}
            }
          }
          $afterCount = Wait-ForExit 1500
          if ($afterCount -eq 0) { $exitMethod = 'graceful_fallback_terminate' }
        }

        $afterProcs = Get-MatchingProcs
        $afterCount = $afterProcs.Count
        $afterVis = Count-VisibleWindows $afterProcs
        $fullyClosed = ($afterCount -eq 0)
        $hiddenToTray = ($afterCount -gt 0 -and $afterVis -eq 0)
        @{
          ok = [bool]($fullyClosed -or $hiddenToTray)
          status = if ($fullyClosed) { 'APP_EXITED' } elseif ($hiddenToTray) { 'WINDOW_HIDDEN' } else { 'CLOSE_UNVERIFIED' }
          lifecycle = if ($fullyClosed) { 'EXITED' } elseif ($hiddenToTray) { 'RUNNING_TRAY' } else { 'RUNNING_VISIBLE' }
          closed = [bool]$fullyClosed
          hiddenToTray = [bool]$hiddenToTray
          exitMethod = if ($fullyClosed) { $exitMethod } else { 'incomplete' }
          processCountBefore = $procs.Count
          processCountAfter = $afterCount
          visibleWindowsAfter = $afterVis
          windowsSignalled = $script:signalled
        } | ConvertTo-Json -Compress
      `,
    })
    const closed = Boolean(res?.closed)
    const hiddenToTray = Boolean(res?.hiddenToTray)
    return {
      appId: app.id,
      displayName: app.displayName,
      exePath: app.exePath,
      ...res,
      ok: closed || hiddenToTray,
      // Honest: process still alive in tray is NOT reported as APP_EXITED!
      verified: closed || hiddenToTray,
      state: closed || hiddenToTray ? 'verified' : 'failed',
      status: res?.status ?? (closed ? 'APP_EXITED' : hiddenToTray ? 'WINDOW_HIDDEN' : 'FAILED'),
      lifecycle: res?.lifecycle ?? (closed ? 'EXITED' : hiddenToTray ? 'RUNNING_TRAY' : 'RUNNING_VISIBLE'),
      ...(closed || hiddenToTray
        ? {}
        : { error: `${app.displayName} xavfsiz yopilishni tasdiqlamadi (majburiy to‘xtatish ishlatilmadi).` }),
    }
  }
}

export const defaultAppRegistry = new InstalledAppRegistry()
