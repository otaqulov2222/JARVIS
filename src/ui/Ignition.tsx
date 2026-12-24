import { useStore } from '../store'
import { uiStrings } from '../lib/i18n'

/**
 * The start gate (localized; default Uzbek Latin).
 * Deliberately NOT wrapped in AnimatePresence so the fixed overlay can never
 * strand an invisible click-blocker over the HUD.
 */
export function Ignition({ onStart }: { onStart: () => void }) {
  const phase = useStore((s) => s.phase)
  const language = useStore((s) => s.language)
  const t = uiStrings(language)
  if (phase !== 'offline') return null

  return (
    <button className="ignition" onClick={onStart}>
      <span className="ignition-ring" />
      <span className="ignition-label">
        <span className="ignition-word">{t.ignitionWord}</span>
        <span className="ignition-sub">{t.ignitionSub}</span>
      </span>
    </button>
  )
}
