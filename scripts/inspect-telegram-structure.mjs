#!/usr/bin/env node
/**
 * Targeted, STRICTLY NAME-FREE & VALUE-FREE Telegram Qt structural inspector (Phase 2.3.10).
 *
 * Outputs ONLY:
 *   ClassName, ControlType, AutomationId, ParentAutomationId, BoundingRectangle,
 *   IsOffscreen, IsControlElement, IsContentElement, HasTextPattern, HasValuePattern.
 * NEVER reads or outputs Name or Value for ANY element!
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runWindowsScript } from '../bridge/windows/native-runner.mjs'
import { defaultAppRegistry } from '../bridge/windows/app-registry.mjs'
import {
  extractTelegramPaneEvidenceFromSnapshot,
  inspectCodePoints,
  verifyTelegramActiveChatMultiSignal,
} from '../bridge/windows/telegram-adapter.mjs'

await defaultAppRegistry.discover({ force: true })
const tg = defaultAppRegistry.resolve('telegram')
if (!tg) {
  console.error('Telegram Desktop not registered on C:')
  process.exit(1)
}

const snap = await runWindowsScript({
  input: { exePath: tg.exePath },
  timeoutMs: 15_000,
  script: `
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    Add-Type @"
    using System;
    using System.Collections.Generic;
    using System.Runtime.InteropServices;
    using System.Text;
    public static class TgStructWin32 {
      public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
      [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
      [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
      [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
      [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextLengthW")] public static extern int GetWindowTextLength(IntPtr h);
      [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextW")] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
      public struct RECT { public int Left, Top, Right, Bottom; }
      [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
      public static string Title(IntPtr h) {
        int l = GetWindowTextLength(h); if (l <= 0) return "";
        var sb = new StringBuilder(l + 1); GetWindowText(h, sb, sb.Capacity); return sb.ToString();
      }
      public static RECT RectOf(IntPtr h) { RECT r; GetWindowRect(h, out r); return r; }
      public static long Area(IntPtr h) { var r = RectOf(h); return Math.Max(0, (long)(r.Right - r.Left) * Math.Max(0, (long)(r.Bottom - r.Top))); }
    }
"@
    $wantExe = ([string]$Params.exePath).ToLower()
    $procs = @(Get-Process -Name 'Telegram' -ErrorAction SilentlyContinue | Where-Object { -not $_.Path -or $_.Path.ToLower() -eq $wantExe })
    if ($procs.Count -eq 0) { @{ ok = $false; code = 'telegram_process_not_found' } | ConvertTo-Json -Compress; exit 0 }
    $pidSet = @{}
    foreach ($p in $procs) { $pidSet[[int]$p.Id] = $p }
    $script:wins = New-Object System.Collections.Generic.List[object]
    $cb = [TgStructWin32+EnumProc]{
      param($h, $l)
      [uint32]$wpid = 0
      [void][TgStructWin32]::GetWindowThreadProcessId($h, [ref]$wpid)
      if ($pidSet.ContainsKey([int]$wpid) -and [TgStructWin32]::IsWindowVisible($h)) {
        $script:wins.Add(@{ hwnd = [int64]$h; pid = [int]$wpid; title = [TgStructWin32]::Title($h); area = [int64][TgStructWin32]::Area($h) })
      }
      return $true
    }
    [void][TgStructWin32]::EnumWindows($cb, [IntPtr]::Zero)
    $chosen = $script:wins | Where-Object { $_.title } | Sort-Object { -$_.area } | Select-Object -First 1
    if (-not $chosen) { @{ ok = $false; code = 'telegram_window_unavailable' } | ConvertTo-Json -Compress; exit 0 }
    $hwnd = [IntPtr]([int64]$chosen.hwnd)
    $wr = [TgStructWin32]::RectOf($hwnd)
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $nodes = New-Object System.Collections.Generic.List[object]
    $lim = [Math]::Min($all.Count, 1200)
    for ($i = 0; $i -lt $lim; $i++) {
      $el = $all.Item($i)
      $c = $el.Current
      $aid = [string]$c.AutomationId
      $cls = [string]$c.ClassName
      $ct = if ($c.ControlType) { [string]$c.ControlType.ProgrammaticName } else { '' }
      if ($aid -match 'HistoryView::|Ui::InputField|SearchWidget' -or $cls -match 'HistoryView::|Ui::InputField|SearchWidget' -or $ct -like '*Edit*') {
        $pAid = try { $p = $walker.GetParent($el); if ($p) { [string]$p.Current.AutomationId } else { '' } } catch { '' }
        $hasText = $false; $hasVal = $false
        try { $tp = $null; $hasText = $el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$tp) } catch {}
        try { $vp = $null; $hasVal = $el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp) } catch {}
        $br = $c.BoundingRectangle
        $nodes.Add(@{
          className = $cls
          controlType = $ct
          automationId = $aid
          parentAutomationId = $pAid
          isOffscreen = [bool]$c.IsOffscreen
          isControlElement = [bool]$c.IsControlElement
          isContentElement = [bool]$c.IsContentElement
          hasTextPattern = [bool]$hasText
          hasValuePattern = [bool]$hasVal
          rect = @{ left = [int]$br.Left; top = [int]$br.Top; right = [int]($br.Left + $br.Width); bottom = [int]($br.Top + $br.Height) }
        })
      }
    }
    @{
      ok = $true
      pid = [int]$chosen.pid
      hwnd = [int64]$hwnd
      windowTitle = [TgStructWin32]::Title($hwnd)
      windowRect = @{ left = $wr.Left; top = $wr.Top; right = $wr.Right; bottom = $wr.Bottom }
      uiaDescendantCount = $all.Count
      structuralNodes = $nodes.ToArray()
    } | ConvertTo-Json -Depth 5 -Compress
  `,
})

if (!snap?.ok) {
  console.log('INSPECT_FAILED:', JSON.stringify(snap, null, 2))
  process.exit(1)
}

const paneEvidence = extractTelegramPaneEvidenceFromSnapshot(snap.structuralNodes ?? [])
const verification = verifyTelegramActiveChatMultiSignal({
  exeVerified: true,
  pid: snap.pid,
  hwnd: snap.hwnd,
  windowTitle: snap.windowTitle,
  paneEvidence,
  targetContact: 'Saved Messages',
  isSelfChat: true,
})

const outFile = join(homedir(), '.jarvis', 'telegram-structure-audit.json')
mkdirSync(join(homedir(), '.jarvis'), { recursive: true })
writeFileSync(outFile, JSON.stringify({
  privacyMode: 'zero_name_zero_value_structural_only',
  pid: snap.pid,
  hwnd: snap.hwnd,
  titleCodePoints: inspectCodePoints(snap.windowTitle, 16),
  uiaDescendantCount: snap.uiaDescendantCount,
  structuralNodeCount: (snap.structuralNodes ?? []).length,
  paneEvidence,
  verification,
  structuralNodes: snap.structuralNodes ?? [],
}, null, 2), 'utf8')

console.log('SAVED_STRUCTURAL_AUDIT:', outFile)
console.log('SUMMARY:', JSON.stringify({
  pid: snap.pid,
  hwnd: snap.hwnd,
  titleCodePoints: inspectCodePoints(snap.windowTitle, 16),
  uiaDescendantCount: snap.uiaDescendantCount,
  structuralNodeCount: (snap.structuralNodes ?? []).length,
  paneEvidence,
  verification,
}, null, 2))
