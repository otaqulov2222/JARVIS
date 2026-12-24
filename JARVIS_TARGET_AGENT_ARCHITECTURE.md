# JARVIS — Target Agent Architecture

**Date:** 2026-12-23  
**Project Root:** `C:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main`  
**Storage Root:** `C:\Users\VAKSINA\.jarvis\` (**`C:` drive ONLY**; never `D:` or `E:`)

---

## 1. End-to-End System Architecture

```mermaid
flowchart TB
  subgraph Clients["Owner Interfaces"]
    HUD["Desktop HUD (React 19 / Three.js / Vite :5173)"]
    MIC["Physical Mic (16 kHz Mono PCM WAV)"]
    PHONE["Owner Smartphone (PWA / Optional Telegram)"]
  end

  subgraph Edge["Secure Remote Access (Phase 5)"]
    RELAY["Zero-Trust Outbound Relay (TLS + Signed Commands)"]
  end

  subgraph Bridge["Local JARVIS Bridge (127.0.0.1:8787 — Loopback Only)"]
    AUTH["Session Auth, CSWSH, Rate Limit, Replay Guard"]
    VOICE["Speech Gateway: Gapiring Worker + Whisper Worker (C:\\.jarvis)"]
    LANG["Uzbek Intelligence Core: Normalize -> Detect -> Extract Slots"]
    ORCH["Task Orchestrator: OBSERVE -> PLAN -> AUTHORIZE -> EXECUTE -> VERIFY -> REPORT"]
    MEM["Atomic Memory Store (Conversation / Prefs / Task Graph / Context)"]
    POL["Risk Policy & Approval Engine + Secret Redactor + Audit JSONL"]
    REG["Universal Tool Registry (Tiered Adapter Selection)"]
  end

  subgraph Adapters["Controlled Local Execution (No Unrestricted Shell)"]
    A1["1. Native App APIs (Office OpenXML/COM, Bot API)"]
    A2["2. Documented CLI / Automation (Git, VS Code, Cursor, Antigravity)"]
    A3["3. Windows UI Automation (WPF/UIA, Verified HWND+PID+Title)"]
    A4["4. Visual Computer-Use Fallback (Screenshot -> Grounded Action)"]
    BRW["Independent JARVIS MV3 Extension + Native Messaging Host"]
  end

  HUD <--> AUTH
  MIC --> VOICE
  PHONE <--> RELAY
  RELAY <-->|"Outbound WSS Only (No Inbound Port)"| AUTH
  AUTH <--> VOICE
  AUTH <--> LANG
  VOICE --> LANG
  LANG --> ORCH
  ORCH <--> MEM
  ORCH --> POL
  POL --> REG
  REG --> A1 & A2 & A3 & A4 & BRW
  A1 & A2 & A3 & A4 & BRW -->|"Verified State Snapshot"| ORCH
  ORCH --> VOICE
  VOICE --> HUD
```

---

## 2. Upgraded Uzbek Voice & Language Pipeline (Phase 2.2)

```text
Mic (getUserMedia, echoCancellation)
  -> VAD (energy + hysteresis + 16 kHz mono PCM WAV encoder — FIXES webm/opus bug!)
  -> Local STT Worker (isolated CPython 3.12 on C:\.jarvis\venv-voice, offline)
     [Benchmark: navai-uz/whisper-base-uzbek vs whisper-medium-uzbek on GTX 1650/CPU]
  -> Uzbek Normalizer (apostrophes + brand/ASR variant map: kromi->Chrome, jarvirus->JARVIS)
  -> Language Detector (uz-Latn / uz-Cyrl / uz-ru / uz-en / en)
  -> Structured Intent + Entity/Slot Extractor
     { intent, app?, fileType?, folder?, contact?, url?, query?, amount?, date? }
  -> Task Orchestrator (direct Uzbek reasoning — NO mandatory English translation)
  -> Verified Local Tool Execution (scoped schema subset to save tokens on Groq/OpenRouter!)
  -> Uzbek Native Response (uz-Latn default, exact identifiers preserved)
  -> Gapiring Edge v2 Worker Thread (chunked HTTP streaming + instant hard cancel)
  -> Browser Web Audio Playback (24 kHz mono, echo guard, barge-in)
