#!/usr/bin/env node
/**
 * PRIVACY-SAFE Telegram Desktop UIA hierarchy auditor (Phase 2.3.9).
 *
 * Strictly metadata-only:
 *   - Uses GetWindowTextW (CharSet.Unicode) so leading Unicode characters are preserved.
 *   - NEVER serializes ListItem/DataItem/Document/Text message contents, sender names,
 *     attachment names, tokens, passwords, or private contact labels.
 *   - Keeps ONLY ControlType, ClassName, AutomationId, BoundingRectangle, ParentChain,
 *     IsOffscreen, IsControlElement, IsContentElement, pattern flags, and explicit
 *     allowlisted generic chrome button labels.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runWindowsScript } from '../bridge/windows/native-runner.mjs'
import { defaultAppRegistry } from '../bridge/windows/app-registry.mjs'
import {
  inspectCodePoints,
  normalizeChatLabel,
  verifyTelegramActiveChatMultiSignal,
} from '../bridge/windows/telegram-adapter.mjs'

// Strict allowlist of non-private UI chrome labels — everything else is REDACTED!
const SAFE_CHROME_LABELS = new Set([
  'назад', 'поиск', 'поиск сообщений', 'меню чата', 'меню', 'информация',
  'свернуть', 'развернуть', 'восстановить', 'закрыть',
  'back', 'search', 'search messages', 'chat menu', 'menu', 'info',
  'minimize', 'maximize', 'restore', 'close',
  'избранное', 'saved messages', 'saqlangan xabarlar', 'сақланган хабарлар',
])

function redactName(rawName = '') {
  const s = String(rawName ?? '').trim()
  if (!s) return ''
  const norm = normalizeChatLabel(s)
  if (SAFE_CHROME_LABELS.has(norm)) return s
  return `[REDACTED len=${s.length}]`
}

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
    public static class TgAuditW {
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
    $cb = [TgAuditW+EnumProc]{
      param($h, $l)
      [uint32]$wpid = 0
      [void][TgAuditW]::GetWindowThreadProcessId($h, [ref]$wpid)
      if ($pidSet.ContainsKey([int]$wpid) -and [TgAuditW]::IsWindowVisible($h)) {
        $script:wins.Add(@{ hwnd = [int64]$h; pid = [int]$wpid; title = [TgAuditW]::Title($h); area = [int64][TgAuditW]::Area($h) })
      }
      return $true
    }
    [void][TgAuditW]::EnumWindows($cb, [IntPtr]::Zero)
    $chosen = $script:wins | Where-Object { $_.title } | Sort-Object { -$_.area } | Select-Object -First 1
    if (-not $chosen) { @{ ok = $false; code = 'telegram_window_unavailable' } | ConvertTo-Json -Compress; exit 0 }
    $hwnd = [IntPtr]([int64]$chosen.hwnd)
    $wr = [TgAuditW]::RectOf($hwnd)
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $items = New-Object System.Collections.Generic.List[object]
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $chatWidgetEls = @()
    $topBarInChat = $false
    $listInChat = $false
    $inputInChat = $false
    $searchOverlay = $false
    $lim = [Math]::Min($all.Count, 500)
    for ($i = 0; $i -lt $lim; $i++) {
      $el = $all.Item($i)
      $c = $el.Current
      $cls = [string]$c.ClassName
      if ($cls -eq 'HistoryView::ChatWidget' -and -not $c.IsOffscreen) { $chatWidgetEls += $el }
      $br = $c.BoundingRectangle
      $ct = if ($c.ControlType) { [string]$c.ControlType.ProgrammaticName } else { '' }
      $parents = New-Object System.Collections.Generic.List[string]
      $cur = $el
      for ($d = 0; $d -lt 4; $d++) {
        $cur = try { $walker.GetParent($cur) } catch { $null }
        if (-not $cur) { break }
        $pct = try { $cur.Current.ClassName } catch { '' }
        if (-not $pct) { $pct = try { $cur.Current.ControlType.ProgrammaticName -replace '^ControlType\\.','' } catch { '' } }
        if ($pct) { $parents.Add($pct) }
      }
      $hasText = $false; $hasVal = $false
      try { $tp = $null; $hasText = $el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$tp) } catch {}
      try { $vp = $null; $hasVal = $el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp) } catch {}
      # Privacy: pass name ONLY for structural allowlisting in Node — NEVER emit ListItem/DataItem/message text!
      $safeRaw = ''
      if ($ct -eq 'ControlType.Button') { $safeRaw = [string]$c.Name }
      $items.Add(@{
        name = $safeRaw
        controlType = $ct
        automationId = [string]$c.AutomationId
        className = $cls
        isOffscreen = [bool]$c.IsOffscreen
        isControlElement = [bool]$c.IsControlElement
        isContentElement = [bool]$c.IsContentElement
        hasTextPattern = [bool]$hasText
        hasValuePattern = [bool]$hasVal
        parentChain = ($parents -join ' < ')
        rect = @{ left = [int]$br.Left; top = [int]$br.Top; right = [int]($br.Left + $br.Width); bottom = [int]($br.Top + $br.Height) }
      })
    }
    if ($chatWidgetEls.Count -eq 1) {
      $sub = $chatWidgetEls[0].FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
      for ($j = 0; $j -lt [Math]::Min($sub.Count, 500); $j++) {
        $sc = $sub.Item($j).Current
        $scls = [string]$sc.ClassName
        $sct = if ($sc.ControlType) { [string]$sc.ControlType.ProgrammaticName } else { '' }
        if ($scls -eq 'HistoryView::TopBarWidget' -and -not $sc.IsOffscreen) { $topBarInChat = $true }
        if ($scls -eq 'HistoryView::ListWidget' -and -not $sc.IsOffscreen) { $listInChat = $true }
        if ($sct -like '*Edit*' -and -not $sc.IsPassword -and -not $sc.IsOffscreen) { $inputInChat = $true }
        if ($scls -like '*SearchWidget*' -and -not $sc.IsOffscreen) { $searchOverlay = $true }
      }
    }
    @{
      ok = $true
      pid = [int]$chosen.pid
      hwnd = [int64]$hwnd
      windowTitle = [TgAuditW]::Title($hwnd)
      windowRect = @{ left = $wr.Left; top = $wr.Top; right = $wr.Right; bottom = $wr.Bottom }
      uiaDescendantCount = $all.Count
      sampledCount = $items.Count
      paneEvidence = @{
        chatWidgetCount = $chatWidgetEls.Count
        topBarInChatWidget = [bool]$topBarInChat
        listInChatWidget = [bool]$listInChat
        inputInChatWidget = [bool]$inputInChat
        searchOverlayActive = [bool]$searchOverlay
      }
      elements = $items.ToArray()
    } | ConvertTo-Json -Depth 5 -Compress
  `,
})

if (!snap?.ok) {
  console.log('AUDIT_FAILED:', JSON.stringify(snap, null, 2))
  process.exit(1)
}

const sanitizedElements = (snap.elements ?? []).map((el) => ({
  ...el,
  name: redactName(el.name),
}))

const verification = verifyTelegramActiveChatMultiSignal({
  exeVerified: true,
  pid: snap.pid,
  hwnd: snap.hwnd,
  windowTitle: snap.windowTitle,
  paneEvidence: snap.paneEvidence,
  targetContact: 'Saved Messages',
  isSelfChat: true,
})

const outDir = join(homedir(), '.jarvis')
mkdirSync(outDir, { recursive: true })
const outFile = join(outDir, 'telegram-uia-audit-redacted.json')
writeFileSync(outFile, JSON.stringify({
  privacyMode: 'metadata_only_redacted',
  pid: snap.pid,
  hwnd: snap.hwnd,
  windowTitleRedacted: verification.verified ? snap.windowTitle : '[REDACTED]',
  titleCodePoints: inspectCodePoints(snap.windowTitle, 16),
  windowRect: snap.windowRect,
  uiaDescendantCount: snap.uiaDescendantCount,
  sampledCount: snap.sampledCount,
  paneEvidence: snap.paneEvidence,
  verification,
  elements: sanitizedElements,
}, null, 2), 'utf8')

// Print ONLY compact summary — NEVER dump the full UIA tree to console!
console.log('SAVED_REDACTED_AUDIT:', outFile)
console.log('SUMMARY:', JSON.stringify({
  pid: snap.pid,
  hwnd: snap.hwnd,
  titleCodePoints: inspectCodePoints(snap.windowTitle, 16),
  paneEvidence: snap.paneEvidence,
  verification,
}, null, 2))
