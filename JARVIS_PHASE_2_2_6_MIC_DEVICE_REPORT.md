# JARVIS Phase 2.2.6 — Microphone Device Diagnostics Report

- **Date:** 2026-12-24
- **Status:** **VERIFIED (Browser Enumeration & Telemetry)**

## 1. Detected Audio Input Devices (Live Browser `enumerateDevices()`)
1. `Tizim default mikrofoni` *(selected default)*
2. `Default - Микрофон (5- High Definition Audio Device)`
3. `Communications - Микрофон (5- High Definition Audio Device)`
4. `Микрофон (5- High Definition Audio Device)`

## 2. Live Capture Properties Observed
- **Permission state:** `granted`
- **Track `readyState` when ON:** `live`
- **Track `readyState` when OFF:** `none` *(all tracks stopped, `AudioContext` closed)*
- **Sample rate / Channels:** `48000 Hz / 1ch` *(resampled locally via `AudioContext` + `scipy.signal.resample_poly` to `16000 Hz` mono)*
- **Observed ambient RMS during Cycle 2:** spikes up to `0.6328` (loud ambient/background noise on `5- High Definition Audio Device`!)

## 3. Diagnostics UI Added (`src/ui/Diagnostics.tsx`)
- Permanently accessible via header **`DIAGNOSTIKA`** button (no `D` shortcut required; `D` still works).
- Includes:
  - Device selector `<select>` (`aria-label="Mikrofon qurilmasini tanlash"`).
  - Local-only microphone test button (**`MIKROFONNI SINASH (LOCAL)`**) measuring real peak/RMS/sampleRate/channels strictly in browser memory (zero STT calls).
  - Live telemetry rows: `sessiya holati`, `qurilma`, `ruxsat`, `track readyState`, `sampleRate / ch`, `jonli RMS`, `bosqich`, `xomashyo audio`, `WAV audio`, `HTTP holati`, `sifat / logProb`, `oxirgi eshitilgan`, `oxirgi rad etish`, `xatolik`, and TTS `active/cancel/dup`.
