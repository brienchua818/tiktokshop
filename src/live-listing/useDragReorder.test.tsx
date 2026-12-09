// @vitest-environment happy-dom
/**
 * Dragging a row in Arrange (9 Dec): the pointer path, with the rows' layout
 * given, since happy-dom lays nothing out.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { useDragReorder } from './useDragReorder'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ROW = 52
const GAP = 8

function Harness({ ids, onDrop }: { ids: string[]; onDrop: (id: string, to: number) => void }) {
  const ref = useRef<HTMLUListElement>(null)
  const drag = useDragReorder({ container: ref, onDrop })
  return (
    <ul ref={ref}>
      {ids.map((id) => (
        <li key={id} data-arrange-id={id}>
          <div data-handle={id} onPointerDown={(e) => drag.start(e, id)} />
        </li>
      ))}
    </ul>
  )
}

async function mount(ids: string[], onDrop: (id: string, to: number) => void) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => createRoot(el).render(<Harness ids={ids} onDrop={onDrop} />))
  // Lay the rows out: 52px tall, 8px apart.
  el.querySelectorAll<HTMLElement>('[data-arrange-id]').forEach((row, i) => {
    row.getBoundingClientRect = () =>
      ({ top: i * (ROW + GAP), height: ROW, bottom: i * (ROW + GAP) + ROW, left: 0, right: 300, width: 300, x: 0, y: i * (ROW + GAP), toJSON() {} }) as DOMRect
  })
  return el
}

const pointer = (type: string, y: number, target: EventTarget = window) =>
  act(async () => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', clientY: y, clientX: 10, button: 0 }))
  })

beforeEach(() => {
  document.body.innerHTML = ''
  // No frames unless a test runs them: the auto-scroll is tested on its own,
  // and must not move the page under the other tests' arithmetic.
  vi.restoreAllMocks()
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
})

describe('dragging a row', () => {
  it('drops the first row two places down, and tells React once, on the drop', async () => {
    const onDrop = vi.fn()
    const el = await mount(['A', 'B', 'C', 'D'], onDrop)
    const handle = el.querySelector('[data-handle="A"]')!
    await pointer('pointerdown', 26, handle)
    expect(document.documentElement.getAttribute('data-arranging')).toBe('true')
    // Past the middle of C: two slots and a bit.
    await pointer('pointermove', 26 + 60)
    await pointer('pointermove', 26 + 125)
    const rows = [...el.querySelectorAll<HTMLElement>('[data-arrange-id]')]
    expect(rows[0]!.style.transform).toBe('translateY(125px)')
    // B and C have stepped up into the gap; D has not moved.
    expect(rows[1]!.style.transform).toBe(`translateY(-${ROW + GAP}px)`)
    expect(rows[2]!.style.transform).toBe(`translateY(-${ROW + GAP}px)`)
    expect(rows[3]!.style.transform).toBe('')
    expect(onDrop).not.toHaveBeenCalled()
    await pointer('pointerup', 26 + 125)
    expect(onDrop).toHaveBeenCalledTimes(1)
    expect(onDrop).toHaveBeenCalledWith('A', 2)
    // Nothing is left shifted for React to fight with.
    expect(rows.every((r) => r.style.transform === '')).toBe(true)
    expect(document.documentElement.hasAttribute('data-arranging')).toBe(false)
  })

  it('upwards too', async () => {
    const onDrop = vi.fn()
    const el = await mount(['A', 'B', 'C', 'D'], onDrop)
    await pointer('pointerdown', 3 * 60 + 26, el.querySelector('[data-handle="D"]')!)
    await pointer('pointermove', 3 * 60 + 26 - 150)
    await pointer('pointerup', 0)
    expect(onDrop).toHaveBeenCalledWith('D', 1)
  })

  it('a drop where it started, or a cancelled pointer, saves nothing', async () => {
    const onDrop = vi.fn()
    const el = await mount(['A', 'B', 'C'], onDrop)
    await pointer('pointerdown', 26, el.querySelector('[data-handle="A"]')!)
    await pointer('pointermove', 40)
    await pointer('pointerup', 40)
    await pointer('pointerdown', 26, el.querySelector('[data-handle="A"]')!)
    await pointer('pointermove', 26 + 200)
    await pointer('pointercancel', 26 + 200)
    expect(onDrop).not.toHaveBeenCalled()
    const rows = [...el.querySelectorAll<HTMLElement>('[data-arrange-id]')]
    expect(rows.every((r) => r.style.transform === '')).toBe(true)
  })

  it('scrolls the page by itself near the bottom edge', async () => {
    const onDrop = vi.fn()
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    // Frames run by hand: one is enough to see the scroll.
    let frame: FrameRequestCallback | null = null
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frame = cb
      return 1
    })
    const el = await mount(['A', 'B', 'C'], onDrop)
    await pointer('pointerdown', 26, el.querySelector('[data-handle="A"]')!)
    await pointer('pointermove', window.innerHeight - 10)
    expect(scrollBy).not.toHaveBeenCalled()
    await act(async () => { frame?.(0) })
    expect(scrollBy.mock.calls.some(([, dy]) => (dy as number) > 0)).toBe(true)
    scrollBy.mockClear()
    // And not at all in the middle of the screen.
    await pointer('pointermove', window.innerHeight / 2)
    await act(async () => { frame?.(0) })
    expect(scrollBy).not.toHaveBeenCalled()
    await pointer('pointerup', window.innerHeight - 10)
    scrollBy.mockRestore()
    raf.mockRestore()
  })
})
