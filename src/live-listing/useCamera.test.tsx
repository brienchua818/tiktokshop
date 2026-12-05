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

const { open, cap, grab, enc, log } = vi.hoisted(() => ({
  open: vi.fn(),
  cap: vi.fn(),
  grab: vi.fn(),
  enc: vi.fn(),
  log: [] as string[],
}))
vi.mock('../capture/camera', async (orig) => ({
  ...(await orig<typeof import('../capture/camera')>()),
  openCamera: open,
  captureFrame: cap,
  grabSquare: grab,
  toSquareJpeg: enc,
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
  beforeEach(() => {
    open.mockReset()
    // happy-dom accepts only its own MediaStream, and plays nothing.
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, get: () => null, set: () => {} })
    HTMLMediaElement.prototype.play = vi.fn(async () => {})
  })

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

  it('single shot (default): the shutter closes the camera, as before', async () => {
    const { stream, track } = fakeStream()
    open.mockResolvedValue(stream)
    cap.mockResolvedValue(new Blob(['x']))
    const got: Blob[] = []
    const out: { h: Hook | null } = { h: null }
    function Probe() { out.h = useCamera((b) => { got.push(b) }); return <video ref={out.h.videoRef} /> }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(<Probe />))
    await act(async () => { await out.h!.start() })
    await act(async () => { await out.h!.shoot() })
    expect(got).toHaveLength(1)
    expect(track.stop).toHaveBeenCalled()
    expect(out.h!.live).toBe(false)
    await act(async () => root.unmount())
  })

  it('continuous (Studio Bulk Add): stays live, keeps shutter order, stops when hidden', async () => {
    const { stream, track } = fakeStream()
    open.mockResolvedValue(stream)
    const slow = deferred<Blob>()
    const a = new Blob(['a'])
    const b = new Blob(['b'])
    grab.mockReset().mockImplementation(() => ({ width: 1200, height: 1200 }))
    enc.mockReset().mockReturnValueOnce(slow.promise).mockResolvedValueOnce(b)
    const got: Blob[] = []
    const out: { h: Hook | null } = { h: null }
    function Probe() {
      out.h = useCamera((x) => { got.push(x) }, { continuous: true })
      return <video ref={out.h.videoRef} />
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(<Probe />))
    await act(async () => { await out.h!.start() })
    let p1!: Promise<void>, p2!: Promise<void>
    await act(async () => { p1 = out.h!.shoot(); p2 = out.h!.shoot() })
    await act(async () => { slow.resolve(a); await p1; await p2 })
    expect(got).toEqual([a, b])
    expect(out.h!.live).toBe(true)
    expect(track.stop).not.toHaveBeenCalled()
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    vis.mockRestore()
    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(out.h!.live).toBe(false)
    await act(async () => root.unmount())
  })

  it('single shot ignores the app going to the background', async () => {
    const { stream, track } = fakeStream()
    open.mockResolvedValue(stream)
    const { out, root } = await mount()
    await act(async () => { await out.h!.start() })
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    vis.mockRestore()
    expect(track.stop).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })

  describe('continuous: review, 5 Dec', () => {
    async function mountContinuous(onCapture: (b: Blob) => void | Promise<void> = () => {}) {
      const out: { h: Hook | null } = { h: null }
      function Probe() {
        out.h = useCamera(onCapture, { continuous: true })
        return <video ref={out.h.videoRef} />
      }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe />))
      return { out, root }
    }

    it('Done while the camera is still starting stops the stream when it arrives', async () => {
      const d = deferred<MediaStream>()
      open.mockReturnValue(d.promise)
      const { out, root } = await mountContinuous()
      let a!: Promise<void>
      await act(async () => { a = out.h!.start() })
      expect(out.h!.opening).toBe(true)
      await act(async () => out.h!.stop())
      expect(out.h!.opening).toBe(false)
      const { stream, track } = fakeStream()
      await act(async () => { d.resolve(stream); await a })
      expect(track.stop).toHaveBeenCalledTimes(1)
      expect(out.h!.live).toBe(false)
      await act(async () => root.unmount())
    })

    it('Done then Take photo again while starting keeps the one stream', async () => {
      const d = deferred<MediaStream>()
      open.mockReturnValue(d.promise)
      const { out, root } = await mountContinuous()
      let a!: Promise<void>
      await act(async () => { a = out.h!.start() })
      await act(async () => out.h!.stop())
      await act(async () => { void out.h!.start() })
      expect(out.h!.opening).toBe(true)
      const { stream, track } = fakeStream()
      await act(async () => { d.resolve(stream); await a })
      expect(open).toHaveBeenCalledTimes(1)
      expect(track.stop).not.toHaveBeenCalled()
      expect(out.h!.live).toBe(true)
      await act(async () => root.unmount())
      expect(track.stop).toHaveBeenCalled()
    })

    it('a stream that arrives while the app is in the background is stopped', async () => {
      const d = deferred<MediaStream>()
      open.mockReturnValue(d.promise)
      const { out, root } = await mountContinuous()
      let a!: Promise<void>
      await act(async () => { a = out.h!.start() })
      const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      await act(async () => document.dispatchEvent(new Event('visibilitychange')))
      const { stream, track } = fakeStream()
      await act(async () => { d.resolve(stream); await a })
      vis.mockRestore()
      expect(track.stop).toHaveBeenCalledTimes(1)
      expect(out.h!.live).toBe(false)
      expect(out.h!.opening).toBe(false)
      await act(async () => root.unmount())
    })

    it('grabs each frame at the tap, not after the earlier encodes; counts it pending at once', async () => {
      const { stream } = fakeStream()
      open.mockResolvedValue(stream)
      log.length = 0
      let n = 0
      grab.mockReset().mockImplementation(() => {
        log.push(`grab ${++n}`)
        return { width: 1200, height: 1200 }
      })
      const slow = deferred<Blob>()
      enc.mockReset().mockReturnValueOnce(slow.promise).mockResolvedValue(new Blob(['x']))
      const got: Blob[] = []
      const { out, root } = await mountContinuous((b) => { got.push(b) })
      await act(async () => { await out.h!.start() })
      let p1!: Promise<void>, p2!: Promise<void>, p3!: Promise<void>
      await act(async () => {
        p1 = out.h!.shoot(); log.push('tap 1')
        p2 = out.h!.shoot(); log.push('tap 2')
        p3 = out.h!.shoot(); log.push('tap 3')
      })
      expect(log).toEqual(['grab 1', 'tap 1', 'grab 2', 'tap 2', 'grab 3', 'tap 3'])
      expect(out.h!.pending).toBe(3)
      await act(async () => { slow.resolve(new Blob(['a'])); await p1; await p2; await p3 })
      expect(got).toHaveLength(3)
      expect(out.h!.pending).toBe(0)
      await act(async () => root.unmount())
    })

    it('Take then Done: the shot was grabbed before the stream stopped and still arrives', async () => {
      const { stream, track } = fakeStream()
      open.mockResolvedValue(stream)
      const order: string[] = []
      grab.mockReset().mockImplementation(() => {
        order.push(`grab (stopped: ${track.stop.mock.calls.length > 0})`)
        return { width: 1200, height: 1200 }
      })
      const slow = deferred<Blob>()
      enc.mockReset().mockReturnValueOnce(slow.promise)
      const got: Blob[] = []
      const { out, root } = await mountContinuous((b) => { got.push(b) })
      await act(async () => { await out.h!.start() })
      let p!: Promise<void>
      await act(async () => { p = out.h!.shoot() })
      await act(async () => out.h!.stop())
      expect(track.stop).toHaveBeenCalled()
      const blob = new Blob(['a'])
      await act(async () => { slow.resolve(blob); await p })
      expect(order).toEqual(['grab (stopped: false)'])
      expect(got).toEqual([blob])
      await act(async () => root.unmount())
    })

    it('releases each grabbed canvas once encoded', async () => {
      const { stream } = fakeStream()
      open.mockResolvedValue(stream)
      const canvas = { width: 1200, height: 1200 }
      grab.mockReset().mockReturnValue(canvas)
      enc.mockReset().mockResolvedValue(new Blob(['x']))
      const { out, root } = await mountContinuous()
      await act(async () => { await out.h!.start() })
      await act(async () => { await out.h!.shoot() })
      expect(canvas).toEqual({ width: 0, height: 0 })
      await act(async () => root.unmount())
    })
  })
})
