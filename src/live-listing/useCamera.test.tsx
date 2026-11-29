// @vitest-environment happy-dom
/**
 * The camera stream is never leaked (audit, 29 Nov): a double tap on Camera
 * opens one stream, and a stream that arrives after the screen closed (Back
 * during the permission prompt) is stopped at once.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { open } = vi.hoisted(() => ({ open: vi.fn() }))
vi.mock('../capture/camera', async (orig) => ({
  ...(await orig<typeof import('../capture/camera')>()),
  openCamera: open,
  waitForFrame: vi.fn(() => new Promise(() => {})),
}))
import { useCamera } from './useCamera'

function fakeStream() {
  const track = { stop: vi.fn() }
  return { stream: { getTracks: () => [track] } as unknown as MediaStream, track }
}
function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((a) => { resolve = a })
  return { promise, resolve }
}
type Hook = ReturnType<typeof useCamera>
async function mount() {
  const out: { h: Hook | null } = { h: null }
  function Probe() { out.h = useCamera(() => {}); return null }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
  return { out, root }
}

describe('useCamera', () => {
  beforeEach(() => open.mockReset())

  it('a double tap opens one stream', async () => {
    const d = deferred<MediaStream>()
    open.mockReturnValue(d.promise)
    const { out, root } = await mount()
    let a!: Promise<void>, b!: Promise<void>
    await act(async () => { a = out.h!.start(); b = out.h!.start() })
    const { stream, track } = fakeStream()
    await act(async () => { d.resolve(stream); await a; await b })
    expect(open).toHaveBeenCalledTimes(1)
    expect(out.h!.live).toBe(true)
    await act(async () => root.unmount())
    expect(track.stop).toHaveBeenCalled()
  })

  it('stops a stream that arrives after the screen closed', async () => {
    const d = deferred<MediaStream>()
    open.mockReturnValue(d.promise)
    const { out, root } = await mount()
    let a!: Promise<void>
    await act(async () => { a = out.h!.start() })
    await act(async () => root.unmount())
    const { stream, track } = fakeStream()
    await act(async () => { d.resolve(stream); await a })
    expect(track.stop).toHaveBeenCalledTimes(1)
  })

  it('stops the previous stream when started again', async () => {
    const first = fakeStream()
    const second = fakeStream()
    open.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream)
    const { out, root } = await mount()
    await act(async () => { await out.h!.start() })
    await act(async () => { await out.h!.start() })
    expect(first.track.stop).toHaveBeenCalledTimes(1)
    expect(second.track.stop).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })
})
