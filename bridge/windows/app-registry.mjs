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

  async launch(query, { verifyTimeoutMs = 6000, focusExisting = true, signal } = {}) {
    await this.discover({ signal })
    const app = this.resolve(query)
    if (!app) {
      throw new Error(`Ilova topilmadi yoki ro‘yxatdan o‘tmagan: "${String(query ?? '')}". Faqat C: diskdagi tasdiqlangan o‘rnatilgan dasturlarni ochish mumkin.`)
    }
    if (process.platform === 'win32' && !this.fileExistsFn(app.exePath)) {
      throw new Error(`"${app.displayName}" fayli topilmadi: ${app.exePath}`)
    }
    const res = await this.runner({
      input: {
        exePath: app.exePath,
        processMatch: app.processMatch,
        windowMatch: app.windowMatch,
        verifyTimeoutMs,
        focusExisting: Boolean(focusExisting),
      },
      signal,
      timeoutMs: verifyTimeoutMs + 8000,
      script: `
        Add-Type @"
        using System;
        using System.Collections.Generic;
        using System.Runtime.InteropServices;
        using System.Text;
        public static class JarvisLaunchWin32 {
          public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
          [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
          [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
          [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextLengthW")] public static extern int GetWindowTextLength(IntPtr hWnd);
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextW")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
          [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
          [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint tid);
          [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint f, bool inh, uint acc);
          [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
          [DllImport("user32.dll")] public static extern bool GetUserObjectInformation(IntPtr h, int idx, StringBuilder sb, int n, out int need);
          [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
          public const int SW_RESTORE = 9;
          public const int SW_SHOW = 5;
          public static string Title(IntPtr h) {
            int len = GetWindowTextLength(h);
            if (len <= 0) return "";
            var sb = new StringBuilder(len + 1);
            GetWindowText(h, sb, sb.Capacity);
            return sb.ToString();
          }
          public static string DeskName(IntPtr h) {
            if (h == IntPtr.Zero) return "(null)";
            var sb = new StringBuilder(256); int need = 0;
            return GetUserObjectInformation(h, 2, sb, sb.Capacity, out need) ? sb.ToString() : "(err)";
          }
        }
"@
        $td = [JarvisLaunchWin32]::DeskName([JarvisLaunchWin32]::GetThreadDesktop([JarvisLaunchWin32]::GetCurrentThreadId()))
        $ih = [JarvisLaunchWin32]::OpenInputDesktop(0, $false, 0x0100)
        $idName = [JarvisLaunchWin32]::DeskName($ih)
        if ($ih -ne [IntPtr]::Zero) { [void][JarvisLaunchWin32]::CloseDesktop($ih) }
        $desktopMatches = ($td -eq $idName -and $idName -ne '(null)')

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
                $script:foundWins.Add(@{ hwnd = [int64]$h; pid = [int]$wpid; title = $t; visible = $vis; iconic = $ico })
              }
              return $true
            }
            [void][JarvisLaunchWin32]::EnumWindows($cb, [IntPtr]::Zero)
            $bestWin = $script:foundWins | Where-Object { $_.visible -and $_.title } | Select-Object -First 1
            if (-not $bestWin) { $bestWin = $script:foundWins | Where-Object { $_.visible } | Select-Object -First 1 }
            if (-not $bestWin) { $hiddenWin = $script:foundWins | Where-Object { $_.title } | Select-Object -First 1 }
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
          [void][JarvisLaunchWin32]::ShowWindow($ptr, [JarvisLaunchWin32]::SW_RESTORE)
          [void][JarvisLaunchWin32]::ShowWindow($ptr, [JarvisLaunchWin32]::SW_SHOW)
          [void][JarvisLaunchWin32]::SetForegroundWindow($ptr)
          Start-Sleep -Milliseconds 180
          $fg = [JarvisLaunchWin32]::GetForegroundWindow()
          return ($fg.ToInt64() -eq $hv -or [JarvisLaunchWin32]::IsWindowVisible($ptr))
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

        # 2. If running with a hidden window (e.g. Telegram tray) try invoking exe to raise it, else launch fresh.
        $wasRunning = ($pre.procsCount -gt 0)
        if ($wasRunning) { $action = 'raised_existing' }
        Start-Process -FilePath $exe | Out-Null
        $launched = $true

        # 3. Poll real EnumWindows / process state (short cap if sandboxed desktop cannot observe Default!).
        $waitCap = if ($desktopMatches) { [int]$Params.verifyTimeoutMs } else { [Math]::Min(1800, [int]$Params.verifyTimeoutMs) }
        $deadline = (Get-Date).AddMilliseconds($waitCap)
        $post = $null
        while ((Get-Date) -lt $deadline) {
          Start-Sleep -Milliseconds 300
          $post = Find-AppMatch
          if ($post.bestWin) { break }
          if (-not $desktopMatches -and $post.procsCount -gt 0) { break }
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
      state: res?.verified ? 'verified' : 'started',
      verified: Boolean(res?.verified),
    }
  }
}

export const defaultAppRegistry = new InstalledAppRegistry()
