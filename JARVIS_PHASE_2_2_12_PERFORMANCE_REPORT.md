# JARVIS Phase 2.2.12 — CPU, Streaming & GPU Feasibility Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED`** (CPU offline & streaming measured directly; GPU feasibility estimated read-only)  
**Hardware:** Intel Xeon E5-2686 v4 (`18c / 36t`), `63.84 GB` RAM, NVIDIA GTX 1650 (`4 GB` VRAM)

---

## 1. Non-Streaming CPU Performance (`language="auto"`, Offline)

- **Model Load Time:** **`1,746 ms`** (`1.75 s`)
- **RSS After Load:** **`4,754.3 MB`** (`4.64 GB`)
- **Overall Peak RSS:** **`4,860.6 MB`** (`4.75 GB` — **`7.4%`** of `63.84 GB` system RAM)
- **Inference Speed:** **`637–851 ms`** for `3.44–7.43 s` clips (**RTF `0.115–0.212`**, i.e., **4.7×–8.7× faster than real-time on CPU!**)

| Clip | Audio Duration | Wall Latency | CPU Time (all threads) | RTF | Peak RSS |
|---|---|---|---|---|---|
| `uz_greeting.wav` | `3.44 s` | `728 ms` | `12,359 ms` | `0.212` | `4,821.6 MB` |
| `uz_command.wav` | `3.92 s` | `637 ms` | `11,438 ms` | `0.163` | `4,830.4 MB` |
| `ru_command.wav` | `7.43 s` | `851 ms` | `15,156 ms` | `0.115` | `4,849.8 MB` |
| `en_command.wav` | `5.68 s` | `680 ms` | `12,375 ms` | `0.120` | `4,849.8 MB` |

---

## 2. Streaming Benchmarks (`uz_command.wav`, `3.92 s`, `320 ms` chunks, **`SYNTHETIC TEST ONLY`**)

| `future_context_ms` | Time to First Partial | Total Latency | RTF | Partials | Raw Concatenated Output *(without extra space)* |
|---|---|---|---|---|---|
| `160 ms` | `1,477 ms` | `5,406 ms` | `1.379` | `9` | `Telegramni och va kompyuterimning xotirasini tekshir.` |
| `320 ms` | `1,554 ms` | `5,103 ms` | `1.302` | `8` | `Telegramni och va kompyuterimning xotirasini tekshir.` |
| **`640 ms`** *(best measured)* | **`762 ms`** | **`2,908 ms`** | **`0.742`** | `5` | `Telegramni och va kompyuterimning xotirasini tekshir.` |

- **Key finding:** Partial deltas (`"Teleg"`, `"ramni och"`, `"va kompyuterim"`, `"ning xotirasini"`, `"tekshir"`, `"."`) are sub-word chunks — concatenating **directly without inserting spaces** produces the exact sentence.
- **Best mode:** For JARVIS short commands, **non-streaming in-memory `forward()` + `_decode()`** is dramatically faster (**`637 ms` final** vs `2,908 ms` streaming); if live captions are desired later, **`future_context_ms=640`** is the fastest streaming mode (`762 ms` first partial, RTF `0.742`).

---

## 3. Optional GPU Feasibility Estimate (`GTX 1650`, `4,096 MB` VRAM — Read-Only)

- **Weights (`776,477,607` params):** `FP32 = 2,962.0 MB` (does **NOT** fit cleanly with activations), **`FP16 = 1,481.0 MB`** (estimated peak **`2,497.4 MB`** → **fits in 4 GB VRAM**).
- **CUDA installed in `venv-gigaam`:** `false` (CPU-only as approved).
## 4. Sequential CPU Comparison Summary (`SYNTHETIC TEST ONLY`)

| Model | Load Time | Peak RSS | Avg Inference (`uz/ru/en`) | Faster Than Real-Time? |
|---|---|---|---|---|
| `whisper-base-uzbek` *(current prod)* | `624 ms` | `829.4 MB` | `1,000 ms` | Yes (`0.15–0.26` RTF) |
| `whisper-small-uzbek` | `684 ms` | `1,763.3 MB` | `2,377 ms` | Yes (`0.28–0.71` RTF) |
| `whisper-medium-uzbek` | `864 ms` | `4,470.7 MB` | `7,363 ms` | **No** (`1.11–1.96` RTF) |
| **`GigaAM-Multilingual-v2` (`rnnt`)** | `1,746 ms` | `4,860.6 MB` | **`724 ms`** | **Yes (`0.115–0.212` RTF — fastest!)** |
