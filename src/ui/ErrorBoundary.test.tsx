// @vitest-environment happy-dom
/**
 * A render error stays where it happened (29 Nov audit).
 *
 * With no boundary, React 19 unmounted the whole app on one bad render: a
 * white screen, and the queue's sender stopped with the shell that ran it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ctl = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), signedIn: true }))
vi.mock('../offline/runner', () => ({
  startQueueRunner: () => {
    ctl.start()
    return ctl.stop
  },
}))
vi.mock('../lib/script-api', () => ({ hasCredential: () => ctl.signedIn }))

import ErrorBoundary, { RootFallback } from './ErrorBoundary'

function Boom({ when = true }: { when?: boolean }): React.ReactNode {
  if (when) throw new Error('variants is null')
  return <p>fine</p>
}

let root: Root | null = null
let el: HTMLElement
async function mount(node: React.ReactNode) {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root!.render(node))
}

beforeEach(() => {
  ctl.start.mockClear()
  ctl.stop.mockClear()
  ctl.signedIn = true
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  vi.restoreAllMocks()
})

describe('ErrorBoundary', () => {
  it('shows a Reload card in place of a screen that failed, and leaves its neighbours drawn', async () => {
    await mount(
      <div>
        <p>header</p>
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>
      </div>,
    )
    expect(el.textContent).toContain('header')
    expect(el.textContent).toContain('This screen hit a problem.')
    expect(el.textContent).toContain('variants is null')
    const reload = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Reload')!
    expect(reload.className).toContain('min-h-11')
    // A screen's card does not start a second sender: the shell's is running.
    expect(ctl.start).not.toHaveBeenCalled()
  })

  it('draws nothing for a fenced-off pill', async () => {
    await mount(
      <div>
        <ErrorBoundary fallback={null}>
          <Boom />
        </ErrorBoundary>
        <p>rest</p>
      </div>,
    )
    expect(el.textContent).toBe('rest')
  })

  it('tries again when its reset key changes (leaving the broken screen)', async () => {
    const page = (path: string, broken: boolean) => (
      <ErrorBoundary resetKey={path}>
        <Boom when={broken} />
      </ErrorBoundary>
    )
    await mount(page('/orders', true))
    expect(el.textContent).toContain('This screen hit a problem.')
    await act(async () => root!.render(page('/live-listing', false)))
    expect(el.textContent).toBe('fine')
  })

  it('at the root, keeps the queue sending while the shell is down', async () => {
    await mount(
      <ErrorBoundary fallback={(error) => <RootFallback error={error} />}>
        <Boom />
      </ErrorBoundary>,
    )
    expect(el.textContent).toContain('This screen hit a problem.')
    expect(ctl.start).toHaveBeenCalledTimes(1)
    await act(async () => root!.unmount())
    root = null
    expect(ctl.stop).toHaveBeenCalledTimes(1)
  })

  it('but not for a signed-out phone, which has nothing it may send', async () => {
    ctl.signedIn = false
    await mount(
      <ErrorBoundary fallback={(error) => <RootFallback error={error} />}>
        <Boom />
      </ErrorBoundary>,
    )
    expect(ctl.start).not.toHaveBeenCalled()
  })
})
