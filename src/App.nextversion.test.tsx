// @vitest-environment happy-dom
/** "A new version is ready" says which build it would update to (6 Dec), when it can. */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useNextVersion } from './App'
import { compactVersionLabel, type BuildInfo } from './lib/version'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CURRENT: BuildInfo = { time: '2026-12-06T06:05:00.000Z', commit: 'f705a2a' }
let root: Root
let el: HTMLDivElement
afterEach(async () => {
  await act(async () => root.unmount())
  el.remove()
  vi.unstubAllGlobals()
})

function Probe({ ready }: { ready: boolean }) {
  const next = useNextVersion(ready, CURRENT)
  return <span>{next ? compactVersionLabel(next) : 'none'}</span>
}

async function mount(ready: boolean, reply: unknown) {
  const fetch = vi.fn(async () => new Response(JSON.stringify(reply), { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root.render(<Probe ready={ready} />))
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  return fetch
}

describe('next version on the update bar', () => {
  it('reads version.json once an update is ready and shows its time', async () => {
    const fetch = await mount(true, { time: '2026-12-06T07:10:00.000Z', commit: 'abc1234', label: 'x' })
    expect(fetch).toHaveBeenCalledWith('/version.json', expect.objectContaining({ cache: 'no-store' }))
    expect(el.textContent).toBe('6 Dec 15:10')
  })

  it('asks nothing while no update is waiting', async () => {
    const fetch = await mount(false, { time: '2026-12-06T07:10:00.000Z', commit: 'abc1234' })
    expect(fetch).not.toHaveBeenCalled()
    expect(el.textContent).toBe('none')
  })

  it('shows nothing for the build already running, or for an answer of the wrong shape', async () => {
    await mount(true, CURRENT)
    expect(el.textContent).toBe('none')
    await act(async () => root.unmount())
    el.remove()
    await mount(true, '<!doctype html>')
    expect(el.textContent).toBe('none')
  })
})
