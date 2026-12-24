# JARVIS — Component Design System

**Visual Identity:** Preserves the original dark sci-fi cyan/teal technology palette (`--interface: #00e5ff`, `--bg: #01060c`), restrained glow, crisp glass surfaces, and zero excessive brightness or clutter.  
**Default Locale:** `uz-Latn` (ALL user-visible labels routed through `src/lib/i18n.ts` so `uz-Cyrl` and `en` switch consistently!).

## 1. Design Tokens (`src/styles/tokens.css`)

```css
:root {
  /* Core brand (matches existing orb exactly) */
  --jarvis-cyan: #00e5ff;
  --jarvis-teal: #12908f;
  --jarvis-bg: #01060c;

  /* Surfaces (elevated dark glass, never hides orb ambience) */
  --surface-panel: rgba(2, 12, 20, 0.72);
  --surface-card: rgba(6, 22, 34, 0.68);
  --surface-input: rgba(1, 10, 18, 0.84);
  --border-subtle: rgba(0, 229, 255, 0.16);
  --border-active: rgba(0, 229, 255, 0.52);

  /* Accessible text hierarchy (WCAG AA on dark glass!) */
  --text-primary: #eaf9ff;      /* >= 14:1 contrast */
  --text-secondary: #a7d4e2;    /* >= 8:1 contrast */
  --text-muted: #6c97a6;        /* >= 4.7:1 contrast (replaces opacity 0.38!) */

  /* Semantic state colors */
  --state-ok: #34f5a8;          /* verified / mic live / standing T1 */
  --state-warn: #ffb547;        /* pending approval / warning / degraded */
  --state-danger: #ff6b6b;      /* error / recording / blocked */
  --state-info: #53c9ff;        /* running / notification info */

  /* Typography */
  --font-display: 'Chakra Petch', system-ui, sans-serif;
  --font-body: system-ui, -apple-system, 'Segoe UI', sans-serif;
  --font-mono: 'JetBrains Mono', ui-monospace, monospace;

  /* Spacing & radius */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --radius-sm: 4px;
  --radius-md: 8px;
}
```

## 2. Typography Scale

| Role | Font | Size | Weight | Notes |
|---|---|---:|---:|---|
| Brand Title | `--font-display` | `18px` | `600` | Tracking `0.28em`, uppercase |
| Panel Heading | `--font-display` | `11px` | `600` | Tracking `0.18em`, uppercase |
| Conversation Message | `--font-body` | `14px` | `400` | Line-height `1.55`, **normal case** (never forced uppercase!) |
| Metric Value | `--font-mono` | `13px` | `500` | Tabular numerals (`font-variant-numeric: tabular-nums`) |
| Meta / Timestamp / Badge | `--font-mono` | `11px` | `400` | Minimum `11px` (replaces unreadable `8px` labels!) |

## 3. Core Component Inventory

| Component | File (Proposed) | Purpose |
|---|---|---|
| `TopBar` | `src/ui/layout/TopBar.tsx` | Brand mark, Desktop/Bridge pill, active AI provider pill, panel toggles (mobile/laptop), permanent `DIAGNOSTIKA` button |
| `ConversationPanel` | `src/ui/conversation/ConversationPanel.tsx` | Search bar, scrollable chronological message list, auto-scroll pinned to bottom unless user scrolled up, deduplicated by canonical `id` |
| `MessageBubble` | `src/ui/conversation/MessageBubble.tsx` | Role badge, timestamp, exact `rawTranscript`, collapsible `normalizedTranscript` diff, `TaskStateBadge`, provider/latency chip, inline error |
| `OrbStage` | `src/ui/stage/OrbStage.tsx` | Transparent wrapper over **UNTOUCHED `<Scene />`**, below-orb real mic/task status pill, live RMS bar, non-overlapping approval dock |
| `SystemIntelligencePanel` | `src/ui/system/SystemIntelligencePanel.tsx` | Real CPU/RAM/`C:` disk/network meters, active apps list, voice/STT/TTS/AI stack card, permissions badge (`ALLOW_WRITES=false`, `TELEGRAM_DIRECT_SEND=true`), last updated time |
| `ActivityFeed` | `src/ui/system/ActivityFeed.tsx` | Distinct notification & audit stream (`timestamp`, `source`, `severity`, `text`, plain text only, untrusted badge) |
| `ControlBar` | `src/ui/layout/ControlBar.tsx` | Mic ON/OFF button (stateful hardware indicator), Uzbek text input, `■ Ovoz` button, `■ Vazifa` button, `Yuborish` button |
| `TaskStateBadge` | `src/ui/shared/TaskStateBadge.tsx` | Canonical 8 states: `requested`, `accepted`, `running`, `completed`, `verified`, `failed`, `cancelled`, `timed_out` |

## 4. Accessibility & Interaction Standards

- Minimum interactive hit target: **`38px`** height on control bar buttons.
- Clear `:focus-visible` cyan outline (`2px solid #00e5ff`) on every button, input, and toggle.
- `aria-live="polite"` on live status line and notification count; `role="alertdialog"` on approval cards.
- Honors `prefers-reduced-motion: reduce` (no forced animations on reduced-motion systems).
- All Uzbek Latin apostrophes normalized cleanly (`o‘`, `g‘`, or ASCII `'` consistently) via `src/lib/i18n.ts`.
