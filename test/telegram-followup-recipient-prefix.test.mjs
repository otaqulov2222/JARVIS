import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'

test('Telegram follow-up strips "yana shu" before exact contact matching', () => {
  const turn = resolveLanguageTurn({
    userText: 'yana shu Kozim aka SHERIK kontaktiga qalaysz deb yoz',
    preferredLanguage: 'uz-Latn',
  })
  assert.equal(turn.intent, 'telegram_send')
  assert.equal(turn.extractedParameters.contact, 'Kozim aka SHERIK')
  assert.equal(turn.extractedParameters.message, 'qalaysz')
  assert.equal(turn.ambiguityStatus, 'clear')
})

test('Telegram follow-up strips equivalent Latin continuation prefixes only at the start', () => {
  for (const prefix of ['shu', "o'sha", 'xuddi shu', 'aynan shu', "yana o'sha"]) {
    const turn = resolveLanguageTurn({
      userText: `${prefix} Kozim aka SHERIK kontaktiga yaxshimisiz deb yoz`,
      preferredLanguage: 'uz-Latn',
    })
    assert.equal(turn.extractedParameters.contact, 'Kozim aka SHERIK', prefix)
    assert.equal(turn.extractedParameters.message, 'yaxshimisiz', prefix)
  }
})

test('Telegram follow-up strips Cyrillic continuation prefixes', () => {
  const turn = resolveLanguageTurn({
    userText: 'яна шу Козим ака ШЕРИК контактга салом деб ёз',
    preferredLanguage: 'uz-Latn',
  })
  assert.equal(turn.intent, 'telegram_send')
  assert.equal(turn.extractedParameters.contact, 'Козим ака ШЕРИК')
  assert.equal(turn.extractedParameters.message, 'салом')
})

test('Continuation prefix matching is anchored and does not alter later words', () => {
  const turn = resolveLanguageTurn({
    userText: 'Kozim aka SHERIK kontaktiga yana shu salom deb yoz',
    preferredLanguage: 'uz-Latn',
  })
  assert.equal(turn.extractedParameters.contact, 'Kozim aka SHERIK')
  assert.equal(turn.extractedParameters.message, 'yana shu salom')
})
