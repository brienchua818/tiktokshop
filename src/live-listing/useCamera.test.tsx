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
const score = vi.hoisted(() => ({
  of: vi.fn(async (_b: Blob): Promise<{ blur: number; activity: number } | null> => null),
}))
vi.mock('../capture/sharpness', async (orig) => ({
  ...(await orig<typeof import('../capture/sharpness')>()),
  blurOfBlob: score.of,
}))
// No image decoding in happy-dom: a full photo decodes to a 12 MP stand-in,
// and its square is encoded from it as 'from-photo'.
const still = vi.hoisted(() => ({
  develop: vi.fn(async (): Promise<Blob> => new Blob(['from-photo'])),
}))
vi.mock('../capture/still', async (orig) => ({
  ...(await orig<typeof import('../capture/still')>()),
  decodePhoto: async () => ({ width: 4032, height: 3024, close: () => {} }),
  thumbOf: () => null,
  encodeTurned: () => still.develop(),
}))
vi.mock('../offline/pushlog', () => ({ recordPush: vi.fn() }))
import { useCamera } from './useCamera'
import { CAMERA_IDLE_MS, PHOTO_SETTLE_MS, hasParkedCamera, releaseParkedCamera } from '../capture/warmCamera'
import { STILL_TIMEOUT_MS } from '../capture/shot'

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
  // A camera kept warm by one test is not the next test's (capture/warmCamera.ts).
  afterEach(() => releaseParkedCamera())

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

  describe('kept warm between shots (Brien, 7 Dec: "Camera access allowed" at every picture)', () => {
    function liveStream() {
      const track = { stop: vi.fn(), readyState: 'live', muted: false }
      return { stream: { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream, track }
    }
    async function mountShooter(continuous = false) {
      const got: Blob[] = []
      const out: { h: Hook | null } = { h: null }
      function Probe() {
        out.h = useCamera((b) => { got.push(b) }, { continuous })
        return out.h.live ? <video ref={out.h.videoRef} /> : null
      }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe />))
      return { out, root, got }
    }
    beforeEach(() => {
      wait.mockResolvedValue(undefined)
      grab.mockReset().mockImplementation(() => ({ width: 1080, height: 1080 }))
      enc.mockReset().mockResolvedValue(new Blob(['x']))
    })

    it('two shots in a row open the camera once; the shutter still closes the viewfinder', async () => {
      const { stream, track } = liveStream()
      open.mockResolvedValue(stream)
      const { out, root, got } = await mountShooter()
      await act(async () => { await out.h!.start() })
      await act(async () => { await out.h!.shoot() })
      expect(out.h!.live).toBe(false)
      await act(async () => { await out.h!.start() })
      expect(out.h!.live).toBe(true)
      await act(async () => { await out.h!.shoot() })
      expect(got).toHaveLength(2)
      expect(open).toHaveBeenCalledTimes(1)
      expect(track.stop).not.toHaveBeenCalled()
      await act(async () => root.unmount())
    })

    it('Cancel, and the next variation\'s camera (another screen), reuse it too', async () => {
      const { stream, track } = liveStream()
      open.mockResolvedValue(stream)
      const a = await mountShooter()
      await act(async () => { await a.out.h!.start() })
      await act(async () => a.out.h!.stop())
      await act(async () => { await a.out.h!.start() })
      await act(async () => a.root.unmount())
      const b = await mountShooter(true)
      await act(async () => { await b.out.h!.start() })
      expect(b.out.h!.live).toBe(true)
      expect(open).toHaveBeenCalledTimes(1)
      expect(track.stop).not.toHaveBeenCalled()
      await act(async () => b.root.unmount())
    })

    it('the idle timeout stops the parked camera; the next shot opens a new one', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const first = liveStream()
        const second = liveStream()
        open.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream)
        const { out, root } = await mountShooter()
        await act(async () => { await out.h!.start() })
        await act(async () => out.h!.stop())
        await act(async () => { vi.advanceTimersByTime(CAMERA_IDLE_MS) })
        expect(first.track.stop).toHaveBeenCalledTimes(1)
        await act(async () => { await out.h!.start() })
        expect(open).toHaveBeenCalledTimes(2)
        await act(async () => root.unmount())
      } finally {
        vi.useRealTimers()
      }
    })

    it('a hidden page stops the parked camera', async () => {
      const { stream, track } = liveStream()
      open.mockResolvedValue(stream)
      const { out, root } = await mountShooter()
      await act(async () => { await out.h!.start() })
      await act(async () => out.h!.stop())
      const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      await act(async () => document.dispatchEvent(new Event('visibilitychange')))
      vis.mockRestore()
      expect(track.stop).toHaveBeenCalledTimes(1)
      await act(async () => root.unmount())
    })

    it('an ended track is not reused', async () => {
      const first = liveStream()
      const second = liveStream()
      open.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream)
      const { out, root } = await mountShooter()
      await act(async () => { await out.h!.start() })
      await act(async () => out.h!.stop())
      first.track.readyState = 'ended'
      await act(async () => { await out.h!.start() })
      expect(open).toHaveBeenCalledTimes(2)
      expect(first.track.stop).toHaveBeenCalled()
      expect(out.h!.live).toBe(true)
      await act(async () => root.unmount())
    })

    it('Back while "Starting…" still stops the stream, rather than parking it', async () => {
      const d = deferred<MediaStream>()
      open.mockReturnValue(d.promise)
      const { out, root } = await mountShooter()
      let a!: Promise<void>
      await act(async () => { a = out.h!.start() })
      await act(async () => root.unmount())
      const { stream, track } = liveStream()
      await act(async () => { d.resolve(stream); await a })
      expect(track.stop).toHaveBeenCalledTimes(1)
      expect(hasParkedCamera()).toBe(false)
    })

    // Review, 7 Dec: React clears videoRef before an unmount's effect
    // cleanups run, so the screen closing with the camera up left its
    // <video> holding the parked stream.
    it('closing the screen with the camera up parks the stream with no <video> holding it', async () => {
      const held = new WeakMap<HTMLMediaElement, unknown>()
      Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
        configurable: true,
        get(this: HTMLMediaElement) { return held.get(this) ?? null },
        set(this: HTMLMediaElement, v: unknown) { held.set(this, v) },
      })
      const { stream, track } = liveStream()
      open.mockResolvedValue(stream)
      const { out, root } = await mountShooter()
      await act(async () => { await out.h!.start() })
      const video = out.h!.videoRef.current!
      expect(video.srcObject).toBe(stream)
      await act(async () => root.unmount())
      expect(hasParkedCamera()).toBe(true)
      expect(track.stop).not.toHaveBeenCalled()
      expect(video.srcObject).toBeNull()
    })

    it('a reused camera gets a new ImageCapture each time it is brought up, and a full photo at every shot', async () => {
      const made = vi.fn()
      const takePhoto = vi.fn(async () => new Blob(['photo']))
      ;(globalThis as { ImageCapture?: unknown }).ImageCapture = function (this: Record<string, unknown>) {
        made()
        this.getPhotoCapabilities = async () => ({})
        this.takePhoto = takePhoto
      }
      try {
        const { stream } = liveStream()
        open.mockResolvedValue(stream)
        const { out, root, got } = await mountShooter()
        for (let i = 0; i < 3; i++) {
          await act(async () => { await out.h!.start() })
          await act(async () => { await out.h!.shoot() })
        }
        expect(got).toHaveLength(3)
        // One getUserMedia (the banner fix), one ImageCapture per preview.
        expect(open).toHaveBeenCalledTimes(1)
        expect(made).toHaveBeenCalledTimes(3)
        expect(takePhoto).toHaveBeenCalledTimes(3)
        await act(async () => root.unmount())
      } finally {
        delete (globalThis as { ImageCapture?: unknown }).ImageCapture
      }
    })

    it('an ImageCapture that goes stale once its camera is parked does not cost the next shot its full photo (7 Dec)', async () => {
      // Models the live log: takePhoto refused on a track taken back from
      // the park, by an ImageCapture made before it was parked.
      let parks = 0
      const takePhoto = vi.fn()
      ;(globalThis as { ImageCapture?: unknown }).ImageCapture = function (this: Record<string, unknown>) {
        const born = parks
        this.getPhotoCapabilities = async () => ({})
        this.takePhoto = async () => {
          takePhoto(born)
          if (born !== parks) throw new DOMException('The associated Track is in an invalid state', 'InvalidStateError')
          return new Blob(['photo'])
        }
      }
      try {
        const { stream } = liveStream()
        open.mockResolvedValue(stream)
        const { out, root, got } = await mountShooter()
        for (let i = 0; i < 3; i++) {
          await act(async () => { await out.h!.start() })
          await act(async () => { await out.h!.shoot() })
          parks++ // shoot() parked it; the next start takes it back
        }
        expect(got).toHaveLength(3)
        expect(open).toHaveBeenCalledTimes(1)
        // Every takePhoto was asked of an ImageCapture made after the last
        // park, and none was refused (a refusal would add a retry call).
        expect(takePhoto.mock.calls.map((c) => c[0])).toEqual([0, 1, 2])
        await act(async () => root.unmount())
      } finally {
        delete (globalThis as { ImageCapture?: unknown }).ImageCapture
      }
    })
  })

  // 7 Dec, after c83a12d: "takePhoto failed (UnknownError: Internal error)"
  // then "camera given up", only since the warm camera. WebKit refuses every
  // takePhoto on a capture session that still holds an unfinished photo; a
  // new ImageCapture on the same track does not help, only a new session.
  describe('a capture session jammed by an unfinished photo is not kept warm (7 Dec)', () => {
    function liveStream() {
      const track = { stop: vi.fn(), readyState: 'live', muted: false }
      return { stream: { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream, track }
    }
    /** Models WebKit: once a track's session is jammed, every takePhoto on it is refused. */
    function webkitCamera(firstPhoto: 'never' | 'internal-error') {
      const jammed = new Set<unknown>()
      const calls: unknown[] = []
      let first = true
      ;(globalThis as { ImageCapture?: unknown }).ImageCapture = function (this: Record<string, unknown>, track: unknown) {
        this.getPhotoCapabilities = async () => ({})
        this.takePhoto = () => {
          calls.push(track)
          if (jammed.has(track)) return Promise.reject(new DOMException('Internal error', 'UnknownError'))
          if (first) {
            first = false
            jammed.add(track)
            return firstPhoto === 'never' ? new Promise<Blob>(() => {}) : Promise.reject(new DOMException('Internal error', 'UnknownError'))
          }
          return Promise.resolve(new Blob(['photo']))
        }
      }
      return { calls }
    }
    async function mountSingle() {
      const got: string[] = []
      const out: { h: Hook | null } = { h: null }
      function Probe() {
        out.h = useCamera(async (b) => { got.push(await b.text()) })
        return out.h.live ? <video ref={out.h.videoRef} /> : null
      }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe />))
      return { out, root, got }
    }
    beforeEach(() => {
      wait.mockResolvedValue(undefined)
      grab.mockReset().mockImplementation(() => ({ width: 1080, height: 1080 }))
      enc.mockReset().mockImplementation(async () => new Blob(['from-frame']))
    })
    afterEach(() => {
      delete (globalThis as { ImageCapture?: unknown }).ImageCapture
    })

    it('takePhoto refused with UnknownError: this shot uses the frame, the stream is stopped, and the next shot opens a new camera and gets a full photo', async () => {
      const cam = webkitCamera('internal-error')
      const a = liveStream()
      const b = liveStream()
      open.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream)
      const { out, root, got } = await mountSingle()
      await act(async () => { await out.h!.start() })
      await act(async () => { await out.h!.shoot() })
      expect(got).toEqual(['from-frame'])
      expect(a.track.stop).toHaveBeenCalled()
      expect(hasParkedCamera()).toBe(false)
      await act(async () => { await out.h!.start() })
      await act(async () => { await out.h!.shoot() })
      expect(open).toHaveBeenCalledTimes(2)
      expect(got).toEqual(['from-frame', 'from-photo'])
      expect(cam.calls.at(-1)).toBe(b.track)
      // And the healthy camera is kept warm again.
      expect(hasParkedCamera()).toBe(true)
      expect(b.track.stop).not.toHaveBeenCalled()
      await act(async () => root.unmount())
    })

    it('a photo that never comes: abandoned at the timeout, the stream is stopped, and the next shot gets a new camera and a full photo', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        webkitCamera('never')
        const a = liveStream()
        const b = liveStream()
        open.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream)
        const { out, root, got } = await mountSingle()
        await act(async () => { await out.h!.start() })
        let shot!: Promise<void>
        await act(async () => { shot = out.h!.shoot() })
        await act(async () => { await vi.advanceTimersByTimeAsync(STILL_TIMEOUT_MS + 1000); await shot })
        expect(got).toEqual(['from-frame'])
        expect(a.track.stop).toHaveBeenCalled()
        expect(hasParkedCamera()).toBe(false)
        await act(async () => { await out.h!.start() })
        let next!: Promise<void>
        await act(async () => { next = out.h!.shoot() })
        await act(async () => { await vi.advanceTimersByTimeAsync(0); await next })
        expect(open).toHaveBeenCalledTimes(2)
        expect(got).toEqual(['from-frame', 'from-photo'])
        await act(async () => root.unmount())
      } finally {
        vi.useRealTimers()
      }
    })

    it('Done with a Bulk photo still in flight: kept if it lands in time, stopped if it never does', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const finishers: ((b: Blob) => void)[] = []
        ;(globalThis as { ImageCapture?: unknown }).ImageCapture = function (this: Record<string, unknown>) {
          this.getPhotoCapabilities = async () => ({})
          this.takePhoto = () => new Promise<Blob>((r) => finishers.push(r))
        }
        const a = liveStream()
        const b = liveStream()
        open.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream)
        const out: { h: Hook | null } = { h: null }
        function Probe() {
          out.h = useCamera(() => {}, { continuous: true })
          return <video ref={out.h.videoRef} />
        }
        const root = createRoot(document.createElement('div'))
        await act(async () => root.render(<Probe />))
        await act(async () => { await out.h!.start() })
        await act(async () => { void out.h!.shoot(); await vi.advanceTimersByTimeAsync(0) })
        expect(finishers).toHaveLength(1)
        await act(async () => out.h!.stop())
        expect(hasParkedCamera()).toBe(true)
        // Lands in time: still warm.
        await act(async () => { finishers[0]!(new Blob(['photo'])); await vi.advanceTimersByTimeAsync(PHOTO_SETTLE_MS) })
        expect(hasParkedCamera()).toBe(true)
        expect(a.track.stop).not.toHaveBeenCalled()

        await act(async () => { await out.h!.start() })
        expect(open).toHaveBeenCalledTimes(1)
        await act(async () => { void out.h!.shoot(); await vi.advanceTimersByTimeAsync(0) })
        expect(finishers).toHaveLength(2)
        await act(async () => out.h!.stop())
        // Never lands: stopped once the settle time is up.
        await act(async () => { await vi.advanceTimersByTimeAsync(PHOTO_SETTLE_MS) })
        expect(a.track.stop).toHaveBeenCalled()
        expect(hasParkedCamera()).toBe(false)
        await act(async () => { await out.h!.start() })
        expect(open).toHaveBeenCalledTimes(2)
        await act(async () => root.unmount())
      } finally {
        vi.useRealTimers()
      }
    })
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
      score.of.mockReset().mockImplementation(async () => null)
      still.develop.mockReset().mockImplementation(async () => new Blob(['from-photo']))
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

    it('flags a blurry shot on its own (no history needed), says which photo it was, and the next shot clears it', async () => {
      const { stream } = fakeStream()
      open.mockResolvedValue(stream)
      grab.mockReset().mockImplementation(() => ({ width: 1080, height: 1080 }))
      enc.mockReset().mockResolvedValue(new Blob(['x']))
      const measures = [
        { blur: 0.7, activity: 5 }, // a smear, first shot of the day
        { blur: 0.25, activity: 0.4 }, // a sharp plain sheet
        { blur: 0.3, activity: 9 }, // a sharp print
      ]
      score.of.mockImplementation(async () => measures.shift()!)
      let id = 40
      const out: { h: Hook | null } = { h: null }
      function Probe() {
        out.h = useCamera(async () => ++id, { continuous: true })
        return <video ref={out.h.videoRef} />
      }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe />))
      await act(async () => { await out.h!.start() })
      const seen: [boolean, unknown][] = []
      for (let i = 0; i < 3; i++) {
        await act(async () => { await out.h!.shoot() })
        await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
        seen.push([out.h!.blurry, out.h!.blurryShot])
      }
      expect(seen).toEqual([[true, 41], [false, undefined], [false, undefined]])
      await act(async () => root.unmount())
    })

    it('Bulk: a photo that shows another scene than the tap is not used; the tap frame is (review, 6 Dec)', async () => {
      ;(globalThis as { ImageCapture?: unknown }).ImageCapture = function (this: Record<string, unknown>) {
        this.getPhotoCapabilities = async () => ({})
        this.takePhoto = async () => new Blob(['photo'])
      }
      const { stream } = streamWith({})
      open.mockResolvedValue(stream)
      const frame = { width: 1080, height: 1080, n: 1 }
      grab.mockReset().mockReturnValueOnce(frame)
      enc.mockReset().mockImplementation(async (src: unknown) => new Blob([`from-frame-${(src as { n: number }).n}`]))
      const stillMod = await import('../capture/still')
      const thumbs = vi.spyOn(stillMod, 'thumbOf')
      thumbs.mockImplementation(((src: unknown, _w: number, _h: number, _s: number, rot = 0) =>
        Float32Array.from({ length: 64 }, (_, i) => (src === frame ? (i * 37) % 64 : ((i * 11 + rot) % 7) * 20))) as never)
      const got: string[] = []
      const out: { h: Hook | null } = { h: null }
      function Probe() {
        out.h = useCamera(async (b) => { got.push(await b.text()) }, { continuous: true })
        return <video ref={out.h.videoRef} />
      }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe />))
      await act(async () => { await out.h!.start() })
      await act(async () => { await out.h!.shoot() })
      expect(got).toEqual(['from-frame-1'])
      expect(still.develop).not.toHaveBeenCalled()
      thumbs.mockRestore()
      await act(async () => root.unmount())
    })

    it('Bulk with no full photo: the frame at the tap, no later frames of the next item coming in (review, 6 Dec)', async () => {
      const sharp = await import('../capture/sharpness')
      const spy = vi.spyOn(sharp, 'sharpnessOf').mockReturnValue(100)
      const { stream } = fakeStream()
      open.mockResolvedValue(stream)
      const frame = { width: 1080, height: 1080, n: 1 }
      grab.mockReset().mockReturnValue(frame)
      enc.mockReset().mockImplementation(async (src: unknown) => new Blob([`from-frame-${(src as { n: number }).n}`]))
      const got: string[] = []
      const out: { h: Hook | null } = { h: null }
      function Probe() {
        out.h = useCamera(async (b) => { got.push(await b.text()) }, { continuous: true })
        return <video ref={out.h.videoRef} />
      }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe />))
      const video = document.querySelector('video') ?? out.h!.videoRef.current!
      Object.defineProperty(video, 'videoWidth', { value: 1920, configurable: true })
      Object.defineProperty(video, 'videoHeight', { value: 1440, configurable: true })
      await act(async () => { await out.h!.start() })
      await act(async () => { await out.h!.shoot() })
      expect(got).toEqual(['from-frame-1'])
      expect(grab).toHaveBeenCalledTimes(1)
      spy.mockRestore()
      await act(async () => root.unmount())
    })

    it('single: Take is busy while the photo is taken, and Cancel while it is being made into the square keeps nothing', async () => {
      ;(globalThis as { ImageCapture?: unknown }).ImageCapture = function (this: Record<string, unknown>) {
        this.getPhotoCapabilities = async () => ({})
        this.takePhoto = async () => new Blob(['photo'])
      }
      const encoding = deferred<Blob>()
      still.develop.mockReset().mockReturnValue(encoding.promise)
      const { stream } = streamWith({})
      open.mockResolvedValue(stream)
      wait.mockResolvedValue(undefined)
      grab.mockReset().mockReturnValue({ width: 1080, height: 1080 })
      const got: Blob[] = []
      const out: { h: Hook | null } = { h: null }
      function Probe() { out.h = useCamera((b) => { got.push(b) }); return null }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe />))
      out.h!.videoRef.current = document.createElement('video')
      await act(async () => { await out.h!.start() })
      let a!: Promise<void>
      await act(async () => { a = out.h!.shoot() })
      expect(out.h!.busy).toBe(true)
      await vi.waitFor(() => expect(still.develop).toHaveBeenCalled())
      await act(async () => out.h!.stop())
      await act(async () => { encoding.resolve(new Blob(['square'])); await a })
      expect(got).toEqual([])
      expect(out.h!.busy).toBe(false)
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
      // Studio / Bulk Add: the tap area stops 72 px above the video's bottom.
      // The point is taken on the video, the ring placed in the tap area.
      video.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 300 }) as DOMRect
      await act(async () => out.h!.focusAt(150, 200, { left: 0, top: 0, width: 300, height: 228 } as DOMRect))
      const last = (applyConstraints.mock.calls.at(-1) as unknown as [{ advanced: { pointsOfInterest: { y: number }[] }[] }])[0]
      // 4:3 frame shown cover in a 300 square: 400x300, so y = 200/300.
      expect(last.advanced[0]!.pointsOfInterest[0]!.y).toBeCloseTo(200 / 300)
      expect(out.h!.focusRing!.y).toBeCloseTo((200 / 228) * 100)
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
