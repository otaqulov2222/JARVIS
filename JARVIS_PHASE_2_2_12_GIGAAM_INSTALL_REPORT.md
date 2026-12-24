# JARVIS Phase 2.2.12 — GigaAM Multilingual v2 Installation & Integrity Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED`** (installed cleanly in isolated `C:\Users\VAKSINA\.jarvis\venv-gigaam\` & `models\gigaam-v2\`; **production ASR NOT modified**)

---

## 1. Exact Model & Pinned Revision

- **Repository:** `ai-sage/GigaAM-Multilingual-v2`
- **Branch / Revision:** `rnnt` (RNN-T dual-head `raw` + `e2e` ASR)
- **Immutable Commit SHA:** **`c21483b5e185ff32f6fb2e2c801f92f4e7fbfee8`**
- **License:** MIT
- **Model Parameters:** `776,477,607` (`649` tensors: `620` `F16`, `29` `F32`) + VAD `1,339,777` (`178` `F32` tensors)
- **Download Time (sequential):** `225.4 s` (`model.safetensors`: `215.1 s`)

---

## 2. File Inventory & SHA-256 Verification

| File | Exact Size (bytes) | SHA-256 Digest | Verified |
|---|---|---|---|
| `LICENSE` | `1,061` | `d02ed0afc408cb4ed5eb34b233096ad8c3db8b6751cd9385276a6725dbf92925` | **`PASS`** |
| `README.md` | `4,508` | `b4abd662722aeea887d437f8449eb9524777efb984b62918cfd8c09a2df6b49e` | **`PASS`** |
| `config.json` | `3,561` | `a5d0b02874ba2956558a43a230b74faa71ae4dc491c26b68caf4f6c3cc862dda` | **`PASS`** |
| `vad_config.json` | `767` | `a2668614c2e0f8385115b6676c10c4cc02eb105bec4b4982582c56838c4b1141` | **`PASS`** |
| `modeling_gigaam.py` | `177,679` | `8d3f50834b60fe515d02232345314df083f9527910fb6e45fb5c4bd0f089c7a1` | **`PASS`** |
| `raw_tokenizer.model` | `26,877` | `c51fe228b747218891e3facdaeda12957065f4238452c377f38f76d3c2d4c423` | **`PASS`** (matches HF LFS) |
| `e2e_tokenizer.model` | `54,214` | `3b049685e51a893350452f31613b47f4bd7640857f53facdf32266de82df3c0a` | **`PASS`** (matches HF LFS) |
| `vad.safetensors` | `5,378,188` | `fd8dfeba717992416d7f76689977c4ae9e9cc99737c1853ed625355b9f2bf692` | **`PASS`** (matches HF LFS) |
| `model.safetensors` | `1,574,765,402` | `1ea6b24faa308791b02e6916450a63b2a2ff401a7d890e08deaf34fc2acfe869` | **`PASS`** (matches HF LFS) |

- Offline loading (`HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, `local_files_only=True`): **`PASS` (`1,746 ms`)**.

---

## 3. Remote Code Security Audit (`modeling_gigaam.py`)

Audited **before** executing any downloaded code:
- **Network calls (`urllib`, `requests`, `httpx`, `socket`):** **NONE**
- **Credential / env var access (`os.environ`, `getenv`):** **NONE**
- **Unsafe execution (`eval`, `exec`, `pickle`, `ctypes`, `__import__`):** **NONE**
- **Subprocess (`run` line 89):** Static list `["ffmpeg", "-nostdin", "-threads", "0", "-i", ...]` (no `shell=True`); bypassed completely in our validation script by passing in-memory `torch.Tensor` directly!
- **File writes (lines 1071, 1197):** Strictly inside optional user-invoked `to_onnx()` exporter.
- **Verdict:** **`PASS`**

---

## 4. Storage Accounting (`C:` Drive ONLY)

| Storage Check | Exact Bytes | SI MB (`10^6`) | Binary MiB (`2^20`) |
|---|---|---|---|
| `model.safetensors` | `1,574,765,402 B` | `1,574.77 MB` | `1,501.81 MiB` |
| Local downloaded total (9 files, excl. `.gitattributes`) | `1,580,412,257 B` | `1,580.41 MB` | `1,507.20 MiB` |
| HF repo reported (10 files, incl. `.gitattributes` `162 B`) | `1,580,412,419 B` | `1,580.41 MB` | `1,507.20 MiB` |
| **Exact diff (`HF repo − Local`)** | **`162 B`** | — | — *(exact `.gitattributes` file)* |

> **Discrepancy resolved:** Earlier text mixed **binary MiB** for the repo total (`1,507.20 MiB`) with **decimal SI MB** for `model.safetensors` (`1,574.77 MB`). Reconciled down to the single byte: `1,580,412,419 − 1,580,412,257 = 162 bytes` (`.gitattributes`).

| Checkpoint | `C:` Free Space |
|---|---|
| Before Phase 2.2.12 | **`96.56 GB`** |
| After `venv-gigaam` + CPU packages | **`95.27 GB`** (`-1.29 GB`) |
| After `gigaam-v2` weights + cache | **`93.80 GB`** (`-1.47 GB`) |
| Current verified free space (after A/B) | **`93.76 GB`** (floor `15.00 GB`) |

`D:` and `E:` drives were never inspected, accessed, or modified.
