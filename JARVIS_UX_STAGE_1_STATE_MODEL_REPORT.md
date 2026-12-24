# JARVIS UX/UI Redesign — Stage 1 State Model & Telemetry Contract Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED`**

## 1. Files & Backups

- **Modified:** [src/store.ts](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/store.ts) (backup: `C:\Users\VAKSINA\.jarvis\backups\ux-redesign\stage-1\store.ts`)
- **Created:** [src/lib/telemetry.ts](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/lib/telemetry.ts)

## 2. Backward-Compatible `Turn` Extensions (`src/store.ts`)

Preserves all legacy `{ id, role, text, tools? }` callers while adding canonical fields:
- `messageId`, `taskId`, `rawTranscript`, `normalizedTranscript`, `content`, `timestamp`, `status` (`TaskLifecycleState`: `requested` | `accepted` | `running` | `completed` | `verified` | `failed` | `cancelled` | `timed_out`), `source`, `verified` (defaults `false` — never fabricated!), `error`.
- **Duplicate message protection (`pushTurn`):** rejects identical `id` / `messageId`, AND rejects duplicate assistant outputs sharing the same `taskId` and body text.
- **Ordering & cap:** sorts chronologically by `timestamp`, bounded to `MAX_TURNS = 200`.
- **Incremental updates:** added `updateTurn(id, patch)` keeping `text` and `content` synchronized.
- **Node test compatibility fix:** `if (import.meta.env?.DEV)` guard at line 670 so `src/store.ts` executes cleanly in Node native tests without altering Vite behavior.

## 3. Bounded `NotificationItem` Model (`src/store.ts`)

- Fields: `id`, `timestamp`, `source`, `severity` (`info` | `success` | `warning` | `error`), `title`, `message`, `read`, **`untrusted: true`** (hard invariant — notifications are display-only data, never executable instructions!).
- Actions: `pushNotification()` (dedup by `id`, sorted newest-first, capped at `MAX_NOTIFICATIONS = 100`), `markNotificationRead()`, `markAllNotificationsRead()`, `clearNotifications()`.

## 4. Typed Telemetry Data Contract (`src/lib/telemetry.ts`)

- Matches `GET /system/telemetry` exactly (`schemaVersion: 1`, `source: 'node-native'`, `readOnly: true`, `cpu`, `ram`, `disk` strictly `C:\`, `uptimeSec`, `measuredAt`, `cached`, `ageMs`).
- `isValidSystemTelemetry()` accepts honest `null` values and rejects out-of-range/invalid payloads (`cpu > 100`, wrong schema version, etc.).
- Zero Vite-only imports (`fetchSystemTelemetry(baseUrl, signal)` defaults to `http://127.0.0.1:8787`), returning `null` on failure instead of fabricating metrics.

## 5. Verification

- `test/stage-1.test.mjs`: canonical metadata, out-of-order sort, duplicate ID suppression, duplicate `taskId` assistant suppression, `updateTurn()`, notification cap/dedup/read/clear/`untrusted: true`, and telemetry validation — **`PASS`**.
