// @vitest-environment happy-dom
/**
 * "We moved" (src/lib/moved.ts): off unless the build names a new address;
 * on a bridge build, a phone with nothing unsent goes at once, and a phone
 * holding drafts stays, says so, and goes when the last one is sent.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import type { QueuedDraft } from '../offline/queue'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NEW = 'https://livestreambuddy.netlify.app'

const draft = (over: Partial<QueuedDraft> = {}): QueuedDraft =>
  ({
    draft_id: 'd1', stream_id: 's1', listing_id: 'L1', continues_from: null, shop_id: 'HZ',
    identifier: 'A1', title: 'T', variant_name: 'A1 Bowl', price: '10', created_at: '2026-12-19T03:00:00.000Z',
    status: 'queued', attempts: 0, retryAfter: 0, settled: false, error: null,
    ...over,
  }) as QueuedDraft

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('the guard is off when VITE_MOVED_TO is unset', () => {
  it('names no target, so main.tsx renders the app at once and never redirects', async () => {
    vi.stubEnv('VITE_MOVED_TO', '')
    const m = await import('./moved')
    expect(m.MOVED_TO).toBe('')
    expect(m.activeMove({ origin: 'https://sheldon-tikshop.netlify.app' })).toBe('')
    expect(m.movedTarget('', { origin: 'https://a', pathname: '/x', search: '', hash: '' })).toBe('')
  })

  it('treats a value that is not an http(s) URL as unset', async () => {
    const { parseMovedTo } = await import('./moved')
    expect(parseMovedTo(undefined)).toBe('')
    expect(parseMovedTo('not a url')).toBe('')
    expect(parseMovedTo('javascript:alert(1)')).toBe('')
    expect(parseMovedTo('https://livestreambuddy.netlify.app/')).toBe(NEW)
  })

  it('is off on the new address itself, so the moved app cannot loop', async () => {
    vi.stubEnv('VITE_MOVED_TO', NEW)
    const m = await import('./moved')
    expect(m.MOVED_TO).toBe(NEW)
    expect(m.activeMove({ origin: NEW })).toBe('')
    expect(m.activeMove({ origin: 'https://sheldon-tikshop.netlify.app' })).toBe(NEW)
  })

  it('keeps the screen, query and hash when it moves', async () => {
    const { movedTarget } = await import('./moved')
    expect(
      movedTarget(NEW, { origin: 'https://sheldon-tikshop.netlify.app', pathname: '/orders', search: '?shop=HZ', hash: '#x' }),
    ).toBe(`${NEW}/orders?shop=HZ#x`)
  })
})

describe('at start, on a bridge build', () => {
  it('moves when the queue is empty', async () => {
    const { decideAtStart } = await import('./moved')
    expect(await decideAtStart(async () => [])).toEqual({ kind: 'move' })
  })

  it('moves when everything was already handed to the backend', async () => {
    const { decideAtStart } = await import('./moved')
    const done = [draft({ status: 'pushed' }), draft({ draft_id: 'd2', settled: true, status: 'pushed' })]
    expect(await decideAtStart(async () => done)).toEqual({ kind: 'move' })
  })

  it('waits while drafts are pending, and counts the ones that need a person', async () => {
    const { decideAtStart } = await import('./moved')
    const { MAX_AUTO_ATTEMPTS } = await import('../offline/queue')
    const q = [
      draft(),
      draft({ draft_id: 'd2', status: 'uploading' }),
      draft({ draft_id: 'd3', status: 'failed', attempts: MAX_AUTO_ATTEMPTS }),
      draft({ draft_id: 'd4', status: 'pushed' }),
    ]
    expect(await decideAtStart(async () => q)).toEqual({ kind: 'stay', hold: { unsent: 3, needYou: 1 } })
  })

  it('moves when IndexedDB cannot be read (a private window holds no queue)', async () => {
    const { decideAtStart } = await import('./moved')
    expect(await decideAtStart(async () => Promise.reject(new Error('IDB blocked')))).toEqual({ kind: 'move' })
  })

  it('does not move on a read that never answers; the banner keeps asking', async () => {
    const { decideAtStart } = await import('./moved')
    expect(await decideAtStart(() => new Promise(() => {}), 20)).toEqual({ kind: 'unknown' })
  })
})

describe('the banner', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    const queue = await import('../offline/queue')
    for (const d of await queue.allDrafts()) await queue.removeDraft(d.draft_id)
  })

  it('stays while a draft is unsent, says how many, then moves once it is sent', async () => {
    const queue = await import('../offline/queue')
    const moved = await import('./moved')
    const { default: MovedBanner } = await import('../ui/MovedBanner')
    const replace = vi.spyOn(moved.nav, 'replace').mockImplementation(() => {})

    await queue.enqueue(draft(), null)
    await queue.enqueue(draft({ draft_id: 'd2', identifier: 'A2' }), null)

    await act(async () => {
      root.render(<MovedBanner movedTo={NEW} initial={{ unsent: 2, needYou: 0 }} />)
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    const text = host.textContent ?? ''
    expect(text).toContain('Livestream Buddy has moved to livestreambuddy.netlify.app.')
    expect(text).toContain('Sending 2 drafts from this phone first, then moving you.')
    expect(replace).not.toHaveBeenCalled()

    // "Open new address" with drafts unsent warns instead of leaving.
    const open = [...host.querySelectorAll('a')].find((a) => a.textContent === 'Open new address')!
    await act(async () => {
      open.click()
    })
    expect(host.textContent).toContain('2 drafts on this phone have not been sent.')
    expect(replace).not.toHaveBeenCalled()

    // Both sent: the queue records them as pushed, and the banner moves the page.
    await queue.updateDraft('d1', { status: 'pushed' })
    await queue.updateDraft('d2', { status: 'pushed' })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400))
    })
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace.mock.calls[0]?.[0]).toBe(`${NEW}${location.pathname}${location.search}${location.hash}`)
  })

  it('says how many need fixing here first', async () => {
    const queue = await import('../offline/queue')
    const moved = await import('./moved')
    const { default: MovedBanner } = await import('../ui/MovedBanner')
    vi.spyOn(moved.nav, 'replace').mockImplementation(() => {})
    await queue.enqueue(draft(), null)
    await queue.updateDraft('d1', { status: 'failed', attempts: queue.MAX_AUTO_ATTEMPTS })
    await act(async () => {
      root.render(<MovedBanner movedTo={NEW} initial={null} />)
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(host.textContent).toContain('Sending 1 draft from this phone first')
    expect(host.textContent).toContain('1 needs fixing here first')
  })
})
