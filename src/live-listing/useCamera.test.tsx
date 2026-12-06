// @vitest-environment happy-dom
/**
 * The camera stream is never leaked (audit, 29 Nov): a double tap on Camera
 * opens one stream, and a stream that arrives after the screen closed (Back
 * during the permission prompt) is stopped at once.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { open, grab, enc, wait, log } = vi.hoisted(() => ({
  open: vi.fn(),
  wait: vi.fn(),
  grab: vi.fn(),
  enc: vi.fn(),
  log: [] as string[],
}))
vi.mock('../capture/camera', async (orig) => ({
  ...(await orig<typeof import('../capture/camera')>()),
  openCamera: open,
  grabSquare: grab,
  toSquareJpeg: enc,
  waitForFrame: wait,
}))
const score = vi.hoisted(() => ({ of: vi.fn(async (_b: Blob) => NaN) }))
vi.mock('../capture/sharpness', async (orig) => ({
  ...(await orig<typeof import('../capture/sharpness')>()),
  sharpnessOfBlob: score.of,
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
    wait.mockReset().mockImplementation(() => new Promise(() => {}))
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
    wait.mockResolvedValue(undefined)
    const canvas = { width: 1080, height: 1080 }
    grab.mockReset().mockReturnValue(canvas)
    enc.mockReset().mockResolvedValue(new Blob(['x']))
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
    // The grabbed square is released once encoded.
    expect(canvas).toEqual({ width: 0, height: 0 })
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

  describe('sharper photos (Brien, 6 Dec: "the photos all come out hazy")', () => {
    function streamWith(track: Record<string, unknown>) {
      const t = { stop: vi.fn(), readyState: 'live', ...track }
      return { stream: { getTracks: () => [t], getVideoTracks: () => [t] } as unknown as MediaStream, track: t }
    }
    afterEach(() => {
      delete (globalThis as { ImageCapture?: unknown }).ImageCapture
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
      score.of.mockReset().mockImplementation(async () => NaN)
    })

    it('continuous: a full photo where the browser takes one; a tap meanwhile uses its frame; tiles keep shutter order', async () => {
      let finish!: (b: Blob) => void
      const photo = new Blob(['photo'])
      ;(globalThis as { ImageCapture?: unknown }).ImageCapture = function (this: Record<string, unknown>) {
        this.getPhotoCapabilities = async () => ({})
        this.takePhoto = () => new Promise<Blob>((r) => (finish = r))
      }
      const { stream } = streamWith({})
      open.mockResolvedValue(stream)
      const frame1 = { width: 1080, height: 1080, n: 1 }
      const frame2 = { width: 1080, height: 1080, n: 2 }
      grab.mockReset().mockReturnValueOnce(frame1).mockReturnValueOnce(frame2)
      enc.mockReset().mockImplementation(async (src: unknown) =>
        new Blob([src === photo ? 'from-photo' : `from-frame-${(src as { n: number }).n}`]),
      )
      const got: string[] = []
      const out: { h: Hook | null } = { h: null }
      function Probe() {
        out.h = useCamera(async (b) => { got.push(await b.text()) }, { continuous: true })
        return <video ref={out.h.videoRef} />
      }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe />))
      await act(async () => { await out.h!.start() })
      let p1!: Promise<void>, p2!: Promise<void>
      await act(async () => { p1 = out.h!.shoot(); p2 = out.h!.shoot() })
      // The second shot's frame is ready first; it still waits for the first.
      expect(got).toEqual([])
      await act(async () => { finish(photo); await p1; await p2 })
      expect(got).toEqual(['from-photo', 'from-frame-2'])
      // Both tap frames released: the photo's spare and the second shot.
      expect(frame1).toMatchObject({ width: 0, height: 0 })
      expect(frame2).toMatchObject({ width: 0, height: 0 })
      await act(async () => root.unmount())
    })

    it('single: a full photo takes a moment; a second tap meanwhile adds nothing, Cancel meanwhile keeps nothing', async () => {
      let finish!: (b: Blob) => void
      ;(globalThis as { ImageCapture?: unknown }).ImageCapture = function (this: Record<string, unknown>) {
        this.getPhotoCapabilities = async () => ({})
        this.takePhoto = () => new Promise<Blob>((r) => (finish = r))
      }
      const { stream } = streamWith({})
      open.mockResolvedValue(stream)
      wait.mockResolvedValue(undefined)
      const frame = { width: 1080, height: 1080 }
      grab.mockReset().mockReturnValue(frame)
      enc.mockReset().mockResolvedValue(new Blob(['x']))
      const got: Blob[] = []
      const out: { h: Hook | null } = { h: null }
      function Probe() { out.h = useCamera((b) => { got.push(b) }); return null }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe />))
      out.h!.videoRef.current = document.createElement('video')
      await act(async () => { await out.h!.start() })
      let a!: Promise<void>, b!: Promise<void>
      await act(async () => { a = out.h!.shoot(); b = out.h!.shoot() })
      await act(async () => { await b })
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      // Cancel while the photo is being taken.
      await act(async () => out.h!.stop())
      await act(async () => { finish(new Blob(['photo'])); await a })
      expect(got).toEqual([])
      expect(grab).toHaveBeenCalledTimes(1)
      expect(frame).toEqual({ width: 0, height: 0 })
      await act(async () => root.unmount())
    })

    it('flags a shot well below the session, and the next shot clears it', async () => {
      const { stream } = fakeStream()
      open.mockResolvedValue(stream)
      grab.mockReset().mockImplementation(() => ({ width: 1080, height: 1080 }))
      enc.mockReset().mockResolvedValue(new Blob(['x']))
      const scores = [1500, 1600, 1700, 300, 1650]
      score.of.mockImplementation(async () => scores.shift()!)
      const out: { h: Hook | null } = { h: null }
      function Probe() {
        out.h = useCamera(() => {}, { continuous: true })
        return <video ref={out.h.videoRef} />
      }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe />))
      await act(async () => { await out.h!.start() })
      const seen: boolean[] = []
      for (let i = 0; i < 5; i++) {
        await act(async () => { await out.h!.shoot() })
        await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
        seen.push(out.h!.blurry)
      }
      expect(seen).toEqual([false, false, false, true, false])
      await act(async () => root.unmount())
    })

    it('tap to focus where the camera takes a point (Android Chrome), with the ring where the tap landed', async () => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: () => {}, getSupportedConstraints: () => ({ pointsOfInterest: true }) },
      })
      const applyConstraints = vi.fn(async () => {})
      const { stream } = streamWith({ getCapabilities: () => ({ focusMode: ['continuous'] }), applyConstraints })
      open.mockResolvedValue(stream)
      wait.mockResolvedValue(undefined)
      const out: { h: Hook | null } = { h: null }
      const video = document.createElement('video')
      Object.defineProperty(video, 'videoWidth', { value: 1920 })
      Object.defineProperty(video, 'videoHeight', { value: 1440 })
      function Probe() { out.h = useCamera(() => {}); return null }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe />))
      out.h!.videoRef.current = video
      await act(async () => { await out.h!.start() })
      await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
      expect(out.h!.focusable).toBe(true)
      // Continuous focus asked for once the picture is up.
      expect(applyConstraints).toHaveBeenCalledWith({ advanced: [{ focusMode: 'continuous' }] })
      await act(async () => out.h!.focusAt(150, 150, { left: 0, top: 0, width: 300, height: 300 } as DOMRect))
      expect(applyConstraints).toHaveBeenLastCalledWith({
        advanced: [{ focusMode: 'continuous', pointsOfInterest: [{ x: 0.5, y: 0.5 }] }],
      })
      expect(out.h!.focusRing).toMatchObject({ x: 50, y: 50 })
      await act(async () => root.unmount())
    })

    it('no tap to focus on iPhone or iPad (no focus control in WebKit)', async () => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: () => {}, getSupportedConstraints: () => ({ zoom: true, torch: true }) },
      })
      const applyConstraints = vi.fn(async () => {})
      const { stream } = streamWith({ getCapabilities: () => ({ zoom: { min: 0.5, max: 10 } }), applyConstraints })
      open.mockResolvedValue(stream)
      wait.mockResolvedValue(undefined)
      const { out, root } = await mount()
      out.h!.videoRef.current = document.createElement('video')
      await act(async () => { await out.h!.start() })
      await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
      expect(out.h!.ready).toBe(true)
      expect(out.h!.focusable).toBe(false)
      await act(async () => out.h!.focusAt(10, 10, { left: 0, top: 0, width: 300, height: 300 } as DOMRect))
      expect(applyConstraints).not.toHaveBeenCalled()
      expect(out.h!.focusRing).toBeNull()
      await act(async () => root.unmount())
    })
  })
})
