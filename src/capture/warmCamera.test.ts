// @vitest-environment happy-dom
/**
 * The camera kept warm between shots (Brien, 7 Dec: Chrome on iPhone showed
 * "Camera access allowed" over the app at every picture, once per stream).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { open } = vi.hoisted(() => ({ open: vi.fn() }))
vi.mock('./camera', async (orig) => ({
  ...(await orig<typeof import('./camera')>()),
  openCamera: open,
}))
import { CAMERA_IDLE_MS, PHOTO_SETTLE_MS, hasParkedCamera, leaveCameraScreens, parkCamera, releaseParkedCamera, takeCamera } from './warmCamera'
import { markPhotoStuck, photoInFlight } from './photoSession'

function camera() {
  const track = { stop: vi.fn(), readyState: 'live' as MediaStreamTrackState, muted: false }
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream
  return { stream, track }
}

describe('warm camera', () => {
  beforeEach(() => {
    open.mockReset()
  })
  afterEach(() => {
    releaseParkedCamera()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('takes back a parked stream without asking for another', async () => {
    const a = camera()
    open.mockResolvedValueOnce(a.stream)
    const first = await takeCamera()
    parkCamera(first)
    expect(hasParkedCamera()).toBe(true)
    expect(await takeCamera()).toBe(a.stream)
    expect(open).toHaveBeenCalledTimes(1)
    expect(a.track.stop).not.toHaveBeenCalled()
    expect(hasParkedCamera()).toBe(false)
  })

  it('stops a parked stream after the idle timeout', async () => {
    vi.useFakeTimers()
    const a = camera()
    open.mockResolvedValueOnce(a.stream)
    parkCamera(await takeCamera())
    vi.advanceTimersByTime(CAMERA_IDLE_MS - 1)
    expect(a.track.stop).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(a.track.stop).toHaveBeenCalledTimes(1)
    expect(hasParkedCamera()).toBe(false)
  })

  it('a shot restarts the idle clock', async () => {
    vi.useFakeTimers()
    const a = camera()
    open.mockResolvedValueOnce(a.stream)
    parkCamera(await takeCamera())
    vi.advanceTimersByTime(CAMERA_IDLE_MS - 1000)
    parkCamera(await takeCamera())
    vi.advanceTimersByTime(CAMERA_IDLE_MS - 1000)
    expect(a.track.stop).not.toHaveBeenCalled()
  })

  it('stops a parked stream when the page is hidden, and on pagehide', async () => {
    const a = camera()
    open.mockResolvedValueOnce(a.stream)
    parkCamera(await takeCamera())
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    vis.mockRestore()
    expect(a.track.stop).toHaveBeenCalledTimes(1)

    const b = camera()
    open.mockResolvedValueOnce(b.stream)
    parkCamera(await takeCamera())
    window.dispatchEvent(new Event('pagehide'))
    expect(b.track.stop).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('does not park while the page is hidden', async () => {
    const a = camera()
    open.mockResolvedValueOnce(a.stream)
    const s = await takeCamera()
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    parkCamera(s)
    vis.mockRestore()
    expect(a.track.stop).toHaveBeenCalledTimes(1)
    expect(hasParkedCamera()).toBe(false)
  })

  it('an ended or muted track is not reused: stopped, and a new stream opened', async () => {
    const a = camera()
    const b = camera()
    const c = camera()
    open.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream).mockResolvedValueOnce(c.stream)
    parkCamera(await takeCamera())
    a.track.readyState = 'ended'
    expect(await takeCamera()).toBe(b.stream)
    expect(a.track.stop).toHaveBeenCalled()
    parkCamera(b.stream)
    b.track.muted = true
    expect(await takeCamera()).toBe(c.stream)
    expect(b.track.stop).toHaveBeenCalled()
    expect(open).toHaveBeenCalledTimes(3)
  })

  it('a stream opened with other constraints (another facing) is not reused', async () => {
    const a = camera()
    const b = camera()
    open.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream)
    parkCamera(await takeCamera({ video: { facingMode: 'user' }, audio: false }))
    expect(await takeCamera()).toBe(b.stream)
    // Stopped before the new one was asked for: a busy camera is refused.
    expect(a.track.stop).toHaveBeenCalledTimes(1)
  })

  it('one parked stream at most: parking another stops the first', async () => {
    const a = camera()
    const b = camera()
    open.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream)
    const s1 = await takeCamera()
    const s2 = await takeCamera()
    parkCamera(s1)
    parkCamera(s2)
    expect(a.track.stop).toHaveBeenCalledTimes(1)
    expect(b.track.stop).not.toHaveBeenCalled()
  })

  it('leaving the listing screens stops it on the next tick', async () => {
    vi.useFakeTimers()
    const a = camera()
    open.mockResolvedValueOnce(a.stream)
    const s = await takeCamera()
    leaveCameraScreens()
    // The camera below the screen is parked after the screen's own cleanup.
    parkCamera(s)
    vi.advanceTimersByTime(0)
    expect(a.track.stop).toHaveBeenCalledTimes(1)
  })

  describe('a capture session that may hold an unfinished photo (7 Dec, "Internal error" after the warm camera)', () => {
    it('a stuck photo: stopped, not parked; the next shot opens a new camera', async () => {
      const a = camera()
      const b = camera()
      open.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream)
      const s = await takeCamera()
      markPhotoStuck(a.track as unknown as MediaStreamTrack)
      parkCamera(s)
      expect(a.track.stop).toHaveBeenCalledTimes(1)
      expect(hasParkedCamera()).toBe(false)
      expect(await takeCamera()).toBe(b.stream)
      expect(open).toHaveBeenCalledTimes(2)
    })

    it('a photo in flight that lands within PHOTO_SETTLE_MS: kept warm', async () => {
      vi.useFakeTimers()
      const a = camera()
      open.mockResolvedValueOnce(a.stream)
      const s = await takeCamera()
      let land!: () => void
      const t = a.track as unknown as MediaStreamTrack
      photoInFlight.set(t, new Promise<void>((r) => (land = () => { photoInFlight.delete(t); r() })))
      parkCamera(s)
      expect(hasParkedCamera()).toBe(true)
      land()
      await vi.advanceTimersByTimeAsync(PHOTO_SETTLE_MS)
      expect(a.track.stop).not.toHaveBeenCalled()
      expect(await takeCamera()).toBe(a.stream)
    })

    it('a photo in flight that does not land in time: stopped', async () => {
      vi.useFakeTimers()
      const a = camera()
      open.mockResolvedValueOnce(a.stream)
      const s = await takeCamera()
      photoInFlight.set(a.track as unknown as MediaStreamTrack, new Promise<void>(() => {}))
      parkCamera(s)
      await vi.advanceTimersByTimeAsync(PHOTO_SETTLE_MS - 1)
      expect(a.track.stop).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(a.track.stop).toHaveBeenCalledTimes(1)
      expect(hasParkedCamera()).toBe(false)
    })

    it('a photo in flight that lands as UnknownError: stopped as soon as it does', async () => {
      const a = camera()
      open.mockResolvedValueOnce(a.stream)
      const s = await takeCamera()
      const t = a.track as unknown as MediaStreamTrack
      let fail!: () => void
      photoInFlight.set(t, new Promise<void>((r) => (fail = () => { markPhotoStuck(t); photoInFlight.delete(t); r() })))
      parkCamera(s)
      fail()
      await Promise.resolve()
      await Promise.resolve()
      expect(a.track.stop).toHaveBeenCalledTimes(1)
      expect(hasParkedCamera()).toBe(false)
    })

    it('taken back while its photo is still in flight: a new camera instead', async () => {
      const a = camera()
      const b = camera()
      open.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream)
      const s = await takeCamera()
      photoInFlight.set(a.track as unknown as MediaStreamTrack, new Promise<void>(() => {}))
      parkCamera(s)
      expect(await takeCamera()).toBe(b.stream)
      expect(a.track.stop).toHaveBeenCalledTimes(1)
    })
  })
})
