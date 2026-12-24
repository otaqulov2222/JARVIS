import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { resolveEntities } from '../bridge/language/entity-resolver.mjs'

const FIXTURE = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'uzbek-benchmark-100.json'), 'utf8'),
)

test('Phase 2.2.3: Uzbek benchmark dataset contains at least 100 structured cases', () => {
  assert.ok(Array.isArray(FIXTURE.cases))
  assert.ok(FIXTURE.cases.length >= 100, `Expected >= 100 cases, got ${FIXTURE.cases.length}`)
})

test('Phase 2.2.3: rawTranscript is NEVER mutated even during contextual ASR repair', () => {
  const raw = 'jarvirus kromi dasturini och'
  const out = resolveLanguageTurn({ userText: raw, preferredLanguage: 'uz-Latn' })
  assert.equal(out.rawTranscript, raw)
  assert.match(out.normalizedTranscript, /JARVIS/)
  assert.match(out.normalizedTranscript, /Chrome/)
  assert.equal(out.intent, 'open_resource')
  assert.equal(out.extractedParameters.app, 'Chrome')
  assert.ok(out.resolvedEntities.some((e) => e.canonical === 'Chrome' && e.contextualRepair === true))
  assert.ok(out.resolvedEntities.some((e) => e.canonical === 'JARVIS' && e.contextualRepair === true))
})

test('Phase 2.2.3: contextual brand repair refuses false positive outside app context', () => {
  const res = resolveEntities('Bu kimyoviy kromi haqida maqola edi')
  assert.equal(res.resolvedEntities.some((e) => e.canonical === 'Chrome'), false)
  assert.equal(res.repairedTranscript, 'Bu kimyoviy kromi haqida maqola edi')
})

test('Phase 2.2.3: Reproducible 100+-case Uzbek Intelligence benchmark meets thresholds', () => {
  let intentPass = 0
  let entityTotal = 0
  let entityPass = 0
  let paramTotal = 0
  let paramPass = 0
  let convTotal = 0
  let falseToolInvocations = 0
  let ambiguityTotal = 0
  let ambiguityPass = 0
  let rawImmutablePass = 0

  const failures = []

  for (const c of FIXTURE.cases) {
    const out = resolveLanguageTurn({
      userText: c.text,
      preferredLanguage: c.preferredLanguage ?? 'uz-Latn',
    })

    if (out.rawTranscript === c.text) rawImmutablePass++

    const okIntent = out.intent === c.expectedIntent
    if (okIntent) intentPass++
    else failures.push(`[intent] ${c.id}: "${c.text}" -> got=${out.intent}, exp=${c.expectedIntent}`)

    if (c.expectedIntent === 'conversation') {
      convTotal++
      if (out.intent !== 'conversation') falseToolInvocations++
    }

    if (c.expectedEntities) {
      for (const ent of c.expectedEntities) {
        entityTotal++
        if (out.resolvedEntities.some((e) => e.canonical === ent)) entityPass++
        else failures.push(`[entity] ${c.id}: missing ${ent} in "${c.text}" (got=${out.resolvedEntities.map((e) => e.canonical).join(',')})`)
      }
    }

    if (c.expectedParams) {
      for (const [k, v] of Object.entries(c.expectedParams)) {
        paramTotal++
        if (out.extractedParameters[k] === v) paramPass++
        else failures.push(`[param] ${c.id}: ${k} got=${out.extractedParameters[k]} exp=${v} ("${c.text}")`)
      }
    }

    if (c.expectedAmbiguity) {
      ambiguityTotal++
      if (out.ambiguityStatus === c.expectedAmbiguity && out.clarificationQuestion) ambiguityPass++
      else failures.push(`[ambiguity] ${c.id}: got=${out.ambiguityStatus} exp=${c.expectedAmbiguity}`)
    }
  }

  const intentAcc = intentPass / FIXTURE.cases.length
  const entityAcc = entityTotal ? entityPass / entityTotal : 1
  const paramAcc = paramTotal ? paramPass / paramTotal : 1
  const falseToolRate = convTotal ? falseToolInvocations / convTotal : 0
  const ambigAcc = ambiguityTotal ? ambiguityPass / ambiguityTotal : 1

  console.log(
    `[UZBEK BENCHMARK] cases=${FIXTURE.cases.length} intent=${(intentAcc * 100).toFixed(1)}% (${intentPass}/${FIXTURE.cases.length}) ` +
    `entity=${(entityAcc * 100).toFixed(1)}% (${entityPass}/${entityTotal}) ` +
    `param=${(paramAcc * 100).toFixed(1)}% (${paramPass}/${paramTotal}) ` +
    `ambiguity=${(ambigAcc * 100).toFixed(1)}% (${ambiguityPass}/${ambiguityTotal}) ` +
    `falseToolRate=${(falseToolRate * 100).toFixed(1)}% (${falseToolInvocations}/${convTotal})`,
  )
  if (failures.length > 0) {
    console.log(`[UZBEK BENCHMARK FAILURES]\n${failures.slice(0, 15).join('\n')}`)
  }

  assert.equal(rawImmutablePass, FIXTURE.cases.length)
  assert.ok(intentAcc >= 0.90, `Intent accuracy ${(intentAcc * 100).toFixed(1)}% < 90%`)
  assert.ok(entityAcc >= 0.90, `Entity accuracy ${(entityAcc * 100).toFixed(1)}% < 90%`)
  assert.ok(paramAcc >= 0.85, `Parameter accuracy ${(paramAcc * 100).toFixed(1)}% < 85%`)
  assert.ok(falseToolRate <= 0.10, `False tool invocation rate ${(falseToolRate * 100).toFixed(1)}% > 10%`)
  assert.ok(ambigAcc >= 0.80, `Ambiguity detection ${(ambigAcc * 100).toFixed(1)}% < 80%`)
})
