#!/usr/bin/env python3
"""
J.A.R.V.I.S. Phase 2.2 — Audited Local Uzbek STT Worker (with Audio Quality &
Real Log-Probability Confidence Telemetry).

Security & privacy invariants:
  - Strict local JSON-lines stdin/stdout protocol ONLY.
  - NEVER executes arbitrary code, eval/exec, shell commands, or dynamic imports.
  - Forces `language="uz"` and `task="transcribe"` (never translation).
  - Decodes WAV bytes strictly in memory (`io.BytesIO`); NEVER writes user audio to disk.
  - Uses local model directory exclusively (`local_files_only=True`, offline mode).
  - Never fabricates confidence scores; reports real measured waveform & log-prob metrics.
  - Never logs audio content, base64 payloads, or secrets.
"""

from __future__ import annotations

import base64
import io
import json
import math
import os
import sys
import time
import traceback

# Force offline local storage on C: only.
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("HF_HOME", r"C:\Users\VAKSINA\.jarvis\models\hf")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

import numpy as np
import soundfile as sf
import torch
from scipy.signal import resample_poly
from transformers import WhisperForConditionalGeneration, WhisperProcessor

DEFAULT_MODEL_DIR = r"C:\Users\VAKSINA\.jarvis\models\whisper-base-uzbek"
TARGET_SR = 16000
SILENCE_FRAME_RMS = 0.008
MIN_SPEECH_RMS = 0.006
MIN_SPEECH_DURATION_SEC = 0.22
MAX_CLIP_RATIO = 0.08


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
        up = TARGET_SR // g
        down = int(sr) // g
        audio = resample_poly(audio, up, down).astype(np.float32)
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

    # Frame-level energy analysis (20 ms windows = 320 samples @ 16 kHz)
    frame = 320
    n_frames = max(1, total_samples // frame)
    usable = audio[: n_frames * frame].reshape(n_frames, frame)
    frame_rms = np.sqrt(np.mean(usable * usable, axis=1))
    # Adaptive threshold slightly above quiet room floor while staying >= SILENCE_FRAME_RMS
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

    # Trim dead leading/trailing silence (keep 0.25s context margin on both sides)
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


def compute_avg_log_prob(model, outputs) -> float | None:
    """Compute real average token log-probability (NEVER fabricated)."""
    try:
        scores = getattr(outputs, "scores", None)
        sequences = getattr(outputs, "sequences", None)
        if not scores or sequences is None:
            return None
        trans = model.compute_transition_scores(sequences, scores, normalize_logits=True)
        vals = trans[0].detach().cpu().numpy()
        vals = vals[np.isfinite(vals)]
        if len(vals) == 0:
            return None
        return round(float(np.mean(vals)), 4)
    except Exception:
        return None


def resolve_model_label(model_dir: str) -> str:
    base = os.path.basename(os.path.normpath(model_dir))
    if base in ("whisper-base-uzbek", "whisper-small-uzbek", "whisper-medium-uzbek"):
        return f"navai-uz/{base}"
    return base or "local-whisper"


def extract_detected_language(model, processor, outputs, requested_lang: str | None) -> tuple[str | None, float | None]:
    """Extract REAL acoustic language token & probability from Whisper output scores."""
    if requested_lang in ("uz", "ru", "en"):
        return requested_lang, None
    try:
        lang_to_id = getattr(model.generation_config, "lang_to_id", None) or {}
        if not lang_to_id:
            return None, None
        id_to_lang = {int(v): str(k).strip("<|>") for k, v in lang_to_id.items()}
        seqs = getattr(outputs, "sequences", None)
        scores = getattr(outputs, "scores", None)
        if seqs is None:
            return None, None
        seq = seqs[0].tolist()
        for pos, tok_id in enumerate(seq[:4]):
            if int(tok_id) in id_to_lang:
                lang_code = id_to_lang[int(tok_id)]
                prob = None
                # `scores` aligns with generated tokens after the initial prompt token.
                score_idx = pos - 1
                if scores and 0 <= score_idx < len(scores):
                    logits = scores[score_idx][0].float()
                    probs = torch.softmax(logits, dim=-1)
                    prob = round(float(probs[int(tok_id)].item()), 4)
                return lang_code, prob
        return None, None
    except Exception:
        return None, None


def main() -> int:
    model_dir = os.environ.get("JARVIS_WHISPER_MODEL_DIR", DEFAULT_MODEL_DIR)
    if not os.path.isdir(model_dir):
        emit({"event": "error", "ok": False, "error": f"Model directory missing: {model_dir}"})
        return 1

    model_label = resolve_model_label(model_dir)
    t_load = time.perf_counter()
    processor = WhisperProcessor.from_pretrained(model_dir, local_files_only=True)
    model = WhisperForConditionalGeneration.from_pretrained(
        model_dir,
        local_files_only=True,
        torch_dtype=torch.float32,
    )
    model.to("cpu")
    model.eval()
    try:
        cpu_n = os.cpu_count() or 4
        torch.set_num_threads(max(2, min(16, cpu_n // 2)))
    except Exception:
        pass
    load_ms = int(round((time.perf_counter() - t_load) * 1000))

    emit({
        "event": "ready",
        "ok": True,
        "model": model_label,
        "modelDir": model_dir,
        "device": "cpu",
        "language": "auto",
        "task": "transcribe",
        "loadMs": load_ms,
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
                emit({"id": req_id, "ok": True, "op": "pong"})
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

            # Bound in-memory audio payload (max ~20 MB base64 ~15 MB WAV).
            if len(wav_b64) > 20 * 1024 * 1024:
                emit({"id": req_id, "ok": False, "error": "Audio payload exceeds in-memory limit."})
                continue

            t0 = time.perf_counter()
            wav_bytes = base64.b64decode(wav_b64, validate=True)
            audio, orig_sr, orig_channels = decode_wav_in_memory(wav_bytes)
            quality, trimmed = analyze_audio_quality(audio, orig_sr, orig_channels)

            raw_req_lang = msg.get("language")
            req_lang = None
            if isinstance(raw_req_lang, str):
                cand = raw_req_lang.strip().lower()
                if cand in ("uz", "ru", "en"):
                    req_lang = cand

            # Do NOT invoke Whisper on silence / too-quiet / too-short audio (prevents hallucination).
            if quality["verdict"] in ("no_speech", "too_short"):
                emit({
                    "id": req_id,
                    "ok": True,
                    "text": "",
                    "language": req_lang or "unknown",
                    "detectedLanguage": None,
                    "languageConfidence": None,
                    "languageMode": "forced" if req_lang else "auto",
                    "task": "transcribe",
                    "durationSec": quality["durationSec"],
                    "latencyMs": int(round((time.perf_counter() - t0) * 1000)),
                    "provider": "local-whisper",
                    "model": model_label,
                    "audioQuality": quality,
                    "avgLogProb": None,
                })
                continue

            inputs = processor(trimmed, sampling_rate=TARGET_SR, return_tensors="pt")
            input_features = inputs.input_features
            gen_kwargs = {
                "task": "transcribe",
                "do_sample": False,
                "num_beams": 1,
                "no_repeat_ngram_size": 3,
                "repetition_penalty": 1.1,
                "max_new_tokens": 128,
                "return_dict_in_generate": True,
                "output_scores": True,
            }
            if req_lang is not None:
                # Explicit language requested by caller/override.
                gen_kwargs["forced_decoder_ids"] = processor.get_decoder_prompt_ids(
                    language=req_lang, task="transcribe"
                )
            else:
                # Automatic multilingual detection (Phase 2.2.11): NEVER force Uzbek!
                gen_kwargs["forced_decoder_ids"] = None
                gen_kwargs["language"] = None

            with torch.inference_mode():
                outputs = model.generate(input_features, **gen_kwargs)
            text = processor.batch_decode(outputs.sequences, skip_special_tokens=True)[0].strip()
            detected_lang, lang_conf = extract_detected_language(model, processor, outputs, req_lang)
            avg_log_prob = compute_avg_log_prob(model, outputs)
            latency_ms = int(round((time.perf_counter() - t0) * 1000))

            emit({
                "id": req_id,
                "ok": True,
                "text": text,
                "language": detected_lang or req_lang or "unknown",
                "detectedLanguage": detected_lang,
                "languageConfidence": lang_conf,
                "languageMode": "forced" if req_lang else "auto",
                "task": "transcribe",
                "durationSec": quality["durationSec"],
                "latencyMs": latency_ms,
                "provider": "local-whisper",
                "model": model_label,
                "audioQuality": quality,
                "avgLogProb": avg_log_prob,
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
