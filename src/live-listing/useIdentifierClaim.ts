import { useCallback, useRef, useState } from 'react'
import { api } from '../lib/api'

/**
 * The next identifier, claimed from the backend rather than guessed here.
 *
 * Two phones on one listing each worked this out from what THEY could see,
 * so both showed B75 and both operators said "B75" on air. The backend hands
 * out the number under the same lock every write takes, so no two phones can
 * be given the same one. With no answer, the caller falls back to its own
 * local number: blocking a SKU because the network is down is worse than a
 * gap in the numbering.
 *
 * Three rules, each from a review on 29 Nov:
 * - The claim tells the backend this phone's own next number (`localSeq`),
 *   so its counter never hands out one this phone already used offline.
 * - `claim(atLeast)` after a save passes the number past the one just used:
 *   the screen's own count has not caught up yet when the save calls it.
 * - Only the latest claim's answer counts, and a claim never moves the number
 *   backwards. On a slow connection an older answer can arrive after a newer
 *   one, or time out 30 s later, and applying it put the form on a number the
 *   other phone had been given.
 */
export function useIdentifierClaim(listingId: string | null | undefined, prefix: string, localSeq: number) {
  const [claimed, setClaimed] = useState<{ prefix: string; seq: number } | null>(null)
  const local = useRef(localSeq)
  local.current = localSeq
  const latest = useRef(0)
  // A claim is out. The number on screen is then this phone's guess, not one
  // the backend has given it, so List waits (review, 29 Nov audit): the form
  // stays editable, only the List tap is held until the number is ours.
  const [pending, setPending] = useState(false)

  const claim = useCallback(
    async (atLeast?: number) => {
      if (!listingId) return
      const mine = ++latest.current
      setPending(true)
      try {
        const floor = Math.max(atLeast ?? 0, local.current || 0)
        const r = await api.reserveIdentifier(listingId, prefix, floor || undefined)
        if (mine !== latest.current) return
        setClaimed((was) =>
          was && was.prefix === r.prefix && was.seq > r.seq ? was : { prefix: r.prefix, seq: r.seq },
        )
      } catch {
        if (mine !== latest.current) return
        setClaimed(null)
      } finally {
        // Offline or refused: the local number stands, as before.
        if (mine === latest.current) setPending(false)
      }
    },
    [listingId, prefix],
  )

  return { claimed, claim, pending }
}
