# JARVIS Phase 2.3.1 — Live Root Cause Report

**Date:** 2026-12-24  
**Scope:** Live failure reproduction and root-cause analysis for `"nmalar qilaolasan"` and `"nmalar qilaolasan deyabman?"`  
**Storage / Policy:** `C:` only (`93.34 GB` free), `ALLOW_WRITES=false`, `FREE_ONLY=true`, `ALLOW_PAID_MODELS=false`, `GROQ_STT_ENABLED=false`, `TELEGRAM_DIRECT_SEND=true`, Whisper production ASR, GigaAM flags `false`.

## 1. Observed Live Failures

Owner live testing after Phase 2.3.0 reported four simultaneous defects:
1. ~14 s latency on simple capability questions (`"nmalar qilaolasan"`, `"nmalar qilaolasan deyabman?"`).
2. Broken/unnatural Uzbek prose and nonsensical phrasing.
3. Unnecessary discussion of private files and internal system policies.
4. Raw Markdown tokens (`**`, `##`, `>`) rendered literally inside `ConversationPanel`.

## 2. Verified Root Causes

| # | Layer | Root Cause | Evidence |
|---|---|---|---|
| 1 | Intent Routing (`bridge/language/language-router.mjs`) | Rigid `capability_query` regex missed natural Uzbek spelling variants and typos (`"nmalar qilaolasan"`, `"nmalar qilaolasan deyabman?"`, `"nimlar qilaolasan"`, `"Nimalar qilolasan?"`, `"Telegramni ochmasdan nimalar qila olishingni tushuntir."`), as well as `thanks`, `"Oldingi savolim nima edi?"`, `"Javobni qisqaroq ber."`, and `"Nima uchun bu javobni tanlading?"`. Unmatched turns fell through to `'conversation'` and called the cloud LLM. | All failed inputs reproduced in Phase 2.3.1 audit and resolved deterministically after regex fix (`test/phase-231-live-quality.test.mjs`). |
| 2 | Model Routing (`bridge/ai/provider-config.mjs:151` + OpenRouter auto-router) | Default priority is `openrouter,groq,gemini,ollama-local,ollama-cloud`. Live `GET /providers` from running Bridge `PID 24176` confirmed `openrouter/free` auto-routed to **`liquid/lfm-3-1.7b:free`** (a tiny 1.7B parameter model). That model averaged **`15,759 ms`** and generated **`2,523` completion tokens** on only `930` prompt tokens — causing ~14–16 s delays, garbled Uzbek, policy rambling, and heavy Markdown output. | Live `GET /providers`: `activeProvider: "openrouter"`, `activeModel: "liquid/lfm-3-1.7b:free"`, `lastLatencyMs: 15759`, `avgLatencyMs: 15759`, `requests: 3`, `successes: 1`, `errors: 1`, `completionTokens: 2523`. |
| 3 | UI Rendering (`src/ui/layout/ConversationPanel.tsx`) | Assistant messages were rendered with plain text highlighting (`highlightMatch(body, query)`) instead of a Markdown renderer, so any `**`, `##`, `>`, or code syntax returned by a model appeared literally. | Replaced with pure React `SafeMarkdown` component (`src/ui/shared/SafeMarkdown.tsx`) with zero `dangerouslySetInnerHTML`. |
| 4 | Response Template (`bridge/ai/orchestrator.mjs`) | The Phase 2.3.0 `capability_query` template exposed internal env policy text (`ALLOW_WRITES=false`). | Removed completely in Phase 2.3.1; template now speaks natural Uzbek/RU/EN only. |

## 3. Additional Bugs Found & Fixed During Phase 2.3.1 Verification

1. **Cyrillic follow-up anchor (`bridge/language/language-router.mjs:72`):** `"Продолжи."` failed `test/phase-230-core-benchmark.test.mjs` because `^\s*` anchored to the start of `both = "${lower} ${rawLower}"` (where `lower` is transliterated Latin). Fixed using Unicode boundary `(?:^|[^\p{L}])` on `both`.
2. **Missing-vowel Uzbek typo (`bridge/language/language-router.mjs:60`):** `"nimlar qilaolasan"` failed `n[i]?mal[ae]r?`; broadened to `n[i]?m[ae]?l[ae]r?`.
3. **Provider-switch test conflict (`test/uzbek-intelligence.test.mjs:219`):** `"Oldingi savolim nima edi?"` now intentionally hits deterministic `memory_recall` (`local-fast`) instead of calling an LLM. Set `fastLocalRouting: false` in that provider-switch continuity test so it continues verifying `openrouter → groq` memory continuity verbatim.
4. **Static safety check false positive (`test/phase-231-live-quality.test.mjs:204`):** JSDoc comment in `SafeMarkdown.tsx` mentioned `dangerouslySetInnerHTML`; updated test to strip JS/TS comments before asserting zero usage.
5. **Cold V8 regex/Unicode compilation:** First-ever Latin call took `70.87 ms` and first-ever Cyrillic call took `200.52 ms` (one-time JIT/Unicode table compile in a fresh process). Warm steady-state dropped to `p50=0.28 ms`, `p95=2.62 ms`, `max=17.70 ms`.

## 4. Live Runtime State & Restart Requirement

- Running Bridge **`PID 24176`** (`24.12.2026 15:21:01`, `"C:\Program Files\nodejs\node.exe" bridge/server.mjs`) started **before** Phase 2.3.1 backend edits.
- Frontend changes (`SafeMarkdown.tsx`, `ConversationPanel.tsx`, `conversation-panel.css`) are already active via Vite HMR (`http://localhost:5173`, `task-994`).
- **Owner restart required** in the normal `Default`-desktop PowerShell window to activate Phase 2.3.1 backend edits (`language-router.mjs`, `orchestrator.mjs`) on port `8787`.

## 5. Security & Backups

- Backups saved to `C:\Users\VAKSINA\.jarvis\backups\phase-2-3-1\`:
  - `conversation-panel.css`
  - `ConversationPanel.tsx`
  - `language-router.mjs`
  - `orchestrator.mjs`
- Zero secrets read, logged, or modified. Zero paid models enabled. Zero changes to `src/scene/*`.
