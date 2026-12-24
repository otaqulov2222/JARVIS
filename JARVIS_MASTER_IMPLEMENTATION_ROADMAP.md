# JARVIS — Master Implementation Roadmap

**Date:** 2026-12-23  
**Storage Policy:** **`C:` drive ONLY (`C:\Users\VAKSINA\.jarvis\`)**; `D:` and `E:` permanently excluded.  
**Cost & Safety Policy:** `JARVIS_FREE_ONLY=true`, `JARVIS_ALLOW_PAID_MODELS=false`, `ALLOW_WRITES=false` until each capability passes its approval gate.

---

## Recommended Phased Roadmap

```mermaid
flowchart LR
  P22["Phase 2.2: Voice & Uzbek Reliability"] --> P23["Phase 2.3: Agent Core & Verification"]
  P23 --> P30["Phase 3.0: Universal Windows & App Adapters"]
  P23 --> P40["Phase 4.0: Independent Browser Agent (MV3)"]
  P30 & P40 --> P50["Phase 5.0: Secure Remote Smartphone Control"]
  P50 --> P60["Phase 6.0: Hardening & Controlled Autonomous Ops"]
```

---

### Phase 2.2 — Uzbek Voice & Understanding Reliability *(Highest Priority — Fixes Current Real Blockers)*
- **Goals:**
  1. **Fix live browser mic → local Whisper bug:** encode 16 kHz mono PCM WAV in `src/lib/vad.ts` (or decode `webm/opus` locally in Python without cloud calls).
  2. **Move `GapiringEdgeTts` to a Node `worker_threads` worker:** instant mid-frame `AbortSignal` cancellation + chunked HTTP streaming `/tts` + pass `voice`/`role`/`manner`/`pace` from `src/lib/tts.ts`.
  3. **Fix wake-word drift** (`src/App.tsx` Cyrillic + ASR variant alignment) and stale Bridge startup speech log line.
  4. **Structured Uzbek Slot/Entity Extractor** (`bridge/language/slot-extractor.mjs`) + tighten eval misses (`skrinshotini`, `o'qib`, Russian inflections, brand variants `kromi`/`jarvirus`).
  5. **Real Uzbek Mic Benchmark:** record 30–50 local owner utterances (`C:\.jarvis\eval-audio-private\`), A/B test **`whisper-base-uzbek`** vs **`whisper-medium-uzbek`** (CPU & optional GTX 1650 4 GB VRAM) before deciding on model replacement.
  6. **Dynamic intent-scoped tool schema routing** (cuts per-turn tokens 60–75% so Groq Free Plan stops hitting 8k TPM!).
  7. Initialize local `.git` repository on `C:` (if desired) and make `memory.json` writes atomic (temp + replace).
- **Dependencies:** Phase 2.1.1 (done).
- **Exit Criteria:** Physical mic Uzbek command → local Whisper → Uzbek reply → playable Gapiring audio → barge-in stop verified live; 60-case eval intent ≥ **95%**, lang ≥ **95%**.
- **Key Risks:** `whisper-medium-uzbek` size (~3 GB safetensors on `C:`) & CPU latency; background office noise.

### Phase 2.3 — Autonomous Task Core & Honest Verification
- **Goals:**
  1. Create `bridge/orchestrator/` (DAG planner, step dependencies, idempotency keys, bounded retries, checkpoint persistence on `C:\.jarvis\tasks\`, background job tracking, clean cancellation).
  2. **Fix `ToolRegistry` verification illusion:** default missing `verified` to **`false`**; enforce `{ ok, verified, evidence }` on every tool.
  3. Wrap all external data (`read_clipboard`, `browser_read_page`, fetched pages, docs) in `<untrusted_data>` delimiters to mitigate prompt injection.
  4. Expand `fs_search`/`fs_list_dir` to owner-approved directories (`Desktop`, `Documents`, `Downloads`, active projects) with extension/date filters (`"Ish stolimdagi PDF fayllarni top"`).
- **Dependencies:** Phase 2.2.
- **Exit Criteria:** Multi-step 3–5 step plans execute, checkpoint, recover from transient errors without duplicate side effects, and refuse unverified success claims.

### Phase 3.0 — Universal Windows & App Adapters
- **Goals:**
  1. Expand `APPROVED_WINDOWS_APPS` with verified absolute paths for **Cursor**, **Antigravity**, **Telegram Desktop**, **Word**, **Excel**, **PowerPoint**, **VS Code**.
  2. Build adapter priority chain (`Native API → CLI → UIA → Visual fallback`).
  3. **Office Adapter:** OpenXML/COM `.xlsx`/`.docx` create/read/save inside approved roots (`"Excel dasturini ochib yangi jadval yarat"`).
  4. **IDE Adapter:** Open approved project in Cursor/Antigravity via CLI + verified window focus + approved prompt workflow.
  5. **Telegram Desktop Adapter:** Search contact + prepare draft (**T3 approval mandatory before Send**).
  6. **PowerShell Template & Elevated Approval Workflow:** fixed diagnostic templates + visible command preview + manual UAC (never auto-elevated).
  7. **Visual Computer-Use Fallback:** screenshot → vision model grounding → bounded click + mandatory after-screenshot verification.
  8. **Recycle-Bin-Only Safe Delete (T3)** — never permanent unlink.
- **Dependencies:** Phase 2.3.
- **Exit Criteria:** Each target app tested live on `WinSta0\Default` with recorded before/after verification evidence (never assumed to work without real test).
- **Key Risks:** Electron apps (Cursor/Antigravity/Telegram) changing UIA trees across updates; DPI scaling in visual fallback.

### Phase 4.0 — Independent JARVIS Browser Agent (MV3 + Native Messaging)
- **Goals:**
  1. Build independent Manifest V3 extension (Chrome & Edge) — **zero Claude extension dependency**.
  2. Build Native Messaging host under `C:\Users\VAKSINA\.jarvis\browser-host\` with pinned `allowed_origins` and correlated `requestId` framing.
  3. Implement multi-tab navigation, DOM/a11y reading (untrusted-fenced), form interaction, and YouTube search + verified playback (`video.paused === false`).
  4. Domain safety allowlist/denylist (blocks banking/auth/password managers by default; T3 approval on sensitive submits).
- **Dependencies:** Phase 2.3 (can run in parallel with Phase 3.0).
- **Exit Criteria:** Real Chrome/Edge E2E verified for navigate (landed URL confirmed!), search, read, YouTube play, multi-tab switch, and prompt-injection refusal.

### Phase 5.0 — Secure Remote Smartphone Control
- **Goals:**
  1. Build minimal outbound-only WSS relay (free-tier Cloudflare Worker or small self-hosted TLS server; **no inbound ports on office PC**).
  2. Implement DPAPI-backed Ed25519 PC identity, QR one-time pairing, signed command envelopes, nonce replay cache, instant device revocation, and expired-command rejection.
  3. Build mobile PWA (Uzbek-native, Passkey signing, approval cards binding `actionHash`, screenshots, task progress, push-to-talk).
  4. Add optional allowlisted Telegram bot for notifications & T0 status queries only.
  5. Configure non-admin Windows login auto-start + `DESKTOP_LOCKED` honest reporting.
- **Dependencies:** Phases 3.0 + 4.0.
- **Exit Criteria:** Smartphone abroad-simulated test (mobile network, separate IP) triggers approved T0/T1 task, receives verified report + screenshot, approves/denies T2/T3 with bound `actionHash`, rejects replayed/expired/revoked commands.

### Phase 6.0 — Hardening & Controlled Autonomous Operations
- **Goals:** Long-duration soak tests, power-loss recovery tests on checkpointed tasks, full OWASP/red-team prompt-injection suite, selective opt-in enablement of verified T2 capabilities (`ALLOW_WRITES` scoped per tool group rather than global all-or-nothing!).
- **Exit Criteria:** Zero unverified success claims, zero leaked secrets, zero unintended side effects across 7-day dogfooding.
