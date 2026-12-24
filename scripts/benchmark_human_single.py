#!/usr/bin/env python3
"""
Isolated single-model offline Uzbek Whisper benchmark worker (Phase 2.2).
Measures real PeakWorkingSet64 via K32GetProcessMemoryInfo on Windows 64-bit,
uses offline local_files_only=True, CPU-only torch.float32, language="uz",
task="transcribe", and writes results to JSON without modifying production.
"""

from __future__ import annotations

import ctypes
import json
import math
import os
import sys
import time
from ctypes import wintypes
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_HOME"] = r"C:\Users\VAKSINA\.jarvis\models\hf"
os.environ["TOKENIZERS_PARALLELISM"] = "false"

import numpy as np
import soundfile as sf
import torch
from scipy.signal import resample_poly
from transformers import WhisperForConditionalGeneration, WhisperProcessor

TARGET_SR = 16000


class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD),
        ("PageFaultCount", wintypes.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
    ]


def peak_rss_mb() -> float | None:
    """Read real process PeakWorkingSetSize on 64-bit Windows via Kernel32."""
    try:
        pmc = PROCESS_MEMORY_COUNTERS()
        pmc.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
        k32 = ctypes.windll.kernel32
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        k32.K32GetProcessMemoryInfo.argtypes = [
            wintypes.HANDLE,
            ctypes.POINTER(PROCESS_MEMORY_COUNTERS),
            wintypes.DWORD,
        ]
        k32.K32GetProcessMemoryInfo.restype = wintypes.BOOL
        handle = k32.GetCurrentProcess()
        if k32.K32GetProcessMemoryInfo(handle, ctypes.byref(pmc), pmc.cb):
            return round(pmc.PeakWorkingSetSize / (1024 ** 2), 1)
    except Exception:
        pass
    return None


def load_wav_16k(path: Path) -> tuple[np.ndarray, int, int]:
    audio, sr = sf.read(str(path), dtype="float32", always_2d=False)
    orig_ch = 1 if audio.ndim == 1 else int(audio.shape[1])
    if audio.ndim > 1:
        audio = np.mean(audio, axis=1)
    if len(audio) > 0 and sr != TARGET_SR:
        g = math.gcd(int(sr), TARGET_SR)
        audio = resample_poly(audio, TARGET_SR // g, int(sr) // g).astype(np.float32)
    return audio.astype(np.float32), int(sr), orig_ch


def main() -> int:
    if len(sys.argv) < 5:
        print("Usage: benchmark_human_single.py <key> <modelDir> <manifestJson> <outJson>", file=sys.stderr)
        return 2

    model_key = sys.argv[1]
    model_dir = Path(sys.argv[2])
    manifest_path = Path(sys.argv[3])
    out_path = Path(sys.argv[4])

    if not model_dir.is_dir():
        print(f"Model dir missing: {model_dir}", file=sys.stderr)
        return 1

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    t_load = time.perf_counter()
    processor = WhisperProcessor.from_pretrained(str(model_dir), local_files_only=True)
    model = WhisperForConditionalGeneration.from_pretrained(
        str(model_dir),
        local_files_only=True,
        dtype=torch.float32,
    )
    model.to("cpu")
    model.eval()
    load_ms = int(round((time.perf_counter() - t_load) * 1000))
    forced_ids = processor.get_decoder_prompt_ids(language="uz", task="transcribe")

    results = []
    for item in manifest:
        wav_path = Path(item["wavPath"])
        if not wav_path.is_file():
            continue
        audio, orig_sr, orig_ch = load_wav_16k(wav_path)
        rms = float(np.sqrt(np.mean(audio * audio))) if len(audio) else 0.0
        peak = float(np.max(np.abs(audio))) if len(audio) else 0.0
        dur = round(len(audio) / float(TARGET_SR), 3) if len(audio) else 0.0

        t0 = time.perf_counter()
        inputs = processor(audio, sampling_rate=TARGET_SR, return_tensors="pt")
        with torch.inference_mode():
            outputs = model.generate(
                inputs.input_features,
                forced_decoder_ids=forced_ids,
                do_sample=False,
                num_beams=1,
                no_repeat_ngram_size=3,
                repetition_penalty=1.1,
                max_new_tokens=128,
                return_dict_in_generate=True,
                output_scores=True,
            )
        text = processor.batch_decode(outputs.sequences, skip_special_tokens=True)[0].strip()
        latency_ms = int(round((time.perf_counter() - t0) * 1000))

        avg_lp = None
        try:
            trans = model.compute_transition_scores(outputs.sequences, outputs.scores, normalize_logits=True)
            vals = trans[0].detach().cpu().numpy()
            vals = vals[np.isfinite(vals)]
            if len(vals):
                avg_lp = round(float(np.mean(vals)), 4)
        except Exception:
            pass

        results.append({
            "file": item["file"],
            "commandId": item["commandId"],
            "take": item.get("take", 1),
            "reference": item["reference"],
            "rawTranscript": text,
            "sourceType": "human_microphone",
            "origSampleRate": orig_sr,
            "origChannels": orig_ch,
            "durationSec": dur,
            "rms": round(rms, 4),
            "peak": round(peak, 4),
            "latencyMs": latency_ms,
            "avgLogProb": avg_lp,
        })

    payload = {
        "modelKey": model_key,
        "modelDir": str(model_dir),
        "device": "cpu",
        "sourceType": "human_microphone",
        "loadMs": load_ms,
        "peakRamMB": peak_rss_mb(),
        "samples": results,
    }
    out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"HUMAN_BENCH_DONE [{model_key}] loadMs={load_ms} peakRamMB={payload['peakRamMB']} count={len(results)}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
