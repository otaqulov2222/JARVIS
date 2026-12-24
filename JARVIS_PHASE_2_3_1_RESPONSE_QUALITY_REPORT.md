# JARVIS Phase 2.3.1 — Response Quality Report

**Date:** 2026-12-24  
**Scope:** Deterministic routing, Uzbek/RU/EN phrasing quality, zero internal leaks, zero unnecessary tool/permission calls.

## 1. Deterministic `capability_query` Coverage (24 Variations Tested)

All 24 variations now route to `intent = 'capability_query'` with:
- **0 LLM calls**
- **0 Windows tool calls**
- **0 permission prompts**
- **0 internal env/policy leaks** (checked against `/ALLOW_WRITES|process\.env|api[_\s-]?key|\*\*|##/i`)
- **0 Unicode replacement characters (`\uFFFD`)**

Tested inputs:
- Uzbek Latin & typos: `Nimalar qila olasan?`, `Nimalar qilolasan?`, `Nimalar qilaolasan?`, `Nimalar qila olasan o'zi?`, `Nimalar qilaolasan deyapman?`, `nmalar qilaolasan`, `nmalar qilaolasan deyabman?`, `Nmalar qila olasan?`, `Nima qilaolasan?`, `Nima qila olasan?`, `Nima qilolasan?`, `nimlar qilaolasan`, `Qanday imkoniyatlaring bor?`, `Imkoniyatlaringni ayt.`, `Nimalarni bilasan?`, `Sen kimsan?`, `O'zing haqingda ayt.`, `Telegramni ochmasdan nimalar qila olishingni tushuntir.`
- English: `What can you do?`, `What are your capabilities?`, `Who are you?`
- Russian: `Что ты умеешь?`, `Какие возможности у тебя есть?`, `Кто ты?`

## 2. Approved Natural Response Templates (`bridge/ai/orchestrator.mjs`)

- **Uzbek (`uz-Latn`):**  
  > Savollaringizga o‘zbek, rus va ingliz tillarida javob beraman, suhbatimiz davomini eslab qolaman, kompyuterdagi RAM, CPU va C: disk holatini tekshiraman, ruxsat etilgan loyiha fayllarini qidiraman hamda Telegram, Chrome, Edge, Cursor va Antigravity kabi o‘rnatilgan dasturlarni ochib bera olaman. Fayllarni o‘chirish va tizimni o‘zgartirish amallari hozircha o‘chirilgan.
- **Russian (`ru`):** Concise natural Russian equivalent (no `ALLOW_WRITES=false`).
- **English (`en`):** Concise natural English equivalent (no `ALLOW_WRITES=false`).
- **`thanks` (8 variations tested):** `Rahmat.`, `Raxmat`, `Katta rahmat!`, `Tashakkur`, `Спасибо`, `Благодарю`, `Thanks`, `Thank you!` → deterministic polite response (`0` LLM, `0` tools).
- **`followup` (deterministic local):**
  - `"Javobni qisqaroq ber."` → `"Qisqacha: <first sentence of last assistant reply>"`.
  - `"Nima uchun bu javobni tanlading?"` → honest explanation citing the previous request intent and verified local context.

## 3. Exact 8-Turn Live Sequence Verification (Unit/Integration Harness)

| Turn | Input | Expected Intent | Result | LLM Calls | Tools / Approvals |
|---|---|---|---|---|---|
| 1 | `Salom JARVIS.` | `greeting` | PASS | 0 | none / 0 |
| 2 | `Nimalar qilaolasan?` | `capability_query` | PASS | 0 | none / 0 |
| 3 | `Telegramni ochmasdan nimalar qila olishingni tushuntir.` | `capability_query` | PASS | 0 | none (`open_approved_app` NOT called) / 0 |
| 4 | `Oldingi savolim nima edi?` | `memory_recall` | PASS (recalled `"ochmasdan"` verbatim) | 0 | none / 0 |
| 5 | `Javobni qisqaroq ber.` | `followup` | PASS | 0 | none / 0 |
| 6 | `Kompyuterimda qancha RAM bor?` | `system_inspect` | PASS (mocked `64.0 GB` / `44.0 GB`) | 0 | `system_info` (read-only) / 0 |
| 7 | `Nima uchun bu javobni tanlading?` | `followup` | PASS | 0 | none / 0 |
| 8 | `Rahmat.` | `thanks` | PASS | 0 | none / 0 |

## 4. Open-Ended LLM Quality Caveat

For open-ended questions that genuinely require an LLM (outside deterministic intents), quality still depends on the active provider/model. Because `openrouter/free` currently auto-routes to `liquid/lfm-3-1.7b:free`, open-ended Uzbek generation quality will remain poor until the owner approves changing `JARVIS_PROVIDER_PRIORITY` (or pinning a stronger verified free model). **No silent priority change was made in Phase 2.3.1.**
