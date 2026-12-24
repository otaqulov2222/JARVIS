# JARVIS Phase 2.3.2 — Uzbek Quality Report

**Date:** 2026-12-24  
**Scope:** Exact evaluation of Uzbek grammar, naturalness, factual correctness, instruction compliance, unwanted Markdown leakage, and truncation across all 9 benchmark responses.

## 1. Test Prompts (Identical Across All Providers)

1. `"CRM tizimi biznesga nima uchun kerak? Uchta qisqa bandda tushuntir."`
2. `"RAM va virtual xotira o‘rtasidagi farqni sodda o‘zbek tilida tushuntir."`
3. `"API va webhook o‘rtasidagi farq nima?"`

## 2. Detailed Output Evaluation

### A. Groq — `openai/gpt-oss-120b` (`3/3` usable, excellent Uzbek)

- **Prompt 1 (CRM):**
  > CRM tizimi mijoz ma'lumotlarini bir joyda to‘plash va tahlil qilish imkonini beradi, shu bilan savdo jarayonini tezlashtiradi.  
  > Ushbu tizim mijozlar bilan aloqalarni kuzatib, shaxsiylashtirilgan xizmat va marketing kampaniyalarini yaratishga yordam beradi.  
  > Natijada mijozlar sadoqati oshadi, sotuv hajmi
  - Language: Uzbek Latin (`uz-Latn`). Grammar/Naturalness: **Excellent**. Factual correctness: **High**.
  - Instruction compliance: **High** (3 distinct short points, no bullet/markdown symbols per system prompt!).
  - Markdown leakage: **None**. Truncated: **Yes** (`finish=length` at `128` tokens; `30` reasoning tokens consumed budget).

- **Prompt 2 (RAM vs virtual memory):**
  > RAM – kompyuterning asosiy operativ xotirasi, ma’lumotlar va dasturlar shu yerda to‘g‘ridan‑to‘g‘ri, tezkor ishlash uchun saqlanadi. Virtual xotira esa qattiq diskdagi bir fayl (yoki bo‘lim) bo‘lib, RAM yetar
  - Language: Uzbek Latin. Grammar/Naturalness: **Excellent**. Factual correctness: **High**.
  - Markdown leakage: **None**. Truncated: **Yes** (`finish=length`, `45` reasoning tokens).

- **Prompt 3 (API vs webhook):**
  > API – dasturiy interfeys bo‘lib, mijoz (klient) serverga so‘rov yuboradi va javobni kutadi; webhook esa server tomonidan belgilangan URLga voqea sodir bo‘lganda avtomatik “push” xabar yuboradi, ya’ni mijoz kutmay,
  - Language: Uzbek Latin. Grammar/Naturalness: **Excellent**. Factual correctness: **High** (exact pull vs push distinction!).
  - Markdown leakage: **None**. Truncated: **Yes** (`finish=length`, `51` reasoning tokens).

> **Practical takeaway for Groq:** Under `max_tokens=128`, `openai/gpt-oss-120b` uses `30–51` tokens for reasoning, so in normal production chat (outside this 128-token test) a higher cap such as `max_tokens=384–512` would prevent mid-sentence clipping while keeping sub-second speed.

### B. OpenRouter — `openrouter/free` (`1/3` empty, `2/3` poor/inaccurate Uzbek)

- **Prompt 1 (`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`):**
  - Visible text: **`""` (0 chars!)** — all `128` completion tokens were spent on `reasoning_tokens=128` (`reasoningChars=411`). Complete failure for user-facing output under a 128-token cap.

- **Prompt 2 (`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`):**
  > RAM – fizikiy hujra, xotirani tez kirish va chiqarishga yordam beradi.  
  > Virtual xotira – kompyuteringizdagi “xotira” hissi, RAM ga tekshiruvchi va qo‘shimcha fayllarni boshqarishga xizmat qiladi.
  - Language: Uzbek Latin. Grammar/Naturalness: **Poor** (*"fizikiy hujra"*, *"xotira hissi"*, *"RAM ga tekshiruvchi"*).
  - Factual correctness: **Incorrect / misleading**.
  - Markdown leakage: **None**. Truncated: **No** (`finish=stop`, `121` tokens, `50` reasoning).

- **Prompt 3 (`recursive/flint-v1.1:free`):**
  > **API** — bu shaxsiy kompyuter bilan aloqa ochadigan (interfeys). Foyd
  - Language: Uzbek Latin. Grammar/Naturalness: **Weak**. Factual correctness: **Incorrect** (defines API as talking to a personal computer; never reaches webhook!).
  - Markdown leakage: **YES (`**API**`)**. Truncated: **Yes** (`finish=length`, `111` reasoning tokens out of `128`!).

### C. Gemini — `gemini-3.8-flash` (`0/3` failed — no text produced)

- All 3 calls failed (`HTTP 503`, `timeout 30,016.5 ms`, `HTTP 503`). **No Uzbek text could be evaluated.**
