# JARVIS Phase 2.3.1 — Acceptance Report

**Date:** 2026-12-24  
**Status:** **CODE & REGRESSION VERIFIED — LIVE BACKEND RESTART PENDING OWNER**  
**Phase boundary:** STOP after Phase 2.3.1. Do NOT start Phase 2.4. Provider priority NOT changed without owner approval.

## 1. Verification Matrix (Strictly Separated)

### A. Unit & Regression Tests (`node --test`)
| Suite | Result | Details |
|---|---|---|
| `test/phase-231-live-quality.test.mjs` (52 live-equivalent cases + SafeMarkdown safety) | **2/2 PASS** | `cold_latn=70.87ms`, `cold_cyrl=200.52ms`, `warm_count=24`, **`p50=0.28ms`**, **`p95=2.62ms`**, **`max=17.70ms`**. Zero LLM calls, zero tools, zero approvals, zero leaks on all 24 capability & 8 thanks & 8-turn sequence cases. |
| `test/phase-230-core-benchmark.test.mjs` (60-case benchmark) | **PASS** | Cyrillic `Продолжи.` fixed and passing. |
| `test/uzbek-intelligence.test.mjs` (8 tests) | **8/8 PASS** | Provider-switch memory continuity tested with `fastLocalRouting: false`. |
| Full `node --test` | **157 PASS, 0 FAIL, 1 SKIP (WSL)** | `158` total, `12` suites, `20.55 s`, exit code `0`. |

### B. Production Build
| Command | Result | Details |
|---|---|---|
| `npm.cmd run build` (`tsc -b && vite build`) | **PASS** | `1.77 s`, exit code `0`, `631` modules transformed. |

### C. Live Browser & Running Bridge Observations
| Check | Result | Evidence |
|---|---|---|
| `http://localhost:5173` reload & errors | **PASS** | `0` console/page errors; `final_step_102.png`. |
| Three-zone layout + untouched orb | **PASS** | Duplicate top-right pills removed; zero overlap. |
| Live `"Salom JARVIS."` via ControlBar | **PASS** | `"Salom. Qanday yordam beray?"` in **`316 ms`**, rendered inside `.cmd-md`. |
| SafeMarkdown CSS loaded live | **PASS** | `.cmd-md`, `.cmd-md-h2`, `.cmd-md-quote`, `.cmd-inline-code`, `.cmd-code-block` confirmed in `<style>`. |
| Live `"nmalar qilaolasan"` on Bridge `PID 24176` | **PENDING RESTART** | `PID 24176` started `15:21:01` **before** Phase 2.3.1 edits to `language-router.mjs` and `orchestrator.mjs`. |
| Live rich multi-block Markdown reply in Chromium | **NOT YET RE-TESTED** | Only plain greeting reply rendered live during this check. |
| Live Groq/Gemini chat generation latency | **NOT YET TESTED** | `GET /providers` shows `req/ok/err: 0/0/0` (only health probe latencies `527 ms` / `432 ms`). |

## 2. Security & Environment Compliance

- `C:` drive ONLY (`93.34 GB` free / `145.02 GB` used; floor `15 GB`; `D:`/`E:` untouched).
- `ALLOW_WRITES=false`, `FREE_ONLY=true`, `ALLOW_PAID_MODELS=false`, `AUTO_TOP_UP=false`, `GROQ_STT_ENABLED=false`, `TELEGRAM_DIRECT_SEND=true`.
- Whisper remains production ASR; GigaAM flags remain `false`.
- Zero new packages or model downloads. Zero `.env` secrets read/logged.
- Backups preserved at `C:\Users\VAKSINA\.jarvis\backups\phase-2-3-1\`.

## 3. Exact PowerShell Command for Owner to Restart Bridge (`PID 24176`)

Run this in your **normal unlocked Windows PowerShell** window (NOT an isolated agent shell) to activate Phase 2.3.1 backend changes on the `Default` desktop:

```powershell
# 1. Stop only the verified old Bridge process (PID 24176)
Get-CimInstance Win32_Process -Filter "ProcessId=24176" | Select-Object ProcessId, CommandLine
Stop-Process -Id 24176

# 2. Start the updated Bridge from the project folder
Set-Location 'C:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main'
node bridge/server.mjs
```

After restarting, test `"nmalar qilaolasan"` and `"nmalar qilaolasan deyabman?"` directly in the UI — both should answer instantly with zero tool calls and zero `ALLOW_WRITES` text.

## 4. Decision Needed From Owner

- Approve (or decline) changing `JARVIS_PROVIDER_PRIORITY` from `openrouter,groq,gemini,ollama-local,ollama-cloud` to put `groq` / `gemini` ahead of `openrouter` (whose `openrouter/free` currently selects `liquid/lfm-3-1.7b:free @ 15,759 ms`).
