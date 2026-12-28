import test from 'node:test'
import assert from 'node:assert/strict'

import {
  numberToUzbekWords,
  toUzbekOrdinal,
  verbalizeUzbekNumbers,
} from '../bridge/language/uzbek-numbers.mjs'
import { toSpokenUzbek } from '../bridge/language/uzbek-tts-lexicon.mjs'

test('numberToUzbekWords converts cardinals naturally (no "bir yuz", no "bir ming")', () => {
  assert.equal(numberToUzbekWords(0), 'nol')
  assert.equal(numberToUzbekWords(1), 'bir')
  assert.equal(numberToUzbekWords(19), "o'n to'qqiz")
  assert.equal(numberToUzbekWords(100), 'yuz')
  assert.equal(numberToUzbekWords(125), 'yuz yigirma besh')
  assert.equal(numberToUzbekWords(1000), 'ming')
  assert.equal(numberToUzbekWords(1250), 'ming ikki yuz ellik')
  assert.equal(numberToUzbekWords(2026), 'ikki ming yigirma olti')
  assert.equal(numberToUzbekWords(15000), "o'n besh ming")
  assert.equal(numberToUzbekWords(1000000), 'bir million')
  assert.equal(numberToUzbekWords(2500300), 'ikki million besh yuz ming uch yuz')
  assert.equal(numberToUzbekWords(-5), 'minus besh')
})

test('toUzbekOrdinal uses correct Uzbek -nchi / -inchi morphology', () => {
  assert.equal(toUzbekOrdinal(1), 'birinchi')
  assert.equal(toUzbekOrdinal(2), 'ikkinchi')
  assert.equal(toUzbekOrdinal(3), 'uchinchi')
  assert.equal(toUzbekOrdinal(6), 'oltinchi')
  assert.equal(toUzbekOrdinal(7), 'yettinchi')
  assert.equal(toUzbekOrdinal(20), 'yigirmanchi')
  assert.equal(toUzbekOrdinal(50), 'ellikinchi')
  assert.equal(toUzbekOrdinal(28), 'yigirma sakkizinchi')
  assert.equal(toUzbekOrdinal(2026), 'ikki ming yigirma oltinchi')
})

test('verbalizeUzbekNumbers handles real JARVIS speech samples with zero raw digits left', () => {
  const cases = [
    ['YouTube ovozi 80% ga sozlandi.', "YouTube ovozi sakson foiz ga sozlandi."],
    ['100% tayyor.', 'yuz foiz tayyor.'],
    ['CPU yuklamasi 14.1%.', "protsessor yuklamasi o'n to'rt butun bir foiz."],
    ['Xotira: 63.8 GB dan 46.3 GB bo‘sh.', "Xotira: oltmish uch butun sakkiz gigabayt dan qirq olti butun uch gigabayt bo'sh."],
    ['Bugungi sana: 2026-12-28.', 'Bugungi sana: ikki ming yigirma oltinchi yil yigirma sakkizinchi dekabr.'],
    ['Sana: 28.12.2026.', 'Sana: yigirma sakkizinchi dekabr ikki ming yigirma oltinchi yil.'],
    ['Soat 09:41 da yuborildi.', "soat to'qqiz qirq bir da yuborildi."],
    ['Soat 09:00.', "soat to'qqiz."],
    ['Soat 09:05.', "soat to'qqiz nol besh."],
    ['Eng so‘nggi 3 ta yangilik.', "Eng so'nggi uchta yangilik."],
    ['2026-yilda ish boshladi.', 'ikki ming yigirma oltinchi yilda ish boshladi.'],
    ['Narxi $100.', 'Narxi yuz dollar.'],
    ['50 000 so‘m.', "ellik ming so'm."],
    ['Harorat -5°C.', 'Harorat minus besh gradus.'],
    ['Javob tezligi 250 ms.', 'Javob tezligi ikki yuz ellik millisekund.'],
    ['1. Toshkentda 20 yoshli haydovchi.', 'Birinchi, Toshkentda yigirma yoshli haydovchi.'],
    ['10-15 kun ichida.', "o'n dan o'n besh gacha kun ichida."],
    ['Versiya 2.3.7.', 'Versiya ikki nuqta uch nuqta yetti.'],
    ['GPT-4 modeli.', "GPT-to'rt modeli."],
    ['+998 90 123 45 67', "plyus to'qqiz yuz to'qson sakkiz, to'qson, yuz yigirma uch, qirq besh, oltmish yetti"],
  ]

  for (const [input, expected] of cases) {
    const out = verbalizeUzbekNumbers(input)
    assert.equal(out, expected, `mismatch for: ${input}`)
    assert.equal(/\d/.test(out), false, `raw digit left in: ${out}`)
  }
})

test('toSpokenUzbek converts real assistant responses into natural digit-free Uzbek prose', () => {
  const s1 = toSpokenUzbek('YouTube ovozi 80% ga sozlandi (VOLUME_VERIFIED).')
  assert.equal(/\d/.test(s1), false)
  assert.ok(s1.includes('Yutub'))
  assert.ok(s1.includes('sakson foiz'))

  const s2 = toSpokenUzbek('Xotira: 63.8 GB dan 46.3 GB bo‘sh (73% band), 36 ta CPU oqimi.')
  assert.equal(/\d/.test(s2), false)
  assert.ok(s2.includes('gigabayt'))
  assert.ok(s2.includes('protsessor'))
  assert.ok(s2.includes("o'ttiz oltita"))

  const s3 = toSpokenUzbek('Eng so‘nggi 3 ta yangilik:\n1. Toshkentda 20 yoshli haydovchi\n2. 2026-12-28 kuni uchrashuv')
  assert.equal(/\d/.test(s3), false)
  assert.ok(s3.includes('uchta'))
  assert.ok(s3.includes('Birinchi'))
  assert.ok(s3.includes('yigirma'))
  assert.ok(s3.includes('ikki ming yigirma oltinchi yil'))
})
