# JARVIS — UX/UI Current State Audit (Read-Only)

**Date:** 2026-12-24  
**Mode:** Strictly read-only (zero source files modified).  
**Preservation Lock:** Existing central JARVIS orb (`src/scene/Scene.tsx`, `src/scene/Core.tsx`, `src/scene/Particles.tsx`, `src/scene/Orbits.tsx`, `.instruments` SVG rings) is **liked by the owner and locked against modification**.

## 1. Current Frontend Inventory

| Area | File(s) | Lines | Responsibility |
|---|---|---:|---|
| Root & Lifecycle | [src/App.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/App.tsx) | 861 | Orchestrates boot, WS watchers, `voiceSession`, `respond()`, keyboard shortcuts |
| State Store | [src/store.ts](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/store.ts) | 520 | Zustand store (`phase`, `turns`, `caption`, `health`, `providers`, `pendingApprovals`, `ui`) |
| Main HUD | [src/ui/Hud.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/ui/Hud.tsx) | 477 | Top header, side rails, bottom transcript `.log`, `.caption`, `.error`, `.approval-card`, `.cmd-bar` |
| Diagnostics Drawer | [src/ui/Diagnostics.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/ui/Diagnostics.tsx) | 302 | Mic selector, local mic test, benchmark modal trigger, language/provider switch, audio/STT/TTS telemetry |
| Benchmark Modal | [src/ui/BenchmarkPanel.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/ui/BenchmarkPanel.tsx) | 289 | 15-command real human Uzbek ASR recording studio |
| Blades / Legacy Panels | [src/ui/Blades.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/ui/Blades.tsx), [src/ui/Panels.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/ui/Panels.tsx) | 685 / 184 | Dynamic card/media surface (`Panels.tsx` currently unmounted) |
| Idle Hints | [src/ui/Suggestions.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/ui/Suggestions.tsx) | 42 | Rotating Uzbek Latin command examples (only shown while `dormant && turns.length === 0`) |
| Localization | [src/lib/i18n.ts](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/lib/i18n.ts) | 470 | `uz-Latn` (default), `uz-Cyrl`, `en`, `auto` |
| Stylesheet | [src/index.css](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/index.css) | 1902 | Single monolithic CSS file (`--interface: #00e5ff`, `--bg: #01060c`, Chakra Petch + JetBrains Mono) |
| **LOCKED 3D Orb** | [src/scene/Scene.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/scene/Scene.tsx), [Core.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/scene/Core.tsx), [Particles.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/scene/Particles.tsx), [Orbits.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/scene/Orbits.tsx) | 224 / 250 / 123 / 227 | **DO NOT MODIFY** — original geometry, particles, glow, post-processing, rotation physics |

## 2. Confirmed UX/UI Defects (Exact Code Evidence)

| # | Severity | Defect | Exact Reference | Impact |
|---|---|---|---|---|
| 1 | **HIGH** | **Conversation overlaps central orb & vanishes after 4 turns** | [src/index.css](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/index.css#L259-L270), [src/ui/Hud.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/ui/Hud.tsx#L324) | `.log` is centered (`left: 50%; bottom: 162px; width: min(760px, 68vw)`) directly across the lower orb/rings and hard-slices `turns.slice(-4)` with no scroll, search, timestamps, or task status. |
| 2 | **HIGH** | **Caption, error, and approval card stack/collide in the same bottom-center band** | [src/index.css](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/index.css#L297-L364) | `.caption` (`bottom: 118px`), `.error` (`bottom: 98px`), and `.approval-card` (`bottom: 112px`) all occupy `left: 50%` and overlap each other during errors/approvals/listening. |
| 3 | **HIGH** | **Low readability & contrast on user turns & HUD metadata** | [src/index.css](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/index.css#L280-L293) | `.log-user .log-text` uses `opacity: 0.52`, `.log-who` is `8px` at `opacity: 0.45`, `.brand-sub` is `9px` at `0.42`, `.hud-bottom` is `9px` at `0.38`. Uppercase `text-transform: uppercase` on `.hud` leaks into labels. |
| 4 | **HIGH** | **No Right System Intelligence Panel or Activity/Notification Feed** | [src/ui/Hud.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/ui/Hud.tsx#L268-L292) | Left/right rails only show flavor `SYSTEMS` ticks and a vertical `SIGNAL` bar. **Zero live CPU, RAM, `C:` disk, network, active apps, running tasks, or notification history** are visible. |
| 5 | **MEDIUM** | **No message metadata, raw vs normalized transcript split, or task lifecycle** | [src/store.ts](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/store.ts#L69-L75) | `Turn` holds only `{ id, role, text, tools? }`. Missing `timestamp`, `rawTranscript`, `normalizedTranscript`, `taskId`, `taskState`, `provider`, `latencyMs`, `errorCode`. |
| 6 | **MEDIUM** | **Bottom command bar lacks dedicated "Stop Active Task" vs "Stop Speaking" separation & clear mic hardware status** | [src/ui/Hud.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/ui/Hud.tsx#L402-L485) | `■ TO'XTA` conflates stopping TTS and cancelling tasks; `.cmd-bar` width `min(560px, 72vw)` crowds Uzbek button labels (`● BUYRUQ YOZILMOQDA`, `🎤 MIKROFONNI YOQISH`). |
| 7 | **MEDIUM** | **Inconsistent Uzbek localization strings inside JSX** | [src/ui/Hud.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/ui/Hud.tsx#L234-L263), [src/ui/Diagnostics.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/ui/Diagnostics.tsx#L172-L201) | Several Uzbek labels (`DIAGNOSTIKA`, `SIZ AYTINGIZ`, `MIKROFONNI YOQISH`, `OVOZ BENCHMARK`) are hardcoded in JSX instead of `src/lib/i18n.ts`, bypassing `uz-Cyrl` / `en` switching. |
| 8 | **MEDIUM** | **Unverified live UI reload state for Saved Messages** | Live Bridge probe | Live Bridge is on `Default` desktop (`desktopMatchesInput: true`, `telegramDirectSend: true`, `allowWrites: false`, `auditCount: 0`). Owner must confirm whether the Bridge was restarted after the Saved Messages slot-extractor fix. |
| 9 | **LOW** | **Global `text-transform: uppercase` + `pointer-events: none` on `.hud`** | [src/index.css](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/index.css#L52-L62) | Requires per-child `text-transform: none` and `pointer-events: auto` overrides across new panels. |
| 10 | **LOW** | **Monolithic `src/index.css` (1902 lines) & unmounted `Panels.tsx`** | `src/index.css` | Hard to maintain safely without modular CSS layers. |

## 3. Live Runtime Baseline (Read-Only Probe)

- `GET /health` → `HTTP 200`
- `GET /permissions` → `HTTP 200` (`allowWrites: false`, `freeOnly: true`, `groqSttEnabled: false`, `standingT1Apps: true`, `telegramDirectSend: true`)
- `GET /windows/diagnostics` → `HTTP 200` (`threadDesktop: Default`, `desktopMatchesInput: true`, `allowWrites: false`, `chromeBridgeAvailable: false`, `auditCount: 0`)
- Note: Existing `src/lib/voice-session-controller.ts` (`manualStopLatch`, `sessionGen`) and singleton `AudioPlaybackManager` (`src/lib/tts.ts`) are structurally sound and **MUST be preserved**.
