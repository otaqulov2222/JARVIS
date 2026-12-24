# JARVIS Phase 2.2.14 — Language Detection & Accuracy Analysis Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED (BUG ROOT CAUSE IDENTIFIED)`** / **`NEEDS OWNER MICROPHONE SESSION`** (real WER/CER pending owner-confirmed transcripts)

---

## 1. Confirmed Separate Bug: Russian + Latin App Name Classified as `"uz-ru"` / `"uz-Latn"`

*(Actual GigaAM transcript is **preserved verbatim** — NOT reinterpreted!)*

Direct reproduction using [bridge/language/language-detection.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-detection.mjs):

| Input Phrase | `cyr` / `lat` | `uz` / `ru` / `en` | `tech` | Returned `language` | Expected |
|---|---|---|---|---|---|
| `"Привет, Джарвис. Проверь оперативную память компьютера и открой Telegram."` | `0.87` / `0.13` | `0` / `8` / `0` | `[]` | **`uz-ru`** *(WRONG)* | `ru` (or `ru-en`) |
| `"Привет, Джарвис. Открой Chrome."` | `0.76` / `0.24` | `0` / `4` / `0` | `["chrome"]` | **`uz-ru`** *(WRONG)* | `ru` (or `ru-en`) |
| `"Открой Telegram."` | `0.43` / `0.57` | `0` / `2` / `0` | `[]` | **`uz-Latn`** *(WRONG)* | `ru` (or `ru-en`) |
| `"Telegramni och va kompyuterimning xotirasini tekshir."` | `0.00` / `1.00` | `11` / `0` / `0` | `[]` | `uz-Latn` *(OK)* | `uz-Latn` |
| `"Hello, Jarvis, please check my computer memory and open Chrome browser."` | `0.00` / `1.00` | `0` / `0` / `14` | `["chrome","browser"]` | `en` *(OK)* | `en` |

### Exact Root Cause
1. **`bridge/language/language-detection.mjs:88-98`:** When `cyrillicRatio >= 0.45 && latinRatio >= 0.12` and `hasUzbekCyrChar === false && uzbekScore === 0`, line **96** evaluates:
   ```js
   language = russianScore >= uzbekScore ? 'uz-ru' : 'uz-Latn'
   ```
   So **pure Russian (`uz=0, ru=8`) + one Latin app name (`Telegram` / `Chrome`)** returns **`'uz-ru'`** instead of **`'ru'`**!
2. **`bridge/language/language-detection.mjs:121-144`:** Short Russian commands with a longer English app name (e.g. `"Открой Telegram."` → `cyr=0.43, lat=0.57, uz=0, ru=2`) fall into the `latin` branch where `russianScore` is **never checked**, defaulting to **`'uz-Latn'`**!
3. `"telegram"` is missing from `TECH_ENGLISH_WORDS` (unlike `"chrome"`).

*(Per Phase 2.2.14 instructions, this is recorded as a separate language-detection defect without silently altering any GigaAM transcript.)*

---

## 2. Human Speech WER / CER Status

- **Real owner-confirmed transcripts recorded:** **`0`**
- **WER / CER reported:** **NONE** *(refusing to fabricate accuracy numbers without owner-confirmed ground truth!)*
