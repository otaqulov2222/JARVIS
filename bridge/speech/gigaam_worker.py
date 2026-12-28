#!/usr/bin/env python3
"""
J.A.R.V.I.S. Phase 2.2.13 — Isolated Local GigaAM-Multilingual-v2 STT Worker.

Security & privacy invariants:
  - Strict local JSON-lines stdin/stdout protocol ONLY.
  - NEVER executes arbitrary code, eval/exec, shell commands, or dynamic downloads.
  - Forces offline local C: storage (`HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`).
  - Pinned model revision SHA: c21483b5e185ff32f6fb2e2c801f92f4e7fbfee8 (rnnt).
  - Decodes WAV bytes strictly in memory (`io.BytesIO`); feeds `torch.Tensor` directly
    to `model.model.forward(..., language="auto")` + `_decode(...)` (ZERO ffmpeg!).
  - NEVER writes user audio to disk; NEVER fabricates confidence scores or language IDs.
"""

from __future__ import annotations

import base64
import ctypes
import ctypes.wintypes
import io
import json
import math
import os
import sys
import time
import traceback

# Force offline local storage on C: only.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ.setdefault("HF_HOME", r"C:\Users\VAKSINA\.jarvis\models\hf-gigaam")
os.environ.setdefault("TMP", r"C:\Users\VAKSINA\.jarvis\tmp\gigaam")
os.environ.setdefault("TEMP", r"C:\Users\VAKSINA\.jarvis\tmp\gigaam")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

import numpy as np
import soundfile as sf
import torch
from scipy.signal import resample_poly
from transformers import AutoModel

DEFAULT_MODEL_DIR = r"C:\Users\VAKSINA\.jarvis\models\gigaam-v2"
PINNED_SHA = "c21483b5e185ff32f6fb2e2c801f92f4e7fbfee8"
MODEL_ID = "ai-sage/GigaAM-Multilingual-v2"
TARGET_SR = 16000
SILENCE_FRAME_RMS = 0.008
MIN_SPEECH_RMS = 0.006
MIN_SPEECH_DURATION_SEC = 0.22
MAX_CLIP_RATIO = 0.08


class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("cb", ctypes.wintypes.DWORD),
        ("PageFaultCount", ctypes.wintypes.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
    ]


