# JARVIS — Universal Tool Registry Specification

**Date:** 2026-12-23  
**Design Rule:** Stable, language-independent tool names and JSON schemas. Tool parameters **never** change based on whether the owner spoke Uzbek Latin, Uzbek Cyrillic, Russian-mixed, or English. Every tool returns `{ ok, verified, evidence, error?, errorCode? }` — **missing `verified` MUST default to `false` (fixing `tool-registry.mjs:197–200`)**.

---

## 1. Risk Tiers

| Tier | Policy When `ALLOW_WRITES=false` | Approval Rule | Examples |
|---|---|---|---|
| **T0 — Read-Only Safe** | ALLOWED | Auto-approved, audited | System info, active window, list windows, search approved folders, browser tabs, task status |
| **T1 — Reversible Low-Risk** | ALLOWED (scoped) | Configured allowlist or single prompt; audited | Focus approved window, capture screen (consent), read clipboard (consent), open approved public URL, launch allowlisted app |
| **T2 — State-Changing Medium** | **BLOCKED until approved phase** | Explicit per-action approval (local HUD or signed remote approval) + idempotency key | Create/edit file in approved roots, UIA action on non-sandbox app, browser click/form fill, Office doc create/save, keyboard/mouse inside target window |
| **T3 — High-Risk / Sensitive** | **HARD-BLOCKED by default** | Explicit **fresh** human authorization showing exact target + preview + rollback; never auto-approved; **never** allowed in background | Send Telegram/email message, file upload, delete (Recycle Bin only), elevated PowerShell (requires manual UAC), software install, security/firewall change, payments/purchases, password/credential access |

---

## 2. Dynamic Schema Routing (Token Budget Protection)

Current Bridge sends **all 24 tool schemas (~2.5–3k tokens)** on every LLM turn, quickly hitting Groq Free Plan's `8,000` TPM ceiling.

**Target rule:** Attach only the **intent-relevant subset (4–8 tools)** + `app_state` + `task_status` per step, with an automatic fallback tool (`request_tool_group`) if the model needs another category. Cuts per-turn token usage by **60–75%**.

---

## 3. Standard Tool Contract (Every Tool)

```json
{
  "name": "win_launch_app",
  "group": "windows-apps",
  "version": "1.0.0",
  "risk": "T1",
  "adapterPriority": ["cli", "native-api"],
  "requiresUnlockedDesktop": true,
  "requiresIdempotencyKey": true,
  "timeoutMs": 10000,
  "untrustedOutput": false,
  "parameters": { "type": "object", "required": ["appId"], "properties": {} },
  "verify": "Post-action check confirming process PID + visible HWND exist.",
  "rollback": "Optionally close newly spawned window handle only if owner asks."
}
```

Every execution records:
```json
{
  "taskId": "tsk_...",
  "stepId": "stp_02",
  "tool": "win_launch_app",
  "targetIdentity": { "hwnd": 1180218, "pid": 6212, "title": "Google Chrome" },
  "risk": "T1",
  "decision": "approved",
  "idempotencyKey": "tsk_.../stp_02",
  "status": "ok",
  "verified": true,
  "verificationEvidence": { "pidAlive": true, "hwndVisible": true },
  "recoveryState": "none",
  "durationMs": 412,
  "at": "2026-12-23T13:30:00.000Z"
}
```

---

## 4. Universal Tool Groups (Complete Catalog)

### Group A: `system` (T0 / T3 for elevated)
| Tool | Risk | Current Status | Verification Method |
|---|---|---|---|
| `system_info` | T0 | Implemented | OS/CPU/RAM/disk (`C:` only!) snapshot |
| `app_state` | T0 | Implemented | Provider, policy, memory, active task snapshot |
| `win_screen_health` | T0 | Implemented | `desktopMatchesInput`, `logonUiRunning`, session ID |
| `win_displays` | T0 | Implemented | Monitor bounds & primary display |
| `ps_run_template` | T1/T2 | **Planned** | Fixed allowlisted diagnostic templates only (no raw strings) |
| `ps_request_elevated` | T3 | **Planned** | Shows exact command + manual UAC prompt; never auto-elevates |

