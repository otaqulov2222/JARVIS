import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { diag } from '../lib/hands'
import { useStore } from '../store'
import { uiStrings } from '../lib/i18n'

const DISMISS_MS = 1400

export function GestureGuide({ live }: { live: boolean }) {
  const language = useStore((s) => s.language)
  const t = uiStrings(language)
  const [show, show_] = useState(false)
  const used = useRef(false)
  const poll = useRef(0)

  useEffect(() => {
    if (!live) {
      show_(false)
      used.current = false
      return
    }
    show_(true)
    poll.current = window.setInterval(() => {
      if (used.current) return
      if (diag.gesture.includes('pinch')) {
        used.current = true
        window.setTimeout(() => show_(false), DISMISS_MS)
      }
    }, 250)
    return () => window.clearInterval(poll.current)
  }, [live])

  return (
    <AnimatePresence>
      {show && (
        <motion.div
          className="gguide"
          initial={{ opacity: 0, y: 10, filter: 'blur(6px)' }}
          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
          exit={{ opacity: 0, y: 8, filter: 'blur(6px)', transition: { duration: 0.5 } }}
          transition={{ type: 'spring', stiffness: 260, damping: 28 }}
        >
          <div className="gguide-head">{t.gestureHead}</div>
          {t.gestureMoves.map((m) => (
            <div key={m.gesture} className="gguide-row">
              <span className="gguide-icon">{m.hand}</span>
              <span className="gguide-name">{m.gesture}</span>
              <span className="gguide-does">{m.does}</span>
            </div>
          ))}
          <div className="gguide-foot">
            {t.gestureFoot} <kbd>G</kbd>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
