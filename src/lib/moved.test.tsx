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

  it('reads again after a failed read, so one dropped connection does not move a phone with drafts', async () => {
    const { decideAtStart } = await import('./moved')
    let calls = 0
    const read = async () => {
      calls += 1
      if (calls === 1) throw new Error('Connection to Indexed Database server lost')
      return [draft()]
    }
    expect(await decideAtStart(read, 4000, 5)).toEqual({ kind: 'stay', hold: { unsent: 1, needYou: 0 } })
    expect(calls).toBe(2)
  })

  it('never moves on failed reads: after every try fails it hands over to the banner', async () => {
    const { decideAtStart, START_READ_TRIES } = await import('./moved')
    let calls = 0
    const read = async (): Promise<QueuedDraft[]> => {
      calls += 1
      throw new Error('IDB blocked')
    }
    expect(await decideAtStart(read, 4000, 5)).toEqual({ kind: 'unknown' })
    expect(calls).toBe(START_READ_TRIES)
  })

  it('a failed read moves only a phone never seen holding drafts, and only once it has kept failing', async () => {
    const { moveOnReadError, BANNER_ERRORS_BEFORE_MOVE: n, BANNER_FAILING_MS: ms } = await import('./moved')
    expect(moveOnReadError(true, 1000, 10 * 60_000)).toBe(false)
    expect(moveOnReadError(false, 1, 0)).toBe(false)
    expect(moveOnReadError(false, n, ms - 1)).toBe(false)
    expect(moveOnReadError(false, n - 1, ms * 10)).toBe(false)
    expect(moveOnReadError(false, n, ms)).toBe(true)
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

  it('once it has seen unsent drafts, a run of failed reads never moves the page', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      const real = await import('../offline/queue')
      let failing = false
      vi.doMock('../offline/queue', () => ({
        ...real,
        allDrafts: () => (failing ? Promise.reject(new Error('Connection to Indexed Database server lost')) : real.allDrafts()),
      }))
      const moved = await import('./moved')
      const { default: MovedBanner } = await import('../ui/MovedBanner')
      const replace = vi.spyOn(moved.nav, 'replace').mockImplementation(() => {})
      await real.enqueue(draft(), null)
      await act(async () => {
        root.render(<MovedBanner movedTo={NEW} initial={{ unsent: 1, needYou: 0 }} />)
      })
      failing = true
      for (let i = 0; i < 30; i++) {
        await act(async () => {
          vi.advanceTimersByTime(2000)
          await Promise.resolve()
        })
      }
      expect(replace).not.toHaveBeenCalled()
      expect(host.textContent).toContain('Sending 1 draft from this phone first')
    } finally {
      vi.doUnmock('../offline/queue')
      vi.useRealTimers()
    }
  })

  it('moves a phone never seen holding drafts once its queue has stayed unreadable', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      const real = await import('../offline/queue')
      vi.doMock('../offline/queue', () => ({
        ...real,
        allDrafts: () => Promise.reject(new Error('IDB blocked')),
      }))
      const moved = await import('./moved')
      const { default: MovedBanner } = await import('../ui/MovedBanner')
      const replace = vi.spyOn(moved.nav, 'replace').mockImplementation(() => {})
      await act(async () => {
        root.render(<MovedBanner movedTo={NEW} initial={null} />)
      })
      await act(async () => {
        vi.advanceTimersByTime(4000)
        await Promise.resolve()
      })
      expect(replace).not.toHaveBeenCalled()
      for (let i = 0; i < 6; i++) {
        await act(async () => {
          vi.advanceTimersByTime(2000)
          await Promise.resolve()
        })
      }
      expect(replace).toHaveBeenCalledTimes(1)
    } finally {
      vi.doUnmock('../offline/queue')
      vi.useRealTimers()
    }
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
