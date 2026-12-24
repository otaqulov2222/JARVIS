import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSequentialHumanBenchmark } from '../bridge/speech/benchmark-runner.mjs'

const summary = await runSequentialHumanBenchmark()

const lines = [
  '# JARVIS — Real Human Uzbek Speech ASR Comparison (BASE vs SMALL vs MEDIUM)',
  '',
  `- **Generated:** ${summary.generatedAt}`,
  `- **Source Type:** \`human_microphone\` *(strictly separated from synthetic TTS smoke tests)*`,
  `- **Recordings Evaluated:** \`${summary.recordingCount}\``,
  '- **Production Bridge STT:** **UNCHANGED** (`whisper-base-uzbek`)',
  '',
  '## Summary Comparison',
  '| Model | Load (ms) | Peak RAM (MB) | Avg Latency (ms) | Max Latency (ms) | Avg WER | Avg CER | Exact | Intent | Entity |',
  '|---|---:|---:|---:|---:|---:|---:|---|---|---|',
]

for (const key of ['base', 'small', 'medium']) {
  const m = summary.models[key]
  if (!m || m.error) {
    lines.push(`| ${key.toUpperCase()} | — | — | — | — | — | — | — | — | ${m?.error ?? 'missing'} |`)
    continue
  }
  lines.push(
    `| **${key.toUpperCase()}** | ${m.loadMs} | ${m.peakRamMB ?? 'n/a'} | ${m.avgLatencyMs} | ${m.maxLatencyMs} | ${m.avgWER} | ${m.avgCER} | ${m.exactPhraseRate} | ${m.intentAccuracy} | ${m.entityAccuracy} |`,
  )
}

lines.push('', '## Detailed Transcripts (Raw Transcript Preserved Immutably)')
for (const key of ['base', 'small', 'medium']) {
  const m = summary.models[key]
  if (!m?.rows?.length) continue
  lines.push('', `### ${key.toUpperCase()}`, '| File | Reference | Raw Transcript | WER | CER | Intent | Entities | Latency | LogProb |', '|---|---|---|---:|---:|---|---|---:|---:|')
  for (const r of m.rows) {
    lines.push(`| \`${r.file}\` | ${r.reference} | ${r.rawTranscript || '*(empty)*'} | ${r.wer} | ${r.cer} | ${r.intentGot} | ${r.entitiesGot.join(', ') || '—'} | ${r.latencyMs}ms | ${r.avgLogProb ?? '—'} |`)
  }
}

const outPath = join(process.cwd(), 'JARVIS_REAL_HUMAN_UZBEK_ASR_COMPARISON.md')
writeFileSync(outPath, lines.join('\n') + '\n', 'utf8')
console.log(`WROTE_REPORT=${outPath}`)