def memory_mb() -> dict:
    try:
        pmc = PROCESS_MEMORY_COUNTERS()
        pmc.cb = ctypes.sizeof(pmc)
        k32 = ctypes.windll.kernel32
        k32.GetCurrentProcess.restype = ctypes.wintypes.HANDLE
        k32.K32GetProcessMemoryInfo.argtypes = [
            ctypes.wintypes.HANDLE,
            ctypes.POINTER(PROCESS_MEMORY_COUNTERS),
            ctypes.wintypes.DWORD,
        ]
        k32.K32GetProcessMemoryInfo.restype = ctypes.wintypes.BOOL
        handle = k32.GetCurrentProcess()
        if k32.K32GetProcessMemoryInfo(handle, ctypes.byref(pmc), pmc.cb):
            return {
                "rssMB": round(pmc.WorkingSetSize / (1024 * 1024), 1),
                "peakRssMB": round(pmc.PeakWorkingSetSize / (1024 * 1024), 1),
            }
    except Exception:
        pass
    return {"rssMB": None, "peakRssMB": None}


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def decode_wav_in_memory(wav_bytes: bytes) -> tuple[np.ndarray, int, int]:
    """Decode WAV bytes strictly in memory -> (16 kHz mono float32, orig_sr, orig_channels)."""
    with io.BytesIO(wav_bytes) as buf:
        audio, sr = sf.read(buf, dtype="float32", always_2d=False)
    orig_channels = 1 if audio.ndim == 1 else int(audio.shape[1])
    if audio.ndim > 1:
        audio = np.mean(audio, axis=1)
    if len(audio) == 0:
        return np.zeros(0, dtype=np.float32), int(sr), orig_channels
    if sr != TARGET_SR:
        g = math.gcd(int(sr), TARGET_SR)
        audio = resample_poly(audio, TARGET_SR // g, int(sr) // g).astype(np.float32)
    return audio.astype(np.float32), int(sr), orig_channels


def analyze_audio_quality(audio: np.ndarray, orig_sr: int, orig_channels: int) -> tuple[dict, np.ndarray]:
    """Measure real waveform quality metrics and trim excessive dead leading/trailing silence."""
    total_samples = len(audio)
    duration_sec = round(total_samples / float(TARGET_SR), 3) if total_samples else 0.0
    if total_samples == 0:
        return {
            "origSampleRate": orig_sr,
            "origChannels": orig_channels,
            "sampleRateHz": TARGET_SR,
            "durationSec": 0.0,
            "speechDurationSec": 0.0,
            "peak": 0.0,
            "rms": 0.0,
            "clipRatio": 0.0,
            "silenceRatio": 1.0,
            "verdict": "no_speech",
            "reason": "Empty audio waveform.",
        }, audio

    abs_audio = np.abs(audio)
    peak = float(np.max(abs_audio))
    rms = float(np.sqrt(np.mean(audio * audio)))
    clip_ratio = float(np.mean(abs_audio >= 0.99))

    frame = 320  # 20 ms @ 16 kHz
    n_frames = max(1, total_samples // frame)
    usable = audio[: n_frames * frame].reshape(n_frames, frame)
    frame_rms = np.sqrt(np.mean(usable * usable, axis=1))
    noise_floor = float(np.percentile(frame_rms, 15)) if n_frames >= 5 else 0.0
    active_thr = max(SILENCE_FRAME_RMS, min(0.03, noise_floor * 2.5))
    active_mask = frame_rms >= active_thr
    active_frames = int(np.sum(active_mask))
    speech_sec = round(active_frames * (frame / float(TARGET_SR)), 3)
    silence_ratio = round(1.0 - (active_frames / float(n_frames)), 4)

    verdict = "ok"
    reason = None
    if (rms < MIN_SPEECH_RMS and active_frames < 8) or peak < 0.02 or active_frames == 0:
        verdict = "no_speech"
        reason = f"Audio energy below speech threshold (rms={rms:.4f}, peak={peak:.4f})."
    elif speech_sec < MIN_SPEECH_DURATION_SEC:
        verdict = "too_short"
        reason = f"Active speech too short ({speech_sec:.2f}s < {MIN_SPEECH_DURATION_SEC:.2f}s)."
    elif clip_ratio > MAX_CLIP_RATIO:
        verdict = "clipped"
        reason = f"Severe microphone clipping ({clip_ratio:.3f} > {MAX_CLIP_RATIO})."

    trimmed = audio
    if active_frames > 0:
        idx = np.where(active_mask)[0]
        margin = int(0.25 * TARGET_SR)
        start = max(0, int(idx[0]) * frame - margin)
        end = min(total_samples, int(idx[-1] + 1) * frame + margin)
        trimmed = audio[start:end]

    metrics = {
        "origSampleRate": orig_sr,
        "origChannels": orig_channels,
        "sampleRateHz": TARGET_SR,
        "durationSec": duration_sec,
        "trimmedDurationSec": round(len(trimmed) / float(TARGET_SR), 3),
        "speechDurationSec": speech_sec,
        "peak": round(peak, 4),
        "rms": round(rms, 4),
        "clipRatio": round(clip_ratio, 5),
        "silenceRatio": silence_ratio,
        "verdict": verdict,
        "reason": reason,
    }
    return metrics, trimmed


def main() -> int:
    model_dir = os.environ.get("JARVIS_GIGAAM_MODEL_DIR", DEFAULT_MODEL_DIR)
    if not os.path.isdir(model_dir):
        emit({"event": "error", "ok": False, "error": f"Model directory missing: {model_dir}"})
        return 1

    t_load = time.perf_counter()
    model = AutoModel.from_pretrained(
        model_dir,
        trust_remote_code=True,
        local_files_only=True,
        language="auto",
        device="cpu",
    ).eval()
    load_ms = int(round((time.perf_counter() - t_load) * 1000))

    emit({
        "event": "ready",
        "ok": True,
        "provider": "local-gigaam",
        "model": MODEL_ID,
        "revision": "rnnt",
        "commitSha": PINNED_SHA,
        "modelDir": model_dir,
        "device": "cpu",
        "language": "auto",
        "task": "transcribe",
        "loadMs": load_ms,
        "memory": memory_mb(),
        "offline": True,
    })

    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        req_id = None
        try:
            msg = json.loads(raw)
            req_id = msg.get("id")
            op = msg.get("op")

            if op == "ping":
                emit({"id": req_id, "ok": True, "op": "pong", "memory": memory_mb()})
                continue

            if op == "shutdown":
                emit({"id": req_id, "ok": True, "op": "bye"})
                return 0

            if op != "transcribe":
                emit({"id": req_id, "ok": False, "error": f"Unsupported op: {op}"})
                continue

            wav_b64 = msg.get("wavBase64")
            if not isinstance(wav_b64, str) or not wav_b64:
                emit({"id": req_id, "ok": False, "error": "Missing wavBase64 field."})
                continue

            if len(wav_b64) > 20 * 1024 * 1024:
                emit({"id": req_id, "ok": False, "error": "Audio payload exceeds in-memory limit."})
                continue

            raw_req_lang = msg.get("language")
            req_lang = "auto"
            if isinstance(raw_req_lang, str):
                cand = raw_req_lang.strip().lower()
                if cand in ("uz", "ru", "en", "auto"):
                    req_lang = cand

            t_cpu0 = time.process_time()
            t0 = time.perf_counter()
            wav_bytes = base64.b64decode(wav_b64, validate=True)
            audio, orig_sr, orig_channels = decode_wav_in_memory(wav_bytes)
            quality, trimmed = analyze_audio_quality(audio, orig_sr, orig_channels)

            if quality["verdict"] in ("no_speech", "too_short"):
                emit({
                    "id": req_id,
                    "ok": True,
                    "text": "",
                    "rawText": "",
                    "e2eText": "",
                    "language": req_lang if req_lang != "auto" else "unknown",
                    "detectedLanguage": None,
                    "languageConfidence": None,
                    "languageMode": req_lang,
                    "task": "transcribe",
                    "durationSec": quality["durationSec"],
                    "latencyMs": int(round((time.perf_counter() - t0) * 1000)),
                    "cpuTimeMs": int(round((time.process_time() - t_cpu0) * 1000)),
                    "rtf": 0.0,
                    "provider": "local-gigaam",
                    "model": MODEL_ID,
                    "commitSha": PINNED_SHA,
                    "audioQuality": quality,
                    "avgLogProb": None,
                    "memory": memory_mb(),
                })
                continue

            wav_t = torch.from_numpy(trimmed).float().unsqueeze(0)
            lengths = torch.tensor([wav_t.shape[1]], dtype=torch.long)
            with torch.inference_mode():
                encoded, encoded_lengths = model.model.forward(wav_t, lengths, language=req_lang)
                decoded = model.model._decode(encoded, encoded_lengths, lengths, False)
                heads = {name: str(items[0][0]).strip() for name, items in decoded.items()}

            raw_text = heads.get("raw", "")
            e2e_text = heads.get("e2e", raw_text)
            final_text = e2e_text or raw_text
            latency_ms = int(round((time.perf_counter() - t0) * 1000))
            cpu_ms = int(round((time.process_time() - t_cpu0) * 1000))
            dur = max(float(quality["durationSec"]), 0.001)

            emit({
                "id": req_id,
                "ok": True,
                "text": final_text,
                "rawText": raw_text,
                "e2eText": e2e_text,
                # GigaAMModel forward() does not emit a separate language tag or confidence float;
                # NEVER fabricate one. Node side classifies script honestly from output text.
                "language": req_lang if req_lang != "auto" else "auto",
                "detectedLanguage": None,
                "languageConfidence": None,
                "languageMode": req_lang,
                "task": "transcribe",
                "durationSec": quality["durationSec"],
                "latencyMs": latency_ms,
                "cpuTimeMs": cpu_ms,
                "rtf": round((latency_ms / 1000.0) / dur, 3),
                "provider": "local-gigaam",
                "model": MODEL_ID,
                "commitSha": PINNED_SHA,
                "audioQuality": quality,
                "avgLogProb": None,
                "memory": memory_mb(),
            })
        except Exception as exc:
            emit({
                "id": req_id,
                "ok": False,
                "error": f"{type(exc).__name__}: {str(exc)[:300]}",
                "trace": traceback.format_exc(limit=2)[:300],
            })
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
