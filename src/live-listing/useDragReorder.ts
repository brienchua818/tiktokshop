import { useCallback, useEffect, useRef } from 'react'

/**
 * Drag a row to a new place in a list (the Live Listing list's Arrange, 9 Dec).
 *
 * Pointer events, so one path serves a finger, a mouse and a pencil. The drag
 * starts only on the handle, which carries `touch-action: none`; everywhere
 * else a finger still scrolls the page.
 *
 * While dragging nothing re-renders: the rows are moved with transforms set
 * straight on their elements, so a list of 150 stays smooth on an old phone.
 * React hears about it once, on drop, through `onDrop(id, toIndex)`.
 *
 * Near the top or bottom of the screen the page scrolls by itself, faster the
 * closer the finger is to the edge, so a listing can be carried past what fits
 * on one screen.
 *
 * Rows are found by `[data-arrange-id]` inside the container, in DOM order.
 */
export interface DragState {
  id: string
  from: number
  to: number
}

const EDGE = 96
const MAX_SPEED = 18

export function useDragReorder({
  container,
  onDrop,
  onMove,
  bottomInset = 0,
}: {
  container: React.RefObject<HTMLElement | null>
  onDrop: (id: string, to: number) => void
  /** Told when the target slot changes, for a screen-reader announcement. */
  onMove?: (state: DragState) => void
  /** Pixels at the bottom covered by fixed bars, so auto-scroll starts above them. */
  bottomInset?: number
}) {
  const drag = useRef<{
    id: string
    pointer: number
    handle: HTMLElement
    rows: HTMLElement[]
    tops: number[]
    heights: number[]
    from: number
    to: number
    startY: number
    startScroll: number
    clientY: number
    slot: number
    raf: number
  } | null>(null)
  const dropRef = useRef(onDrop)
  const moveRef = useRef(onMove)
  dropRef.current = onDrop
  moveRef.current = onMove

  const scrollY = () => window.scrollY || document.documentElement.scrollTop || 0

  const layout = useCallback(() => {
    const d = drag.current
    if (!d) return
    const dy = d.clientY + scrollY() - (d.startY + d.startScroll)
    const self = d.rows[d.from]
    if (self) self.style.transform = `translateY(${dy}px)`
    // Where the dragged row's middle now is, against the rows as laid out
    // before the drag began.
    const top = (i: number) => d.tops[i] ?? 0
    const height = (i: number) => d.heights[i] ?? 0
    const mid = top(d.from) + height(d.from) / 2 + dy
    let to = 0
    for (let i = 0; i < d.rows.length; i++) {
      if (i === d.from) continue
      if (top(i) + height(i) / 2 < mid) to++
    }
    if (to !== d.to) {
      d.to = to
      d.rows.forEach((row, i) => {
        if (i === d.from) return
        let shift = 0
        if (d.from < to && i > d.from && i <= to) shift = -d.slot
        else if (to < d.from && i >= to && i < d.from) shift = d.slot
        row.style.transform = shift ? `translateY(${shift}px)` : ''
      })
      moveRef.current?.({ id: d.id, from: d.from, to })
    }
  }, [])

  const tick = useCallback(() => {
    const d = drag.current
    if (!d) return
    const bottom = window.innerHeight - bottomInset
    let speed = 0
    // Not until the finger has actually moved: a row picked up near an edge
    // must not set the page scrolling under a finger that is still.
    if (Math.abs(d.clientY - d.startY) < 12) speed = 0
    else if (d.clientY < EDGE) speed = -Math.ceil(((EDGE - d.clientY) / EDGE) * MAX_SPEED)
    else if (d.clientY > bottom - EDGE) speed = Math.ceil(((d.clientY - (bottom - EDGE)) / EDGE) * MAX_SPEED)
    if (speed) {
      const before = scrollY()
      window.scrollBy(0, speed)
      if (scrollY() !== before) layout()
    }
    d.raf = requestAnimationFrame(tick)
  }, [bottomInset, layout])

  const finish = useCallback((commit: boolean) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    cancelAnimationFrame(d.raf)
    try {
      d.handle.releasePointerCapture(d.pointer)
    } catch {
      /* already released */
    }
    d.rows.forEach((row) => {
      row.style.transform = ''
      row.style.transition = ''
      row.style.zIndex = ''
      row.style.position = ''
      row.removeAttribute('data-dragging')
    })
    document.documentElement.removeAttribute('data-arranging')
    if (commit && d.to !== d.from) dropRef.current(d.id, d.to)
  }, [])

  const onPointerMove = useCallback(
    (e: PointerEvent) => {
      const d = drag.current
      if (!d || e.pointerId !== d.pointer) return
      e.preventDefault()
      d.clientY = e.clientY
      layout()
    },
    [layout],
  )
  const onPointerUp = useCallback(
    (e: PointerEvent) => {
      const d = drag.current
      if (!d || e.pointerId !== d.pointer) return
      finish(e.type === 'pointerup')
    },
    [finish],
  )

  useEffect(() => {
    window.addEventListener('pointermove', onPointerMove, { passive: false })
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      finish(false)
    }
  }, [onPointerMove, onPointerUp, finish])

  /** Put on the handle: `onPointerDown={(e) => start(e, id)}`. */
  const start = useCallback(
    (e: React.PointerEvent<HTMLElement>, id: string) => {
      if (drag.current) return
      // The main button only; a right-click is not a drag.
      if (e.pointerType === 'mouse' && e.button !== 0) return
      const root = container.current
      if (!root) return
      const rows = [...root.querySelectorAll<HTMLElement>('[data-arrange-id]')]
      const from = rows.findIndex((r) => r.dataset.arrangeId === id)
      if (from < 0) return
      e.preventDefault()
      const handle = e.currentTarget
      try {
        handle.setPointerCapture(e.pointerId)
      } catch {
        /* the window listeners still follow it */
      }
      const sy = scrollY()
      const rects = rows.map((r) => r.getBoundingClientRect())
      const tops = rects.map((r) => r.top + sy)
      const heights = rects.map((r) => r.height)
      // A row's slot is its own height plus the gap to the next row.
      const gap = rows.length > 1 ? Math.max(0, (tops[1] ?? 0) - ((tops[0] ?? 0) + (heights[0] ?? 0))) : 0
      rows.forEach((row, i) => {
        row.style.transition = i === from ? 'none' : 'transform 150ms ease'
      })
      const self = rows[from]
      if (!self) return
      self.style.position = 'relative'
      self.style.zIndex = '5'
      self.setAttribute('data-dragging', 'true')
      document.documentElement.setAttribute('data-arranging', 'true')
      drag.current = {
        id,
        pointer: e.pointerId,
        handle,
        rows,
        tops,
        heights,
        from,
        to: from,
        startY: e.clientY,
        startScroll: sy,
        clientY: e.clientY,
        slot: (heights[from] ?? 0) + gap,
        raf: 0,
      }
      drag.current.raf = requestAnimationFrame(tick)
      moveRef.current?.({ id, from, to: from })
    },
    [container, tick],
  )

  return { start, cancel: () => finish(false) }
}