### Group B: `files` (T0 / T2 / T3)
| Tool | Risk | Current Status | Notes |
|---|---|---|---|
| `fs_list_dir` | T0 | Implemented (workspace) | Extend to approved roots (`Desktop`, `Documents`, `Downloads`, `JARVIS` project) |
| `fs_search` | T0 | Implemented (workspace) | Add extension filter (`pdf`, `xlsx`, `docx`), modified date filter, approved roots |
| `fs_read_text` | T0 | Implemented (workspace) | Size limit + secret redaction + symlink check |
| `fs_create_file` | T2 | Planned | Atomic write, refuses overwrite unless `overwrite: true` + approved |
| `fs_edit_file` | T2 | Planned | Diff preview + backup in `C:\.jarvis\backups\` before edit |
| `fs_move_to_recycle_bin` | T3 | Planned | **NO permanent `rm`/`unlink` tool ever** |

### Group C: `windows-apps` & `desktop` (T0 / T1 / T2)
| Tool | Risk | Current Status | Notes |
|---|---|---|---|
| `win_running_apps` | T0 | Implemented | Process + HWND + responding check |
| `win_list_windows` | T0 | Implemented | Visible windows, PID, bounds, active flag |
| `win_active_window` | T0 | Implemented | Current foreground HWND/PID/title |
| `win_launch_app` | T1 | Partial (5 apps) | Expand allowlist: `cursor`, `antigravity`, `telegram`, `word`, `excel`, `powerpoint`, `vscode`, `powershell` (strict absolute paths, verified PID/HWND) |
| `win_focus_window` | T1 | Implemented | Verifies `GetForegroundWindow() === targetHwnd` |
| `win_capture_screen` | T1 | Implemented | PNG to `C:\.jarvis\captures\`, magic-byte + size verified |
| `read_clipboard` | T1 | Implemented | Consent required, secret-redacted, **marked `untrustedOutput: true`** |
| `win_uia_inspect` | T0 | Verified (WPF) | `FromHandle` + `FindAll` + `ControlView`/`RawView`, filters numeric HWNDs |
| `win_uia_action` | T2 | Verified (WPF) | `expectedPid` + `strictTitle` + `IsPassword` block + before/after check |
| `win_keyboard_action` | T2/T3 | Blocked (RO) | Allowed only with `ALLOW_WRITES` or `InputSandbox` + `IsPassword` block |
| `win_mouse_action` | T2/T3 | Blocked (RO) | Window-rect bounded + post-action visual/UIA verify |
| `win_visual_act` | T2 | Planned | Screenshot → vision LLM coordinates → bounded click + mandatory after-screenshot verify |

### Group D: `app-adapters` (T1 / T2 / T3)
| Tool | Risk | Target Behavior |
|---|---|---|
| `ide_open_project` | T1 | Open approved project path in Cursor / Antigravity / VS Code via CLI; verify window title |
| `ide_submit_prompt` | T2 | Focus IDE, verify exact window/project, submit prompt after approval, monitor completion |
| `office_excel_create` | T2 | Create `.xlsx` via OpenXML/COM inside approved root; verify file readable & sheet/row count |
| `office_word_create` | T2 | Create `.docx` inside approved root; verify file readable |
| `telegram_find_contact` | T1 | Search Telegram Desktop UIA (read-only) — **untrusted output** |
| `telegram_prepare_draft` | T2 | Open chat & fill draft box — **does NOT press Send** |
| `telegram_send_message` | T3 | **Always requires explicit approval** showing recipient + exact message text |

### Group E: `browser` (Independent JARVIS MV3 Extension — Phase 4)
| Tool | Risk | Notes |
|---|---|---|
| `browser_status` | T0 | Check independent JARVIS Native Messaging host + extension heartbeat |
| `browser_tabs_list` | T0 | List tabs (origin + title fenced as untrusted) |
| `browser_open_url` | T1 | SSRF-vetted public `http(s)` URL; **verify tab URL actually landed!** |
| `browser_switch_tab` | T1 | Switch active tab by `tabId` and verify |
| `browser_read_page` | T0 | A11y tree / visible text — **strictly fenced `<untrusted_web_data>`** |
| `browser_interact` | T2 | Click/fill `[ref_N]` inside non-blocked domain; verify DOM state change |
| `browser_youtube_play` | T1 | Search YouTube, navigate to selected video, trigger play, verify `<video>` `paused === false` |
| `browser_submit_sensitive` | T3 | Any form submit touching checkout/email/post/settings/auth requires fresh T3 approval |

### Group F: `tasks` & `remote` (T0 / T1)
| Tool | Risk | Notes |
|---|---|---|
| `task_status` | T0 | Inspect running/completed background DAG tasks |
| `task_cancel` | T1 | Cancel running task cleanly via `AbortSignal` |
| `remote_notify` | T1 | Push structured report or approved screenshot to paired owner device |
