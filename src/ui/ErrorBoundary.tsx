import { Component, useEffect, type ErrorInfo, type ReactNode } from 'react'
import { startQueueRunner } from '../offline/runner'
import { hasCredential } from '../lib/script-api'

/**
 * A render error stays where it happened (29 Nov audit).
 *
 * There was no boundary anywhere, and React 19 unmounts the whole root on an
 * uncaught render error. So one odd answer from the backend — an older paste,
 * a null list, a proxy's page — blanked every screen, and worse, it unmounted
 * the app shell that runs the queue's sender: the SKUs already saved stopped
 * going to TikTok while the host kept calling numbers on air. The live pill
 * did exactly this once (it crashed every screen).
 *
 * The app puts one around the screens and one around the header pill, so a
 * fault in either leaves the shell — and the sender — running. One more sits
 * at the root, in main.tsx, for a fault in the shell itself: its fallback
 * starts the sender again (`keepSending`), since the shell that ran it is gone.
 */
interface Props {
  children: ReactNode
  /** What to show instead. Null shows nothing (a header pill). Default: a card with Reload. */
  fallback?: ReactNode | ((error: Error) => ReactNode)
  /** When this changes, try the children again (the route, so leaving a broken screen works). */
  resetKey?: unknown
}

interface State {
  error: Error | null
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('A screen failed to draw:', error, info.componentStack)
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null })
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    const { fallback } = this.props
    if (typeof fallback === 'function') return fallback(this.state.error)
    if (fallback !== undefined) return fallback
    return <CrashCard error={this.state.error} />
  }
}

/** A screen that failed: say so, say the queue is fine, offer a reload. */
export function CrashCard({ error, keepSending = false }: { error: Error; keepSending?: boolean }) {
  // Only at the root, where the shell that ran the sender has gone. A
  // signed-out phone has nothing it may send.
  useEffect(() => {
    if (!keepSending || !hasCredential()) return
    return startQueueRunner()
  }, [keepSending])

  return (
    <div role="alert" className="mx-auto max-w-md my-8 bg-raised border border-bad-line rounded-xl px-4 py-5 space-y-3 text-center">
      <p className="text-sm font-semibold text-fg">This screen hit a problem.</p>
      <p className="text-xs text-muted">
        SKUs already saved on this phone are safe and keep uploading. Reload to carry on.
      </p>
      <p className="text-[11px] text-ghost break-words">{error.message}</p>
      <button
        onClick={() => window.location.reload()}
        className="min-h-11 px-4 rounded-lg bg-accent hover:bg-accent-hover text-sm font-medium text-white"
      >
        Reload
      </button>
    </div>
  )
}

/** The root boundary's fallback: the card, and the sender kept going. */
export function RootFallback({ error }: { error: Error }) {
  return (
    <div className="min-h-dvh bg-ink px-4 py-8">
      <CrashCard error={error} keepSending />
    </div>
  )
}
