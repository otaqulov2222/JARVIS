# JARVIS Phase 2.2.15 — Shadow Cancellation Root Cause Audit

**Date:** 2026-12-24  
**Status:** **`VERIFIED`** (exact cancellation source identified and replaced with bounded sequential FIFO shadow queue)

---

## 1. Exact Cancellation Source for the First Two `live_mic` Records

Observed in `C:\Users\VAKSINA\.jarvis\voice-benchmark\shadow-comparisons.jsonl`:

| Timestamp (UTC) | `sourceType` | Whisper Primary | GigaAM Shadow Outcome |
|---|---|---|---|
| `09:44:03.313Z` | `live_mic` | `janubiy sud` (`618 ms`) | **`STT cancelled.`** |
| `09:44:03.314Z` | `live_mic` | `majariysi` (`618 ms`) | **`STT cancelled.`** |
| `09:44:03.783Z` | `live_mic` | `he jorvys` (`609 ms`) | **`Эй, жаруйсыз!`** (`raw: "hey jorys"`, **`465 ms`**) |

### Root Cause
All 3 utterances arrived within ~1 ms of each other while the first utterance triggered GigaAM's cold load (`1,761 ms`).  
In the pre-Phase-2.2.15 [bridge/speech/speech-service.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/speech-service.mjs), `_runShadowGigaam()` unconditionally executed:
```js
if (this._shadowAbort) {
  try { this._shadowAbort.abort() } catch { /* ignore */ }
}
```
1. Utterance #2 finishing Whisper **preemptively aborted** in-flight Shadow #1 (`"STT cancelled."`).
2. Utterance #3 finishing Whisper **preemptively aborted** in-flight Shadow #2 (`"STT cancelled."`).
3. Shadow #3 finished normally (`465 ms`, `peakRssMB: 4,821.5 MB`).

*(Also note: on Utterance #3, `shadowRawText` was `"hey jorys"` while the E2E punctuation/script head produced `"Эй, жаруйсыз!"` — confirming why preserving `rawText` and `e2eText` separately is essential.)*

---

## 2. Architectural Fix Applied

Replaced destructive preemption with a **bounded sequential FIFO shadow queue** (max `8` pending copies):
- Completing Whisper request #2 **never** aborts still-running GigaAM shadow request #1.
- Every enqueued shadow request receives a unique **`correlationId`** (`sh_<ts>_<seq>`) and logs **exactly ONE** terminal outcome:
  - `terminalStatus`: `'success' | 'error' | 'timeout' | 'cancelled'`
  - `cancellationReason`: `'explicit_stop' | 'session_shutdown' | 'queue_overflow' | 'worker_timeout' | null`
- Added explicit `cancelShadow(reason)` invoked immediately by `SpeechService.stop()` to cancel both queued and active shadow work cleanly.
- Separate honest counters in `shadowMetrics`: `runs`, `successes`, `cancelled`, `timeouts`, `dropped`, `errors`, `queued`, `lastCancellationReason`.
- Backups saved at `C:\Users\VAKSINA\.jarvis\backups\phase-2-2-15\`.
