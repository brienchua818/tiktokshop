import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import ErrorBoundary, { RootFallback } from './ui/ErrorBoundary'
import './index.css'
import { applySkin, readSkin } from './lib/skin'
import { installRotationReset } from './lib/rotation'
import VersionLabel from './ui/VersionLabel'
import MovedBanner from './ui/MovedBanner'
import { activeMove, decideAtStart, goToNewAddress, type QueueHold } from './lib/moved'
import { startRates } from './profit/rates'

// Before the first paint, so a Studio phone never flashes the Classic look.
applySkin(readSkin())

// No pinch zoom (Brien, 3 Dec). iOS Safari ignores user-scalable=no, but it
// still fires its own gesture events, and cancelling them stops the zoom.
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false })
}

// Turning the iPad (Brien, 4 Dec): Safari keeps the old orientation's zoom
// across a turn, and with pinch locked nobody can undo it. This makes Safari
// work the viewport out again (scale clamped to 1 by the tag's lock, which is
// never lifted), once at the turn and once after it settles, and scrolls any
// sideways offset back to the left edge. See lib/rotation.ts.
installRotationReset()

// The profit rates from the Profit Calculator sheet (owner decision, 19 Dec):
// this phone's last good copy at once, the backend's on start and every ten
// minutes. Never in the way: until an answer arrives the built-in rates stand.
startRates()

const root = document.getElementById('root')
if (!root) throw new Error('No #root element to mount into.')

function render(moved: { to: string; hold: QueueHold | null } | null): void {
  createRoot(root!).render(
    <StrictMode>
      <BrowserRouter>
        {/* The old address's "we moved" banner (lib/moved.ts): only on a
            bridge build, only while this phone still holds unsent drafts. */}
        {moved && <MovedBanner movedTo={moved.to} initial={moved.hold} />}
        {/* A fault in the shell itself: a Reload card instead of a white
            screen, and the queue's sender started again (29 Nov audit). */}
        <ErrorBoundary fallback={(error) => <RootFallback error={error} />}>
          <App />
        </ErrorBoundary>
        {/* Which build this is, on every screen (Brien, 6 Dec). Outside the
            boundary, so a screen that failed to draw still says it. */}
        <VersionLabel />
      </BrowserRouter>
    </StrictMode>,
  )
}

// The app moved (VITE_MOVED_TO, bridge builds only). Unset, this is '' and the
// app renders at once exactly as it always has.
const movedTo = activeMove()
if (!movedTo) {
  render(null)
} else {
  // Nothing drawn until the queue has been read (a few ms), so a phone with
  // nothing unsent goes straight to the new address with no flash of the app.
  void decideAtStart().then((d) => {
    if (d.kind === 'move') goToNewAddress(movedTo)
    else render({ to: movedTo, hold: d.kind === 'stay' ? d.hold : null })
  })
}