```

### Uzbek Real-World Speech Benchmark Design
Collect **30–50 real owner-spoken Uzbek WAV recordings** (stored strictly locally in `C:\Users\VAKSINA\.jarvis\eval-audio-private\`, never uploaded!) covering:
1. Everyday commands & greetings (quiet + office fan noise).
2. Windows apps (`Chrome`, `Excel`, `Antigravity`, `Cursor`, `Telegram`, `Notepad`).
3. File queries (`PDF`, `DOCX`, `XLSX`, `Ish stoli`, `Hujjatlar`, dates & numbers).
4. Uzbek + Russian mixed speech (`"открой Chrome"`, `"память'ни проверь"`).
5. Uzbek + English IT code-switching (`"package.json"`, `"git status"`, `"API error"`).
6. Long multi-step instructions & rapid barge-in `"To'xta"`.

Compare **`navai-uz/whisper-base-uzbek` (CPU)** vs **`navai-uz/whisper-medium-uzbek` (CPU vs GTX 1650 4 GB VRAM)** on: **WER**, **CER**, **brand/app recall**, **intent accuracy**, **load time**, **p50/p95 latency**, and **RAM/VRAM**. Replace Base **only** if Medium beats it cleanly within acceptable latency.

---

## 3. Universal Windows Capability Selection Order

Every desktop task resolves its adapter strictly in this priority order (highest reliability first):

1. **Native Application API** — e.g., Office OpenXML / Excel COM object model, Windows Win32/CIM APIs, Telegram Bot API (for authorized notifications).
2. **CLI / Documented Automation Interface** — e.g., `code`/`cursor`/`antigravity` CLI workspace launch, `git` read-only status, templated PowerShell diagnostic scripts (never arbitrary strings).
3. **Windows UI Automation (UIA)** — `FromHandle` → `FindAll(TreeScope.Descendants)` → `ControlViewWalker`/`RawViewWalker`, stable `AutomationId` / `Name` + `ControlType`, verified `HWND` + `PID` + `Title`, explicit `IsPassword` refusal, before/after state verification.
4. **Visual Computer-Use Fallback** — screenshot capture (`WinSta0\Default`) → vision LLM grounding → bounded window-rect click/type → **mandatory post-action screenshot/state diff verification**.

### Target App Adapter Profiles
- **Cursor / Antigravity:** CLI folder open (`<exe> <approved-project-path>`) → window focus verification → UIA/visual status check when submitting approved prompts.
- **Telegram Desktop:** Launch/focus verified window → UIA search/read contact draft → **STOP for explicit human approval before sending any message**.
- **Microsoft Office (Excel / Word / PowerPoint):** Prefer OpenXML / COM API for creating/reading/saving `.xlsx`/`.docx` safely inside approved roots (zero fragile clicking).
- **PowerShell / Elevated PowerShell:**
  - Standard: strictly pre-authored fixed templates (never AI-written arbitrary strings).
  - Elevated: **never automatic** — generates a visible diagnostic plan card showing exact command, risk, reason, and rollback; executes **only** after explicit human approval + standard Windows UAC prompt (user clicks Yes manually).

---

## 4. Independent JARVIS Browser Agent (MV3 + Native Messaging)

Completely replaces `bridge/chrome.mjs`'s dependency on Claude for Chrome:

```text
JARVIS Bridge (Node.js)
  <-> Native Messaging Host (`jarvis-browser-host.exe` / Node wrapper in C:\.jarvis\browser-host\)
       - Registered per-user in HKCU\...\NativeMessagingHosts\uz.jarvis.browser (Phase 4)
       - Strict `allowed_origins: ["chrome-extension://<PINNED_EXT_ID>/"]`
       - 4-byte LE length-prefixed JSON protocol with `requestId` correlation!
  <-> JARVIS MV3 Extension (Chrome & Edge compatible)
       - Minimal permissions: `tabs`, `activeTab`, `scripting`, `nativeMessaging` (NO `<all_urls>` unless approved host)
       - Domain allowlist / denylist (blocks banking/auth/password managers by default)
       - Untrusted page content wrapped in explicit `<untrusted_web_data>` fence
       - Actions: open URL, search, multi-tab switch/list, read DOM/a11y refs, click/fill forms, YouTube search & play
