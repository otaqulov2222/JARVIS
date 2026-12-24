import type { TaskLifecycleState } from '../../store'
import { uiStrings, type LangCode } from '../../lib/i18n'

const STATE_CLASS: Record<TaskLifecycleState, string> = {
  requested: 'is-idle',
  accepted: 'is-info',
  running: 'is-info',
  completed: 'is-warn',
  verified: 'is-ok',
  failed: 'is-danger',
  cancelled: 'is-idle',
  timed_out: 'is-danger',
}

export function TaskStateBadge({
  state,
  verified = false,
  language = 'uz-Latn',
}: {
  state: TaskLifecycleState
  verified?: boolean
  language?: LangCode
}) {
  const t = uiStrings(language)
  // Honesty invariant: ONLY display "verified" badge when `verified === true`!
  const effectiveState: TaskLifecycleState = state === 'verified' && !verified ? 'completed' : state
  const label = t.taskStates[effectiveState] ?? effectiveState
  return (
    <span
      className={`ts-badge ${STATE_CLASS[effectiveState] ?? 'is-idle'}`}
      data-task-state={effectiveState}
      data-verified={String(Boolean(verified))}
    >
      <span className="ts-dot" aria-hidden="true" />
      {label}
    </span>
  )
}
