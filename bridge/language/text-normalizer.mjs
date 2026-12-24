/**
 * Shared text normalization for TTS, comparison, and evaluation metrics (WER/CER).
 */

import { normalizeUzbekApostrophes } from './uzbek-normalizer.mjs'

/** Clean model output for spoken TTS without corrupting numbers/dates/apostrophes. */
export function normalizeForSpeech(text) {
  const cleaned = String(text ?? '')
    .replace(/^\s*(Sources?|Manbalar?):.*$/gim, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/[^\s]*[^\s.,;:!?)\]]/g, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/[*_#>]+/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
  return normalizeUzbekApostrophes(cleaned)
    .replace(/\s+/g, ' ')
    .trim()
}

/** Normalize text strictly for WER / CER comparison (case + punctuation insensitive). */
export function normalizeForMetrics(text) {
  return normalizeUzbekApostrophes(String(text ?? ''))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function levenshtein(a, b) {
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m
  const prev = new Array(n + 1)
  const curr = new Array(n + 1)
  for (let j = 0; j <= n; j++) prev[j] = j
  for (let i = 1; i <= m; i++) {
    curr[0] = i
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j]
  }
  return prev[n]
}

/** Word Error Rate (0 = exact match). */
export function computeWER(reference, hypothesis) {
  const ref = normalizeForMetrics(reference).split(' ').filter(Boolean)
  const hyp = normalizeForMetrics(hypothesis).split(' ').filter(Boolean)
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1
  return Number((levenshtein(ref, hyp) / ref.length).toFixed(4))
}

/** Character Error Rate (0 = exact match). */
export function computeCER(reference, hypothesis) {
  const ref = Array.from(normalizeForMetrics(reference))
  const hyp = Array.from(normalizeForMetrics(hypothesis))
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1
  return Number((levenshtein(ref, hyp) / ref.length).toFixed(4))
}
