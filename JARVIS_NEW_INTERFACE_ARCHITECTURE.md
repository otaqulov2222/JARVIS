# JARVIS — New Three-Zone Interface Architecture

**Reference Viewport:** `1920 × 1080` desktop (responsive fallback for `<= 1440px` and `<= 1024px`).  
**Non-Negotiable Lock:** Central JARVIS orb (`Scene.tsx`, `Core.tsx`, `Particles.tsx`, `Orbits.tsx`, `.instruments`) remains **100% untouched** inside the center stage.

## 1. Layout Wireframe (`1920 × 1080`)

```text
+---------------------------------------------------------------------------------------------------+
| [TOP HEADER BAR · 56px]                                                                           |
| J.A.R.V.I.S. · Shaxsiy SI Yordamchisi    |  [Default Desktop ●] [OPENROUTER/FREE] [DIAGNOSTIKA]  |
+------------------------------+-----------------------------------+--------------------------------+
| [LEFT PANEL · 400px]         | [CENTER STAGE · flex: 1]          | [RIGHT PANEL · 380px]          |
| SUHBAT (Conversation)        |                                   | TIZIM RAZVEDKASI               |
| [Qidirish...] [Hammasini ↓]  |          ( ·  ( ◉ )  · )          |                                |
|                              |        EXISTING JARVIS ORB        | • CPU:      14% (36 oqim)      |
| ┌─ SIZ · 12:04 ────────────┐ |     (UNTOUCHED 3D + PARTICLES)    | • RAM:      18.9 / 63.8 GB     |
| │ Telegramni och, Saved... │ |                                   | • C: disk:  91.2 GB bo'sh      |
| │ [xom/normal: bir xil]    │ |                                   | • Tarmoq:   Ulangan / Noma'lum |
| └──────────────────────────┘ |  ───────────────────────────────  | • Faol ilovalar: Chrome, TG    |
|                              |  ● JARVIS sizni tinglamoqda       | • Mikrofon: ALC897 · OFF/LIVE  |
| ┌─ JARVIS · 12:04 ─────────┐ |  [jonli RMS / bosqich ko'rsatkich]| • STT: whisper-base-uzbek      |
| │ [✓ verified · 818ms]     │ |                                   | • TTS: gapiring-edge-v2 (m1)   |
| │ Xotira: 63.8 GB dan...   │ |                                   | • AI:  local-fast / OpenRouter |
| └──────────────────────────┘ |                                   | • Faol vazifalar: 0 ta         |
|                              |                                   | ────────────────────────────── |
|                              |                                   | BILDIRISHNOMALAR & FAOLIYAT    |
|                              |                                   | [UNTRUSTED DATA · non-exec]    |
|                              |                                   | • 12:04 [INFO] T1 TG ochildi   |
|                              |                                   | • 12:01 [WARN] Mic ruxsat...   |
+------------------------------+-----------------------------------+--------------------------------+
| [BOTTOM CONTROL BAR · 76px]                                                                       |
| [ 🎤 MIK: O'CHIQ / TINGLAYAPTI ] [ Buyruq yozing... (yoki /reset)         ] [■ OVOZ] [■ VAZIFA] [↑] |
+---------------------------------------------------------------------------------------------------+
```

## 2. Structural Zone Guarantees

1. **LEFT PANEL (`ConversationPanel`, `400px`, collapsible `< 1280px`):**
   - Full scrollable chronological history (no `slice(-4)` truncation!).
   - Canonical `messageId` keying (`Map`/deduplication prevents duplicate rendering!).
   - Displays **exact user raw transcript** prominently; optional expandable badge for `normalizedTranscript` when different.
   - Displays `timestamp`, `taskState` pill (`requested`, `accepted`, `running`, `completed`, `verified`, `failed`, `cancelled`), `provider` / `routingMode`, `latencyMs`, and inline error text.
   - Built-in instant client-side search filter.
   - **Never overlaps the central orb.**
2. **CENTER STAGE (`OrbStage`, `flex: 1`):**
   - Mounts the **exact existing `<Scene />` and `.instruments`** at full viewport or centered stage behind transparent grid gutters.
   - Shows a **single crisp status line BELOW the orb** (outside the ring radius!): real `VoiceSessionController` state (`IDLE`, `REQUESTING_PERMISSION`, `LISTENING`, `RECORDING`, `TRANSCRIBING`, `THINKING`, `SPEAKING`, `ERROR`), live RMS bar, and active approval banner **docked cleanly below the orb** (zero overlap with `.caption` or `.error`!).
