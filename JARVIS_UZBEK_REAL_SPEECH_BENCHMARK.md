# JARVIS — Real Human Uzbek Speech Benchmark Specification

- **Date:** 2026-12-24
- **Status:** **`AWAITING_OWNER_RECORDINGS`** *(real human speech benchmark has NOT been fabricated or substituted with synthetic TTS audio)*
- **Manifest File:** [uzbek-real-speech-benchmark.json](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/fixtures/uzbek-real-speech-benchmark.json)
- **Private Audio Storage Policy:** Owner-approved recordings live strictly locally under `C:\Users\VAKSINA\.jarvis\voice-benchmark\` (`C:` only, never committed, never uploaded to cloud).

## 1. Strict Honesty Rule
- Generated Gapiring TTS samples (`uzbek-m1.wav`, `uzbek-f1.wav`) are **synthetic pipeline smoke tests ONLY** — they MUST NEVER be cited as real human Uzbek speech accuracy.
- Whisper Base (`navai-uz/whisper-base-uzbek`) **remains NOT verified as reliable for real human Uzbek speech** until this benchmark is executed on actual owner recordings.
- Whisper Medium (`navai-uz/whisper-medium-uzbek`, `2.85 GB`) has **NOT been downloaded** (separate approval required).

## 2. Benchmark Cases Prepared (10 Starter Owner-Recorded Slots)
| ID | Category | Expected Utterance | Expected Intent | Entities | Noise |
|---|---|---|---|---|---|
| `hr_01` | `natural_greeting` | `Assalomu alaykum, JARVIS.` | `conversation` | `JARVIS` | `quiet` |
| `hr_02` | `system_command` | `Kompyuterimning xotirasini tekshir.` | `system_inspect` | `[]` | `quiet` |
| `hr_03` | `mixed_app_open` | `JARVIS, Chrome dasturini och.` | `open_resource` | `JARVIS`, `Chrome` | `quiet` |
| `hr_04` | `long_multi_step` | `Antigravity dasturini och va VaksinaMed loyihasini top.` | `file_lookup` | `Antigravity`, `VaksinaMed` | `quiet` |
| `hr_05` | `colloquial_weather` | `Menga bugungi ob-havo haqida ma'lumot ber.` | `conversation` | `[]` | `quiet` |
| `hr_06` | `standby_control` | `Men hozir bandman, keyingi buyruqni kut.` | `conversation` | `[]` | `quiet` |
| `hr_07` | `file_search_uz` | `Ish stolimdagi PDF fayllarni top.` | `file_lookup` | `[]` | `quiet` |
| `hr_08` | `mixed_telegram` | `Telegram dasturini och.` | `open_resource` | `Telegram` | `quiet` |
| `hr_09` | `noisy_command` | `JARVIS, tizim holatini tekshir.` | `system_inspect` | `JARVIS` | `noisy` |
| `hr_10` | `silence_negative` | *(ambient silence)* | `no_speech` | `[]` | `ambient_silence` |

## 3. Metrics to Measure (Once Owner Recordings Are Supplied)
- **WER** (Word Error Rate) & **CER** (Character Error Rate) on exact `rawTranscript`
- **Intent Accuracy** (`resolveLanguageTurn`)
- **Entity Accuracy** (`resolvedEntities`)
- **False Transcript Rate** (hallucinations accepted on `hr_10` or background noise)
- **No-Speech Detection Rate** (`accepted: false`, `qualityStatus: 'no_speech'`)
- **End-to-End Command Accuracy** (real speech → accurate transcript → authorized action → single Uzbek TTS reply)

## 4. Current Baseline Results (Synthetic Smoke Tests ONLY — NOT Human Speech)
- `silence_2s.wav` → `accepted: false`, `qualityStatus: 'no_speech'`, `text: ''`, `avgLogProb: null` (**PASS — zero hallucination**)
- `uzbek-m1.wav` → `"assalomu aleykum men janriy aytsa yordamchisiman sizga qanday yordom bera olaman"`, `avgLogProb: -0.1025`, `latencyMs: 1856ms` *(shows real Whisper Base weaknesses on `"JARVIS"` and `"yordam"` even on clean synthetic audio)*
