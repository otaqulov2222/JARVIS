/**
 * Local-only Real Human Uzbek Speech Benchmark storage & sequential runner.
 *
 * Security & storage invariants:
 *   - Strictly C:\Users\VAKSINA\.jarvis\voice-benchmark\human\ (NEVER D:/E:).
 *   - Zero cloud audio uploads, zero AI orchestrator dispatch, zero tool calls.
 *   - Never alters the active production Bridge STT model (`whisper-base-uzbek`).
 *   - Runs Base, Small, and Medium in separate sequential Python processes so
 *     multiple models are NEVER loaded into RAM simultaneously.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { validateWavBuffer } from './wav-validator.mjs'
import { resolveLanguageTurn } from '../language/language-router.mjs'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(MODULE_DIR, '..', '..')
export const HUMAN_BENCH_DIR = join(homedir(), '.jarvis', 'voice-benchmark', 'human')
const MANIFEST_PATH = join(HUMAN_BENCH_DIR, 'recordings.json')
const COMMANDS_PATH = join(PROJECT_ROOT, 'test', 'fixtures', 'uzbek-human-benchmark-15.json')
const SINGLE_WORKER = join(PROJECT_ROOT, 'scripts', 'benchmark_human_single.py')
const VENV_PYTHON = join(homedir(), '.jarvis', 'venv-voice', 'Scripts', 'python.exe')

const MODELS = [
  { key: 'base', dir: join(homedir(), '.jarvis', 'models', 'whisper-base-uzbek') },
  { key: 'small', dir: join(homedir(), '.jarvis', 'models', 'whisper-small-uzbek') },
  { key: 'medium', dir: join(homedir(), '.jarvis', 'models', 'whisper-medium-uzbek') },
]

function ensureDir() {
  mkdirSync(HUMAN_BENCH_DIR, { recursive: true })
}

export function loadBenchmarkCommands() {
  const data = JSON.parse(readFileSync(COMMANDS_PATH, 'utf8'))
  return data.commands ?? []
}

function readManifest() {
  ensureDir()
  if (!existsSync(MANIFEST_PATH)) return []
  try {
    return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'))
  } catch {
    return []
  }
}

function writeManifest(list) {
  ensureDir()
  writeFileSync(MANIFEST_PATH, JSON.stringify(list, null, 2), 'utf8')
}

export function listHumanRecordings() {
  return {
    recordingDir: HUMAN_BENCH_DIR,
    commands: loadBenchmarkCommands(),
    recordings: readManifest(),
    modelsAvailable: MODELS.map((m) => ({ key: m.key, ready: existsSync(join(m.dir, 'model.safetensors')) })),
  }
}

export function saveHumanRecording({ commandId, reference, wavBuffer }) {
  const cmds = loadBenchmarkCommands()
  const cmd = cmds.find((c) => c.id === commandId)
  if (!cmd) throw new Error(`Unknown benchmark commandId: ${commandId}`)
  const info = validateWavBuffer(wavBuffer)
  ensureDir()
  const list = readManifest()
  const existingTakes = list.filter((r) => r.commandId === commandId)
  const take = existingTakes.length + 1
  const safeFile = `${commandId}_take${take}_${Date.now()}.wav`
  const wavPath = join(HUMAN_BENCH_DIR, safeFile)
  writeFileSync(wavPath, wavBuffer)

  const rec = {
    id: `${commandId}_t${take}_${Date.now().toString(36)}`,
    commandId,
    take,
    file: safeFile,
    wavPath,
    reference: String(reference ?? cmd.reference).trim(),
    expectedIntent: cmd.expectedIntent ?? null,
    expectedEntities: cmd.expectedEntities ?? [],
    sourceType: 'human_microphone',
    sampleRateHz: info.sampleRate,
    channels: info.channels,
    durationSec: info.durationSec,
    bytes: wavBuffer.length,
    createdAt: new Date().toISOString(),
  }
  list.push(rec)
  writeManifest(list)
  return rec
}

export function updateHumanReference(recordingId, reference) {
  const list = readManifest()
  const hit = list.find((r) => r.id === recordingId)
  if (!hit) throw new Error(`Recording not found: ${recordingId}`)
  hit.reference = String(reference ?? '').trim()
  writeManifest(list)
  return hit
}

export function deleteHumanRecording(recordingId) {
  const list = readManifest()
  const idx = list.findIndex((r) => r.id === recordingId)
  if (idx < 0) return false
  const [removed] = list.splice(idx, 1)
  writeManifest(list)
  try {
    if (removed?.wavPath && removed.wavPath.startsWith(HUMAN_BENCH_DIR) && existsSync(removed.wavPath)) {
      unlinkSync(removed.wavPath)
    }
  } catch {
    /* ignore */
  }
  return true
}

