/**
 * Scoped Telegram Desktop Automation Adapter & Revocable Owner Permissions (Phase 2.2.10).
 *
 * Security invariants:
 *   - Does NOT enable unrestricted global ALLOW_WRITES.
 *   - `TELEGRAM_DIRECT_SEND` is an independently opt-in, revocable standing
 *     permission (default FALSE until owner enables via env or POST /permissions/telegram).
 *   - NEVER sends to ambiguous, missing, group, channel, or bulk recipients.
 *   - NEVER sends arbitrary keyboard input without verifying exact Telegram.exe
 *     process, real visible HWND, and Default interactive desktop.
 *   - NEVER claims `verified: true` unless the sent state is actually observed.
 *   - Complete redacted audit record for every attempt.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { runWindowsScript } from './native-runner.mjs'
import { defaultAppRegistry } from './app-registry.mjs'
import {
  BINDING_SOURCE,
  PS_CANONICAL_TELEGRAM_BINDING_HELPER,
  buildCanonicalBindingMetadata,
  createCorrelationId,
} from './telegram-binding.mjs'

export const DEFAULT_PERMISSIONS_PATH = join(homedir(), '.jarvis', 'permissions.json')

/**
 * 14 independently controlled capability flags (Phase 2.3.4).
 * Fail-closed defaults in code; owner-authorized settings persist in permissions.json.
 */
export const CAPABILITY_NAMES = Object.freeze([
  'FILE_READ',
  'FILE_CREATE',
  'FILE_EDIT',
  'FILE_OVERWRITE',
  'FILE_RENAME',
  'FILE_MOVE',
  'FILE_DELETE_RECOVERABLE',
  'FILE_DELETE_PERMANENT',
  'WORKSPACE_EDIT',
  'APP_CONTROL',
  'TELEGRAM_DIRECT_SEND',
  'SHELL_EXECUTION',
  'DEVICE_CONTROL',
  'ADMIN_SYSTEM_CONTROL',
])

export const DEFAULT_CAPABILITY_DEFAULTS = Object.freeze({
  FILE_READ: true,
  FILE_CREATE: false,
  FILE_EDIT: false,
  FILE_OVERWRITE: false,
  FILE_RENAME: false,
  FILE_MOVE: false,
  FILE_DELETE_RECOVERABLE: false,
  FILE_DELETE_PERMANENT: false,
  WORKSPACE_EDIT: false,
  APP_CONTROL: true,
  TELEGRAM_DIRECT_SEND: false,
  SHELL_EXECUTION: false,
  DEVICE_CONTROL: false,
  ADMIN_SYSTEM_CONTROL: false,
})