```

---

## 5. Autonomous Task Execution Model

Every multi-step request flows through an explicit persistent state machine:

```text
OBSERVE -> PLAN -> AUTHORIZE -> EXECUTE -> VERIFY -> REPORT
```

- **Task Graph (DAG):** Breaks complex instructions into ordered steps with explicit `dependsOn`, `idempotencyKey`, `maxRetries`, `timeoutMs`, and `rollbackHint`.
- **Checkpointing:** Persisted atomically (temp + `File::Replace`/rename) to `C:\Users\VAKSINA\.jarvis\tasks\<taskId>.json` so crashes or power outages never duplicate side effects.
- **Duplicate-Action Prevention:** Each side-effecting step carries an idempotency key; already-`VERIFIED` steps are never re-executed on retry.
- **Strict Verification Rule:** **Remove** the default `verified: true` fallback in `tool-registry.mjs:197–200`. Every tool must return explicit `{ verified: boolean, evidence: ... }`. Sending a keystroke or spawning `cmd /c start` **never** counts as verified!
- **Task Record Schema:** `{ taskId, stepId, app, action, targetIdentity: { hwnd, pid, title, url }, riskTier, permissionDecision, result, verified, verificationEvidence, recoveryState, timestamps }`.
- **Background Jobs:** Long-running tasks (e.g. Antigravity build, video wait, file scan) run asynchronously with status queries, live HUD progress, and cancellation.

---

## 6. Windows Interactive Session States (Office PC Reality)

| Windows State | What Works | What Does NOT Work |
|---|---|---|
| **Logged in & Unlocked (`WinSta0\Default`)** | Full agent: UIA, screen capture, keyboard/mouse (approved), Browser Agent, local voice, file/API tools, remote tasks | Elevated admin commands without user clicking UAC |
| **Locked (`LogonUI` active)** | Background/API tasks: system health, approved file reads/searches, Office/OpenXML generation, AI planning, remote status/alerts, task queueing | **Screen capture, UIA foreground control, keyboard/mouse, visible browser interaction** (Windows blocks desktop access cleanly — agent reports `DESKTOP_LOCKED` honestly) |
| **Logged out / Powered off** | Only cloud relay buffering (queues commands for when PC wakes & user signs in) | **All local execution** (no local user session exists) |
| **UAC Secure Desktop** | Nothing automatically — **never bypassed** | Clicking inside UAC prompt (Windows OS security boundary) |

---

## 7. Recommended Module Layout (Target Refactor — Do NOT Create Yet)

```text
bridge/
  ai/            # Multi-provider router, cost policy, memory (atomic!), usage
  language/      # Existing 8 Uzbek modules + slot-extractor.mjs
  speech/        # Gapiring worker_thread + Whisper worker + WAV decoder
  orchestrator/  # Task DAG planner, checkpoint store, background runner, retry/idempotency
  security/      # Risk-tier policy, approval engine, untrusted-data fencer, redactor
  tools/         # Universal tool registry + domain adapters (windows, apps, office, browser)
  remote/        # Outbound relay client, device pairing, Ed25519 command verifier, replay guard
  browser-host/  # Independent MV3 extension + Native Messaging host
```
