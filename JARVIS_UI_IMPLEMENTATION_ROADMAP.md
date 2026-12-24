# JARVIS — Phased UI Implementation Roadmap

**Golden Rule:** Implement **one independent UI section at a time**, keeping `src/scene/*` (**orb + particles + glow**) untouched, backing up every modified file to `C:\Users\VAKSINA\.jarvis\backups\ux-redesign\`, and passing `npm.cmd run build` + `node --test` after every step.

## Phase Sequence

### Stage 0 — Read-Only Backend Telemetry Endpoint (Minimal & Safe)
- Add `GET /system/telemetry` to [bridge/server.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/server.mjs):
  - CPU usage % (`os.cpus()` 1-second delta, cached cleanly — **no PowerShell spawn!**).
  - RAM total/used/free MB (`os.totalmem()` / `os.freemem()`).
  - `C:` disk total/free GB (`fs.statfsSync('C:\\')` — **strictly `C:` only!**).
  - Uptime, hostname, Node version, timestamp (`updatedAt`).
  - Zero secrets, zero cloud calls, `< 5 ms` response time!
- **Verify:** Unit test + live `curl http://127.0.0.1:8787/system/telemetry`.

### Stage 1 — Design Tokens & Canonical Store Extensions
- Add `src/styles/tokens.css` (zero changes to existing visual look yet).
- Extend `src/store.ts` `Turn` model with optional canonical metadata (`timestamp`, `rawTranscript`, `normalizedTranscript`, `taskId`, `taskState`, `provider`, `routingMode`, `latencyMs`, `errorCode`) and add `notifications[]` slice + `dedup` check on `pushTurn()` (`if (s.turns.some(t => t.id === turn.id)) return s`).
- Complete Uzbek Latin/Cyrillic/English strings in `src/lib/i18n.ts` so zero hardcoded labels remain in HUD JSX.
- **Verify:** `npm.cmd run build` + store unit test proving zero duplicate message rendering.

### Stage 2 — Bottom `ControlBar` & Real Mic Status Line
- Extract `src/ui/layout/ControlBar.tsx` from `src/ui/Hud.tsx`.
- Separate `■ Ovoz` (calls `stopAllSpeaking()`) vs `■ Vazifa` (aborts active task + STT + LLM turn!).
- Clear hardware-backed mic toggle (`voiceSession.toggleSession()`), `38px+` hit targets, clear Uzbek states.
- **Verify:** Manual ON/OFF test (`manualStopLatch` holds OFF across re-renders) + build.

### Stage 3 — Left `ConversationPanel` (Zero Orb Overlap)
- Add `src/ui/conversation/ConversationPanel.tsx` and `MessageBubble.tsx`.
- Move transcript out of `.log` (center-bottom over orb) into the dedicated `400px` left column.
- Scrollable history, instant search, exact `rawTranscript`, timestamps, `TaskStateBadge`, provider/latency chip.
- **Verify:** Screenshot at `1920×1080` confirming **0px overlap** with central orb and readable contrast.

### Stage 4 — Right `SystemIntelligencePanel` & `ActivityFeed`
- Add `src/ui/system/SystemIntelligencePanel.tsx` and `ActivityFeed.tsx`.
- Wire strictly to real endpoints (`GET /system/telemetry`, `GET /speech/status`, `GET /permissions`, `GET /apps`, `GET /audit?limit=30`, `voiceSession.getSnapshot()`).
- Poll calmly every `5s` (paused when `document.hidden`), event-driven refresh on task completion.
- Clearly distinguish notifications from user commands (plain text, untrusted badge).
- **Verify:** Check every metric matches raw JSON endpoint values (zero faked numbers!).

### Stage 5 — `TopBar`, Responsive Drawers & Polish
- Extract `src/ui/layout/TopBar.tsx`, clean legacy CSS overlap rules (`.caption` / `.error` / `.approval-card` cleanly docked inside center stage below the orb, never colliding).
- Test responsive behavior at `1920×1080`, `1280×720`, and `<= 1024px`.
- Verify `src/scene/*` (`git`/hash check) has **0 bytes changed**!

### Stage 6 — Regression, Build & Live Acceptance
- Full `node --test` (`0 FAIL`), `npm.cmd run build` (`PASS`).
- Owner live check on `Default` desktop: orb preserved, text + voice commands work, single response per command, Saved Messages live test (with explicit owner approval), real CPU/RAM/`C:` disk shown.

## Rollback Policy

Every modified file is backed up under `C:\Users\VAKSINA\.jarvis\backups\ux-redesign\<stage>\` before editing. Any stage can be reverted independently without affecting the orb or backend.
