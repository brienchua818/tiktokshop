// @vitest-environment happy-dom
/** The listing's "updated … ago" and refresh, mirrored in the sticky top bar (4 Dec 2026). */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { publishTopRefresh } from './lib/top-refresh'
import { TopRefreshControl } from './App'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let el: HTMLDivElement
afterEach(async () => {
  await act(async () => root.unmount())
  el.remove()
  publishTopRefresh(null)
})

async function mount() {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root.render(<TopRefreshControl />))
}

describe('top bar refresh', () => {
  it('shows nothing until the listing screen publishes', async () => {
    await mount()
    expect(el.textContent).toBe('')
    expect(el.querySelector('button')).toBeNull()
  })

  it('mirrors the age and refreshes on tap', async () => {
    const refresh = vi.fn()
    await mount()
    await act(async () =>
      publishTopRefresh({ at: Date.now() - 56_000, warnAfterMs: 60_000, checking: false, busy: false, stale: false, title: 't', refresh }),
    )
    expect(el.textContent).toContain('updated 56 s ago')
    const btn = el.querySelector<HTMLButtonElement>('button[aria-label^="Check TikTok"]')!
    await act(async () => btn.click())
    expect(refresh).toHaveBeenCalledTimes(1)

    // Off while its own read is out, as the button above the list is.
    await act(async () =>
      publishTopRefresh({ at: Date.now(), warnAfterMs: 60_000, checking: true, busy: true, stale: false, title: 't', refresh }),
    )
    expect(el.querySelector<HTMLButtonElement>('button')!.disabled).toBe(true)

    // Leaving the listing screen takes it away.
    await act(async () => publishTopRefresh(null))
    expect(el.querySelector('button')).toBeNull()
  })
})
