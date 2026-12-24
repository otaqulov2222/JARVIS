# JARVIS UX/UI Redesign — Stage 1 Design Tokens Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED`**  
**Scope:** Token foundation only (`src/styles/tokens.css`, imported before `src/index.css` in `src/main.tsx`). **Zero layout migration and zero changes to `src/scene/*` (central JARVIS orb preserved verbatim).**

## 1. File & Backup

- **Created:** [src/styles/tokens.css](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/styles/tokens.css)
- **Modified:** [src/main.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/main.tsx) (added `import './styles/tokens.css'`)
- **Backup:** `C:\Users\VAKSINA\.jarvis\backups\ux-redesign\stage-1\main.tsx`

## 2. Token Categories Defined (`1920 × 1080` Desktop Reference)

- **Brand palette:** `--jarvis-cyan` (`#00e5ff`), `--jarvis-teal` (`#12908f`), `--jarvis-teal-deep`, `--jarvis-bg` (`#01060c`), `--jarvis-bg-elevated`.
- **Surfaces & borders:** `--surface-panel`, `--surface-card`, `--surface-card-hover`, `--surface-input`, `--surface-overlay`, `--border-subtle`, `--border-default`, `--border-active`, `--border-warn`, `--border-danger`.
- **Accessible text hierarchy:** `--text-primary` (`#eaf9ff`), `--text-secondary` (`#a7d4e2`), `--text-muted` (`#6c97a6`), `--text-inverse`.
- **Status colors:** `--status-ok`, `--status-info`, `--status-warn`, `--status-danger`, `--status-idle` (+ matching `*-bg` fills).
- **Typography & scale:** `--font-display`, `--font-body`, `--font-mono`, `--text-xs` (`11px` floor) through `--text-xl` (`22px`).
- **Spacing, radii, shadows, focus:** `--space-1`..`--space-8`, `--radius-xs`..`--radius-pill`, `--shadow-panel`, `--shadow-card`, `--glow-*`, `--focus-ring`.
- **Motion & z-index:** `--dur-instant`..`--dur-slow` (honors `prefers-reduced-motion: reduce`), `--z-scene` (`1`) through `--z-modal` (`40`).
- **3-zone layout vars:** `--layout-header-h: 56px`, `--layout-footer-h: 76px`, `--layout-left-w: 400px`, `--layout-right-w: 380px`, `--btn-min-h: 38px`.

## 3. Verification

- Verified by `test/stage-1.test.mjs` (`defines complete token system...` **`PASS`**).
- `npm.cmd run build` **`PASS (1.87 s)`** (`dist/assets/index-Cj9wfqkV.css` bundled cleanly).
