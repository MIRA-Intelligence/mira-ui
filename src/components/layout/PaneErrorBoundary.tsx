import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  name: string
  children: ReactNode
}

interface State {
  error: Error | null
}

/** Isolates render crashes inside a pane/preview so the rest of MIRA stays usable. */
export class PaneErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[PaneErrorBoundary:${this.props.name}]`, error, info.componentStack)
  }

  render() {
    if (this.state.error) {
      return (
        <div
          role="alert"
          className="h-full w-full flex flex-col items-center justify-center gap-3 p-6 text-center text-sm text-[var(--color-text-secondary)]"
        >
          <p className="font-medium text-[var(--color-text-primary)]">
            Something went wrong in {this.props.name}
          </p>
          <p className="max-w-md text-xs text-[var(--color-text-muted)] break-words">
            {this.state.error.message}
          </p>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="px-3 py-1.5 text-xs rounded-md border border-[var(--color-border)] bg-[var(--color-bg-secondary)] hover:bg-[var(--color-bg-tertiary)] text-[var(--color-text-primary)]"
          >
            Retry
          </button>
        </div>
      )
    }
    return this.props.children
  }
}
