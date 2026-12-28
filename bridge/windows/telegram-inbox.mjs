/**
 * Real read-only Telegram Desktop incoming/unread checker.
 *
 * Uses TWO sanctioned, zero-dependency Windows signals (NO tdata hacking, NO API keys):
 *   1. Windows Action Center Toast Notifications (`UserNotificationListener`) —
 *      reads active Telegram sender name, message preview (OTP-redacted), and timestamp
 *      even when Telegram is minimized to tray or closed. Never dismisses notifications!
 *   2. Live Telegram Desktop native window title (`GetWindowTextW` via canonical binding) —
 *      extracts the exact unread badge count `(N)` when Telegram is running.
 *
 * Leaves `bridge/windows/telegram-adapter.mjs` completely untouched.
 */

import { runWindowsScript } from './native-runner.mjs'
import { PS_CANONICAL_TELEGRAM_BINDING_HELPER } from './telegram-binding.mjs'
import { redactOtpCodes } from '../gmail/gmail-codec.mjs'
import { checkTelegramInboxMtproto } from '../telegram/telegram-mtproto.mjs'

export function extractUnreadBadgeCount(windowTitle = '') {
  const clean = String(windowTitle ?? '').replace(/[\u200E\u200F\u202A-\u202E\uFEFF]/g, '').trim()
  if (!clean) return null
  const m = /(?:[\-\u2013\u2014]\s*)?\((\d+)\)\s*$/.exec(clean)
  if (!m) return null
  const n = Number(m[1])
  return Number.isInteger(n) && n >= 0 ? n : null
}

const PS_TELEGRAM_INBOX_SCRIPT = String.raw`
${PS_CANONICAL_TELEGRAM_BINDING_HELPER}

function Emit-Inbox($obj) {
  $obj | ConvertTo-Json -Depth 5 -Compress
  exit 0
}

$tgRunning = $false
$unreadBadge = $null
$windowTitle = ''
$procs = Get-Process Telegram -ErrorAction SilentlyContinue
if ($procs) {
  $tgRunning = $true
  try {
    $bind = Resolve-CanonicalTelegramBinding
    if ($bind.hwnd -ne 0) {
      $windowTitle = [TgCanonWin32]::Title([IntPtr]([long]$bind.hwnd))
    } elseif ($bind.windowTitle) {
      $windowTitle = [string]$bind.windowTitle
    }
  } catch {}
}

$notifAccess = 'Unavailable'
$notifications = @()
$notifError = ''

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation' + [char]96 + '1'
  })[0]
  function Await-WinRt($op, $resultType) {
    $m = $asTaskGeneric.MakeGenericMethod($resultType)
    $t = $m.Invoke($null, @($op))
    $t.Wait(5000) | Out-Null
    return $t.Result
  }
  [void][Windows.UI.Notifications.Management.UserNotificationListener, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.UI.Notifications.NotificationKinds, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.UI.Notifications.UserNotification, Windows.UI.Notifications, ContentType = WindowsRuntime]

  $listener = [Windows.UI.Notifications.Management.UserNotificationListener]::Current
  $notifAccess = [string]$listener.GetAccessStatus()
  if ($notifAccess -eq 'Allowed') {
    $listType = [System.Collections.Generic.IReadOnlyList[Windows.UI.Notifications.UserNotification]]
    $toasts = Await-WinRt ($listener.GetNotificationsAsync([Windows.UI.Notifications.NotificationKinds]::Toast)) $listType
    foreach ($n in $toasts) {
      try {
        $appName = [string]$n.AppInfo.DisplayInfo.DisplayName
        $appId = [string]$n.AppInfo.AppUserModelId
        if ($appName -match 'Telegram' -or $appId -match 'Telegram') {
          $sender = ''
          $preview = ''
          $binding = $n.Notification.Visual.GetBinding('ToastGeneric')
          if ($binding) {
            $texts = @($binding.GetTextElements() | ForEach-Object { [string]$_.Text })
            if ($texts.Count -ge 1) { $sender = $texts[0] }
            if ($texts.Count -ge 2) { $preview = ($texts[1..($texts.Count - 1)] -join ' ') }
          }
          $notifications += @{
            sender = $sender
            preview = $preview
            createdAt = $n.CreationTime.ToString('o')
          }
        }
      } catch {}
    }
  }
} catch {
  $notifError = [string]$_.Exception.Message
}

Emit-Inbox @{
  ok = $true
  verified = ($notifAccess -eq 'Allowed')
  telegramRunning = $tgRunning
  windowTitle = $windowTitle
  notificationAccess = $notifAccess
  notificationError = $notifError
  notifications = $notifications
}
`

