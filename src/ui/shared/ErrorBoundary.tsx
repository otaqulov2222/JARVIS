import { Component, type ErrorInfo, type ReactNode } from 'react'

type Props = {
  children: ReactNode
  label?: string
}

type State = {
  hasError: boolean
  errorMessage: string
}

/**
 * Prevents localized React render errors (e.g. unexpected async payload or
 * streaming edge case) from crashing the entire JARVIS interface or leaking
 * stack traces into normal conversation.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, errorMessage: '' }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: String(error?.message ?? 'Render error').slice(0, 140),
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[jarvis] UI boundary (${this.props.label ?? 'ui'}):`, error?.message, info?.componentStack?.slice(0, 200))
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          style={{
            position: 'fixed',
            bottom: '84px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 120,
            padding: '8px 14px',
            borderRadius: '8px',
            background: 'rgba(18, 28, 36, 0.92)',
            border: '1px solid rgba(255, 110, 110, 0.45)',
            color: '#e6f2f5',
            fontSize: '12px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <span>Interfeys bo‘limida vaqtinchalik xatolik yuz berdi.</span>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, errorMessage: '' })}
            style={{
              background: 'rgba(92, 242, 239, 0.14)',
              border: '1px solid rgba(92, 242, 239, 0.4)',
              color: '#9bf9f7',
              borderRadius: '6px',
              padding: '3px 8px',
              cursor: 'pointer',
              fontSize: '11px',
            }}
          >
            Qayta tiklash
          </button>
        </div>
      )
    }
    return this.props.children
  }
}
