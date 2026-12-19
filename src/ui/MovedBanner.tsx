import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { allDrafts, forgetConnection, onDraftsWritten } from '../offline/queue'
import { onQueueChange } from '../offline/runner'
import { goToNewAddress, movedTarget, moveOnReadError, queueHold, shownHost, type QueueHold } from '../lib/moved'

/** Often enough that a phone moves within moments of its last send. */
const CHECK_EVERY_MS = 2000

const drafts = (n: number) => `${n} draft${n === 1 ? '' : 's'}`

/**
 * The old address's banner while this phone still holds unsent drafts
 * (src/lib/moved.ts has why). Not dismissable: it is the only thing telling
 * the operator why the app is still on the old address and that it will move
 * on its own. It sits above the app's header and the header sticks under it
 * (`--moved-h`), so it stays on screen on every screen, signed in or not.
 */
export default function MovedBanner({ movedTo, initial }: { movedTo: string; initial: QueueHold | null }) {
  const [hold, setHold] = useState<QueueHold | null>(initial)
  const [asking, setAsking] = useState(false)
  const moved = useRef(false)
  // Ever seen holding unsent drafts: from then on a failed read never moves it.
  const seenUnsent = useRef((initial?.unsent ?? 0) > 0)
  const errorsInARow = useRef(0)
  const failingSince = useRef(0)
  const box = useRef<HTMLDivElement>(null)

  const check = useCallback(() => {
    allDrafts()
      .then((all) => {
        errorsInARow.current = 0
        failingSince.current = 0
        const now = queueHold(all)
        if (now.unsent > 0) seenUnsent.current = true
        setHold(now)
        if (now.unsent === 0 && !moved.current) {
          moved.current = true
          goToNewAddress(movedTo)
        }
      })
      .catch(() => {
        // A failed read is usually a dropped connection (WebKit): read again
        // on a fresh one next time. It moves the page only when this phone was
        // never seen holding drafts and the queue keeps failing (lib/moved.ts).
        forgetConnection()
        errorsInARow.current += 1
        if (failingSince.current === 0) failingSince.current = Date.now()
        const failingFor = Date.now() - failingSince.current
        if (!moved.current && moveOnReadError(seenUnsent.current, errorsInARow.current, failingFor)) {
          moved.current = true
          goToNewAddress(movedTo)
        }
      })
  }, [movedTo])

  useEffect(() => {
    check()
    const timer = setInterval(check, CHECK_EVERY_MS)
    const offQueue = onQueueChange(check)
    const offWritten = onDraftsWritten(check)
    return () => {
      clearInterval(timer)
      offQueue()
      offWritten()
    }
  }, [check])

  // The header sticks below the banner, and the version label clears it.
  useLayoutEffect(() => {
    const node = box.current
    if (!node) return
    const root = document.documentElement
    const set = () => root.style.setProperty('--moved-h', `${node.offsetHeight}px`)
    set()
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(set) : null
    ro?.observe(node)
    return () => {
      ro?.disconnect()
      root.style.removeProperty('--moved-h')
    }
  }, [])

  const host = shownHost(movedTo)
  const href = movedTarget(movedTo, window.location) || movedTo
  const unsent = hold?.unsent ?? 0
  const needYou = hold?.needYou ?? 0

  return (
    <div
      ref={box}
      role="status"
      aria-live="polite"
      data-testid="moved-banner"
      className="sticky top-0 z-30 bg-warn-tint border-b border-warn-line backdrop-blur"
    >
      <div className="bg-surface/90">
        <div className="max-w-5xl mx-auto w-full px-3 py-2 text-sm leading-5 text-fg">
          <p className="min-w-0 break-words">
            <span className="font-medium">Livestream Buddy has moved to {host}.</span>{' '}
            {hold === null ? (
              <>Checking this phone for unsent drafts first, then moving you.</>
            ) : (
              <>
                Sending <span className="tabular-nums">{drafts(unsent)}</span> from this phone first, then moving you.
                {needYou > 0 && (
                  <>
                    {' '}
                    <span className="text-warn font-medium">
                      <span className="tabular-nums">{needYou}</span> need{needYou === 1 ? 's' : ''} fixing here first
                    </span>{' '}
                    (Live listing).
                  </>
                )}
              </>
            )}
          </p>
          {!asking ? (
            <a
              href={href}
              onClick={(e) => {
                if (unsent > 0 || hold === null) {
                  e.preventDefault()
                  setAsking(true)
                }
              }}
              className="inline-flex items-center min-h-11 -my-1 underline underline-offset-2 text-fg2"
            >
              Open new address
            </a>
          ) : (
            <div className="mt-1 space-y-1" data-testid="moved-warning">
              <p className="text-warn">
                {hold === null
                  ? 'This phone may still hold unsent drafts.'
                  : `${drafts(unsent)} on this phone ${unsent === 1 ? 'has' : 'have'} not been sent.`}{' '}
                They stay on this old address and will not show on the new one.
              </p>
              <div className="flex flex-wrap items-center gap-x-4">
                <button
                  type="button"
                  onClick={() => setAsking(false)}
                  className="min-h-11 px-3 -ml-3 rounded-lg font-medium text-fg"
                >
                  Stay and send first
                </button>
                <a href={href} className="inline-flex items-center min-h-11 underline underline-offset-2 text-fg2">
                  Open anyway
                </a>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