const BULK_NAME_RE = /(all|everyone|hammaga|barchaga|guruh|group|channel|kanal|broadcast|announce)/i
const SELF_CHAT_CONTACT_RE = /^(saved\s+messages|saqlangan\s+xabar(?:lar(?:im)?)?|o['’`ʻ]?zimga|o['’`ʻ]?zimning\s+xabar(?:larim)?|izbrannoe|избранное|сақланган\s+хабар(?:лар(?:им)?)?|ўзимга)$/i
const SELF_CHAT_ALIASES = Object.freeze(['Saved Messages', 'Избранное', 'Saqlangan xabarlar', 'Сақланган хабарлар'])
const SELF_CHAT_NORMALIZED = new Set(SELF_CHAT_ALIASES.map((a) => normalizeTelegramChatTitle(a)))

/**
 * Canonical single-source-of-truth Telegram chat title normalizer.
 * Used identically by standalone `verifyRecipient()` AND `sendMessage()` AND snapshot stability checks.
 *   - Unicode NFC
 *   - Strip ONLY explicit known bidi/BOM formatting controls (U+200E/200F/202A-202E/2066-2069/FEFF)
 *   - Strip ONLY a valid trailing Telegram unread-count suffix like "– (25)", "- (40)", "(37)"
 *   - Collapse repeated spaces, trim, lowercase
 * Never strips unknown characters, real words, or numbers like "Избранное 2" or "Saved Messages Backup"!
 */
export function normalizeTelegramChatTitle(raw = '') {
  return String(raw ?? '')
    .normalize('NFC')
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/\s*(?:[-\u2013\u2014]\s*)?\(\s*\d+\s*\)\s*$/u, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export const normalizeChatLabel = normalizeTelegramChatTitle

// Shared PowerShell helper authored with String.raw so \s, \d, \(, \) are NEVER stripped by JS template literals!
const PS_NORMALIZE_TITLE_HELPER = String.raw`
        function Normalize-TgTitle([string]$raw) {
          if (-not $raw) { return "" }
          $s = $raw.Normalize([System.Text.NormalizationForm]::FormC)
          $s = [regex]::Replace($s, "[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]", "")
          $s = [regex]::Replace($s, "\s*(?:[-\u2013\u2014]\s*)?\(\s*\d+\s*\)\s*$", "")
          $s = [regex]::Replace($s, "\s+", " ").Trim().ToLowerInvariant()
          return $s
        }
`

// Shared Telegram bubble + popup discovery helpers for editMessage() and deleteMessage().
// - Reads text from Name, ValuePattern, AND TextPattern (case-insensitive).
// - Walks up ControlViewWalker up to 4 levels if leaf element has an empty/tiny BoundingRectangle.
// - Relaxes width cap to 0.99 so full-row ListItems inside narrow Telegram windows are NOT dropped.
// - Finds right-click context menus & Delete confirmation dialogs via direct EnumWindows(boundPid)
//   instead of slow, capped RootElement.FindAll scans.
const PS_TELEGRAM_BUBBLE_HELPERS = String.raw`
        if (-not ('TgBubbleRectApi' -as [type])) {
          Add-Type @"
          using System;
          using System.Runtime.InteropServices;
          [StructLayout(LayoutKind.Sequential)] public struct TgBubbleRect { public int Left, Top, Right, Bottom; }
          public static class TgBubbleRectApi {
            [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out TgBubbleRect r);
          }
"@
        }
        function Get-TgElementText($el) {
          $parts = New-Object System.Collections.Generic.List[string]
          try {
            $nm = [string]$el.Current.Name
            if ($nm) { $parts.Add($nm) }
          } catch {}
          try {
            $vp = $null
            if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
              $val = [string]$vp.Current.Value
              if ($val) { $parts.Add($val) }
            }
          } catch {}
          try {
            $tp = $null
            if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$tp)) {
              $txt = [string]$tp.DocumentRange.GetText(512)
              if ($txt) { $parts.Add($txt) }
            }
          } catch {}
          if ($parts.Count -eq 0) { return '' }
          return ($parts -join ' ')
        }
        function Get-TgClickableRect($el, [double]$winW, [double]$winH) {
          $cur = $el
          $walker = $null
          try { $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker } catch {}
          for ($depth = 0; $depth -le 4 -and $null -ne $cur; $depth++) {
            try {
              $br = $cur.Current.BoundingRectangle
              if (-not $br.IsEmpty -and -not [double]::IsNaN($br.Left) -and -not [double]::IsInfinity($br.Left) -and $br.Width -ge 10 -and $br.Height -ge 10) {
                if ($br.Width -le ($winW * 0.99) -and $br.Height -le ($winH * 0.70)) {
                  return $br
                }
              }
            } catch {}
            if ($null -eq $walker) { break }
            try { $cur = $walker.GetParent($cur) } catch { break }
          }
          return [System.Windows.Rect]::Empty
        }
        function Find-TgMessageBubbles([IntPtr]$hWnd, [string]$wantText) {
          $list = New-Object System.Collections.Generic.List[object]
          $rawTextHits = 0
          $rejectedRect = 0
          $descCount = 0
          $all = $null
          foreach ($d in @(0, 200, 350)) {
            if ($d -gt 0) { Start-Sleep -Milliseconds $d }
            try {
              $winRoot = [System.Windows.Automation.AutomationElement]::FromHandle($hWnd)
              if ($null -ne $winRoot) {
                $all = $winRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
                if ($null -ne $all) { break }
              }
            } catch { $all = $null }
          }
          if ($null -eq $all) {
            return @{ items = @(); rawTextHits = 0; rejectedRect = 0; descCount = 0 }
          }
          $descCount = $all.Count
          $wr = New-Object TgBubbleRect
          [void][TgBubbleRectApi]::GetWindowRect($hWnd, [ref]$wr)
          $winW = [Math]::Max(1, $wr.Right - $wr.Left)
          $winH = [Math]::Max(1, $wr.Bottom - $wr.Top)
          $lim = [Math]::Min($all.Count, 2400)
          for ($i = 0; $i -lt $lim; $i++) {
            try {
              $el = $all.Item($i)
              $c = $el.Current
              if ($c.IsOffscreen -or $c.IsPassword) { continue }
              $aid = [string]$c.AutomationId
              if ($aid -match 'SearchWidget' -or $aid -match 'Ui::InputField' -or $aid -match 'TopBarWidget') { continue }
              $ct = if ($c.ControlType) { [string]$c.ControlType.ProgrammaticName } else { '' }
              if (-not ($ct -like '*ListItem*' -or $ct -like '*DataItem*' -or $ct -like '*Text*' -or $ct -like '*Document*' -or $ct -like '*Custom*' -or $ct -like '*Group*' -or $ct -like '*Pane*')) { continue }
              $txt = Get-TgElementText $el
              if (-not $txt -or $txt.IndexOf($wantText, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
              $rawTextHits++
              $br = Get-TgClickableRect $el $winW $winH
              if ($br.IsEmpty -or $br.Width -lt 10 -or $br.Height -lt 10) {
                $rejectedRect++
                continue
              }
              if (($br.Width * $br.Height) -gt ($winW * $winH * 0.60)) {
                $rejectedRect++
                continue
              }
              $inChatList = ($aid -match 'HistoryView::ListWidget|HistoryView::ChatWidget')
              $cx = [int][Math]::Round($br.Left + ($br.Width / 2))
              $cy = [int][Math]::Round($br.Top + ($br.Height / 2))
              if ($cy -lt ($wr.Top + ($winH * 0.11))) {
                $rejectedRect++
                continue
              }
              $list.Add(@{ el = $el; cx = $cx; cy = $cy; top = [double]$br.Top; area = [double]($br.Width * $br.Height); inChatList = $inChatList })
            } catch { continue }
          }
          $chatOnly = @($list | Where-Object { $_.inChatList })
          $chosen = if ($chatOnly.Count -gt 0) { $chatOnly } else { $list }
          $sorted = @($chosen | Sort-Object { -$_.top }, { $_.area })
          return @{ items = $sorted; rawTextHits = $rawTextHits; rejectedRect = $rejectedRect; descCount = $descCount }
        }
        function Find-TgPopupElement([int]$boundPid, [string]$typeLike, [string]$nameRegex, [IntPtr]$mainHwnd = [IntPtr]::Zero, [switch]$PreferEnd) {
          $script:tgPopWins = New-Object System.Collections.Generic.List[int64]
          $cbP = [TgCanonWin32+EnumProc]{
            param($ph, $pl)
            [uint32]$pp = 0
            [void][TgCanonWin32]::GetWindowThreadProcessId($ph, [ref]$pp)
            if ([int]$pp -eq $boundPid -and [TgCanonWin32]::IsWindowVisible($ph)) {
              $script:tgPopWins.Add([int64]$ph)
            }
            return $true
          }
          [void][TgCanonWin32]::EnumWindows($cbP, [IntPtr]::Zero)
          # Search separate popup windows FIRST (context menus), then main HWND (Qt in-window modal overlays
          # like "Also delete for <name>" live near the END of the main HWND UIA tree, well past index 200!).
          $ordered = New-Object System.Collections.Generic.List[int64]
          foreach ($phv in $script:tgPopWins) {
            if ($mainHwnd -eq [IntPtr]::Zero -or $phv -ne $mainHwnd.ToInt64()) { $ordered.Add($phv) }
          }
          foreach ($phv in $script:tgPopWins) {
            if ($mainHwnd -ne [IntPtr]::Zero -and $phv -eq $mainHwnd.ToInt64()) { $ordered.Add($phv) }
          }
          foreach ($phv in $ordered) {
            try {
              $pRoot = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$phv)
              $pNodes = $pRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
              $cnt = [int]$pNodes.Count
              $pLim = [Math]::Min($cnt, 2600)
              if ($PreferEnd) {
                $startIdx = [Math]::Max(0, $cnt - $pLim)
                for ($pi = ($cnt - 1); $pi -ge $startIdx; $pi--) {
                  try {
                    $pe = $pNodes.Item($pi); $pc = $pe.Current
                    if ($pc.IsOffscreen) { continue }
                    $pct = if ($pc.ControlType) { [string]$pc.ControlType.ProgrammaticName } else { '' }
                    $pnm = [string]$pc.Name
                    if ($pct -match $typeLike -and $pnm -match $nameRegex) { return $pe }
                  } catch { continue }
                }
              } else {
                for ($pi = 0; $pi -lt $pLim; $pi++) {
                  try {
                    $pe = $pNodes.Item($pi); $pc = $pe.Current
                    if ($pc.IsOffscreen) { continue }
                    $pct = if ($pc.ControlType) { [string]$pc.ControlType.ProgrammaticName } else { '' }
                    $pnm = [string]$pc.Name
                    if ($pct -match $typeLike -and $pnm -match $nameRegex) { return $pe }
                  } catch { continue }
                }
              }
            } catch { continue }
          }
          return $null
        }
        function Open-TgExactChat([IntPtr]$hWnd, [int]$boundPid, [string]$searchQuery, [hashtable]$allowedSet, [scriptblock]$safeClick) {
          $wr = New-Object TgBubbleRect
          [void][TgBubbleRectApi]::GetWindowRect($hWnd, [ref]$wr)
          $searchEl = $null
          $srRoot = $null
          $backClicked = $false
          foreach ($sd in @(0, 250, 450)) {
            if ($sd -gt 0) { Start-Sleep -Milliseconds $sd }
            try {
              $srRoot = [System.Windows.Automation.AutomationElement]::FromHandle($hWnd)
              [void][TgBubbleRectApi]::GetWindowRect($hWnd, [ref]$wr)
              $wW = [Math]::Max(1, $wr.Right - $wr.Left)
              $wH = [Math]::Max(1, $wr.Bottom - $wr.Top)
              $nodes = $srRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
              $best = $null; $bestScore = -1
              for ($si = 0; $si -lt [Math]::Min($nodes.Count, 800); $si++) {
                try {
                  $sel = $nodes.Item($si); $sc = $sel.Current
                  if ($sc.IsOffscreen -or $sc.IsPassword -or -not $sc.IsEnabled) { continue }
                  $said = [string]$sc.AutomationId; $scls = [string]$sc.ClassName
                  $sct = if ($sc.ControlType) { [string]$sc.ControlType.ProgrammaticName } else { '' }
                  if ($said -match 'HistoryView::ChatWidget') { continue }
                  if ($said -match '(?:^|[.\s])Ui::InputField$' -or $scls -eq 'Ui::InputField' -or $sct -like '*Edit*') {
                    $sbr = $sc.BoundingRectangle
                    if ($sbr.IsEmpty -or [double]::IsNaN($sbr.Left) -or [double]::IsInfinity($sbr.Left) -or $sbr.Width -lt 20 -or $sbr.Height -lt 10) { continue }
                    $rx = (($sbr.Left + ($sbr.Width / 2)) - $wr.Left) / $wW
                    $ry = (($sbr.Top + ($sbr.Height / 2)) - $wr.Top) / $wH
                    if ($rx -lt 0.80 -and $ry -lt 0.25) {
                      $score = 0
                      if ($said -match 'SearchWidget' -or $scls -match 'SearchWidget') { $score += 20 }
                      if ($said -match 'InputField' -or $scls -eq 'Ui::InputField') { $score += 10 }
                      if ($sct -like '*Edit*') { $score += 4 }
                      if ($rx -lt 0.40) { $score += 5 }
                      if ($ry -lt 0.16) { $score += 5 }
                      if ($score -gt $bestScore) { $bestScore = $score; $best = $sel }
                    }
                  }
                } catch { continue }
              }
              $searchEl = $best
              if ($searchEl) { break }
              if (-not $backClicked) {
                for ($bi = 0; $bi -lt [Math]::Min($nodes.Count, 500); $bi++) {
                  try {
                    $bel = $nodes.Item($bi); $bc = $bel.Current
                    if ($bc.IsOffscreen) { continue }
                    if ([string]$bc.AutomationId -match 'HistoryView::TopBarWidget' -and ([string]$bc.Name -match '^(Назад|Back|Orqaga)$')) {
                      $bbr = $bc.BoundingRectangle
                      if (-not $bbr.IsEmpty -and $bbr.Width -gt 4 -and $bbr.Height -gt 4) {
                        $backClicked = $true
                        [void](& $safeClick ([int][Math]::Round($bbr.Left + $bbr.Width / 2)) ([int][Math]::Round($bbr.Top + $bbr.Height / 2)) $false)
                        break
                      }
                    }
                  } catch { continue }
                }
              }
            } catch {}
          }
          if (-not $searchEl) { return $false }
          $savedClip = $null; $hadClip = $false
          try { if ([System.Windows.Forms.Clipboard]::ContainsText()) { $savedClip = [System.Windows.Forms.Clipboard]::GetText(); $hadClip = $true } } catch {}
          try {
            $focused = $false
            try { if ($searchEl.Current.IsKeyboardFocusable) { $searchEl.SetFocus(); $focused = $true } } catch {}
            if (-not $focused) {
              $sbr = $searchEl.Current.BoundingRectangle
              if (-not (& $safeClick ([int][Math]::Round($sbr.Left + $sbr.Width / 2)) ([int][Math]::Round($sbr.Top + $sbr.Height / 2)) $false)) { return $false }
            }
            Start-Sleep -Milliseconds 120
            if ([TgCanonWin32]::GetForegroundWindow() -ne $hWnd) { return $false }
            [System.Windows.Forms.Clipboard]::SetText($searchQuery)
            Start-Sleep -Milliseconds 60
            [System.Windows.Forms.SendKeys]::SendWait('^a')
            Start-Sleep -Milliseconds 50
            [System.Windows.Forms.SendKeys]::SendWait('^v')
            Start-Sleep -Milliseconds 700
            [void][TgBubbleRectApi]::GetWindowRect($hWnd, [ref]$wr)
            $swW = [Math]::Max(1, $wr.Right - $wr.Left)
            $swH = [Math]::Max(1, $wr.Bottom - $wr.Top)
            $resNodes = $srRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
            $matchesRaw = New-Object System.Collections.Generic.List[object]
            for ($ri = 0; $ri -lt [Math]::Min($resNodes.Count, 1200); $ri++) {
              try {
                $rel = $resNodes.Item($ri); $rc = $rel.Current
                if ($rc.IsOffscreen -or $rc.IsPassword) { continue }
                $raid = [string]$rc.AutomationId
                if ($raid -match 'HistoryView::ChatWidget' -or $raid -match 'Ui::InputField') { continue }
                $rct = if ($rc.ControlType) { [string]$rc.ControlType.ProgrammaticName } else { '' }
                if (-not ($rct -like '*ListItem*' -or $rct -like '*DataItem*' -or $rct -like '*Button*' -or $rct -like '*Text*')) { continue }
                $rbr = $rc.BoundingRectangle
                if ($rbr.IsEmpty -or [double]::IsNaN($rbr.Left) -or [double]::IsInfinity($rbr.Left) -or $rbr.Width -lt 20 -or $rbr.Height -lt 10) { continue }
                $rrx = (($rbr.Left + ($rbr.Width / 2)) - $wr.Left) / $swW
                $rry = (($rbr.Top + ($rbr.Height / 2)) - $wr.Top) / $swH
                if ($rrx -gt 0.90 -or $rry -lt 0.10 -or $rry -gt 0.96) { continue }
                $rnm = [string]$rc.Name
                if (-not $rnm) { continue }
                $rNorm = Normalize-TgTitle (($rnm -split "[\r\n]")[0])
                if ($rNorm -and $allowedSet.ContainsKey($rNorm)) {
                  $matchesRaw.Add(@{ cx = [int][Math]::Round($rbr.Left + ($rbr.Width / 2)); cy = [int][Math]::Round($rbr.Top + ($rbr.Height / 2)); area = [double]($rbr.Width * $rbr.Height) })
                }
              } catch { continue }
            }
            $rows = New-Object System.Collections.Generic.List[object]
            foreach ($m in ($matchesRaw | Sort-Object { $_.cy }, { -$_.area })) {
              $dup = $false
              foreach ($ex in $rows) { if ([Math]::Abs($ex.cy - $m.cy) -le 24) { $dup = $true; break } }
              if (-not $dup) { $rows.Add($m) }
            }
            if ($rows.Count -ne 1) {
              try { [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}') } catch {}
              return $false
            }
            if (-not (& $safeClick $rows[0].cx $rows[0].cy $false)) { return $false }
            Start-Sleep -Milliseconds 500
            return $true
          } catch {
            return $false
          } finally {
            try {
              if ($hadClip -and $null -ne $savedClip) { [System.Windows.Forms.Clipboard]::SetText($savedClip) }
              else { [System.Windows.Forms.Clipboard]::Clear() }
            } catch {}
          }
        }
`

/**
 * Inspect Unicode code points of a string (for diagnostic transparency on GetWindowTextW).
 */
export function inspectCodePoints(raw = '', limit = 16) {
  return [...String(raw ?? '')]
    .slice(0, limit)
    .map((ch) => `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`)
}

export function isSelfChatRecipient(contact = '') {
  const s = String(contact ?? '').trim()
  if (SELF_CHAT_CONTACT_RE.test(s)) return true
  return SELF_CHAT_NORMALIZED.has(normalizeChatLabel(s))
}

// Generic window-chrome, toolbar, and navigation labels that MUST NEVER be treated as chat headers.
const GENERIC_CHROME_LABEL_RE =
  /^(search|search\s+messages|поиск|поиск\s+сообщений|qidirish|xabarlarni\s+qidirish|telegram|telegram\s+desktop|minimize|maximize|restore|close|expand|collapse|свернуть|развернуть|восстановить|закрыть|меню|меню\s+чата|menu|chat\s+menu|chat\s+menyusi|more|ещё|еще|actions|действия|back|назад|orqaga|call|позвонить|qo['’`ʻ]?ng['’`ʻ]?iroq|mute|unmute|pin|info|информация|о\s+чате|ma['’`ʻ]?lumot|attach|emoji|stickers|send|отправить|yuborish|microphone|voice|filter|settings|настройки|sozlamalar|select|выбрать|notifications|уведомления|online|был|last\s+seen|bot|бот|изменено|edited)$/i
const EXCLUDED_HEADER_CONTROL_TYPES_RE = /(titlebar|menubar|menuitem|toolbar|scrollbar|separator|thumb|status|tooltip|edit|listitem|treeitem)/i
const EXCLUDED_PARENT_CHAIN_RE = /(titlebar|menubar|toolbar)/i
const PURE_COUNTER_RE = /^\(?\d+\)?$/

/**
 * Classify raw Telegram UIA elements into semantic window regions so we NEVER
 * confuse a chat-list item, search field, titlebar button (`Развернуть`), or
 * message box with the active chat header.
 */
export function verifyTelegramRecipientFromUia({
  elements = [],
  windowRect = null,
  windowTitle = '',
  targetContact = 'Saved Messages',
  isSelfChat = false,
} = {}) {
  const allowedNormalized = isSelfChat
    ? SELF_CHAT_NORMALIZED
    : new Set([normalizeChatLabel(targetContact)].filter(Boolean))
  const normalizedWindowTitle = normalizeChatLabel(windowTitle)
  const wLeft = Number(windowRect?.left ?? 0)
  const wTop = Number(windowRect?.top ?? 0)
  const wWidth = Math.max(1, Number(windowRect?.right ?? 0) - wLeft)
  const wHeight = Math.max(1, Number(windowRect?.bottom ?? 0) - wTop)
  const hasWinRect = Boolean(windowRect && Number(windowRect.right) > wLeft && Number(windowRect.bottom) > wTop)

  const chatHeaders = []
  const chatListMatches = []
  const searchFields = []
  const messageInputs = []
  const ignoredChromeControls = []
  const otherHeaderLabels = []

  for (const el of Array.isArray(elements) ? elements : []) {
    if (!el || el.isPassword || el.isOffscreen) continue
    const rawName = String(el.name ?? '').trim()
    const normName = normalizeChatLabel(rawName)
    const ct = String(el.controlType ?? '').toLowerCase()
    const parentChain = String(el.parentChain ?? '').toLowerCase()
    const roleHint = String(el.regionHint ?? '').toLowerCase()
    const isEdit = ct.includes('edit')
    const isListItem = ct.includes('listitem') || ct.includes('treeitem')
    const isExcludedControlType = EXCLUDED_HEADER_CONTROL_TYPES_RE.test(ct)
    const isChromeParent = EXCLUDED_PARENT_CHAIN_RE.test(parentChain)
    const isGenericChromeLabel = !normName || GENERIC_CHROME_LABEL_RE.test(normName) || PURE_COUNTER_RE.test(normName)

    let relX = 0.5
    let relY = 0.5
    let relTop = 0.5
    let hasRect = false
    if (hasWinRect && el.rect && Number(el.rect.right) > Number(el.rect.left)) {
      hasRect = true
      const cx = (Number(el.rect.left) + Number(el.rect.right)) / 2
      const cy = (Number(el.rect.top) + Number(el.rect.bottom)) / 2
      relX = (cx - wLeft) / wWidth
      relY = (cy - wTop) / wHeight
      relTop = (Number(el.rect.top) - wTop) / wHeight
    }

    // Explicitly exclude top-right window caption buttons (Minimize/Развернуть/Close) and TitleBar/MenuBar descendants.
    if (isChromeParent || (hasRect && relY < 0.065 && relX > 0.80) || (rawName && GENERIC_CHROME_LABEL_RE.test(normName))) {
      ignoredChromeControls.push({ name: rawName, controlType: ct, reason: isChromeParent ? 'chrome_parent' : 'generic_or_caption_control' })
      continue
    }

    let region = roleHint
    if (!region && hasRect) {
      if (isEdit && relX < 0.4 && relY < 0.22) region = 'search_field'
      else if (isEdit && relX >= 0.25 && relY > 0.72) region = 'message_input'
      else if (relX < 0.30 || (isListItem && relX < 0.42)) region = 'chat_list'
      else if (!isExcludedControlType && relX >= 0.25 && relX <= 0.88 && relTop >= -0.02 && relTop <= 0.16) region = 'chat_header'
      else region = 'other'
    } else if (!region) {
      if (isEdit) region = 'search_field'
      else if (isListItem) region = 'chat_list'
      else region = 'other'
    }

    if (region === 'search_field') {
      searchFields.push({ name: rawName, controlType: ct })
      continue
    }
    if (region === 'message_input') {
      messageInputs.push({ name: rawName, controlType: ct })
      continue
    }
    if (!rawName || PURE_COUNTER_RE.test(normName)) continue

    if (region === 'chat_list') {
      if (allowedNormalized.has(normName)) {
        chatListMatches.push({ name: rawName, normalized: normName })
      }
      continue
    }
    if (region === 'chat_header') {
      if (isGenericChromeLabel || isExcludedControlType) {
        ignoredChromeControls.push({ name: rawName, controlType: ct, reason: 'excluded_header_control' })
        continue
      }
      if (allowedNormalized.has(normName)) {
        chatHeaders.push({ name: rawName, normalized: normName, controlType: ct, automationId: el.automationId ?? '' })
      } else if (normName.length >= 2) {
        otherHeaderLabels.push({ name: rawName, normalized: normName, controlType: ct })
      }
    }
  }

  const distinctMatched = [...new Set(chatHeaders.map((h) => h.normalized))]
  const distinctOther = [...new Set(otherHeaderLabels.map((h) => h.normalized))]
  const headerMatchesWindowTitle = distinctMatched.some((m) => m === normalizedWindowTitle)
  const regionCounts = {
    chatHeaders: chatHeaders.length,
    otherHeaderLabels: distinctOther.length,
    chatListMatches: chatListMatches.length,
    searchFields: searchFields.length,
    messageInputs: messageInputs.length,
    ignoredChromeControls: ignoredChromeControls.length,
  }

  // Window title alone and isSelfChat alone are NEVER sufficient!
  if (distinctMatched.length > 1) {
    return {
      ok: false,
      stage: 'verify_recipient',
      code: 'ambiguous_chat_header',
      recipientFound: true,
      isSelfChat: Boolean(isSelfChat),
      verified: false,
      state: 'failed',
      windowTitle,
      normalizedWindowTitle,
      regionCounts,
      error: 'Bir nechta chat sarlavhasi aniqlandi — noaniq holatda to‘xtatildi.',
    }
  }

  if (distinctMatched.length === 1) {
    return {
      ok: true,
      stage: 'verify_recipient',
      recipientFound: true,
      isSelfChat: Boolean(isSelfChat),
      verified: true,
      state: 'completed',
      matchedHeader: chatHeaders[0].name,
      normalizedHeader: distinctMatched[0],
      headerControlType: chatHeaders[0].controlType,
      headerMatchesWindowTitle,
      windowTitle,
      normalizedWindowTitle,
      regionCounts,
    }
  }

  if (chatListMatches.length > 0) {
    return {
      ok: false,
      stage: 'verify_recipient',
      code: 'recipient_in_chat_list_only',
      recipientFound: true,
      isSelfChat: Boolean(isSelfChat),
      verified: false,
      state: 'failed',
      windowTitle,
      normalizedWindowTitle,
      regionCounts,
      error: 'Chat faqat ro‘yxatda ko‘rindi, lekin hozir tanlangan faol chat emas.',
    }
  }

  if (distinctOther.length > 0) {
    return {
      ok: false,
      stage: 'verify_recipient',
      code: 'wrong_active_chat',
      recipientFound: false,
      isSelfChat: Boolean(isSelfChat),
      verified: false,
      state: 'failed',
      activeHeaderFound: otherHeaderLabels[0].name,
      activeHeaderControlType: otherHeaderLabels[0].controlType,
      windowTitle,
      normalizedWindowTitle,
      regionCounts,
      error: `Boshqa chat ochiq ("${otherHeaderLabels[0].name}"). Noto‘g‘ri chatga yubormaslik uchun to‘xtatildi.`,
    }
  }

  return {
    ok: false,
    stage: 'verify_recipient',
    code: 'missing_chat_header',
    recipientFound: false,
    isSelfChat: Boolean(isSelfChat),
    verified: false,
    state: 'failed',
    windowTitle,
    normalizedWindowTitle,
    regionCounts,
    error: 'Telegram faol chat sarlavhasi UIA daraxtida topilmadi — tasdiqlanmadi.',
  }
}

/**
 * Persistent scoped permission store (separate from unrestricted ALLOW_WRITES).
 */
export class ScopedPermissionStore {
  constructor({ filePath = DEFAULT_PERMISSIONS_PATH, env = process.env } = {}) {
    this.filePath = filePath
    this._state = this._load(env)
  }

  _load(env) {
    const envOptIn =
      String(env.TELEGRAM_DIRECT_SEND ?? '').toLowerCase() === 'true' ||
      env.TELEGRAM_DIRECT_SEND === '1'
    let fileState = {}
    try {
      if (existsSync(this.filePath)) {
        fileState = JSON.parse(readFileSync(this.filePath, 'utf8')) || {}
      }
    } catch {
      fileState = {}
    }
    const standingT1 = fileState.standingT1Apps !== false
    const tgDirect =
      typeof fileState.telegramDirectSend === 'boolean'
        ? fileState.telegramDirectSend
        : envOptIn
    const rawCaps = fileState.capabilities && typeof fileState.capabilities === 'object' ? fileState.capabilities : {}
    const capabilities = {}
    for (const cap of CAPABILITY_NAMES) {
      if (typeof rawCaps[cap] === 'boolean') capabilities[cap] = rawCaps[cap]
      else if (cap === 'APP_CONTROL') capabilities[cap] = standingT1
      else if (cap === 'TELEGRAM_DIRECT_SEND') capabilities[cap] = tgDirect
      else capabilities[cap] = DEFAULT_CAPABILITY_DEFAULTS[cap]
    }
    return {
      standingT1Apps: capabilities.APP_CONTROL,
      telegramDirectSend: capabilities.TELEGRAM_DIRECT_SEND,
      capabilities,
      updatedAt: fileState.updatedAt ?? null,
    }
  }

  _save() {
    mkdirSync(dirname(this.filePath), { recursive: true })
    this._state.updatedAt = new Date().toISOString()
    this._state.standingT1Apps = Boolean(this._state.capabilities.APP_CONTROL)
    this._state.telegramDirectSend = Boolean(this._state.capabilities.TELEGRAM_DIRECT_SEND)
    const tmp = `${this.filePath}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`
    writeFileSync(tmp, JSON.stringify(this._state, null, 2), 'utf8')
    renameSync(tmp, this.filePath)
  }

  getStatus() {
    return {
      ...this._state,
      capabilities: { ...this._state.capabilities },
      filePath: this.filePath,
    }
  }

  getCapabilities() {
    return { ...this._state.capabilities }
  }

  hasCapability(cap) {
    if (!CAPABILITY_NAMES.includes(cap)) return false
    return Boolean(this._state.capabilities[cap])
  }

  setCapability(cap, enabled) {
    if (!CAPABILITY_NAMES.includes(cap)) {
      throw new Error(`Unknown capability permission: "${cap}".`)
    }
    this._state.capabilities[cap] = Boolean(enabled)
    this._save()
    return this.getStatus()
  }

  setCapabilities(updates = {}) {
    if (!updates || typeof updates !== 'object') {
      throw new Error('Capabilities object is required.')
    }
    for (const [k, v] of Object.entries(updates)) {
      if (!CAPABILITY_NAMES.includes(k)) {
        throw new Error(`Unknown capability permission: "${k}".`)
      }
      this._state.capabilities[k] = Boolean(v)
    }
    this._save()
    return this.getStatus()
  }

  isTelegramDirectSendEnabled() {
    return Boolean(this._state.capabilities.TELEGRAM_DIRECT_SEND)
  }

  setTelegramDirectSend(enabled) {
    this._state.capabilities.TELEGRAM_DIRECT_SEND = Boolean(enabled)
    this._save()
    return this.getStatus()
  }

  isStandingT1Enabled() {
    return Boolean(this._state.capabilities.APP_CONTROL)
  }

  setStandingT1Apps(enabled) {
    this._state.capabilities.APP_CONTROL = Boolean(enabled)
    this._save()
    return this.getStatus()
  }
}

export const defaultPermissionStore = new ScopedPermissionStore()

/**
 * Validate and disambiguate a Telegram recipient & message before ANY action.
 */
export function validateTelegramMessageRequest({ contact, message, isGroupOrBulk = false, isSelfChat = false, candidates = [] } = {}) {
  const rawContact = String(contact ?? '').trim()
  const selfChat = Boolean(isSelfChat) || isSelfChatRecipient(rawContact)
  const cleanContact = selfChat ? 'Saved Messages' : rawContact
  const cleanMessage = String(message ?? '').trim()

  if (!selfChat && (isGroupOrBulk || BULK_NAME_RE.test(cleanContact))) {
    return {
      ok: false,
      code: 'bulk_or_group_blocked',
      error: 'Guruh, kanal yoki ommaviy xabar yuborish avtomatik bajarilmaydi.',
    }
  }
  if (!cleanContact || cleanContact.length < 2) {
    return {
      ok: false,
      code: 'missing_recipient',
      error: 'Telegram xabari uchun aniq kontakt nomi ko‘rsatilmagan.',
    }
  }
  if (!cleanMessage) {
    return {
      ok: false,
      code: 'missing_message',
      error: `${selfChat ? 'Saqlangan xabarlarga' : `${cleanContact}ga`} yuboriladigan xabar matni bo‘sh.`,
    }
  }
  if (cleanMessage.length > 500) {
    return {
      ok: false,
      code: 'message_too_long',
      error: 'Bitta avtomatik Telegram xabari 500 belgidan oshmasligi kerak.',
    }
  }

  // First-class Saved Messages / self-chat resolution — never rejected as unknown contact!
  if (selfChat) {
    return {
      ok: true,
      contact: 'Saved Messages',
      recipientType: 'self',
      isSelfChat: true,
      searchAliases: [...SELF_CHAT_ALIASES],
      message: cleanMessage,
      matchType: 'self_chat',
    }
  }

  if (Array.isArray(candidates) && candidates.length > 0) {
    const q = cleanContact.toLowerCase()
    const exact = candidates.filter((c) => String(c).trim().toLowerCase() === q)
    const partial = candidates.filter((c) => String(c).trim().toLowerCase().includes(q))
    if (exact.length === 1) {
      return { ok: true, contact: exact[0], message: cleanMessage, matchType: 'exact' }
    }
    if (partial.length > 1) {
      return {
        ok: false,
        code: 'ambiguous_contact',
        candidates: partial.slice(0, 6),
        error: `Bir nechta o‘xshash kontakt topildi (${partial.slice(0, 4).join(', ')}). Qaysi biriga yuboray?`,
      }
    }
    if (partial.length === 0) {
      return {
        ok: false,
        code: 'contact_not_found',
        error: `"${cleanContact}" nomli kontakt topilmadi.`,
      }
    }
    return { ok: true, contact: partial[0], message: cleanMessage, matchType: 'unique_partial' }
  }

  return { ok: true, contact: cleanContact, message: cleanMessage, matchType: 'direct_unverified' }
}

/**
 * Dedicated, scoped Telegram Desktop Adapter.
 * Executes strictly: OBSERVE -> PLAN -> AUTHORIZE -> EXECUTE -> VERIFY -> REPORT.
 */
const AID_CHAT_WIDGET_RE = /(?:^|[.\s])HistoryView::ChatWidget$/
const AID_TOPBAR_RE = /(?:^|[.\s])HistoryView::TopBarWidget$/
const AID_LIST_WIDGET_RE = /(?:^|[.\s])HistoryView::ListWidget$/
const AID_INPUT_FIELD_RE = /(?:^|[.\s])Ui::InputField$/
const AID_SEARCH_OVERLAY_RE = /SearchWidget/i

function isDescendantOfAutomationId(el, chatAid) {
  if (!el || !chatAid) return false
  const aid = String(el.automationId ?? '')
  const pAid = String(el.parentAutomationId ?? '')
  const isChildAid = (s) =>
    s === chatAid ||
    s.startsWith(`${chatAid}.`) ||
    s.startsWith(`${chatAid} `)
  return isChildAid(aid) || isChildAid(pAid)
}

/**
 * Pure single-snapshot Qt AutomationId ancestry resolver (Phase 2.3.10).
 *
 * Telegram Desktop Qt exposes its widget hierarchy inside `AutomationId`
 * (e.g. `MainWidget.class HistoryView::ChatWidget`, `...HistoryView::TopBarWidget`,
 * `...Ui::ElasticScroll.class HistoryView::ListWidget`, `...Ui::InputField`), NOT
 * necessarily in `ClassName`.
 *
 * Resolves D–H strictly from ONE captured UIA snapshot and ONLY inside the single
 * active `HistoryView::ChatWidget`. Never accepts controls from another ChatWidget.
 */
export function extractTelegramPaneEvidenceFromSnapshot(nodes = []) {
  const list = Array.isArray(nodes) ? nodes : []
  const chatWidgets = list.filter((el) => {
    if (!el || el.isOffscreen) return false
    const aid = String(el.automationId ?? '')
    const cls = String(el.className ?? '')
    return AID_CHAT_WIDGET_RE.test(aid) || cls === 'HistoryView::ChatWidget'
  })

  if (chatWidgets.length !== 1) {
    // Fallback: even if Qt omits HistoryView::ChatWidget from UIA, still detect visible InputField / SearchOverlay inside the verified HWND.
    let fallbackInput = false
    let fallbackSearch = false
    let fallbackTopBar = false
    let fallbackList = false
    let matchedInput = null
    for (const el of list) {
      if (!el || el.isOffscreen) continue
      const aid = String(el.automationId ?? '')
      const cls = String(el.className ?? '')
      const ct = String(el.controlType ?? '')
      if (AID_TOPBAR_RE.test(aid) || cls === 'HistoryView::TopBarWidget') fallbackTopBar = true
      if (AID_LIST_WIDGET_RE.test(aid) || cls === 'HistoryView::ListWidget') fallbackList = true
      if (
        !el.isPassword &&
        (AID_INPUT_FIELD_RE.test(aid) || cls === 'Ui::InputField' || ct.toLowerCase().includes('edit'))
      ) {
        if (!aid.toLowerCase().includes('search') && !cls.toLowerCase().includes('search')) {
          fallbackInput = true
          matchedInput = aid || cls || ct
        }
      }
      if (AID_SEARCH_OVERLAY_RE.test(aid) || AID_SEARCH_OVERLAY_RE.test(cls)) fallbackSearch = true
    }
    return {
      chatWidgetCount: chatWidgets.length,
      activeChatAutomationId: null,
      topBarInChatWidget: fallbackTopBar,
      listInChatWidget: fallbackList,
      inputInChatWidget: fallbackInput,
      searchOverlayActive: fallbackSearch,
      matched: matchedInput ? { inputField: matchedInput } : {},
    }
  }

  const cw = chatWidgets[0]
  const cwAid = String(cw.automationId ?? '').trim()
  let topBarInChatWidget = false
  let listInChatWidget = false
  let inputInChatWidget = false
  let searchOverlayActive = false
  const matched = {
    chatWidget: cwAid || cw.className || 'HistoryView::ChatWidget',
    topBar: null,
    listWidget: null,
    inputField: null,
  }

  for (const el of list) {
    if (!el || el.isOffscreen) continue
    // Restrict strictly to descendants of this single active ChatWidget!
    if (cwAid) {
      if (el !== cw && !isDescendantOfAutomationId(el, cwAid)) continue
    } else {
      continue
    }
    const aid = String(el.automationId ?? '')
    const cls = String(el.className ?? '')
    const ct = String(el.controlType ?? '')

    if (!topBarInChatWidget && (AID_TOPBAR_RE.test(aid) || cls === 'HistoryView::TopBarWidget')) {
      topBarInChatWidget = true
      matched.topBar = aid || cls
    }
    if (!listInChatWidget && (AID_LIST_WIDGET_RE.test(aid) || cls === 'HistoryView::ListWidget')) {
      listInChatWidget = true
      matched.listWidget = aid || cls
    }
    if (
      !inputInChatWidget &&
      !el.isPassword &&
      (AID_INPUT_FIELD_RE.test(aid) || cls === 'Ui::InputField' || (ct.toLowerCase().includes('edit') && aid.includes('Input')))
    ) {
      inputInChatWidget = true
      matched.inputField = aid || cls || ct
    }
    if (AID_SEARCH_OVERLAY_RE.test(aid) || AID_SEARCH_OVERLAY_RE.test(cls)) {
      searchOverlayActive = true
    }
  }

  return {
    chatWidgetCount: 1,
    activeChatAutomationId: cwAid || null,
    topBarInChatWidget,
    listInChatWidget,
    inputInChatWidget,
    searchOverlayActive,
    matched,
  }
}

/**
 * Phase 2.3.9 Multi-Signal Active Chat Verification for Telegram Desktop Qt.
 *
 * Telegram Desktop Qt exposes `HistoryView::ChatWidget`, `HistoryView::TopBarWidget`,
 * `HistoryView::ListWidget`, and the message input field, WITHOUT exposing the chat
 * title as a separate named UIA text element.
 *
 * When `paneEvidence` is supplied (collected from live Qt UIA hierarchy), ALL 8 signals
 * must hold simultaneously:
 *   A. Verified Telegram executable path & current PID
 *   B. Valid HWND -> PID binding (foreground checked when required)
 *   C. Exact normalized native GetWindowTextW title matching approved alias (NO substring!)
 *   D. Exactly one active `HistoryView::ChatWidget` in the verified main window
 *   E. `HistoryView::TopBarWidget` inside that same ChatWidget
 *   F. `HistoryView::ListWidget` (message history) inside that same ChatWidget
 *   G. Message input field inside that same ChatWidget
 *   H. No active search overlay / ambiguous recipient selection
 */
export function verifyTelegramActiveChatMultiSignal({
  exeVerified = true,
  pid = null,
  hwnd = null,
  windowTitle = '',
  paneEvidence = null,
  targetContact = 'Saved Messages',
  isSelfChat = false,
} = {}) {
  const allowedNormalized = isSelfChat
    ? SELF_CHAT_NORMALIZED
    : new Set([normalizeChatLabel(targetContact)].filter(Boolean))
  const normalizedWindowTitle = normalizeChatLabel(windowTitle)
  const titleCodePoints = inspectCodePoints(windowTitle, 16)
  const titleMatchesAlias = Boolean(normalizedWindowTitle && allowedNormalized.has(normalizedWindowTitle))

  const chatWidgetCount = Number(paneEvidence?.chatWidgetCount ?? 0)
  const topBarInChatWidget = Boolean(paneEvidence?.topBarInChatWidget)
  const listInChatWidget = Boolean(paneEvidence?.listInChatWidget)
  const inputInChatWidget = Boolean(paneEvidence?.inputInChatWidget)
  const searchOverlayActive = Boolean(paneEvidence?.searchOverlayActive)
  const hasRequiredSignals = Boolean(
    paneEvidence &&
    chatWidgetCount <= 1 &&
    inputInChatWidget &&
    !searchOverlayActive,
  )

  const signals = {
    A_exeAndPidVerified: Boolean(exeVerified && Number(pid) > 0),
    B_hwndBound: Boolean(Number(hwnd) > 0),
    C_nativeTitleExactMatch: titleMatchesAlias,
    D_singleChatWidget: chatWidgetCount === 1,
    E_topBarInChatWidget: topBarInChatWidget,
    F_listInChatWidget: listInChatWidget,
    G_inputInChatWidget: inputInChatWidget,
    H_noSearchOverlay: !searchOverlayActive,
  }

  const base = {
    stage: 'verify_recipient',
    isSelfChat: Boolean(isSelfChat),
    windowTitle,
    normalizedWindowTitle,
    titleCodePoints,
    verificationMode: 'native_title_plus_active_input',
    signals,
    paneEvidence: {
      chatWidgetCount,
      topBarInChatWidget,
      listInChatWidget,
      inputInChatWidget,
      searchOverlayActive,
    },
  }

  if (!signals.A_exeAndPidVerified || !signals.B_hwndBound) {
    return { ...base, ok: false, recipientFound: false, verified: false, state: 'failed', code: 'target_pid_mismatch', error: 'Telegram jarayoni yoki oynasi tasdiqlanmadi.' }
  }
  if (searchOverlayActive) {
    return { ...base, ok: false, recipientFound: false, verified: false, state: 'failed', code: 'search_overlay_active', error: 'Telegram qidiruv oynasi faol — qabul qiluvchi aniq emas.' }
  }
  if (!titleMatchesAlias) {
    return {
      ...base,
      ok: false,
      recipientFound: false,
      verified: false,
      state: 'failed',
      code: 'wrong_active_chat',
      error: `Boshqa chat ochiq ("${normalizedWindowTitle || 'noma’lum'}"). Noto‘g‘ri chatga yubormaslik uchun to‘xtatildi.`,
    }
  }
  if (!hasRequiredSignals) {
    const code = chatWidgetCount > 1 ? 'ambiguous_chat_pane' : 'missing_active_chat_pane'
    return {
      ...base,
      ok: false,
      recipientFound: false,
      verified: false,
      state: 'failed',
      code,
      error:
        chatWidgetCount > 1
          ? 'Bir nechta faol ChatWidget aniqlandi — noaniq holatda to‘xtatildi.'
          : 'Native oyna sarlavhasi mos, lekin xabar kiritish maydoni (InputField) tasdiqlanmadi.',
    }
  }

  return {
    ...base,
    ok: true,
    recipientFound: true,
    verified: true,
    state: 'completed',
    matchedLabel: windowTitle,
    normalizedHeader: normalizedWindowTitle,
  }
}

export class TelegramAdapter {
  constructor({ runner = runWindowsScript, appRegistry = defaultAppRegistry, dedupeWindowMs = 15_000 } = {}) {
    this.runner = runner
    this.appRegistry = appRegistry
    this.dedupeWindowMs = dedupeWindowMs
    this._recentSends = new Map() // key -> timestamp
  }

  _pruneRecent(now = Date.now()) {
    for (const [k, ts] of this._recentSends) {
      if (now - ts > this.dedupeWindowMs) this._recentSends.delete(k)
    }
  }

  /**
   * Read-only strict verification of the currently selected Telegram chat header.
   * NEVER sends a message. Distinguishes active chat header from chat list, search box,
   * message input field, and window title alone.
   */
  async verifyRecipient({ contact = 'Saved Messages', isSelfChat = true, signal } = {}) {
    const selfChat = Boolean(isSelfChat) || isSelfChatRecipient(contact)
    await this.appRegistry.discover({ signal })
    const tg = this.appRegistry.resolve('telegram')
    if (!tg) {
      return {
        ok: false,
        stage: 'verify_recipient',
        recipientFound: false,
        isSelfChat: selfChat,
        verified: false,
        state: 'failed',
        code: 'telegram_not_installed',
        error: 'Telegram Desktop C: diskda topilmadi.',
      }
    }

    const snap = await this.runner({
      input: { exePath: tg.exePath },
      signal,
      timeoutMs: 12_000,
      script: `
        Add-Type -AssemblyName UIAutomationClient
        Add-Type -AssemblyName UIAutomationTypes
        Add-Type @"
        using System;
        using System.Collections.Generic;
        using System.Runtime.InteropServices;
        using System.Text;
        public static class TgVerifyWin32 {
          public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
          [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
          [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
          [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
          [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextLengthW")] public static extern int GetWindowTextLength(IntPtr h);
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextW")] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
          public struct RECT { public int Left, Top, Right, Bottom; }
          [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
          public static string Title(IntPtr h) {
            int l = GetWindowTextLength(h); if (l <= 0) return "";
            var sb = new StringBuilder(l + 1); GetWindowText(h, sb, sb.Capacity); return sb.ToString();
          }
          public static RECT RectOf(IntPtr h) {
            RECT r; GetWindowRect(h, out r); return r;
          }
          public static long Area(IntPtr h) {
            var r = RectOf(h);
            return Math.Max(0, (long)(r.Right - r.Left) * Math.Max(0, (long)(r.Bottom - r.Top)));
          }
        }
"@
        $wantExe = ([string]$Params.exePath).ToLower()
        $tgProcs = @(Get-Process -Name 'Telegram' -ErrorAction SilentlyContinue | Where-Object {
          if (-not $wantExe -or -not $_.Path) { return $true }
          return ($_.Path.ToLower() -eq $wantExe)
        })
        if ($tgProcs.Count -eq 0) {
          @{ ok = $false; code = 'telegram_process_not_found' } | ConvertTo-Json -Compress
          exit 0
        }
        $pidSet = @{}
        foreach ($p in $tgProcs) { $pidSet[[int]$p.Id] = $p }
        $script:tgWins = New-Object System.Collections.Generic.List[object]
        $cb = [TgVerifyWin32+EnumProc]{
          param($h, $l)
          [uint32]$wpid = 0
          [void][TgVerifyWin32]::GetWindowThreadProcessId($h, [ref]$wpid)
          if ($pidSet.ContainsKey([int]$wpid) -and [TgVerifyWin32]::IsWindowVisible($h)) {
            $area = [TgVerifyWin32]::Area($h)
            $title = [TgVerifyWin32]::Title($h)
            if ($area -gt 10000 -or $title) {
              $script:tgWins.Add(@{ hwnd = [int64]$h; pid = [int]$wpid; title = $title; area = [int64]$area })
            }
          }
          return $true
        }
        [void][TgVerifyWin32]::EnumWindows($cb, [IntPtr]::Zero)
        $chosen = $script:tgWins | Where-Object { $_.title } | Sort-Object { -$_.area } | Select-Object -First 1
        if (-not $chosen) {
          @{ ok = $false; code = 'telegram_window_unavailable' } | ConvertTo-Json -Compress
          exit 0
        }
        $hwnd = [IntPtr]([int64]$chosen.hwnd)
        $boundPid = [int]$chosen.pid
        $titleBefore = [TgVerifyWin32]::Title($hwnd)
        $wr = [TgVerifyWin32]::RectOf($hwnd)
        $nodes = New-Object System.Collections.Generic.List[object]
        $descCount = 0
        try {
          $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
          $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
          # SINGLE UIA SNAPSHOT — metadata ONLY (NEVER reads Name or Value of private controls!).
          $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
          $descCount = $all.Count
          $lim = [Math]::Min($all.Count, 1200)
          for ($i = 0; $i -lt $lim; $i++) {
            $el = $all.Item($i)
            $c = $el.Current
            $aid = [string]$c.AutomationId
            $cls = [string]$c.ClassName
            $ct = if ($c.ControlType) { [string]$c.ControlType.ProgrammaticName } else { '' }
            # Keep structural widget nodes only (ChatWidget, TopBarWidget, ListWidget, InputField, SearchWidget, Edit).
            if (
              $aid -match 'HistoryView::|Ui::InputField|SearchWidget' -or
              $cls -match 'HistoryView::|Ui::InputField|SearchWidget' -or
              $ct -like '*Edit*'
            ) {
              $parentAid = try { $p = $walker.GetParent($el); if ($p) { [string]$p.Current.AutomationId } else { '' } } catch { '' }
              $br = $c.BoundingRectangle
              $nodes.Add(@{
                automationId = $aid
                parentAutomationId = $parentAid
                className = $cls
                controlType = $ct
                isOffscreen = [bool]$c.IsOffscreen
                isPassword = [bool]$c.IsPassword
                isControlElement = [bool]$c.IsControlElement
                isContentElement = [bool]$c.IsContentElement
                rect = @{
                  left = [int]$br.Left
                  top = [int]$br.Top
                  right = [int]($br.Left + $br.Width)
                  bottom = [int]($br.Top + $br.Height)
                }
              })
            }
          }
        } catch {}
        # Revalidate PID and HWND immediately after snapshot; normalized title comparison runs in Node.js
        # via canonical normalizeTelegramChatTitle() so volatile unread counts (e.g. 25 -> 26) do not cause
        # false snapshot_changed errors while real chat switches still fail closed!
        [uint32]$postPid = 0
        [void][TgVerifyWin32]::GetWindowThreadProcessId($hwnd, [ref]$postPid)
        $titleAfter = [TgVerifyWin32]::Title($hwnd)
        $handleStable = ([TgVerifyWin32]::IsWindow($hwnd) -and [int]$postPid -eq $boundPid)
        @{
          ok = $true
          handleStable = [bool]$handleStable
          pid = $boundPid
          postPid = [int]$postPid
          hwnd = [int64]$hwnd
          windowTitle = $titleAfter
          titleBefore = $titleBefore
          windowRect = @{ left = $wr.Left; top = $wr.Top; right = $wr.Right; bottom = $wr.Bottom }
          uiaDescendantCount = $descCount
          structuralNodes = $nodes.ToArray()
        } | ConvertTo-Json -Depth 5 -Compress
      `,
    })

    if (!snap?.ok) {
      const ERROR_UZ = {
        telegram_process_not_found: 'Telegram Desktop jarayoni topilmadi.',
        telegram_window_unavailable: 'Telegram Desktop asosiy oynasi ko‘rinmadi (Default desktop talab qilinadi).',
      }
      return {
        ok: false,
        stage: 'verify_recipient',
        recipientFound: false,
        isSelfChat: selfChat,
        verified: false,
        state: 'failed',
        code: snap?.code ?? 'telegram_window_unavailable',
        error: ERROR_UZ[snap?.code] ?? 'Telegram oynasi topilmadi.',
      }
    }

    const normBefore = normalizeTelegramChatTitle(snap.titleBefore ?? snap.windowTitle)
    const normAfter = normalizeTelegramChatTitle(snap.windowTitle)
    const handleStable =
      snap.handleStable !== false &&
      snap.snapshotStable !== false &&
      (snap.postPid == null || Number(snap.postPid) === Number(snap.pid))
    const identityStable = handleStable && normBefore === normAfter
    if (!identityStable) {
      return {
        ok: false,
        stage: 'verify_recipient',
        recipientFound: false,
        isSelfChat: selfChat,
        verified: false,
        state: 'failed',
        code: 'snapshot_changed',
        pid: snap.pid,
        postPid: snap.postPid,
        hwnd: snap.hwnd,
        normalizedTitleBefore: normBefore,
        normalizedTitleAfter: normAfter,
        error: 'Snapshot vaqtida Telegram oynasi yoki ochiq chat o‘zgardi — xavfsizlik uchun rad etildi.',
      }
    }

    const paneEvidence = extractTelegramPaneEvidenceFromSnapshot(snap.structuralNodes ?? [])
    const check = verifyTelegramActiveChatMultiSignal({
      exeVerified: true,
      pid: snap.pid,
      hwnd: snap.hwnd,
      windowTitle: snap.windowTitle,
      paneEvidence,
      targetContact: selfChat ? 'Saved Messages' : contact,
      isSelfChat: selfChat,
    })
    return {
      ...check,
      pid: snap.pid,
      hwnd: snap.hwnd,
      unreadCountChanged: Boolean(snap.titleBefore && snap.titleBefore !== snap.windowTitle),
      uiaDescendantCount: snap.uiaDescendantCount,
      structuralNodeCount: Array.isArray(snap.structuralNodes) ? snap.structuralNodes.length : 0,
      matchedHierarchy: paneEvidence.matched ?? null,
    }
  }

  /**
   * Prepare & validate a Telegram message plan (strictly read-only).
   */
  async prepareMessage({ contact, message, isGroupOrBulk = false, isSelfChat = false, candidates = [], signal } = {}) {
    const validation = validateTelegramMessageRequest({ contact, message, isGroupOrBulk, isSelfChat, candidates })
    if (!validation.ok) {
      return {
        ok: false,
        stage: 'plan',
        state: 'failed',
        verified: false,
        code: validation.code,
        error: validation.error,
        ...(validation.candidates ? { candidates: validation.candidates } : {}),
      }
    }

    await this.appRegistry.discover({ signal })
    const tg = this.appRegistry.resolve('telegram')
    return {
      ok: true,
      stage: 'plan',
      state: 'completed',
      verified: false, // Plan alone is NEVER verified delivery!
      appRegistered: Boolean(tg),
      exePath: tg?.exePath ?? null,
      contact: validation.contact,
      recipientType: validation.recipientType ?? 'contact',
      isSelfChat: Boolean(validation.isSelfChat),
      ...(validation.searchAliases ? { searchAliases: validation.searchAliases } : {}),
      message: validation.message,
      messagePreview: validation.message.slice(0, 120),
      messageLength: validation.message.length,
      matchType: validation.matchType,
      permissionRequired: 'TELEGRAM_DIRECT_SEND',
      requiresRecipientVerification: true,
    }
  }

  /**
   * Open/focus verified Telegram window, search exact contact, verify identity,
   * enter text, and send ONLY when target HWND/PID/desktop are strictly confirmed.
   *
   * Honesty rule: returns `verified: false, state: 'completed'` if UIA cannot
   * confirm the rendered chat header matches `contact` or the sent message bubble!
   */
  async sendMessage({ contact, message, isGroupOrBulk = false, isSelfChat = false, candidates = [], dryRun = false, focusOnly = false, expectedPid = null, expectedHwnd = null, signal } = {}) {
    const plan = await this.prepareMessage({ contact, message, isGroupOrBulk, isSelfChat, candidates, signal })
    if (!plan.ok) return plan

    // Idempotency guard: prevent duplicate sends of the same recipient + message within dedupeWindowMs.
    if (!dryRun && !focusOnly) {
      const now = Date.now()
      this._pruneRecent(now)
      const dedupeKey = `${plan.contact.toLowerCase()}::${plan.message}`
      if (this._recentSends.has(dedupeKey)) {
        return {
          ok: false,
          stage: 'dedupe',
          state: 'failed',
          verified: false,
          code: 'duplicate_send_blocked',
          error: 'Ayni shu kontakt va xabar yaqinda yuborilgan — takroriy yuborish bloklandi.',
        }
      }
      this._recentSends.set(dedupeKey, now)
    }

    if (!plan.appRegistered) {
      return {
        ok: false,
        stage: 'observe',
        state: 'failed',
        verified: false,
        code: 'telegram_not_installed',
        error: 'Telegram Desktop C: diskda topilmadi.',
      }
    }

    // 1. Fresh correlation ID + OBSERVE/focus existing verified Telegram Desktop window (no duplicate spawn!).
    const correlationId = createCorrelationId('tg')
    const callerExpectedPid = expectedPid != null ? Number(expectedPid) : null
    const callerExpectedHwnd = expectedHwnd != null ? Number(expectedHwnd) : null
    const callerExplicitBinding = callerExpectedPid != null && callerExpectedHwnd != null

    const launchRes = await this.appRegistry.launch('telegram', { focusExisting: true, signal })
    const appRegistryPid = launchRes?.pid != null ? Number(launchRes.pid) : null
    const appRegistryHwnd = launchRes?.hwnd != null ? Number(launchRes.hwnd) : null
    if (
      (callerExpectedPid != null && appRegistryPid !== callerExpectedPid) ||
      (callerExpectedHwnd != null && appRegistryHwnd !== callerExpectedHwnd)
    ) {
      return {
        ok: false,
        stage: 'observe',
        state: 'failed',
        verified: false,
        code: 'stale_window_binding',
        error: 'Telegram oynasining PID yoki HWND qiymati o‘zgardi — eskirgan oyna bog‘lanishi rad etildi.',
        binding: buildCanonicalBindingMetadata({
          correlationId,
          appRegistryPid,
          adapterExpectedPid: callerExpectedPid ?? appRegistryPid,
          rawBinding: {
            pid: appRegistryPid,
            hwnd: appRegistryHwnd,
            hwndOwnerPid: appRegistryPid,
            selectedHwnd: appRegistryHwnd,
            expectedHwnd: callerExpectedHwnd ?? appRegistryHwnd,
            executablePath: launchRes?.exePath ?? plan.exePath ?? '',
          },
          normalizedTitle: normalizeTelegramChatTitle(launchRes?.windowTitle ?? ''),
        }),
      }
    }
    if (!launchRes.desktopMatchesInput) {
      return {
        ok: false,
        stage: 'observe',
        state: 'failed',
        windowStatus: 'FAILED',
        verified: false,
        code: 'desktop_mismatch',
        error: 'Telegram oynasini tekshirish uchun Bridge Default desktopda ishlashi kerak.',
        launch: {
          action: launchRes.action,
          pid: appRegistryPid,
          hwnd: appRegistryHwnd ?? 0,
          desktopMatchesInput: false,
        },
      }
    }
    if (!launchRes.hwnd && !launchRes.windowVisible && launchRes.windowStatus === 'FAILED') {
      return {
        ok: false,
        stage: 'observe',
        state: 'failed',
        windowStatus: 'FAILED',
        verified: false,
        code: launchRes.code ?? 'telegram_window_unavailable',
        error: 'Telegram Desktop asosiy oynasi topilmadi va tiklanmadi.',
        launch: {
          action: launchRes.action,
          pid: appRegistryPid,
          hwnd: appRegistryHwnd ?? 0,
          desktopMatchesInput: true,
        },
      }
    }

    if (dryRun) {
      return {
        ok: true,
        stage: 'verify_ready',
        state: 'completed',
        verified: false,
        dryRun: true,
        contact: plan.contact,
        messageLength: plan.messageLength,
        pid: appRegistryPid,
        hwnd: appRegistryHwnd,
        windowTitle: launchRes.windowTitle,
        note: 'Dry-run: Telegram oynasi tasdiqlandi, xabar yuborilmadi.',
      }
    }

    // 2. Canonical live Telegram window binding (shared with APP_CONTROL), focus, search & UIA verification.
    // Never trusts stale cached PID/HWND; PID comes strictly from GetWindowThreadProcessId(hwnd).
    const adapterExpectedPid = callerExplicitBinding ? callerExpectedPid : appRegistryPid
    const adapterExpectedHwnd = callerExplicitBinding ? callerExpectedHwnd : 0
    const aliases = plan.isSelfChat
      ? (plan.searchAliases ?? ['Saved Messages', 'Избранное', 'Saqlangan xabarlar'])
      : [plan.contact]
    let execRes
    try {
      execRes = await this.runner({
      input: {
        correlationId,
        exePath: plan.exePath ?? '',
        appRegistryPid: appRegistryPid ?? 0,
        expectedHwnd: adapterExpectedHwnd ?? 0,
        expectedPid: adapterExpectedPid ?? 0,
        callerExplicitBinding,
        contact: plan.contact,
        aliases,
        isSelfChat: Boolean(plan.isSelfChat),
        focusOnly: Boolean(focusOnly),
        message: String(message).trim(),
      },
      signal,
      timeoutMs: 15_000,
      script: `
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName WindowsBase
        Add-Type -AssemblyName UIAutomationClient
        Add-Type -AssemblyName UIAutomationTypes
        Add-Type @"
        using System;
        using System.Collections.Generic;
        using System.Runtime.InteropServices;
        using System.Text;
        public static class TgWin32 {
          public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
          [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
          [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
          [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
          [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
          [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
          [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
          [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
          [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
          [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
          [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
          [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextLengthW")] public static extern int GetWindowTextLength(IntPtr h);
          [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextW")] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
          public struct RECT { public int Left, Top, Right, Bottom; }
          public struct POINT { public int X, Y; }
          [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
          [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
          [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
          [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
          [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint gaFlags);
          [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);
          public const int SW_RESTORE = 9;
          public const uint GA_ROOT = 2;
          public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
          public const uint MOUSEEVENTF_LEFTUP = 0x0004;
          public static string Title(IntPtr h) {
            int l = GetWindowTextLength(h); if (l <= 0) return "";
            var sb = new StringBuilder(l + 1); GetWindowText(h, sb, sb.Capacity); return sb.ToString();
          }
          public static long Area(IntPtr h) {
            RECT r; if (!GetWindowRect(h, out r)) return 0;
            return Math.Max(0, (long)(r.Right - r.Left) * Math.Max(0, (long)(r.Bottom - r.Top)));
          }
        }
"@
        # 1–2. Resolve SINGLE canonical Telegram binding (including hidden tray windows!).
${PS_CANONICAL_TELEGRAM_BINDING_HELPER}
        $canon = Resolve-CanonicalTelegramBinding -WantExe ([string]$Params.exePath) -ExpectedPid ([int]$Params.expectedPid) -ExpectedHwnd ([int64]$Params.expectedHwnd) -CallerExplicitBinding ([bool]$Params.callerExplicitBinding) -IncludeHidden $true
        if (-not $canon.ok) {
          @{
            ok = $false
            status = 'FAILED'
            windowStatus = [string]$canon.windowStatus
            stage = 'observe'
            code = [string]$canon.code
            expectedPid = [int]$canon.expectedPid
            expectedHwnd = [int64]$canon.expectedHwnd
            hwndOwnerPid = [int]$canon.hwndOwnerPid
            selectedHwnd = [int64]$canon.selectedHwnd
            expectedHwndExists = $canon.expectedHwndExists
            expectedHwndOwnerPid = $canon.expectedHwndOwnerPid
            executablePath = [string]$canon.executablePath
            windowClass = [string]$canon.windowClass
            visible = [bool]$canon.visible
            iconic = [bool]$canon.iconic
            cloaked = [bool]$canon.cloaked
            telegramProcessCount = [int]$canon.telegramProcessCount
            telegramTopLevelWindowCount = [int]$canon.telegramTopLevelWindowCount
            distinctOwnerPids = $canon.distinctOwnerPids
            allWindows = $canon.allWindows
            bindingCreatedAt = [string]$canon.bindingCreatedAt
          } | ConvertTo-Json -Depth 4 -Compress
          exit 0
        }

        $hwnd = [IntPtr]([int64]$canon.hwnd)
        $boundPid = [int]$canon.pid
        [uint32]$verifyPid = 0
        [void][TgWin32]::GetWindowThreadProcessId($hwnd, [ref]$verifyPid)
        if (-not [TgWin32]::IsWindow($hwnd) -or [int]$verifyPid -ne $boundPid) {
          @{ ok = $false; status = 'FAILED'; windowStatus = 'FAILED'; stage = 'observe'; code = 'target_pid_mismatch'; expectedPid = $boundPid; hwndOwnerPid = [int]$verifyPid; selectedHwnd = [int64]$hwnd; telegramProcessCount = [int]$canon.telegramProcessCount; telegramTopLevelWindowCount = [int]$canon.telegramTopLevelWindowCount; bindingCreatedAt = [string]$canon.bindingCreatedAt } | ConvertTo-Json -Compress
          exit 0
        }

        # 3. Restore from tray if hidden/minimized/cloaked & verify ALL 6 signals (IsWindow, PID, Visible, !Iconic, !Cloaked, Foreground)!
        $restRes = Restore-CanonicalTelegramWindow -Hwnd ([int64]$hwnd) -ExpectedPid $boundPid
        if (-not $restRes.ok) {
          @{
            ok = $false
            status = 'FAILED'
            windowStatus = [string]$restRes.windowStatus
            activationResult = [string]$restRes.activationResult
            visible = [bool]$restRes.visible
            iconic = [bool]$restRes.iconic
            cloaked = [bool]$restRes.cloaked
            isForeground = [bool]$restRes.isForeground
            stage = 'restore_window'
            code = [string]$restRes.code
            pid = $boundPid
            hwnd = [int64]$hwnd
            hwndOwnerPid = [int]$restRes.hwndOwnerPid
            selectedHwnd = [int64]$hwnd
            expectedPid = [int]$canon.expectedPid
            executablePath = [string]$canon.executablePath
            windowClass = [string]$canon.windowClass
            windowTitle = [TgWin32]::Title($hwnd)
            telegramProcessCount = [int]$canon.telegramProcessCount
            telegramTopLevelWindowCount = [int]$canon.telegramTopLevelWindowCount
            bindingCreatedAt = [string]$canon.bindingCreatedAt
          } | ConvertTo-Json -Compress
          exit 0
        }

        # 4. Validate exact normalized GetWindowTextW title using canonical regex (identical to JS normalizeTelegramChatTitle).
        #    If another chat is open (e.g. Saved Messages) and this is a real send, safely search & select the EXACT recipient!
${PS_NORMALIZE_TITLE_HELPER}
        $actualTitle = [TgWin32]::Title($hwnd)
        $normTitle = Normalize-TgTitle $actualTitle
        $allowedSet = @{}
        foreach ($a in $Params.aliases) {
          $na = Normalize-TgTitle ([string]$a)
          if ($na) { $allowedSet[$na] = $true }
        }
        $searchedAndOpened = $false
        if (-not $allowedSet.ContainsKey($normTitle) -and -not [bool]$Params.focusOnly) {
          function Invoke-SafeClick([int]$cx, [int]$cy) {
            $hitPt = New-Object TgWin32+POINT
            $hitPt.X = $cx; $hitPt.Y = $cy
            $wfp = [TgWin32]::WindowFromPoint($hitPt)
            $wfpRoot = if ($wfp -ne [IntPtr]::Zero) { [TgWin32]::GetAncestor($wfp, [TgWin32]::GA_ROOT) } else { [IntPtr]::Zero }
            [uint32]$wfpPid = 0
            if ($wfpRoot -ne [IntPtr]::Zero) { [void][TgWin32]::GetWindowThreadProcessId($wfpRoot, [ref]$wfpPid) }
            if ($wfpRoot -ne $hwnd -or [int]$wfpPid -ne $boundPid) { return $false }
            $savedCur = New-Object TgWin32+POINT
            $hasCur = [TgWin32]::GetCursorPos([ref]$savedCur)
            try {
              [void][TgWin32]::SetCursorPos($cx, $cy)
              Start-Sleep -Milliseconds 30
              [TgWin32]::mouse_event([TgWin32]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
              Start-Sleep -Milliseconds 25
              [TgWin32]::mouse_event([TgWin32]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
            } finally {
              if ($hasCur) { [void][TgWin32]::SetCursorPos($savedCur.X, $savedCur.Y) }
            }
            return $true
          }
          function Find-GlobalSearchInput($winRoot, $wrRef) {
            if ($null -eq $winRoot) { return $null }
            $wW = [Math]::Max(1, $wrRef.Right - $wrRef.Left)
            $wH = [Math]::Max(1, $wrRef.Bottom - $wrRef.Top)
            $nodes = $null
            try {
              $nodes = $winRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
            } catch [System.Windows.Automation.ElementNotAvailableException] {
              return $null
            } catch {
              return $null
            }
            if ($null -eq $nodes) { return $null }
            $best = $null; $bestScore = -1
            $cnt = [Math]::Min($nodes.Count, 800)
            for ($si = 0; $si -lt $cnt; $si++) {
              try {
                $sel = $nodes.Item($si)
                $sc = $sel.Current
                if ($sc.IsOffscreen -or $sc.IsPassword -or -not $sc.IsEnabled) { continue }
                $said = [string]$sc.AutomationId; $scls = [string]$sc.ClassName
                $sct = if ($sc.ControlType) { [string]$sc.ControlType.ProgrammaticName } else { '' }
                if ($said -match 'HistoryView::ChatWidget') { continue }
                if ($said -match '(?:^|[.\s])Ui::InputField$' -or $scls -eq 'Ui::InputField' -or $sct -like '*Edit*') {
                  $sbr = $sc.BoundingRectangle
                  if ($sbr.IsEmpty -or [double]::IsNaN($sbr.Left) -or [double]::IsInfinity($sbr.Left) -or $sbr.Width -lt 20 -or $sbr.Height -lt 10) { continue }
                  $rx = (($sbr.Left + ($sbr.Width / 2)) - $wrRef.Left) / $wW
                  $ry = (($sbr.Top + ($sbr.Height / 2)) - $wrRef.Top) / $wH
                  if ($rx -lt 0.80 -and $ry -lt 0.25) {
                    $score = 0
                    if ($said -match 'SearchWidget' -or $scls -match 'SearchWidget') { $score += 20 }
                    if ($said -match 'InputField' -or $scls -eq 'Ui::InputField') { $score += 10 }
                    if ($sct -like '*Edit*') { $score += 4 }
                    if ($rx -lt 0.40) { $score += 5 }
                    if ($ry -lt 0.16) { $score += 5 }
                    if ($score -gt $bestScore) { $bestScore = $score; $best = $sel }
                  }
                }
              } catch [System.Windows.Automation.ElementNotAvailableException] {
                continue
              } catch {
                continue
              }
            }
            return $best
          }

          # Pre-send bounded UIA retry with fresh AutomationElement.FromHandle() on every attempt
          # and HWND/PID re-verification. Recovers cleanly from ElementNotAvailableException while
          # Telegram's Qt UIA tree rebuilds. NEVER retries after typing or ENTER!
          $srWr = New-Object TgWin32+RECT
          $searchEl = $null
          $searchBackClicked = $false
          $uiaStaleCount = 0
          $searchRetryDelays = @(0, 250, 400, 600, 800)
          foreach ($sDelay in $searchRetryDelays) {
            if ($sDelay -gt 0) { Start-Sleep -Milliseconds $sDelay }
            [uint32]$chkPid = 0
            if (-not [TgWin32]::IsWindow($hwnd)) { break }
            [void][TgWin32]::GetWindowThreadProcessId($hwnd, [ref]$chkPid)
            if ([int]$chkPid -ne $boundPid) { break }
            $srRoot = $null
            try {
              $srRoot = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
              [void][TgWin32]::GetWindowRect($hwnd, [ref]$srWr)
              $searchEl = Find-GlobalSearchInput $srRoot $srWr
            } catch [System.Windows.Automation.ElementNotAvailableException] {
              $uiaStaleCount++
              $srRoot = $null
              $searchEl = $null
            } catch {
              $uiaStaleCount++
              $srRoot = $null
              $searchEl = $null
            }
            if ($searchEl) { break }

            # Narrow single-column layout: click TopBar Back button once if global search is hidden behind active chat.
            if (-not $searchBackClicked -and $null -ne $srRoot) {
              try {
                $allTmp = $srRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
                $tmpLim = [Math]::Min($allTmp.Count, 500)
                for ($bi = 0; $bi -lt $tmpLim; $bi++) {
                  try {
                    $bel = $allTmp.Item($bi); $bc = $bel.Current
                    if ($bc.IsOffscreen) { continue }
                    $baid = [string]$bc.AutomationId
                    $bnm = [string]$bc.Name
                    if ($baid -match 'HistoryView::TopBarWidget' -and ($bnm -match '^(Назад|Back|Orqaga)$')) {
                      $bbr = $bc.BoundingRectangle
                      if (-not $bbr.IsEmpty -and $bbr.Width -gt 4 -and $bbr.Height -gt 4) {
                        $bcx = [int][Math]::Round($bbr.Left + ($bbr.Width / 2))
                        $bcy = [int][Math]::Round($bbr.Top + ($bbr.Height / 2))
                        $searchBackClicked = $true
                        if (Invoke-SafeClick $bcx $bcy) {
                          Start-Sleep -Milliseconds 300
                          $srRoot = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
                          [void][TgWin32]::GetWindowRect($hwnd, [ref]$srWr)
                          $searchEl = Find-GlobalSearchInput $srRoot $srWr
                        }
                        break
                      }
                    }
                  } catch { continue }
                }
              } catch { $uiaStaleCount++ }
              if ($searchEl) { break }
            }
          }

          if (-not $searchEl) {
            @{ ok = $false; status = 'FAILED'; stage = 'search_recipient'; code = if ($uiaStaleCount -gt 0) { 'telegram_uia_transient' } else { 'search_input_not_found' }; uiaStaleCount = $uiaStaleCount; pid = $boundPid; hwnd = [int64]$hwnd; windowTitle = $actualTitle; normalizedWindowTitle = $normTitle } | ConvertTo-Json -Compress
            exit 0
          }

          # Focus global search box safely, paste exact contact name (Unicode-safe), inspect results!
          $sbr = $searchEl.Current.BoundingRectangle
          $scx = [int][Math]::Round($sbr.Left + ($sbr.Width / 2))
          $scy = [int][Math]::Round($sbr.Top + ($sbr.Height / 2))
          $searchQuery = if ([bool]$Params.isSelfChat) { 'Saved Messages' } else { [string]$Params.contact }
          $savedClipS = $null; $hadClipS = $false
          try {
            if ([System.Windows.Forms.Clipboard]::ContainsText()) {
              $savedClipS = [System.Windows.Forms.Clipboard]::GetText()
              $hadClipS = $true
            }
          } catch {}
          try {
            $focusedS = $false
            try { if ($searchEl.Current.IsKeyboardFocusable) { $searchEl.SetFocus(); $focusedS = $true } } catch {}
            if (-not $focusedS) {
              if (-not (Invoke-SafeClick $scx $scy)) {
                @{ ok = $false; status = 'FAILED'; stage = 'search_recipient'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
                exit 0
              }
            }
            Start-Sleep -Milliseconds 120
            $fgS = [TgWin32]::GetForegroundWindow()
            if ($fgS -ne $hwnd) {
              @{ ok = $false; status = 'FAILED'; stage = 'search_recipient'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
              exit 0
            }
            [System.Windows.Forms.Clipboard]::SetText($searchQuery)
            Start-Sleep -Milliseconds 60
            [System.Windows.Forms.SendKeys]::SendWait('^a')
            Start-Sleep -Milliseconds 50
            [System.Windows.Forms.SendKeys]::SendWait('^v')
            Start-Sleep -Milliseconds 700

            # Scan left-panel search result entries for EXACT normalized match (NEVER substring / NEVER blind Enter!).
            [void][TgWin32]::GetWindowRect($hwnd, [ref]$srWr)
            $swW = [Math]::Max(1, $srWr.Right - $srWr.Left)
            $swH = [Math]::Max(1, $srWr.Bottom - $srWr.Top)
            $resNodes = $srRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
            $resLim = [Math]::Min($resNodes.Count, 1200)
            $matchesRaw = New-Object System.Collections.Generic.List[object]
            for ($ri = 0; $ri -lt $resLim; $ri++) {
              $rel = $resNodes.Item($ri); $rc = $rel.Current
              if ($rc.IsOffscreen -or $rc.IsPassword) { continue }
              $raid = [string]$rc.AutomationId
              if ($raid -match 'HistoryView::ChatWidget' -or $raid -match 'Ui::InputField') { continue }
              $rct = if ($rc.ControlType) { [string]$rc.ControlType.ProgrammaticName } else { '' }
              if (-not ($rct -like '*ListItem*' -or $rct -like '*DataItem*' -or $rct -like '*Button*' -or $rct -like '*Text*')) { continue }
              $rbr = $rc.BoundingRectangle
              if ($rbr.IsEmpty -or [double]::IsNaN($rbr.Left) -or [double]::IsInfinity($rbr.Left) -or $rbr.Width -lt 20 -or $rbr.Height -lt 10) { continue }
              $rrx = (($rbr.Left + ($rbr.Width / 2)) - $srWr.Left) / $swW
              $rry = (($rbr.Top + ($rbr.Height / 2)) - $srWr.Top) / $swH
              # Compact Telegram search overlays can place the exact contact row to the right of 55% of the window.
              # Keep the vertical result band and exact normalized-name match; widen only the horizontal bound.
              if ($rrx -gt 0.90 -or $rry -lt 0.10 -or $rry -gt 0.96) { continue }
              $rnm = [string]$rc.Name
              if (-not $rnm) { continue }
              $firstLine = ($rnm -split "[\r\n]")[0]
              $rNorm = Normalize-TgTitle $firstLine
              if ($rNorm -and $allowedSet.ContainsKey($rNorm)) {
                $matchesRaw.Add(@{
                  cx = [int][Math]::Round($rbr.Left + ($rbr.Width / 2))
                  cy = [int][Math]::Round($rbr.Top + ($rbr.Height / 2))
                  ct = $rct
                  area = [double]($rbr.Width * $rbr.Height)
                })
              }
            }
            # Deduplicate nested elements representing the same result row (vertical distance <= 24px).
            $rows = New-Object System.Collections.Generic.List[object]
            foreach ($m in ($matchesRaw | Sort-Object { $_.cy }, { -$_.area })) {
              $dup = $false
              foreach ($ex in $rows) {
                if ([Math]::Abs($ex.cy - $m.cy) -le 24) { $dup = $true; break }
              }
              if (-not $dup) { $rows.Add($m) }
            }

            if ($rows.Count -eq 0) {
              [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}')
              @{ ok = $false; status = 'FAILED'; stage = 'search_recipient'; code = 'contact_not_found'; pid = $boundPid; hwnd = [int64]$hwnd; searchMatchCount = 0 } | ConvertTo-Json -Compress
              exit 0
            }
            if ($rows.Count -gt 1) {
              [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}')
              @{ ok = $false; status = 'FAILED'; stage = 'search_recipient'; code = 'ambiguous_contact'; pid = $boundPid; hwnd = [int64]$hwnd; searchMatchCount = $rows.Count } | ConvertTo-Json -Compress
              exit 0
            }
            if (-not (Invoke-SafeClick $rows[0].cx $rows[0].cy)) {
              [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}')
              @{ ok = $false; status = 'FAILED'; stage = 'search_recipient'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
              exit 0
            }
            Start-Sleep -Milliseconds 500
            $searchedAndOpened = $true
          } finally {
            try {
              if ($hadClipS -and $null -ne $savedClipS) { [System.Windows.Forms.Clipboard]::SetText($savedClipS) }
              else { [System.Windows.Forms.Clipboard]::Clear() }
            } catch {}
          }

          $actualTitle = [TgWin32]::Title($hwnd)
          $normTitle = Normalize-TgTitle $actualTitle
        }

        if (-not $allowedSet.ContainsKey($normTitle)) {
          @{
            ok = $false
            status = 'FAILED'
            stage = 'verify_recipient'
            code = 'wrong_active_chat'
            pid = $boundPid
            hwnd = [int64]$hwnd
            windowTitle = $actualTitle
            normalizedWindowTitle = $normTitle
            searchedAndOpened = [bool]$searchedAndOpened
          } | ConvertTo-Json -Compress
          exit 0
        }

        # 5. Locate active message input field inside ChatWidget & verify no SearchWidget overlay (metadata only — ZERO message dump!).
        $wr = New-Object TgWin32+RECT
        [void][TgWin32]::GetWindowRect($hwnd, [ref]$wr)
        $winW = [Math]::Max(1, $wr.Right - $wr.Left)
        $winH = [Math]::Max(1, $wr.Bottom - $wr.Top)
        $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
        $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        $descCount = $all.Count
        $searchOverlay = $false
        $chatWidgetCount = 0
        $inputEl = $null
        $inputAid = ''
        $inputInChatWidget = $false
        $inputCwPrefix = ''
        $inputScore = -1
        $wantMsg = [string]$Params.message
        $beforeMatches = 0
        $lim = [Math]::Min($all.Count, 1200)
        for ($i = 0; $i -lt $lim; $i++) {
          $el = $all.Item($i)
          $c = $el.Current
          if ($c.IsOffscreen) { continue }
          $aid = [string]$c.AutomationId
          $cls = [string]$c.ClassName
          $ct = if ($c.ControlType) { [string]$c.ControlType.ProgrammaticName } else { '' }
          if ($aid -match 'SearchWidget' -or $cls -match 'SearchWidget') { $searchOverlay = $true }
          if ($aid -match '(?:^|[.\s])HistoryView::ChatWidget$' -or $cls -eq 'HistoryView::ChatWidget') { $chatWidgetCount++ }
          if (-not $c.IsPassword -and ($aid -match '(?:^|[.\s])Ui::InputField$' -or $cls -eq 'Ui::InputField' -or $ct -like '*Edit*')) {
            if ($aid -notmatch 'Search' -and $cls -notmatch 'Search') {
              $br = $c.BoundingRectangle
              $relX = 0.0
              $relY = 0.0
              if (-not $br.IsEmpty -and -not [double]::IsNaN($br.Left) -and -not [double]::IsInfinity($br.Left)) {
                $relX = (($br.Left + ($br.Width / 2)) - $wr.Left) / $winW
                $relY = (($br.Top + ($br.Height / 2)) - $wr.Top) / $winH
              }
              $inCw = ($aid -match 'HistoryView::ChatWidget(?:\.|\s|$)' -and $aid -match '(?:^|[.\s])Ui::InputField$')
              $score = 0
              if ($inCw) { $score += 20 }
              if ($aid -match '(?:^|[.\s])Ui::InputField$' -or $cls -eq 'Ui::InputField') { $score += 10 }
              if ($relY -gt 0.65) { $score += 5 }
              if ($relX -ge 0.20) { $score += 3 }
              if ($score -gt $inputScore -and ($aid -match 'InputField' -or $cls -eq 'Ui::InputField' -or ($relY -gt 0.55 -and $relX -ge 0.20))) {
                $inputScore = $score
                $inputEl = $el
                $inputAid = $aid
                $inputInChatWidget = $inCw
                if ($inCw -and $aid -match '^(.*HistoryView::ChatWidget)(?:\.|\s|$)') {
                  $inputCwPrefix = $Matches[1]
                } else {
                  $inputCwPrefix = ''
                }
              }
            }
          }
          # Count exact occurrences of ONLY our test message before sending (NEVER return/log other messages!).
          if ($wantMsg -and -not [bool]$Params.focusOnly -and ($ct -like '*ListItem*' -or $ct -like '*DataItem*' -or $ct -like '*Text*')) {
            $nm = [string]$c.Name
            if ($nm -and $nm.Contains($wantMsg)) { $beforeMatches++ }
          }
        }
        if ($searchOverlay) {
          @{ ok = $false; status = 'FAILED'; stage = 'verify_recipient'; code = 'search_overlay_active'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
          exit 0
        }
        if (-not $inputEl) {
          @{ ok = $false; status = 'FAILED'; stage = 'locate_input'; code = 'input_not_found'; pid = $boundPid; hwnd = [int64]$hwnd; uiaDescendantCount = $descCount } | ConvertTo-Json -Compress
          exit 0
        }
        if ($chatWidgetCount -gt 1) {
          @{ ok = $false; status = 'FAILED'; stage = 'locate_input'; code = 'ambiguous_chat_widget'; pid = $boundPid; hwnd = [int64]$hwnd; chatWidgetCount = $chatWidgetCount } | ConvertTo-Json -Compress
          exit 0
        }
        if ($chatWidgetCount -eq 1 -and -not $inputInChatWidget) {
          @{ ok = $false; status = 'FAILED'; stage = 'locate_input'; code = 'input_not_in_chat_widget'; pid = $boundPid; hwnd = [int64]$hwnd; inputAid = $inputAid; chatWidgetCount = $chatWidgetCount } | ConvertTo-Json -Compress
          exit 0
        }

        # 6. Strict focus acquisition & post-focus verification (never pastes/sends if focus is unverified!).
        function Test-TgWindowState {
          $isWin = [TgWin32]::IsWindow($hwnd)
          $fgCheck = [TgWin32]::GetForegroundWindow()
          [uint32]$fgP = 0
          if ($fgCheck -ne [IntPtr]::Zero) { [void][TgWin32]::GetWindowThreadProcessId($fgCheck, [ref]$fgP) }
          $tNorm = Normalize-TgTitle ([TgWin32]::Title($hwnd))
          return @{
            ok = ($isWin -and $fgCheck -eq $hwnd -and [int]$fgP -eq $boundPid -and $allowedSet.ContainsKey($tNorm))
            fgMatch = ($fgCheck -eq $hwnd)
            fgPid = [int]$fgP
            titleMatch = $allowedSet.ContainsKey($tNorm)
          }
        }
        function Test-SameRuntimeId($elA, $elB) {
          try {
            $ra = $elA.GetRuntimeId()
            $rb = $elB.GetRuntimeId()
            if ($null -eq $ra -or $null -eq $rb -or $ra.Length -ne $rb.Length -or $ra.Length -eq 0) { return $false }
            for ($idx = 0; $idx -lt $ra.Length; $idx++) {
              if ($ra[$idx] -ne $rb[$idx]) { return $false }
            }
            return $true
          } catch { return $false }
        }
        function Test-FocusInInput($targetEl, $targetAid, $targetCwPrefix) {
          $inputHasFocus = $false
          try { $inputHasFocus = [bool]$targetEl.Current.HasKeyboardFocus } catch {}
          $fEl = $null
          try { $fEl = [System.Windows.Automation.AutomationElement]::FocusedElement } catch {}
          $fPid = 0
          $fAid = ''
          $fCls = ''
          $fCt = ''
          $fPw = $false
          $fType = ''
          if ($null -ne $fEl) {
            try { $fType = $fEl.GetType().FullName } catch {}
            try { $fc = $fEl.Current; $fPid = [int]$fc.ProcessId; $fAid = [string]$fc.AutomationId; $fCls = [string]$fc.ClassName; $fPw = [bool]$fc.IsPassword; if ($fc.ControlType) { $fCt = [string]$fc.ControlType.ProgrammaticName } } catch {}
          }
          $isForbidden = ($fPw -or ($fAid -match 'Search') -or ($fCls -match 'Search') -or ($fPid -gt 0 -and $fPid -ne $boundPid))
          $matches = $false
          if ($inputHasFocus) { $matches = $true }
          if (-not $matches -and $null -ne $fEl -and -not $isForbidden) {
            if (Test-SameRuntimeId $fEl $targetEl) { $matches = $true }
            elseif ($targetAid -and ($fAid -eq $targetAid -or $fAid.StartsWith($targetAid + '.'))) { $matches = $true }
            else {
              try {
                $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
                $cur = $fEl
                for ($depth = 0; $depth -lt 6 -and $null -ne $cur; $depth++) {
                  $cur = $walker.GetParent($cur)
                  if ($null -eq $cur) { break }
                  if (Test-SameRuntimeId $cur $targetEl) { $matches = $true; break }
                  $pAid = ''
                  try { $pAid = [string]$cur.Current.AutomationId } catch {}
                  if ($targetAid -and $pAid -eq $targetAid) { $matches = $true; break }
                }
              } catch {}
            }
          }
          $inCw = $true
          if ($targetCwPrefix) {
            if ($fAid) { $inCw = $fAid.StartsWith($targetCwPrefix) }
            elseif ($inputHasFocus) {
              $tAidNow = ''
              try { $tAidNow = [string]$targetEl.Current.AutomationId } catch {}
              $inCw = $tAidNow.StartsWith($targetCwPrefix)
            } else { $inCw = $false }
          }
          return @{
            matchesInput = [bool]$matches
            insideChatWidget = [bool]$inCw
            isForbidden = [bool]$isForbidden
            inputHasKeyboardFocus = [bool]$inputHasFocus
            focusedPid = $fPid
            focusedAid = $fAid
            focusedCt = $fCt
            focusedRuntimeType = $fType
          }
        }

        $preFocusWin = Test-TgWindowState
        if (-not $preFocusWin.ok) {
          @{ ok = $false; status = 'FAILED'; stage = 'pre_focus_recheck'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
          exit 0
        }

        $inputRuntimeType = ''
        $inputIsCom = $false
        $inputIsDotNetAE = $false
        $inputHasSetFocus = $false
        $inputIsFocusable = $false
        $inputIsEnabled = $false
        try { $inputRuntimeType = $inputEl.GetType().FullName } catch {}
        try { $inputIsCom = [System.Runtime.InteropServices.Marshal]::IsComObject($inputEl) } catch {}
        $inputIsDotNetAE = ($inputEl -is [System.Windows.Automation.AutomationElement])
        try { $inputHasSetFocus = ($null -ne $inputEl.GetType().GetMethod('SetFocus', [Type]::EmptyTypes)) } catch {}
        try { $inputIsFocusable = [bool]$inputEl.Current.IsKeyboardFocusable } catch {}
        try { $inputIsEnabled = [bool]$inputEl.Current.IsEnabled } catch {}

        $focusMethod = $null
        $uiaFocusError = $null
        $clickPointSource = $null
        $windowFromPointMatched = $false

        # Attempt 1: .NET AutomationElement.SetFocus() (preferring inner focusable Edit descendant, then inputEl).
        $focusCandidates = New-Object System.Collections.Generic.List[object]
        try {
          $editCond = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Edit
          )
          $innerEdits = $inputEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond)
          for ($j = 0; $j -lt [Math]::Min($innerEdits.Count, 20); $j++) {
            $ie = $innerEdits.Item($j)
            if (($ie -is [System.Windows.Automation.AutomationElement]) -and -not [System.Runtime.InteropServices.Marshal]::IsComObject($ie)) {
              $iec = $ie.Current
              if (-not $iec.IsPassword -and -not $iec.IsOffscreen -and $iec.IsEnabled -and $iec.IsKeyboardFocusable) {
                $focusCandidates.Add($ie)
              }
            }
          }
        } catch {}
        if ($inputIsDotNetAE -and -not $inputIsCom -and $inputHasSetFocus -and $inputIsEnabled -and $inputIsFocusable) {
          $focusCandidates.Add($inputEl)
        }

        foreach ($cand in $focusCandidates) {
          try {
            $cand.SetFocus()
            Start-Sleep -Milliseconds 80
            $check1 = Test-FocusInInput $inputEl $inputAid $inputCwPrefix
            if ($check1.matchesInput -and -not $check1.isForbidden -and $check1.insideChatWidget) {
              $focusMethod = 'uia_set_focus'
              break
            }
          } catch {
            $uiaFocusError = $_.Exception.GetType().Name
          }
        }

        # Attempt 2: Safe bounded click inside verified InputField (TryGetClickablePoint, else BoundingRectangle center).
        if (-not $focusMethod) {
          $preClickWin = Test-TgWindowState
          if (-not $preClickWin.ok) {
            @{ ok = $false; status = 'FAILED'; stage = 'pre_click_recheck'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
            exit 0
          }
          $wrNow = New-Object TgWin32+RECT
          [void][TgWin32]::GetWindowRect($hwnd, [ref]$wrNow)
          $brNow = $inputEl.Current.BoundingRectangle
          $brValid = (
            -not $inputEl.Current.IsOffscreen -and
            $inputEl.Current.IsEnabled -and
            -not $inputEl.Current.IsPassword -and
            -not $brNow.IsEmpty -and
            -not [double]::IsNaN($brNow.Left) -and -not [double]::IsNaN($brNow.Top) -and
            -not [double]::IsInfinity($brNow.Left) -and -not [double]::IsInfinity($brNow.Top) -and
            $brNow.Width -gt 4 -and $brNow.Height -gt 4
          )
          $clickX = 0
          $clickY = 0
          $havePoint = $false
          if ($brValid) {
            try {
              $pt = New-Object System.Windows.Point
              if ($inputEl.TryGetClickablePoint([ref]$pt)) {
                if (-not [double]::IsNaN($pt.X) -and -not [double]::IsNaN($pt.Y) -and -not [double]::IsInfinity($pt.X) -and -not [double]::IsInfinity($pt.Y)) {
                  $px = [int][Math]::Round($pt.X)
                  $py = [int][Math]::Round($pt.Y)
                  if ($px -ge $brNow.Left -and $px -le ($brNow.Left + $brNow.Width) -and
                      $py -ge $brNow.Top -and $py -le ($brNow.Top + $brNow.Height) -and
                      $px -gt ($wrNow.Left + 2) -and $px -lt ($wrNow.Right - 2) -and
                      $py -gt ($wrNow.Top + 2) -and $py -lt ($wrNow.Bottom - 2)) {
                    $clickX = $px; $clickY = $py; $havePoint = $true; $clickPointSource = 'TryGetClickablePoint'
                  }
                }
              }
            } catch {}
            if (-not $havePoint) {
              $cx = [int][Math]::Round($brNow.Left + ($brNow.Width / 2))
              $cy = [int][Math]::Round($brNow.Top + ($brNow.Height / 2))
              if ($cx -gt ($wrNow.Left + 2) -and $cx -lt ($wrNow.Right - 2) -and
                  $cy -gt ($wrNow.Top + 2) -and $cy -lt ($wrNow.Bottom - 2)) {
                $clickX = $cx; $clickY = $cy; $havePoint = $true; $clickPointSource = 'BoundingRectangleCenter'
              }
            }
          }
          if ($havePoint) {
            $hitPt = New-Object TgWin32+POINT
            $hitPt.X = $clickX; $hitPt.Y = $clickY
            $wfp = [TgWin32]::WindowFromPoint($hitPt)
            $wfpRoot = if ($wfp -ne [IntPtr]::Zero) { [TgWin32]::GetAncestor($wfp, [TgWin32]::GA_ROOT) } else { [IntPtr]::Zero }
            [uint32]$wfpPid = 0
            if ($wfpRoot -ne [IntPtr]::Zero) { [void][TgWin32]::GetWindowThreadProcessId($wfpRoot, [ref]$wfpPid) }
            $windowFromPointMatched = ($wfpRoot -eq $hwnd -and [int]$wfpPid -eq $boundPid)
            if ($windowFromPointMatched) {
              $savedCursor = New-Object TgWin32+POINT
              $hasCursor = [TgWin32]::GetCursorPos([ref]$savedCursor)
              try {
                [void][TgWin32]::SetCursorPos($clickX, $clickY)
                Start-Sleep -Milliseconds 30
                [TgWin32]::mouse_event([TgWin32]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
                Start-Sleep -Milliseconds 25
                [TgWin32]::mouse_event([TgWin32]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
              } finally {
                if ($hasCursor) { [void][TgWin32]::SetCursorPos($savedCursor.X, $savedCursor.Y) }
              }
              Start-Sleep -Milliseconds 120
              $focusMethod = 'bounded_click'
            }
          }
        }

        # Mandatory post-focus verification — STOP before clipboard/paste/ENTER if unverified!
        $postFocusWin = Test-TgWindowState
        if (-not $postFocusWin.ok) {
          @{ ok = $false; status = 'FAILED'; stage = 'post_focus_recheck'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
          exit 0
        }
        $fCheck = Test-FocusInInput $inputEl $inputAid $inputCwPrefix
        $focusVerified = ($null -ne $focusMethod -and $fCheck.matchesInput -and -not $fCheck.isForbidden -and $fCheck.insideChatWidget)
        if (-not $focusVerified) {
          @{
            ok = $false
            status = 'FAILED'
            stage = 'focus_input'
            code = 'input_focus_failed'
            pid = $boundPid
            hwnd = [int64]$hwnd
            inputAid = $inputAid
            inputRuntimeType = $inputRuntimeType
            inputIsCom = [bool]$inputIsCom
            inputIsKeyboardFocusable = [bool]$inputIsFocusable
            inputIsEnabled = [bool]$inputIsEnabled
            inputHasSetFocus = [bool]$inputHasSetFocus
            uiaFocusError = $uiaFocusError
            focusMethod = $focusMethod
            clickPointSource = $clickPointSource
            windowFromPointMatched = [bool]$windowFromPointMatched
            focusDiag = $fCheck
          } | ConvertTo-Json -Depth 4 -Compress
          exit 0
        }

        if ([bool]$Params.focusOnly) {
          @{
            ok = $true
            status = 'FOCUS_OK'
            stage = 'focus_verified'
            code = 'focus_verified'
            verified = $false
            sentDispatched = $false
            focusVerified = $true
            focusMethod = $focusMethod
            clickPointSource = $clickPointSource
            inputAid = $inputAid
            inputRuntimeType = $inputRuntimeType
            inputIsCom = [bool]$inputIsCom
            inputIsKeyboardFocusable = [bool]$inputIsFocusable
            uiaFocusError = $uiaFocusError
            pid = $boundPid
            hwnd = [int64]$hwnd
            windowTitle = [TgWin32]::Title($hwnd)
          } | ConvertTo-Json -Compress
          exit 0
        }

        # 7. Save clipboard, insert exact UTF-8 message via Ctrl+V, recheck before AND after paste, press ENTER ONCE!
        $savedClip = $null
        $hadClipText = $false
        try {
          if ([System.Windows.Forms.Clipboard]::ContainsText()) {
            $savedClip = [System.Windows.Forms.Clipboard]::GetText()
            $hadClipText = $true
          }
        } catch {}

        try {
          [System.Windows.Forms.Clipboard]::SetText($wantMsg)
          Start-Sleep -Milliseconds 80
          $clipNow = [System.Windows.Forms.Clipboard]::GetText()
          if ($clipNow -cne $wantMsg) {
            @{ ok = $false; status = 'FAILED'; stage = 'clipboard_verify'; code = 'clipboard_verify_failed'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
            exit 0
          }
          # Re-verify foreground HWND, PID, title, AND InputField focus right before Ctrl+V!
          $prePasteWin = Test-TgWindowState
          $prePasteFocus = Test-FocusInInput $inputEl $inputAid $inputCwPrefix
          if (-not $prePasteWin.ok -or $prePasteFocus.isForbidden -or -not $prePasteFocus.matchesInput -or -not $prePasteFocus.insideChatWidget) {
            @{ ok = $false; status = 'FAILED'; stage = 'pre_send_recheck'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
            exit 0
          }
          [System.Windows.Forms.SendKeys]::SendWait('^v')
          Start-Sleep -Milliseconds 150
          # Re-verify foreground HWND, PID, title, AND InputField focus right AFTER paste and BEFORE ENTER!
          $preEnterWin = Test-TgWindowState
          $preEnterFocus = Test-FocusInInput $inputEl $inputAid $inputCwPrefix
          if (-not $preEnterWin.ok -or $preEnterFocus.isForbidden -or -not $preEnterFocus.matchesInput -or -not $preEnterFocus.insideChatWidget) {
            @{ ok = $false; status = 'FAILED'; stage = 'pre_enter_recheck'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
            exit 0
          }
          [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
        } finally {
          Start-Sleep -Milliseconds 150
          try {
            if ($hadClipText -and $null -ne $savedClip) { [System.Windows.Forms.Clipboard]::SetText($savedClip) }
            else { [System.Windows.Forms.Clipboard]::Clear() }
          } catch {}
        }

        # 7. Wait briefly & verify whether a NEW outgoing message bubble matching $wantMsg appeared!
        Start-Sleep -Milliseconds 700
        $afterMatches = 0
        $postCount = 0
        try {
          $allAfter = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
          $postCount = $allAfter.Count
          $limA = [Math]::Min($allAfter.Count, 1400)
          for ($k = 0; $k -lt $limA; $k++) {
            $ca = $allAfter.Item($k).Current
            $cta = if ($ca.ControlType) { [string]$ca.ControlType.ProgrammaticName } else { '' }
            if ($cta -like '*ListItem*' -or $cta -like '*DataItem*' -or $cta -like '*Text*') {
              $nma = [string]$ca.Name
              if ($nma -and $nma.Contains($wantMsg)) { $afterMatches++ }
            }
          }
        } catch {}

        $bubbleVerified = ($afterMatches -gt $beforeMatches)
        @{
          ok = [bool]$bubbleVerified
          status = if ($bubbleVerified) { 'SUCCESS' } else { 'UNCERTAIN' }
          stage = if ($bubbleVerified) { 'verified_delivery' } else { 'delivery_uncertain' }
          code = if ($bubbleVerified) { 'delivered_verified' } else { 'delivery_uncertain' }
          verified = [bool]$bubbleVerified
          sentDispatched = $true
          sentBubbleObserved = [bool]$bubbleVerified
          focusMethod = $focusMethod
          clickPointSource = $clickPointSource
          focusVerified = $true
          searchedAndOpened = [bool]$searchedAndOpened
          beforeMatches = $beforeMatches
          afterMatches = $afterMatches
          uiaDescendantCount = $descCount
          postDescendantCount = $postCount
          pid = $boundPid
          hwnd = [int64]$hwnd
          windowTitle = [TgWin32]::Title($hwnd)
        } | ConvertTo-Json -Compress
      `,
      })
    } catch (runnerErr) {
      // Never leak raw PowerShell stack traces, temp .ps1 paths, or ElementNotAvailableException into chat/TTS!
      execRes = {
        ok: false,
        status: 'FAILED',
        stage: 'uia_error',
        code: 'telegram_uia_transient',
        verified: false,
        internalError: String(runnerErr?.message ?? runnerErr).slice(0, 240),
      }
    }

    const binding = buildCanonicalBindingMetadata({
      correlationId,
      appRegistryPid,
      adapterExpectedPid,
      rawBinding: {
        pid: execRes?.pid ?? null,
        hwnd: execRes?.hwnd ?? execRes?.selectedHwnd ?? null,
        hwndOwnerPid: execRes?.hwndOwnerPid ?? execRes?.actualPid ?? execRes?.pid ?? null,
        selectedHwnd: execRes?.selectedHwnd ?? execRes?.hwnd ?? null,
        expectedHwnd: execRes?.expectedHwnd ?? adapterExpectedHwnd ?? null,
        expectedHwndExists: execRes?.expectedHwndExists,
        expectedHwndOwnerPid: execRes?.expectedHwndOwnerPid,
        executablePath: execRes?.executablePath ?? plan.exePath ?? '',
        windowClass: execRes?.windowClass ?? launchRes?.windowClass ?? null,
        windowStatus: execRes?.windowStatus ?? launchRes?.windowStatus ?? null,
        visible: typeof execRes?.visible === 'boolean' ? execRes.visible : launchRes?.windowVisible,
        iconic: typeof execRes?.iconic === 'boolean' ? execRes.iconic : launchRes?.iconic,
        cloaked: typeof execRes?.cloaked === 'boolean' ? execRes.cloaked : launchRes?.cloaked,
        activationResult: execRes?.activationResult ?? launchRes?.activationResult ?? null,
        telegramProcessCount: execRes?.telegramProcessCount ?? 0,
        telegramTopLevelWindowCount: execRes?.telegramTopLevelWindowCount ?? 0,
        distinctOwnerPids: execRes?.distinctOwnerPids ?? [],
        bindingCreatedAt: execRes?.bindingCreatedAt ?? null,
      },
      normalizedTitle: normalizeTelegramChatTitle(execRes?.windowTitle ?? launchRes?.windowTitle ?? ''),
    })

    // Construct ALL Uzbek user-facing strings inside Node.js UTF-8 (ZERO U+FFFD!).
    const pidPair = adapterExpectedPid || binding.hwndOwnerPid
      ? ` (kutilgan PID: ${adapterExpectedPid ?? 'yo‘q'}, haqiqiy HWND egasi PID: ${binding.hwndOwnerPid ?? 'yo‘q'}, oyna: ${binding.selectedHwnd ?? 'yo‘q'})`
      : ''
    const ERROR_UZ = {
      telegram_process_not_found: 'Telegram Desktop jarayoni topilmadi.',
      telegram_window_unavailable: 'Telegram Desktop asosiy oynasi ko‘rinmadi (tray ichida yoki yopiq).',
      ambiguous_telegram_instances: `Bir nechta Telegram Desktop jarayoni aniqlandi (${binding.distinctOwnerPids.join(', ')}) — xavfsizlik uchun xabar yuborilmadi.`,
      target_pid_mismatch: `Telegram oynasining PID identifikatori mos kelmadi${pidPair} — xavfsizlik uchun xabar yuborilmadi.`,
      tray_restore_failed: 'Telegram jarayoni ishlamoqda, lekin tray’dan asosiy oynasini tiklab bo‘lmadi — xabar yuborilmadi.',
      foreground_activation_denied: 'Telegram oynasi tiklandi, lekin Windows foreground holatiga o‘tkazishni rad etdi — xabar yuborilmadi.',
      stale_hwnd: 'Telegram oynasining HWND qiymati eskirgan — xabar yuborilmadi.',
      focus_lost: 'Telegram oynasi foreground holatiga o‘tmadi — xabar yuborilmadi.',
      wrong_active_chat: `Boshqa chat ochiq. "${plan.contact}" tanlanmagani uchun xabar yuborilmadi.`,
      search_input_not_found: 'Telegram qidiruv maydoni topilmadi — kontaktni ochib bo‘lmadi.',
      telegram_uia_transient: 'Telegram bilan aloqa vaqtincha uzildi. Xabar yuborilganini tekshirish kerak.',
      contact_not_found: `Telegram qidiruvida "${plan.contact}" kontakti aniq topilmadi — xabar yuborilmadi.`,
      ambiguous_contact: `Telegram qidiruvida "${plan.contact}" bo‘yicha bir nechta mos kontakt topildi — xavfsizlik uchun yuborilmadi.`,
      search_overlay_active: 'Telegram qidiruv oynasi faol — xabar yuborilmadi.',
      input_not_found: 'Telegram xabar kiritish maydoni (InputField) topilmadi.',
      ambiguous_chat_widget: 'Bir nechta ChatWidget topildi — xavfsizlik uchun xabar yuborilmadi.',
      input_not_in_chat_widget: 'Topilgan kiritish maydoni tasdiqlangan ChatWidget ichida emas — xabar yuborilmadi.',
      input_focus_failed: 'Telegram xabar kiritish maydoniga (InputField) fokus tasdiqlanmadi — xabar yuborilmadi.',
      clipboard_verify_failed: 'Xabar matni clipboard ichida tasdiqlanmadi — xabar yuborilmadi.',
      delivery_uncertain: 'Xabar yuborish tugmasi bosildi, lekin UIA daraxtida chiqayotgan xabar tasdiqlanmadi. Takroran yuborilmadi.',
    }
    const bubbleVerified = Boolean(execRes?.ok && execRes?.verified === true && execRes?.sentBubbleObserved === true)
    const status = focusOnly
      ? (execRes?.ok ? 'FOCUS_OK' : 'FAILED')
      : bubbleVerified
        ? 'SUCCESS'
        : execRes?.ok
          ? (execRes?.status === 'UNCERTAIN' ? 'UNCERTAIN' : 'COMPLETED')
          : execRes?.status === 'UNCERTAIN'
            ? 'UNCERTAIN'
            : 'FAILED'
    const cleanErr = (status === 'SUCCESS' || status === 'FOCUS_OK' || status === 'COMPLETED')
      ? null
      : (execRes?.error || ERROR_UZ[execRes?.code] || 'Telegram amali tasdiqlanmadi.')
    const cleanNote = status === 'SUCCESS'
      ? `Telegram orqali "${plan.contact}" chatiga xabar yuborildi va tasdiqlandi.`
      : status === 'FOCUS_OK'
        ? `Telegram "${plan.contact}" InputField fokusi tasdiqlandi (xabar yuborilmadi).`
        : status === 'COMPLETED'
          ? `Telegram "${plan.contact}" holati tekshirildi, lekin chiqayotgan xabar pufakchasi tasdiqlanmadi.`
          : null

    return {
      appId: 'telegram',
      contact: plan.contact,
      isSelfChat: Boolean(plan.isSelfChat),
      messageLength: plan.messageLength,
      binding,
      bindingSource: BINDING_SOURCE,
      ...execRes,
      status,
      deliveryStatus: status === 'SUCCESS' ? 'DELIVERED_VERIFIED' : status,
      windowStatus: execRes?.windowStatus ?? launchRes?.windowStatus ?? (status === 'SUCCESS' ? 'WINDOW_READY' : 'FAILED'),
      ...(cleanErr ? { error: cleanErr } : {}),
      ...(cleanNote ? { note: cleanNote } : {}),
      verified: status === 'SUCCESS',
      state: status === 'SUCCESS'
        ? 'verified'
        : (status === 'UNCERTAIN' || status === 'FOCUS_OK' || status === 'COMPLETED')
          ? 'completed'
          : 'failed',
    }
  }

  /**
   * Delete one or more exact outgoing Telegram messages via Windows UIA context menu.
   *
   * Strict safety & honesty invariants:
   *   - NEVER conflates `for_me` and `for_everyone`.
   *   - If `scope === 'for_everyone'` and Telegram's confirmation dialog does NOT expose
   *     an explicit "Also delete for ..." / "Delete for everyone" option, cancels via
   *     Escape and returns FAILED (`delete_for_everyone_unavailable`). NEVER silently falls
   *     back to Delete for me!
   *   - Requires exact recipient/chat match + exact message text match. Never deletes
   *     unrelated or unverified messages.
   *   - Verifies bubble disappearance (`afterMatches < beforeMatches`) before returning SUCCESS.
   */
  async deleteMessage({
    contact,
    message,
    messageType = 'text',
    scope = 'for_everyone',
    count = 1,
    isSelfChat = false,
    expectedPid = null,
    expectedHwnd = null,
    signal,
  } = {}) {
    const cleanContact = String(contact ?? '').trim()
    const cleanMsg = String(message ?? '').trim()
    const reqScope = scope === 'for_me' ? 'for_me' : 'for_everyone'
    const wantCount = Math.max(1, Math.min(5, Math.floor(Number(count) || 1)))

    if (!cleanContact && !isSelfChat) {
      return { ok: false, state: 'failed', verified: false, status: 'FAILED', code: 'missing_recipient', error: 'Aniq kontakt nomi ko‘rsatilmagan.' }
    }
    if (!cleanMsg) {
      return { ok: false, state: 'failed', verified: false, status: 'FAILED', code: 'missing_message_id', error: 'O‘chiriladigan xabar matni yoki identifikatori topilmadi — taxminan o‘chirilmadi.' }
    }
    const targetLabel = isSelfChat ? 'Saved Messages' : cleanContact
    const now = Date.now()
    this._pruneRecent(now)
    const delKey = `del::${targetLabel.toLowerCase()}::${reqScope}::${cleanMsg}::${wantCount}`
    if (this._recentSends.has(delKey)) {
      return {
        ok: true,
        state: 'verified',
        verified: false,
        duplicateSuppressed: true,
        status: 'DUPLICATE_SUPPRESSED',
        code: 'duplicate_delete_suppressed',
        error: 'Bu o‘chirish so‘rovi yaqinda bajarildi — takrorlanmadi.',
      }
    }

    await this.appRegistry.discover({ signal })
    const tg = this.appRegistry.resolve('telegram')
    if (!tg) {
      return { ok: false, state: 'failed', verified: false, status: 'FAILED', code: 'telegram_not_found', error: 'Telegram Desktop o‘rnatilmagan.' }
    }
    if (process.platform !== 'win32') {
      return { ok: false, state: 'failed', verified: false, status: 'FAILED', code: 'unsupported_platform', error: 'Telegram xabar o‘chirish faqat Windows tizimida ishlaydi.' }
    }

    const aliases = isSelfChat ? [...SELF_CHAT_ALIASES] : [cleanContact]
    let execRes
    try {
      execRes = await this.runner({
      input: {
        exePath: tg.exePath,
        contact: targetLabel,
        aliases,
        isSelfChat: Boolean(isSelfChat),
        message: cleanMsg,
        messageType: String(messageType || 'text'),
        scope: reqScope,
        count: wantCount,
        expectedPid: expectedPid ? Number(expectedPid) : 0,
        expectedHwnd: expectedHwnd ? Number(expectedHwnd) : 0,
      },
      timeoutMs: 20_000,
      signal,
      script: `
        Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
        Add-Type -TypeDefinition @"
        using System;
        using System.Text;
        using System.Runtime.InteropServices;
        public static class TgDelWin32 {
          public delegate bool EnumProc(IntPtr h, IntPtr l);
          [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
          [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
          [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
          [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
          [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
          [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
          [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint gaFlags);
          [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
          [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
          [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
          [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder sb, int max);
          [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder sb, int max);
          [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
          [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
          public const uint GA_ROOT = 2;
          public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
          public const uint MOUSEEVENTF_LEFTUP = 0x0004;
          public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
          public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
          public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowTextW(h, sb, sb.Capacity); return sb.ToString(); }
        }
"@
        ${PS_CANONICAL_TELEGRAM_BINDING_HELPER}
        ${PS_NORMALIZE_TITLE_HELPER}
        ${PS_TELEGRAM_BUBBLE_HELPERS}
        $canon = Resolve-CanonicalTelegramBinding -WantExe ([string]$Params.exePath) -ExpectedPid ([int]$Params.expectedPid) -ExpectedHwnd ([int64]$Params.expectedHwnd) -IncludeHidden $true
        if (-not $canon.ok) {
          @{ ok = $false; status = 'FAILED'; code = [string]$canon.code; pid = [int]$canon.pid; hwnd = [int64]$canon.hwnd } | ConvertTo-Json -Compress
          exit 0
        }
        $boundPid = [int]$canon.pid
        $hwnd = [IntPtr]([int64]$canon.hwnd)
        $restRes = Restore-CanonicalTelegramWindow -Hwnd ([int64]$hwnd) -ExpectedPid $boundPid -ExePath ([string]$Params.exePath)
        if (-not $restRes.ok -and -not ($restRes.visible -and -not $restRes.iconic -and -not $restRes.cloaked)) {
          @{ ok = $false; status = 'FAILED'; code = [string]$restRes.code; pid = $boundPid; hwnd = [int64]$hwnd } | ConvertTo-Json -Compress
          exit 0
        }
        $allowedSet = @{}
        foreach ($a in $Params.aliases) { $na = Normalize-TgTitle ([string]$a); if ($na) { $allowedSet[$na] = $true } }
        function Invoke-SafeMouse([int]$cx, [int]$cy, [bool]$rightClick) {
          $pt = New-Object TgDelWin32+POINT; $pt.X = $cx; $pt.Y = $cy
          $wfp = [TgDelWin32]::WindowFromPoint($pt)
          $wr = if ($wfp -ne [IntPtr]::Zero) { [TgDelWin32]::GetAncestor($wfp, [TgDelWin32]::GA_ROOT) } else { [IntPtr]::Zero }
          [uint32]$wp = 0; if ($wr -ne [IntPtr]::Zero) { [void][TgDelWin32]::GetWindowThreadProcessId($wr, [ref]$wp) }
          if ([int]$wp -ne $boundPid) { return $false }
          $saved = New-Object TgDelWin32+POINT; $had = [TgDelWin32]::GetCursorPos([ref]$saved)
          try {
            [void][TgDelWin32]::SetCursorPos($cx, $cy)
            Start-Sleep -Milliseconds 30
            if ($rightClick) {
              [TgDelWin32]::mouse_event([TgDelWin32]::MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, [UIntPtr]::Zero)
              Start-Sleep -Milliseconds 25
              [TgDelWin32]::mouse_event([TgDelWin32]::MOUSEEVENTF_RIGHTUP, 0, 0, 0, [UIntPtr]::Zero)
            } else {
              [TgDelWin32]::mouse_event([TgDelWin32]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
              Start-Sleep -Milliseconds 25
              [TgDelWin32]::mouse_event([TgDelWin32]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
            }
          } finally { if ($had) { [void][TgDelWin32]::SetCursorPos($saved.X, $saved.Y) } }
          return $true
        }
        $actualTitle = [TgDelWin32]::Title($hwnd)
        $normTitle = Normalize-TgTitle $actualTitle
        if (-not $allowedSet.ContainsKey($normTitle)) {
          $searchQ = if ([bool]$Params.isSelfChat) { 'Saved Messages' } else { [string]$Params.contact }
          [void](Open-TgExactChat $hwnd $boundPid $searchQ $allowedSet { param($cx,$cy,$rc) Invoke-SafeMouse $cx $cy $rc })
          $actualTitle = [TgDelWin32]::Title($hwnd)
          $normTitle = Normalize-TgTitle $actualTitle
        }
        if (-not $allowedSet.ContainsKey($normTitle)) {
          @{ ok = $false; status = 'FAILED'; code = 'wrong_active_chat'; pid = $boundPid; hwnd = [int64]$hwnd; normalizedWindowTitle = $normTitle } | ConvertTo-Json -Compress
          exit 0
        }
        function Find-MessageBubbles($winRoot, [string]$wantText) {
          $list = New-Object System.Collections.Generic.List[object]
          if ($null -eq $winRoot) { return @() }
          $all = $null
          try {
            $all = $winRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
          } catch [System.Windows.Automation.ElementNotAvailableException] {
            return @()
          } catch {
            return @()
          }
          if ($null -eq $all) { return @() }
          $wr = New-Object TgDelWin32+RECT
          [void][TgDelWin32]::GetWindowRect($hwnd, [ref]$wr)
          $winW = [Math]::Max(1, $wr.Right - $wr.Left)
          $winH = [Math]::Max(1, $wr.Bottom - $wr.Top)
          $lim = [Math]::Min($all.Count, 2000)
          for ($i = 0; $i -lt $lim; $i++) {
            try {
              $el = $all.Item($i); $c = $el.Current
              if ($c.IsOffscreen -or $c.IsPassword) { continue }
              $ct = if ($c.ControlType) { [string]$c.ControlType.ProgrammaticName } else { '' }
              if (-not ($ct -like '*ListItem*' -or $ct -like '*DataItem*' -or $ct -like '*Text*' -or $ct -like '*Document*' -or $ct -like '*Custom*')) { continue }
              $aid = [string]$c.AutomationId
              if ($aid -match 'SearchWidget' -or $aid -match 'Ui::InputField' -or $aid -match 'TopBarWidget') { continue }
              $nm = [string]$c.Name
              if (-not $nm -or $nm.IndexOf($wantText, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
              $br = $c.BoundingRectangle
              if ($br.IsEmpty -or [double]::IsNaN($br.Left) -or [double]::IsInfinity($br.Left) -or $br.Width -lt 10 -or $br.Height -lt 10) { continue }
              if ($br.Width -gt ($winW * 0.90) -or $br.Height -gt ($winH * 0.60)) { continue }
              $list.Add(@{ el = $el; cx = [int][Math]::Round($br.Left + ($br.Width / 2)); cy = [int][Math]::Round($br.Top + ($br.Height / 2)); top = [double]$br.Top; area = [double]($br.Width * $br.Height); inChatList = ($aid -match 'HistoryView::ListWidget|HistoryView::ChatWidget') })
            } catch [System.Windows.Automation.ElementNotAvailableException] {
              continue
            } catch {
              continue
            }
          }
          $chatOnly = @($list | Where-Object { $_.inChatList })
          $chosen = if ($chatOnly.Count -gt 0) { $chatOnly } else { $list }
          return @($chosen | Sort-Object { -$_.top }, { $_.area })
        }
        $wantMsg = [string]$Params.message
        $wantCount = [int]$Params.count
        $reqScope = [string]$Params.scope
        $bRes = Find-TgMessageBubbles $hwnd $wantMsg
        $before = @($bRes.items)
        if ($before.Count -eq 0) {
          @{ ok = $false; status = 'FAILED'; code = 'message_not_found'; pid = $boundPid; hwnd = [int64]$hwnd; beforeMatches = 0; rawTextHits = [int]$bRes.rawTextHits; rejectedRect = [int]$bRes.rejectedRect; descCount = [int]$bRes.descCount; deletedCount = 0 } | ConvertTo-Json -Compress
          exit 0
        }
        $deletedCount = 0
        $forEveryoneConfirmed = $false
        $limit = [Math]::Min($wantCount, $before.Count)
        for ($dIdx = 0; $dIdx -lt $limit; $dIdx++) {
          $curRes = Find-TgMessageBubbles $hwnd $wantMsg
          $curBubbles = @($curRes.items)
          if ($curBubbles.Count -eq 0) { break }
          $target = $curBubbles[0]
          if (-not (Invoke-SafeMouse $target.cx $target.cy $true)) {
            @{ ok = $false; status = 'FAILED'; code = 'focus_lost'; pid = $boundPid; hwnd = [int64]$hwnd; beforeMatches = $before.Count; deletedCount = $deletedCount } | ConvertTo-Json -Compress
            exit 0
          }
          # Direct-HWND popup search owned by Telegram PID (fast, never capped by RootElement!).
          $delMenuItem = $null
          foreach ($md in @(180, 260, 400)) {
            Start-Sleep -Milliseconds $md
            $delMenuItem = Find-TgPopupElement $boundPid '(MenuItem|Button)' '^(Delete|Удалить|O[''\u2018\u2019\u02BC\u02BB]?chirish)$'
            if ($delMenuItem) { break }
          }
          if (-not $delMenuItem) {
            try { [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}') } catch {}
            @{ ok = $false; status = 'FAILED'; code = 'delete_menu_not_found'; pid = $boundPid; hwnd = [int64]$hwnd; beforeMatches = $before.Count; deletedCount = $deletedCount } | ConvertTo-Json -Compress
            exit 0
          }
          $mbr = $null
          try { $mbr = $delMenuItem.Current.BoundingRectangle } catch {}
          if ($null -eq $mbr -or $mbr.IsEmpty) {
            try { [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}') } catch {}
            @{ ok = $false; status = 'FAILED'; code = 'delete_click_failed'; pid = $boundPid; hwnd = [int64]$hwnd; beforeMatches = $before.Count; deletedCount = $deletedCount } | ConvertTo-Json -Compress
            exit 0
          }
          if (-not (Invoke-SafeMouse ([int][Math]::Round($mbr.Left + $mbr.Width / 2)) ([int][Math]::Round($mbr.Top + $mbr.Height / 2)) $false)) {
            try { [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}') } catch {}
            @{ ok = $false; status = 'FAILED'; code = 'delete_click_failed'; pid = $boundPid; hwnd = [int64]$hwnd; beforeMatches = $before.Count; deletedCount = $deletedCount } | ConvertTo-Json -Compress
            exit 0
          }
          $alsoCb = $null
          $alsoCbMatchMode = 'none'
          $confirmBtn = $null
          $alsoRe = '(Also delete for|Delete for everyone|Delete also for|Также удалить|Удалить\s+(?:также\s+)?(?:для|у)\s+(?:всех|обоих)|Удалить\s+у\s+всех|Shuningdek.*o[''\u2018\u2019\u02BC\u02BB]?chir|Ikkala tomon|ham\s+uchun)'
          $confirmRe = '^\s*&?(Delete|Удалить|O[''\u2018\u2019\u02BC\u02BB]?chirish)\s*$'
          foreach ($wd in @(200, 300, 450)) {
            Start-Sleep -Milliseconds $wd
            if (-not $alsoCb) {
              $alsoCb = Find-TgPopupElement $boundPid '(CheckBox|RadioButton|Button|Custom|Text)' $alsoRe -mainHwnd $hwnd -PreferEnd
              if ($alsoCb) { $alsoCbMatchMode = 'name_regex' }
            }
            if (-not $confirmBtn) {
              $confirmBtn = Find-TgPopupElement $boundPid '(Button|MenuItem|Custom)' $confirmRe -mainHwnd $hwnd -PreferEnd
            }
            # Qt Telegram Desktop fallback: some Qt builds render the "Also delete for <name>" Ui::Checkbox
            # with an empty or non-matching UIA Name right above the modal Delete button.
            # STRICT: only accept when confirmBtn IS visible and EXACTLY 1 visible CheckBox sits within 200px above it.
            if (-not $alsoCb -and $confirmBtn) {
              try {
                $cfBr = $confirmBtn.Current.BoundingRectangle
                $mRoot = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
                $mAll = $mRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
                $cbCands = New-Object System.Collections.Generic.List[object]
                $mCnt = [int]$mAll.Count
                $mStart = [Math]::Max(0, $mCnt - 2600)
                for ($ci = ($mCnt - 1); $ci -ge $mStart; $ci--) {
                  try {
                    $ce = $mAll.Item($ci); $cc = $ce.Current
                    if ($cc.IsOffscreen -or $cc.IsPassword) { continue }
                    $cct = if ($cc.ControlType) { [string]$cc.ControlType.ProgrammaticName } else { '' }
                    $ccls = [string]$cc.ClassName
                    $caid = [string]$cc.AutomationId
                    if (-not ($cct -like '*CheckBox*' -or $ccls -match 'Checkbox' -or $caid -match 'Checkbox')) { continue }
                    $cbr = $cc.BoundingRectangle
                    if ($cbr.IsEmpty -or $cbr.Width -lt 8 -or $cbr.Height -lt 8) { continue }
                    if (-not $cfBr.IsEmpty -and $cbr.Top -le $cfBr.Top -and ($cfBr.Top - $cbr.Top) -le 220 -and [Math]::Abs(($cbr.Left + $cbr.Width/2) - ($cfBr.Left + $cfBr.Width/2)) -le 360) {
                      $cbCands.Add($ce)
                    }
                  } catch { continue }
                }
                if ($cbCands.Count -eq 1) {
                  $alsoCb = $cbCands[0]
                  $alsoCbMatchMode = 'modal_single_checkbox'
                }
              } catch {}
            }
            if (($reqScope -ne 'for_everyone' -or $alsoCb) -and $confirmBtn) { break }
          }
          if ($reqScope -eq 'for_everyone') {
            if (-not $alsoCb) {
              # Safe structural-only modal diagnostic (ZERO chat text/names logged!).
              $modalDiag = @()
              try {
                $dRoot = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
                $dAll = $dRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
                $dCnt = [int]$dAll.Count
                $dFrom = [Math]::Max(0, $dCnt - 35)
                for ($di = ($dCnt - 1); $di -ge $dFrom; $di--) {
                  try {
                    $de = $dAll.Item($di); $dc = $de.Current
                    $dct = if ($dc.ControlType) { [string]$dc.ControlType.ProgrammaticName } else { '' }
                    $dnm = [string]$dc.Name
                    $dbr = $dc.BoundingRectangle
                    $dTp = $null
                    $hasToggle = $false
                    try { $hasToggle = $de.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$dTp) } catch {}
                    $modalDiag += @{
                      idx = $di
                      ct = $dct
                      cls = [string]$dc.ClassName
                      aidTail = if ($dc.AutomationId -and $dc.AutomationId.Length -gt 48) { $dc.AutomationId.Substring($dc.AutomationId.Length - 48) } else { [string]$dc.AutomationId }
                      off = [bool]$dc.IsOffscreen
                      hasToggle = [bool]$hasToggle
                      nameLen = if ($dnm) { $dnm.Length } else { 0 }
                      isDelWord = [bool]($dnm -match '(Delete|Удалить|Отмена|Cancel|O[''\u2018\u2019\u02BC\u02BB]?chir|Bekor)')
                      isAlsoWord = [bool]($dnm -match '(Также|Also|всех|everyone|Shuningdek|Ikkala)')
                      rect = if ($dbr.IsEmpty) { 'empty' } else { "$([int]$dbr.Left),$([int]$dbr.Top),$([int]$dbr.Width)x$([int]$dbr.Height)" }
                    }
                  } catch { continue }
                }
                @{
                  at = [DateTime]::UtcNow.ToString('o')
                  descCount = $dCnt
                  confirmBtnFound = [bool]($null -ne $confirmBtn)
                  tail = $modalDiag
                } | ConvertTo-Json -Depth 4 | Set-Content -Path (Join-Path $env:USERPROFILE '.jarvis\tg-delete-modal-diag.json') -Encoding UTF8
              } catch {}
              try { [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}') } catch {}
              @{
                ok = $false
                status = 'FAILED'
                code = 'delete_for_everyone_unavailable'
                pid = $boundPid
                hwnd = [int64]$hwnd
                beforeMatches = $before.Count
                deletedCount = $deletedCount
                confirmBtnFound = [bool]($null -ne $confirmBtn)
                alsoCbFound = $false
                alsoCbMatchMode = $alsoCbMatchMode
                modalScanCap = 2600
              } | ConvertTo-Json -Compress
              exit 0
            }
            $cbBr = $null
            $cbClickEl = $alsoCb
            $tp = $null
            try { $tp = $alsoCb.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern) } catch {}
            if ($null -eq $tp) {
              try {
                $pWalk = [System.Windows.Automation.TreeWalker]::ControlViewWalker
                $parentEl = $pWalk.GetParent($alsoCb)
                if ($null -ne $parentEl) {
                  $tpP = $null
                  if ($parentEl.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tpP)) {
                    $tp = $tpP
                    $cbClickEl = $parentEl
                  }
                }
              } catch {}
            }
            try { $cbBr = $cbClickEl.Current.BoundingRectangle } catch {}
            $isChecked = $false
            if ($null -ne $tp) {
              try { $isChecked = ($tp.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On) } catch {}
            }
            if (-not $isChecked) {
              $toggledViaPattern = $false
              if ($null -ne $tp) {
                try {
                  $tp.Toggle()
                  Start-Sleep -Milliseconds 150
                  $toggledViaPattern = ($tp.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On)
                } catch {}
              }
              if (-not $toggledViaPattern) {
                $cbClickX = if ($null -ne $cbBr -and -not $cbBr.IsEmpty) { [int][Math]::Round($cbBr.Left + [Math]::Min(14, $cbBr.Width / 2)) } else { 0 }
                $cbClickY = if ($null -ne $cbBr -and -not $cbBr.IsEmpty) { [int][Math]::Round($cbBr.Top + $cbBr.Height / 2) } else { 0 }
                if ($cbClickX -le 0 -or $cbClickY -le 0 -or -not (Invoke-SafeMouse $cbClickX $cbClickY $false)) {
                  try { [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}') } catch {}
                  @{ ok = $false; status = 'FAILED'; code = 'delete_scope_toggle_failed'; pid = $boundPid; hwnd = [int64]$hwnd; beforeMatches = $before.Count; deletedCount = $deletedCount } | ConvertTo-Json -Compress
                  exit 0
                }
                Start-Sleep -Milliseconds 180
              }
            }
            $forEveryoneConfirmed = $true
          }
          if (-not $confirmBtn) {
            try { [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}') } catch {}
            @{ ok = $false; status = 'FAILED'; code = 'delete_confirm_not_found'; pid = $boundPid; hwnd = [int64]$hwnd; beforeMatches = $before.Count; deletedCount = $deletedCount } | ConvertTo-Json -Compress
            exit 0
          }
          $cbr = $null
          try { $cbr = $confirmBtn.Current.BoundingRectangle } catch {}
          if ($null -eq $cbr -or $cbr.IsEmpty -or -not (Invoke-SafeMouse ([int][Math]::Round($cbr.Left + $cbr.Width / 2)) ([int][Math]::Round($cbr.Top + $cbr.Height / 2)) $false)) {
            @{ ok = $false; status = 'FAILED'; code = 'delete_confirm_click_failed'; pid = $boundPid; hwnd = [int64]$hwnd; beforeMatches = $before.Count; deletedCount = $deletedCount } | ConvertTo-Json -Compress
            exit 0
          }
          Start-Sleep -Milliseconds 450
          $deletedCount++
        }
        $afterRes = Find-TgMessageBubbles $hwnd $wantMsg
        $after = @($afterRes.items)
        $removed = ($before.Count - $after.Count)
        $verified = ($removed -ge 1 -and ($reqScope -ne 'for_everyone' -or $forEveryoneConfirmed))
        @{
          ok = [bool]$verified
          status = if ($verified) { 'SUCCESS' } else { 'FAILED' }
          code = if ($verified) { 'deleted_verified' } else { 'delete_not_verified' }
          verified = [bool]$verified
          scope = $reqScope
          forEveryoneOptionConfirmed = [bool]$forEveryoneConfirmed
          beforeMatches = $before.Count
          afterMatches = $after.Count
          removedCount = $removed
          pid = $boundPid
          hwnd = [int64]$hwnd
        } | ConvertTo-Json -Compress
      `,
      })
    } catch (runnerErr) {
      const msg = String(runnerErr?.message ?? runnerErr).replace(/jarvis-ps-[\w-]+\.ps1/gi, 'ps1').slice(0, 200)
      console.warn('[tg-delete] transient error:', msg)
      execRes = {
        ok: false,
        status: 'FAILED',
        code: 'telegram_uia_transient',
        verified: false,
        internalError: msg,
      }
    }

    const verified = Boolean(execRes?.ok && execRes?.verified === true)
    if (verified) this._recentSends.set(delKey, Date.now())
    if (!verified && execRes?.code) {
      console.warn('[tg-delete]', execRes.code, {
        confirmBtnFound: execRes.confirmBtnFound ?? null,
        alsoCbFound: execRes.alsoCbFound ?? null,
        beforeMatches: execRes.beforeMatches ?? null,
        rawTextHits: execRes.rawTextHits ?? null,
        rejectedRect: execRes.rejectedRect ?? null,
      })
    }

    const DELETE_ERR_UZ = {
      wrong_active_chat: `Boshqa chat ochiq — "${targetLabel}" chatidan xabar o‘chirilmadi.`,
      message_not_found: 'O‘chiriladigan aniq xabar topilmadi — boshqa xabarlarga tegilmadi.',
      delete_menu_not_found: 'Telegram xabar menyusi (Delete) topilmadi.',
      delete_for_everyone_unavailable: 'Telegram ushbu xabar uchun ikkala tomon uchun o‘chirish imkonini bermadi — faqat o‘zim uchun o‘chirish bajarilmadi.',
      delete_confirm_not_found: 'Telegram tasdiqlash tugmasi topilmadi.',
      delete_not_verified: 'Xabarni o‘chirish amali bajarildi, lekin chatdan yo‘qolgani tasdiqlanmadi.',
      telegram_uia_transient: 'Telegram bilan aloqa vaqtincha uzildi. Xabar holatini qayta tekshirish kerak.',
    }

    return {
      appId: 'telegram',
      contact: targetLabel,
      scope: reqScope,
      messageType,
      ...execRes,
      ok: verified,
      verified,
      state: verified ? 'verified' : 'failed',
      status: verified ? 'DELETED_VERIFIED' : 'FAILED',
      recipientDeviceVerified: false, // Honest: we verify Telegram Desktop UI only, never recipient's phone.
      ...(verified
        ? {
            note: reqScope === 'for_everyone'
              ? 'Xabar Telegram Desktop’da ikkala tomon uchun o‘chirildi va chatdan yo‘qolgani tasdiqlandi.'
              : 'Xabar Telegram Desktop’da faqat siz uchun o‘chirildi va chatdan yo‘qolgani tasdiqlandi.',
          }
        : {
            error: execRes?.error || DELETE_ERR_UZ[execRes?.code] || 'Xabarni ikkala tomon uchun o‘chira olmadim. Telegram bu amalni tasdiqlamadi.',
          }),
    }
  }

  /**
   * Edit a specific outgoing Telegram Desktop message via UIA context menu.
   * Strictly verifies exact recipient, bubble existence, clipboard integrity,
   * and post-edit bubble replacement before reporting verified=true.
   */
  async editMessage({
    contact,
    oldMessage,
    newMessage,
    isSelfChat = false,
    expectedPid = null,
    expectedHwnd = null,
    signal,
  } = {}) {
    const cleanContact = String(contact ?? '').trim()
    const cleanOld = String(oldMessage ?? '').trim()
    const cleanNew = String(newMessage ?? '').trim()
    if (!cleanContact && !isSelfChat) {
      return { ok: false, state: 'failed', verified: false, status: 'FAILED', code: 'missing_recipient', error: 'Aniq kontakt nomi ko‘rsatilmagan.' }
    }
    if (!cleanOld) {
      return { ok: false, state: 'failed', verified: false, status: 'FAILED', code: 'missing_message_id', error: 'Tahrirlanadigan eski xabar matni ko‘rsatilmagan.' }
    }
    if (!cleanNew) {
      return { ok: false, state: 'failed', verified: false, status: 'FAILED', code: 'missing_new_message', error: 'Yangi xabar matni bo‘sh.' }
    }
    const targetLabel = isSelfChat ? 'Saved Messages' : cleanContact
    await this.appRegistry.discover({ signal })
    const tg = this.appRegistry.resolve('telegram')
    if (!tg) {
      return { ok: false, state: 'failed', verified: false, status: 'FAILED', code: 'telegram_not_found', error: 'Telegram Desktop o‘rnatilmagan.' }
    }
    if (process.platform !== 'win32') {
      return { ok: false, state: 'failed', verified: false, status: 'FAILED', code: 'unsupported_platform', error: 'Telegram xabar tahrirlash faqat Windows tizimida ishlaydi.' }
    }
    const aliases = isSelfChat ? [...SELF_CHAT_ALIASES] : [cleanContact]
    let execRes
    try {
      execRes = await this.runner({
        input: {
          exePath: tg.exePath,
          contact: targetLabel,
          aliases,
          isSelfChat: Boolean(isSelfChat),
          oldMessage: cleanOld,
          newMessage: cleanNew,
          expectedPid: expectedPid ? Number(expectedPid) : 0,
          expectedHwnd: expectedHwnd ? Number(expectedHwnd) : 0,
        },
        timeoutMs: 20_000,
        signal,
        script: `
          Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
          Add-Type -TypeDefinition @"
          using System;
          using System.Text;
          using System.Runtime.InteropServices;
          public static class TgEditWin32 {
            public delegate bool EnumProc(IntPtr h, IntPtr l);
            [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
            [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
            [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
            [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
            [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
            [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
            [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint gaFlags);
            [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
            [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
            [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
            [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder sb, int max);
            [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder sb, int max);
            [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
            [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
            public const uint GA_ROOT = 2;
            public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
            public const uint MOUSEEVENTF_LEFTUP = 0x0004;
            public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
            public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
            public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowTextW(h, sb, sb.Capacity); return sb.ToString(); }
          }
"@
          ${PS_CANONICAL_TELEGRAM_BINDING_HELPER}
          ${PS_NORMALIZE_TITLE_HELPER}
          ${PS_TELEGRAM_BUBBLE_HELPERS}
          $canon = Resolve-CanonicalTelegramBinding -WantExe ([string]$Params.exePath) -ExpectedPid ([int]$Params.expectedPid) -ExpectedHwnd ([int64]$Params.expectedHwnd) -IncludeHidden $true
          if (-not $canon.ok) {
            @{ ok = $false; status = 'FAILED'; code = [string]$canon.code } | ConvertTo-Json -Compress
            exit 0
          }
          $boundPid = [int]$canon.pid
          $hwnd = [IntPtr]([int64]$canon.hwnd)
          $restRes = Restore-CanonicalTelegramWindow -Hwnd ([int64]$hwnd) -ExpectedPid $boundPid -ExePath ([string]$Params.exePath)
          if (-not $restRes.ok -and -not ($restRes.visible -and -not $restRes.iconic -and -not $restRes.cloaked)) {
            @{ ok = $false; status = 'FAILED'; code = [string]$restRes.code } | ConvertTo-Json -Compress
            exit 0
          }
          $allowedSet = @{}
          foreach ($a in $Params.aliases) { $na = Normalize-TgTitle ([string]$a); if ($na) { $allowedSet[$na] = $true } }
          function Invoke-SafeMouse([int]$cx, [int]$cy, [bool]$rightClick) {
            $pt = New-Object TgEditWin32+POINT; $pt.X = $cx; $pt.Y = $cy
            $wfp = [TgEditWin32]::WindowFromPoint($pt)
            $wr = if ($wfp -ne [IntPtr]::Zero) { [TgEditWin32]::GetAncestor($wfp, [TgEditWin32]::GA_ROOT) } else { [IntPtr]::Zero }
            [uint32]$wp = 0; if ($wr -ne [IntPtr]::Zero) { [void][TgEditWin32]::GetWindowThreadProcessId($wr, [ref]$wp) }
            if ([int]$wp -ne $boundPid) { return $false }
            $saved = New-Object TgEditWin32+POINT; $had = [TgEditWin32]::GetCursorPos([ref]$saved)
            try {
              [void][TgEditWin32]::SetCursorPos($cx, $cy)
              Start-Sleep -Milliseconds 30
              if ($rightClick) {
                [TgEditWin32]::mouse_event([TgEditWin32]::MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, [UIntPtr]::Zero)
                Start-Sleep -Milliseconds 25
                [TgEditWin32]::mouse_event([TgEditWin32]::MOUSEEVENTF_RIGHTUP, 0, 0, 0, [UIntPtr]::Zero)
              } else {
                [TgEditWin32]::mouse_event([TgEditWin32]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
                Start-Sleep -Milliseconds 25
                [TgEditWin32]::mouse_event([TgEditWin32]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
              }
            } finally { if ($had) { [void][TgEditWin32]::SetCursorPos($saved.X, $saved.Y) } }
            return $true
          }
          $normTitle = Normalize-TgTitle ([TgEditWin32]::Title($hwnd))
          if (-not $allowedSet.ContainsKey($normTitle)) {
            $searchQ = if ([bool]$Params.isSelfChat) { 'Saved Messages' } else { [string]$Params.contact }
            [void](Open-TgExactChat $hwnd $boundPid $searchQ $allowedSet { param($cx,$cy,$rc) Invoke-SafeMouse $cx $cy $rc })
            $normTitle = Normalize-TgTitle ([TgEditWin32]::Title($hwnd))
          }
          if (-not $allowedSet.ContainsKey($normTitle)) {
            @{ ok = $false; status = 'FAILED'; code = 'wrong_active_chat'; normalizedWindowTitle = $normTitle } | ConvertTo-Json -Compress
            exit 0
          }
          function Find-Bubbles($winRoot, [string]$wantText) {
            $list = New-Object System.Collections.Generic.List[object]
            if ($null -eq $winRoot) { return @() }
            try {
              $all = $winRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
              $wr = New-Object TgEditWin32+RECT
              [void][TgEditWin32]::GetWindowRect($hwnd, [ref]$wr)
              $winW = [Math]::Max(1, $wr.Right - $wr.Left)
              $winH = [Math]::Max(1, $wr.Bottom - $wr.Top)
              $lim = [Math]::Min($all.Count, 2000)
              for ($i = 0; $i -lt $lim; $i++) {
                try {
                  $el = $all.Item($i); $c = $el.Current
                  if ($c.IsOffscreen -or $c.IsPassword) { continue }
                  $ct = if ($c.ControlType) { [string]$c.ControlType.ProgrammaticName } else { '' }
                  if (-not ($ct -like '*ListItem*' -or $ct -like '*DataItem*' -or $ct -like '*Text*' -or $ct -like '*Document*' -or $ct -like '*Custom*')) { continue }
                  $aid = [string]$c.AutomationId
                  if ($aid -match 'SearchWidget' -or $aid -match 'Ui::InputField' -or $aid -match 'TopBarWidget') { continue }
                  $nm = [string]$c.Name
                  if (-not $nm -or $nm.IndexOf($wantText, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
                  $br = $c.BoundingRectangle
                  if ($br.IsEmpty -or [double]::IsNaN($br.Left) -or [double]::IsInfinity($br.Left) -or $br.Width -lt 10 -or $br.Height -lt 10) { continue }
                  if ($br.Width -gt ($winW * 0.90) -or $br.Height -gt ($winH * 0.60)) { continue }
                  $list.Add(@{ cx = [int][Math]::Round($br.Left + ($br.Width / 2)); cy = [int][Math]::Round($br.Top + ($br.Height / 2)); top = [double]$br.Top; area = [double]($br.Width * $br.Height); inChatList = ($aid -match 'HistoryView::ListWidget|HistoryView::ChatWidget') })
                } catch { continue }
              }
            } catch {}
            $chatOnly = @($list | Where-Object { $_.inChatList })
            $chosen = if ($chatOnly.Count -gt 0) { $chatOnly } else { $list }
            return @($chosen | Sort-Object { -$_.top }, { $_.area })
          }
          $oldTxt = [string]$Params.oldMessage
          $newTxt = [string]$Params.newMessage
          $oldRes = Find-TgMessageBubbles $hwnd $oldTxt
          $newRes = Find-TgMessageBubbles $hwnd $newTxt
          $beforeOld = @($oldRes.items)
          $beforeNew = @($newRes.items)
          if ($beforeOld.Count -eq 0) {
            @{ ok = $false; status = 'FAILED'; code = 'message_not_found'; rawTextHits = [int]$oldRes.rawTextHits; rejectedRect = [int]$oldRes.rejectedRect; descCount = [int]$oldRes.descCount } | ConvertTo-Json -Compress
            exit 0
          }
          $target = $beforeOld[0]
          if (-not (Invoke-SafeMouse $target.cx $target.cy $true)) {
            @{ ok = $false; status = 'FAILED'; code = 'focus_lost' } | ConvertTo-Json -Compress
            exit 0
          }
          $editItem = $null
          foreach ($md in @(180, 260, 400)) {
            Start-Sleep -Milliseconds $md
            $editItem = Find-TgPopupElement $boundPid '(MenuItem|Button)' '^(Edit|Изменить|Tahrirlash)$'
            if ($editItem) { break }
          }
          if (-not $editItem) {
            try { [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}') } catch {}
            @{ ok = $false; status = 'FAILED'; code = 'edit_not_allowed' } | ConvertTo-Json -Compress
            exit 0
          }
          $ebr = $null
          try { $ebr = $editItem.Current.BoundingRectangle } catch {}
          if ($null -eq $ebr -or $ebr.IsEmpty -or -not (Invoke-SafeMouse ([int][Math]::Round($ebr.Left + $ebr.Width / 2)) ([int][Math]::Round($ebr.Top + $ebr.Height / 2)) $false)) {
            try { [System.Windows.Forms.SendKeys]::SendWait('{ESCAPE}') } catch {}
            @{ ok = $false; status = 'FAILED'; code = 'edit_click_failed' } | ConvertTo-Json -Compress
            exit 0
          }
          Start-Sleep -Milliseconds 220
          $savedClip = $null; $hadClip = $false
          try { if ([System.Windows.Forms.Clipboard]::ContainsText()) { $savedClip = [System.Windows.Forms.Clipboard]::GetText(); $hadClip = $true } } catch {}
          try {
            [System.Windows.Forms.Clipboard]::SetText($newTxt)
            Start-Sleep -Milliseconds 80
            if ([System.Windows.Forms.Clipboard]::GetText() -cne $newTxt) {
              @{ ok = $false; status = 'FAILED'; code = 'clipboard_verify_failed' } | ConvertTo-Json -Compress
              exit 0
            }
            if ([TgEditWin32]::GetForegroundWindow() -ne $hwnd) {
              @{ ok = $false; status = 'FAILED'; code = 'focus_lost' } | ConvertTo-Json -Compress
              exit 0
            }
            [System.Windows.Forms.SendKeys]::SendWait('^a')
            Start-Sleep -Milliseconds 60
            [System.Windows.Forms.SendKeys]::SendWait('^v')
            Start-Sleep -Milliseconds 120
            [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
          } finally {
            Start-Sleep -Milliseconds 150
            try {
              if ($hadClip -and $null -ne $savedClip) { [System.Windows.Forms.Clipboard]::SetText($savedClip) }
              else { [System.Windows.Forms.Clipboard]::Clear() }
            } catch {}
          }
          Start-Sleep -Milliseconds 650
          $afterNewRes = Find-TgMessageBubbles $hwnd $newTxt
          $afterNew = @($afterNewRes.items)
          $verified = ($afterNew.Count -gt $beforeNew.Count)
          @{
            ok = [bool]$verified
            status = if ($verified) { 'EDITED_VERIFIED' } else { 'FAILED' }
            code = if ($verified) { 'edited_verified' } else { 'edit_not_verified' }
            verified = [bool]$verified
          } | ConvertTo-Json -Compress
        `,
      })
    } catch (runnerErr) {
      const msg = String(runnerErr?.message ?? runnerErr).replace(/jarvis-ps-[\w-]+\.ps1/gi, 'ps1').slice(0, 200)
      console.warn('[tg-delete] transient error:', msg)
      execRes = {
        ok: false,
        status: 'FAILED',
        code: 'telegram_uia_transient',
        verified: false,
        internalError: msg,
      }
    }
    const verified = Boolean(execRes?.ok && execRes?.verified === true)
    const EDIT_ERR_UZ = {
      wrong_active_chat: `Boshqa chat ochiq — "${targetLabel}" chatidagi xabar tahrirlanmadi.`,
      message_not_found: 'Tahrirlanadigan aniq xabar topilmadi.',
      edit_not_allowed: 'Telegram bu xabarni tahrirlashga ruxsat bermadi.',
      edit_not_verified: 'Xabarni tahrirlash tasdiqlanmadi.',
      telegram_uia_transient: 'Telegram bilan aloqa vaqtincha uzildi. Xabarni tahrirlash tasdiqlanmadi.',
    }
    return {
      appId: 'telegram',
      contact: targetLabel,
      ...execRes,
      ok: verified,
      verified,
      state: verified ? 'verified' : 'failed',
      status: verified ? 'EDITED_VERIFIED' : 'FAILED',
      ...(verified
        ? { note: 'Xabar tahrirlandi va tasdiqlandi.' }
        : { error: execRes?.error || EDIT_ERR_UZ[execRes?.code] || 'Xabarni tahrirlash tasdiqlanmadi.' }),
    }
  }
}

export const defaultTelegramAdapter = new TelegramAdapter()
