import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useStore } from '../store'
import { uiStrings } from '../lib/i18n'

/**
 * Localized rotating example commands shown only while idle (default: Uzbek Latin).
 * Never displays hardcoded English example transcripts during Uzbek sessions.
 */
const ROTATE_MS = 4200

export function Suggestions() {
  const phase = useStore((s) => s.phase)
  const turns = useStore((s) => s.turns)
  const language = useStore((s) => s.language)
  const t = uiStrings(language)
  const examples = t.suggestExamples
  const [i, setI] = useState(0)

  useEffect(() => {
    const id = setInterval(() => setI((n) => (n + 1) % examples.length), ROTATE_MS)
    return () => clearInterval(id)
  }, [examples.length])

  useEffect(() => {
    if (i >= examples.length) setI(0)
  }, [i, examples.length])

  if (phase !== 'dormant' || turns.length > 0) return null

  return (
    <div className="suggest">
      <span className="suggest-lead">{t.suggestLead}</span>
      <AnimatePresence mode="wait">
        <motion.span
          key={`${language}-${i}`}
          className="suggest-text"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.35 }}
        >
          “{examples[i % examples.length]}”
        </motion.span>
      </AnimatePresence>
    </div>
  )
}