export function formatTelegramInboxUz({
  telegramRunning = false,
  unreadBadge = null,
  notificationAccess = 'Unavailable',
  notifications = [],
  outputLanguage = 'uz-Latn',
} = {}) {
  const isEn = outputLanguage === 'en'
  const isRu = outputLanguage === 'ru'
  const items = Array.isArray(notifications) ? notifications : []

  if (items.length > 0) {
    const lines = items.slice(0, 8).map((n) => {
      const sender = String(n.sender || (isEn ? 'Unknown' : isRu ? 'Неизвестно' : 'Noma’lum')).trim().slice(0, 60)
      const prev = redactOtpCodes(String(n.preview || '')).replace(/\s+/g, ' ').trim().slice(0, 140)
      let timeStr = ''
      if (n.createdAt) {
        const dt = new Date(n.createdAt)
        if (!Number.isNaN(dt.getTime())) {
          timeStr = ` (${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')})`
        }
      }
      return prev ? `• ${sender}${timeStr}: ${prev}` : `• ${sender}${timeStr}`
    })
    const badgeTailUz = Number.isInteger(unreadBadge) && unreadBadge > 0 ? ` (Telegram oynasida jami ${unreadBadge} ta o‘qilmagan)` : ''
    const header = isEn
      ? `Active Telegram notifications (${items.length}):`
      : isRu
        ? `Активные уведомления Telegram (${items.length}):`
        : `Windows bildirishnomalarida ${items.length} ta Telegram xabari bor${badgeTailUz}:`
    const spoken = isEn
      ? `You have ${items.length} Telegram notifications.`
      : isRu
        ? `У вас ${items.length} уведомлений в Telegram.`
        : `Telegramda ${items.length} ta bildirishnoma bor, boshliq.`
    return { text: [header, ...lines].join('\n'), spokenText: spoken }
  }

  if (telegramRunning && Number.isInteger(unreadBadge) && unreadBadge > 0) {
    const text = isEn
      ? `No active Telegram toast notifications right now, but Telegram Desktop shows ${unreadBadge} unread messages/chats. (Desktop UI does not expose every old sender name without Telegram API.)`
      : isRu
        ? `Сейчас нет активных уведомлений Telegram в Windows, но в самом Telegram показано ${unreadBadge} непрочитанных сообщений/чатов.`
        : `Tekshirdim: hozir Windows bildirishnomalarida yangi Telegram xabari yo‘q, lekin Telegram Desktop oynasida jami ${unreadBadge} ta o‘qilmagan xabar/chat ko‘rsatilgan. Yangi bildirishnoma kelganida kim yozganini va matnini o‘qib bera olaman.`
    const spoken = isEn
      ? `No new Windows notifications, but Telegram shows ${unreadBadge} unread.`
      : isRu
        ? `Новых уведомлений нет, в Telegram ${unreadBadge} непрочитанных.`
        : `Yangi bildirishnoma yo'q, lekin Telegramda ${unreadBadge} ta o'qilmagan xabar ko'rsatilgan.`
    return { text, spokenText: spoken }
  }

  if (notificationAccess === 'Allowed') {
    const statusTail = telegramRunning
      ? (isEn ? 'Telegram Desktop is open with no unread badge in its title.' : isRu ? 'Telegram Desktop открыт, в заголовке нет счётчика непрочитанных.' : 'Telegram Desktop ochiq, oynasida o‘qilmagan hisoblagich ko‘rinmayapti.')
      : (isEn ? 'Telegram Desktop is currently closed.' : isRu ? 'Telegram Desktop сейчас закрыт.' : 'Telegram Desktop ham hozir yopiq.')
    const text = isEn
      ? `Checked Windows Action Center: no active Telegram messages right now. ${statusTail}`
      : isRu
        ? `Проверил уведомления Windows: новых сообщений из Telegram сейчас нет. ${statusTail}`
        : `Tekshirdim: hozir Windows bildirishnomalarida yangi Telegram xabari yo‘q. ${statusTail}`
    const spoken = isEn
      ? 'No new Telegram notifications right now.'
      : isRu
        ? 'Новых уведомлений из Telegram сейчас нет.'
        : 'Hozir yangi Telegram bildirishnomasi yo\'q, boshliq.'
    return { text, spokenText: spoken }
  }

  return {
    text: isEn
      ? 'Windows notification access is currently unavailable, so I cannot read Telegram notifications.'
      : isRu
        ? 'Доступ к уведомлениям Windows сейчас недоступен, поэтому не могу прочитать уведомления Telegram.'
        : 'Windows bildirishnomalariga ruxsat olinmadi — shuning uchun Telegram xabarlarini tekshirib bo‘lmadi.',
    spokenText: isEn ? 'Notification access is unavailable.' : 'Bildirishnomalarga ruxsat olinmadi.',
  }
}

export async function checkTelegramInbox({
  outputLanguage = 'uz-Latn',
  signal,
  runner = runWindowsScript,
  mtprotoCheckFn = checkTelegramInboxMtproto,
} = {}) {
  // Primary EXACT source: official Telegram MTProto API (returns ALL unread personal contacts,
  // groups, channels, exact counts, timestamps, and OTP-redacted previews!).
  if (typeof mtprotoCheckFn === 'function') {
    const mt = await mtprotoCheckFn({ outputLanguage, signal }).catch(() => null)
    if (mt?.ok && mt?.verified) {
      return mt
    }
  }

  try {
    const res = await runner({
      script: PS_TELEGRAM_INBOX_SCRIPT,
      input: {},
      timeoutMs: 12_000,
      signal,
    })
    const unreadBadge = extractUnreadBadgeCount(res?.windowTitle || '')
    const notifications = Array.isArray(res?.notifications)
      ? res.notifications.map((n) => ({
          sender: String(n?.sender || '').trim(),
          preview: redactOtpCodes(String(n?.preview || '')),
          createdAt: n?.createdAt || null,
        }))
      : []
    const notifAccess = String(res?.notificationAccess || 'Unavailable')
    const formatted = formatTelegramInboxUz({
      telegramRunning: Boolean(res?.telegramRunning),
      unreadBadge,
      notificationAccess: notifAccess,
      notifications,
      outputLanguage,
    })
    return {
      ok: Boolean(res?.ok !== false),
      verified: notifAccess === 'Allowed',
      state: notifAccess === 'Allowed' ? 'verified' : 'partial',
      telegramRunning: Boolean(res?.telegramRunning),
      unreadBadge,
      notificationAccess: notifAccess,
      notificationCount: notifications.length,
      notifications,
      text: formatted.text,
      spokenText: formatted.spokenText,
      checkedAt: new Date().toISOString(),
    }
  } catch (err) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: 'inbox_check_failed',
      error: String(err?.message ?? err).slice(0, 140),
    }
  }
}