export function readHumanWavFile(fileName) {
  if (!/^[a-z0-9_.-]+\.wav$/i.test(String(fileName ?? ''))) {
    throw new Error('Invalid recording filename.')
  }
  const full = join(HUMAN_BENCH_DIR, fileName)
  if (!existsSync(full)) return null
  return readFileSync(full)
}

function levenshtein(a, b) {
  const m = a.length
  const n = b.length
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = 0; i <= m; i++) dp[i][0] = i
  for (let j = 0; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
  }
  return dp[m][n]
}

function normStr(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02BB\u02BC`]/g, "'")
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function wer(ref, hyp) {
  const r = normStr(ref).split(' ').filter(Boolean)
  const h = normStr(hyp).split(' ').filter(Boolean)
  if (!r.length) return h.length ? 1 : 0
  return levenshtein(r, h) / r.length
}

function cer(ref, hyp) {
  const r = [...normStr(ref)]
  const h = [...normStr(hyp)]
  if (!r.length) return h.length ? 1 : 0
  return levenshtein(r, h) / r.length
}

function runOneModel(modelKey, modelDir, manifestPath, outPath) {
  return new Promise((resolveDone, rejectDone) => {
    const proc = spawn(VENV_PYTHON, ['-u', SINGLE_WORKER, modelKey, modelDir, manifestPath, outPath], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    proc.stdout.on('data', (d) => (out += d.toString()))
    proc.stderr.on('data', (d) => (err += d.toString()))
    proc.on('close', (code) => {
      if (code === 0) resolveDone({ out: out.trim() })
      else rejectDone(new Error(`Benchmark ${modelKey} exited ${code}: ${err.slice(-300)}`))
    })
    proc.on('error', rejectDone)
  })
}

export async function runSequentialHumanBenchmark() {
  const list = readManifest()
  if (list.length === 0) {
    throw new Error("Hali hech qanday real inson ovoz yozuvi saqlanmagan. Avval 15 ta buyruqni yozib oling.")
  }
  const cmds = new Map(loadBenchmarkCommands().map((c) => [c.id, c]))
  const summary = {
    generatedAt: new Date().toISOString(),
    sourceType: 'human_microphone',
    recordingCount: list.length,
    models: {},
  }

  for (const m of MODELS) {
    if (!existsSync(join(m.dir, 'model.safetensors'))) {
      summary.models[m.key] = { error: `Model missing: ${m.dir}` }
      continue
    }
    const outPath = join(HUMAN_BENCH_DIR, `result-${m.key}.json`)
    await runOneModel(m.key, m.dir, MANIFEST_PATH, outPath)
    const raw = JSON.parse(readFileSync(outPath, 'utf8'))

    let werSum = 0
    let cerSum = 0
    let exactPass = 0
    let intentTotal = 0
    let intentPass = 0
    let entTotal = 0
    let entPass = 0
    let latSum = 0
    let latMax = 0
    const rows = []

    for (const s of raw.samples ?? []) {
      const cmd = cmds.get(s.commandId)
      const w = wer(s.reference, s.rawTranscript)
      const c = cer(s.reference, s.rawTranscript)
      const exact = normStr(s.reference) === normStr(s.rawTranscript)
      if (exact) exactPass++
      werSum += w
      cerSum += c
      latSum += s.latencyMs
      latMax = Math.max(latMax, s.latencyMs)

      const turn = resolveLanguageTurn({ userText: s.rawTranscript, preferredLanguage: 'uz-Latn' })
      if (cmd?.expectedIntent) {
        intentTotal++
        if (turn.intent === cmd.expectedIntent) intentPass++
      }
      const gotEnts = turn.resolvedEntities.map((e) => e.canonical)
      for (const e of cmd?.expectedEntities ?? []) {
        entTotal++
        if (gotEnts.includes(e)) entPass++
      }
      rows.push({
        ...s,
        wer: Number(w.toFixed(3)),
        cer: Number(c.toFixed(3)),
        exact,
        intentGot: turn.intent,
        intentExpected: cmd?.expectedIntent ?? null,
        entitiesGot: gotEnts,
        entitiesExpected: cmd?.expectedEntities ?? [],
      })
    }

    const n = rows.length || 1
    summary.models[m.key] = {
      loadMs: raw.loadMs,
      peakRamMB: raw.peakRamMB,
      avgLatencyMs: Math.round(latSum / n),
      maxLatencyMs: latMax,
      avgWER: Number((werSum / n).toFixed(3)),
      avgCER: Number((cerSum / n).toFixed(3)),
      exactPhraseRate: `${exactPass}/${rows.length}`,
      intentAccuracy: `${intentPass}/${intentTotal}`,
      entityAccuracy: `${entPass}/${entTotal}`,
      rows,
    }
  }

  writeFileSync(join(HUMAN_BENCH_DIR, 'comparison.json'), JSON.stringify(summary, null, 2), 'utf8')
  return summary
}
