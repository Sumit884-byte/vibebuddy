import { Component, type ReactNode } from "react"

/** Catches a display error so one bad message can't blank the whole window. */
export class ErrorBoundary extends Component<
  { fallback?: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    console.error("VibeBuddy UI error:", error)
  }

  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children
  }
}

/** Shown if the whole page fails: reloading is always safe (the conversation lives on the server). */
export function PageError() {
  return (
    <div className="grid h-screen place-items-center bg-background text-sm text-muted-foreground">
      <div className="text-center">
        <p>Something went wrong showing VibeBuddy.</p>
        <button
          className="mt-3 rounded-md border border-border px-3 py-1.5 text-foreground hover:bg-accent"
          onClick={() => location.reload()}
        >
          Reload
        </button>
      </div>
    </div>
  )
}