3. **RIGHT PANEL (`SystemIntelligencePanel`, `380px`, collapsible `< 1440px`):**
   - **Live System Telemetry** (polled calmly every `5s` + event-driven updates on turn/tool events, pauses when tab hidden!).
   - **Active Voice & AI Stack** (selected mic, `track.readyState`, applied AEC/NS/AGC, `isHardwareArray: false`, STT model, TTS voice, active AI provider, `FREE_ONLY`, `ALLOW_WRITES=false`, `TELEGRAM_DIRECT_SEND=true`).
   - **Running Tasks & Approvals** list.
   - **Activity & Notification Feed** (visually distinct border/badge, **explicitly marked untrusted data — never fed into automatic tool execution**!).
4. **BOTTOM CONTROL BAR (`ControlBar`, `76px`):**
   - Explicit **Microphone ON/OFF toggle** bound solely to `voiceSession.toggleSession()` with clear visual hardware truth (`O‘CHIQ`, `RUXSAT SO‘RALMOQDA`, `TINGLAYAPTI`, `YOZILMOQDA`, `XATOLIK`).
   - Wide **Uzbek command input**.
   - Separate **`■ Ovozni to‘xtat`** (stops TTS only) and **`■ Vazifani to‘xtat`** (aborts active task/STT/LLM turn!).
   - **`Yuborish`** button and permanent **`DIAGNOSTIKA`** access in header.

## 3. Exact Real Data Contracts (Zero Fabricated Metrics)

| UI Field | Real Source Endpoint / State | Fallback When Unavailable |
|---|---|---|
| CPU %, RAM used/total/free, Uptime, Threads | **NEW read-only `GET /system/telemetry`** (using Node `os.cpus()` delta + `os.totalmem()`/`os.freemem()`) | `"Ma'lumot yo'q"` |
| `C:` Disk total / free | **NEW read-only `GET /system/telemetry`** (`statfsSync('C:\\')` in Node 22+, **strictly `C:` only!**) | `"Ma'lumot yo'q"` |
| Network status | `navigator.onLine` + Bridge WS `connectionState` (honestly labeled `"Lokal/Internet"` — no fake ping!) | `"Tekshirilmadi"` |
| Active applications | `GET /apps` + `win_running_apps` (cached, refreshed on explicit button or every `15s` only when panel open) | `"Noma'lum"` |
| Microphone device / track / RMS / AEC/NS/AGC | `voiceSession.getSnapshot()` + `micRms()` | `"O'chiq"` / `"—"` |
| STT / TTS provider & voice | `GET /speech/status` + `window.__tts` | `"Noma'lum"` |
| AI provider & cost policy | WS `provider_status` / `GET /providers` | `"Ulanmagan"` |
| Permissions (`ALLOW_WRITES`, `T1`, `TELEGRAM_DIRECT_SEND`) | `GET /permissions` | `"Noma'lum"` |
| Tasks & notifications | Canonical WS events (`ask`, `tool`, `done`, `error`, `approval_request`) + `GET /audit?limit=30` | Empty state (`"Hali hodisa yo'q"`) |
| Conversation messages | Store `turns[]` keyed by canonical `id` (`user_<askId>`, `jarvis_<askId>`) with `dedup` Set | Empty state |

## 4. Responsive Breakpoints

- **`>= 1440px` (1920×1080 target):** Full 3-zone grid (`400px | 1fr | 380px`).
- **`1024px – 1439px`:** Left panel `340px`, Right panel collapsible drawer (toggle button in header).
- **`< 1024px`:** Center orb + bottom bar primary; Conversation and System panels open as accessible slide-over drawers so nothing overlaps or clips.

## 5. Untrusted Notification Security Rule

- Every incoming notification/activity item is rendered strictly as **plain text** (never `dangerouslySetInnerHTML`, sanitized strings only), tagged `MANBA: <source>` and visually styled distinctly from owner command bubbles.
- Notifications **cannot** trigger `submitText()`, `ask()`, or any tool call.
