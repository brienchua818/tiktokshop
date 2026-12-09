// @vitest-environment happy-dom
/**
 * The shutter takes a real photo where it can, else the sharpest of a few
 * frames, and never leaves a canvas holding pixels (Brien, 6 Dec: "the photos
 * all come out hazy").
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({
  scores: new Map<unknown, number>(),
  grabs: [] as { width: number; height: number; id: number }[],
  nextScores: [] as number[],
  encoded: [] as unknown[],
  opts: [] as unknown[],
  encodeFails: new Set<unknown>(),
  /** Decoded photos by blob; a blob not here will not decode. */
  bitmaps: new Map<unknown, { width: number; height: number; close: () => void }>(),
  /** Thumbnail of a source at a rotation; null = no pixels here. */
  thumb: (_src: unknown, _rot: number): Float32Array | null => null,
  turned: [] as { bitmap: unknown; side: number; rotation: number }[],
}))
vi.mock('./camera', async (orig) => ({
  ...(await orig<typeof import('./camera')>()),
  grabSquare: () => {
    const c = { width: 1080, height: 1080, id: h.grabs.length + 1 }
    h.grabs.push(c)
    h.scores.set(c, h.nextScores.shift() ?? NaN)
    return c
  },
  toSquareJpeg: async (src: unknown, opts?: unknown) => {
    h.encoded.push(src)
    h.opts.push(opts)
    if (h.encodeFails.has(src)) throw new Error('decode failed')
    return new Blob(['jpeg'])
  },
}))
vi.mock('./sharpness', async (orig) => ({
  ...(await orig<typeof import('./sharpness')>()),
  sharpnessOf: (c: unknown) => h.scores.get(c) ?? NaN,
}))
vi.mock('./still', async (orig) => ({
  ...(await orig<typeof import('./still')>()),
  decodePhoto: async (blob: Blob) => {
    const b = h.bitmaps.get(blob)
    if (!b) throw new Error('decode failed')
    return b
  },
  thumbOf: (src: unknown, _w: number, _h: number, _side: number, rot = 0) => h.thumb(src, rot),
  encodeTurned: async (bitmap: unknown, side: number, rotation: number) => {
    h.turned.push({ bitmap, side, rotation })
    return new Blob(['turned'])
  },
}))
vi.mock('../offline/pushlog', () => ({ recordPush: vi.fn() }))
import { photoStuck } from './photoSession'
import { recordPush } from '../offline/pushlog'
import {
  AFTER_PHOTO_CHECK_MS,
  acquire,
  develop,
  reshaped,
  photoSettings,
  prepareStill,
  renewStill,
  sharpestFrame,
  shotPaths,
  takeStill,
  STILL_MAX_H,
  STILL_MAX_W,
} from './shot'

type Cap = { getPhotoCapabilities: ReturnType<typeof vi.fn>; takePhoto: ReturnType<typeof vi.fn> }
let made: Cap[] = []
function installImageCapture(make: () => Partial<Cap>) {
  made = []
  ;(globalThis as { ImageCapture?: unknown }).ImageCapture = function (this: Cap) {
    const m = make()
    this.getPhotoCapabilities = (m.getPhotoCapabilities as never) ?? vi.fn(async () => ({}))
    this.takePhoto = (m.takePhoto as never) ?? vi.fn(async () => new Blob(['photo']))
    made.push(this)
  }
}
const liveTrack = () => ({ readyState: 'live' }) as MediaStreamTrack
const video = { videoWidth: 1920, videoHeight: 1440 } as HTMLVideoElement
const square = (score: number) => {
  const c = { width: 1080, height: 1080, id: 0 }
  h.scores.set(c, score)
  return c as unknown as HTMLCanvasElement
}

beforeEach(() => {
  h.scores.clear()
  h.grabs = []
  h.nextScores = []
  h.encoded = []
  h.opts = []
  h.encodeFails.clear()
  h.bitmaps.clear()
  h.thumb = () => null
  h.turned = []
})
afterEach(() => {
  delete (globalThis as { ImageCapture?: unknown }).ImageCapture
  vi.useRealTimers()
})

describe('photoSettings', () => {
  it('asks for the biggest photo, capped at 12 MP (Safari picks the smallest if not asked)', () => {
    expect(photoSettings({ imageWidth: { min: 640, max: 8000 }, imageHeight: { min: 480, max: 6000 } })).toEqual({
      imageWidth: STILL_MAX_W,
      imageHeight: STILL_MAX_H,
    })
    expect(photoSettings({ imageWidth: { max: 1920 }, imageHeight: { max: 1440 } })).toEqual({
      imageWidth: 1920,
      imageHeight: 1440,
    })
  })
  it("keeps the camera's own shape: one factor for both sides (a 16:9 sensor is not asked for 4032x3024)", () => {
    expect(photoSettings({ imageWidth: { max: 5376 }, imageHeight: { max: 3024 } })).toEqual({
      imageWidth: 5376 * (4032 / 5376),
      imageHeight: 2268,
    })
    // Portrait-reporting camera: long side capped at 4032 too.
    expect(photoSettings({ imageWidth: { max: 3024 }, imageHeight: { max: 4032 } })).toEqual({
      imageWidth: 3024,
      imageHeight: 4032,
    })
  })
  it('flash off where it can be said; nothing asked when nothing is known', () => {
    expect(photoSettings({ fillLightMode: ['auto', 'off', 'flash'] })).toEqual({ fillLightMode: 'off' })
    expect(photoSettings(null)).toEqual({})
  })
})

describe('takeStill', () => {
  it('no ImageCapture (Safari before 18.4): null, so the frame path runs', async () => {
    expect(await takeStill(liveTrack())).toBeNull()
  })

  it('takes a photo at the size the camera offers', async () => {
    const photo = new Blob(['photo'])
    const takePhoto = vi.fn(async () => photo)
    installImageCapture(() => ({
      getPhotoCapabilities: vi.fn(async () => ({ imageWidth: { max: 4032 }, imageHeight: { max: 3024 } })),
      takePhoto,
    }))
    expect(await takeStill(liveTrack())).toBe(photo)
    expect(takePhoto).toHaveBeenCalledWith({ imageWidth: 4032, imageHeight: 3024 })
  })

  it('an ended track takes no photo', async () => {
    installImageCapture(() => ({}))
    expect(await takeStill({ readyState: 'ended' } as MediaStreamTrack)).toBeNull()
    expect(made).toHaveLength(0)
  })

  it('one photo at a time per camera: a second tap meanwhile gets null (old Safari rejects it)', async () => {
    let finish!: (b: Blob) => void
    installImageCapture(() => ({ takePhoto: vi.fn(() => new Promise<Blob>((r) => (finish = r))) }))
    const t = liveTrack()
    const first = takeStill(t)
    expect(await takeStill(t)).toBeNull()
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    finish(new Blob(['a']))
    expect(await first).toBeInstanceOf(Blob)
  })

  it('a photo that never comes is given up after the timeout', async () => {
    vi.useFakeTimers()
    installImageCapture(() => ({ takePhoto: vi.fn(() => new Promise<Blob>(() => {})) }))
    const p = takeStill(liveTrack(), 1000)
    await vi.advanceTimersByTimeAsync(1001)
    expect(await p).toBeNull()
  })

  it('two failed shots on a camera (each asked twice: once more on a new ImageCapture) and it stops asking that camera', async () => {
    const takePhoto = vi.fn(async () => {
      throw new Error('Internal error')
    })
    installImageCapture(() => ({ takePhoto }))
    const t = liveTrack()
    expect(await takeStill(t)).toBeNull()
    expect(await takeStill(t)).toBeNull()
    expect(await takeStill(t)).toBeNull()
    expect(takePhoto).toHaveBeenCalledTimes(4)
  })

  it('photo sizes are asked for when the preview comes up, once, not at the shutter', async () => {
    const getPhotoCapabilities = vi.fn(async () => ({ imageWidth: { max: 4032 }, imageHeight: { max: 3024 } }))
    installImageCapture(() => ({ getPhotoCapabilities }))
    const t = liveTrack()
    prepareStill(t)
    expect(getPhotoCapabilities).toHaveBeenCalledTimes(1)
    await takeStill(t)
    await takeStill(t)
    expect(getPhotoCapabilities).toHaveBeenCalledTimes(1)
  })

  it('sizes not known within a second: no photo this shot (Safari asked no size picks its smallest)', async () => {
    vi.useFakeTimers()
    const takePhoto = vi.fn(async () => new Blob(['p']))
    installImageCapture(() => ({ getPhotoCapabilities: vi.fn(() => new Promise<never>(() => {})), takePhoto }))
    const p = takeStill(liveTrack())
    await vi.advanceTimersByTimeAsync(1001)
    expect(await p).toBeNull()
    expect(takePhoto).not.toHaveBeenCalled()
  })

  it('after a timeout the camera stays busy until its own call settles, and a late photo counts against it (review, 6 Dec)', async () => {
    vi.useFakeTimers()
    const finishers: ((b: Blob) => void)[] = []
    const takePhoto = vi.fn(() => new Promise<Blob>((r) => finishers.push(r)))
    installImageCapture(() => ({ takePhoto }))
    const t = liveTrack()
    const first = takeStill(t, 1000)
    await vi.advanceTimersByTimeAsync(1001)
    expect(await first).toBeNull()
    // Still in progress on the camera: no overlapping takePhoto.
    expect(await takeStill(t, 1000)).toBeNull()
    expect(takePhoto).toHaveBeenCalledTimes(1)
    // It lands late: one strike, and the camera is free again.
    finishers[0]!(new Blob(['late']))
    await vi.advanceTimersByTimeAsync(0)
    const second = takeStill(t, 1000)
    await vi.advanceTimersByTimeAsync(0)
    expect(takePhoto).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1001)
    expect(await second).toBeNull()
    finishers[1]!(new Blob(['late again']))
    await vi.advanceTimersByTimeAsync(0)
    // Two slow photos: not asked again.
    expect(await takeStill(t, 1000)).toBeNull()
    expect(takePhoto).toHaveBeenCalledTimes(2)
  })
})

describe('warm camera: a track reused across shots (7 Dec, "takePhoto failed" only after the release)', () => {
  /**
   * Models a stale ImageCapture: one made before the track was parked and
   * taken back refuses takePhoto, as the live log showed; one made after
   * works. `generation` is bumped by the "park and take back".
   */
  function staleAfterPark() {
    let generation = 0
    const takePhoto = vi.fn()
    installImageCapture(() => {
      const born = generation
      return {
        takePhoto: vi.fn(async () => {
          takePhoto(born)
          if (born !== generation) throw new DOMException('The associated Track is in an invalid state', 'InvalidStateError')
          return new Blob(['photo'])
        }),
      }
    })
    return { park: () => generation++, takePhoto }
  }

  it('the camera brought up again gets a new ImageCapture, so its first shot is a full photo', async () => {
    const cam = staleAfterPark()
    const t = liveTrack()
    renewStill(t)
    expect(await takeStill(t)).toBeInstanceOf(Blob)
    cam.park()
    renewStill(t) // useCamera: the preview is up again on the parked track
    expect(await takeStill(t)).toBeInstanceOf(Blob)
    expect(cam.takePhoto).toHaveBeenLastCalledWith(1)
  })

  it('a refused takePhoto is asked once more on a new ImageCapture, within the same shot', async () => {
    const cam = staleAfterPark()
    const t = liveTrack()
    prepareStill(t)
    cam.park() // no renew: the shutter itself recovers
    const photo = await takeStill(t)
    expect(photo).toBeInstanceOf(Blob)
    expect(cam.takePhoto.mock.calls.map((c) => c[0])).toEqual([0, 1])
    expect(made).toHaveLength(2)
    // And the new one is kept for the next shot.
    expect(await takeStill(t)).toBeInstanceOf(Blob)
    expect(made).toHaveLength(2)
  })

  it('a camera given up on in one session is asked again when it is brought up again', async () => {
    let fail = true
    const takePhoto = vi.fn(async () => {
      if (fail) throw new Error('Internal error')
      return new Blob(['photo'])
    })
    installImageCapture(() => ({ takePhoto }))
    const t = liveTrack()
    renewStill(t)
    expect(await takeStill(t)).toBeNull()
    expect(await takeStill(t)).toBeNull()
    expect(await takeStill(t)).toBeNull() // given up on
    fail = false
    renewStill(t)
    expect(await takeStill(t)).toBeInstanceOf(Blob)
  })

  it('photo sizes are asked again for the camera brought up again', async () => {
    const getPhotoCapabilities = vi.fn(async () => ({ imageWidth: { max: 4032 }, imageHeight: { max: 3024 } }))
    installImageCapture(() => ({ getPhotoCapabilities }))
    const t = liveTrack()
    renewStill(t)
    renewStill(t)
    expect(getPhotoCapabilities).toHaveBeenCalledTimes(2)
  })

  it("the previous shot's photo still in flight: no overlapping takePhoto, and the new ImageCapture is made once it lands", async () => {
    vi.useFakeTimers()
    const finishers: ((b: Blob) => void)[] = []
    const takePhoto = vi.fn(() => new Promise<Blob>((r) => finishers.push(r)))
    installImageCapture(() => ({ takePhoto }))
    const t = liveTrack()
    renewStill(t)
    const first = takeStill(t, 1000)
    await vi.advanceTimersByTimeAsync(1001)
    expect(await first).toBeNull() // shutter gave up; the camera is still on it
    // Parked and taken back with that photo still in flight.
    renewStill(t)
    expect(made).toHaveLength(1)
    expect(await takeStill(t, 1000)).toBeNull()
    expect(takePhoto).toHaveBeenCalledTimes(1)
    finishers[0]!(new Blob(['late']))
    await vi.advanceTimersByTimeAsync(0)
    expect(made).toHaveLength(2)
    const next = takeStill(t, 1000)
    await vi.advanceTimersByTimeAsync(0)
    expect(takePhoto).toHaveBeenCalledTimes(2)
    finishers[1]!(new Blob(['photo']))
    expect(await next).toBeInstanceOf(Blob)
  })
})

describe('a capture session that may hold an unfinished photo (7 Dec, "takePhoto failed (UnknownError: Internal error)")', () => {
  it('refused with UnknownError (and on the retry): the track is marked, so its stream is not kept warm', async () => {
    installImageCapture(() => ({ takePhoto: vi.fn(async () => { throw new DOMException('Internal error', 'UnknownError') }) }))
    const t = liveTrack()
    expect(await takeStill(t)).toBeNull()
    await Promise.resolve()
    expect(photoStuck(t)).toBe(true)
  })

  it('OperationError marks it too', async () => {
    installImageCapture(() => ({ takePhoto: vi.fn(async () => { throw new DOMException('x', 'OperationError') }) }))
    const t = liveTrack()
    expect(await takeStill(t)).toBeNull()
    await Promise.resolve()
    expect(photoStuck(t)).toBe(true)
  })

  it('abandoned at the timeout: marked at once, even if it lands later', async () => {
    vi.useFakeTimers()
    let finish!: (b: Blob) => void
    installImageCapture(() => ({ takePhoto: vi.fn(() => new Promise<Blob>((r) => (finish = r))) }))
    const t = liveTrack()
    const p = takeStill(t, 1000)
    await vi.advanceTimersByTimeAsync(1001)
    expect(await p).toBeNull()
    expect(photoStuck(t)).toBe(true)
    finish(new Blob(['late']))
    await vi.advanceTimersByTimeAsync(0)
    expect(photoStuck(t)).toBe(true)
  })

  it('a refusal the retry recovers from, a refusal of another kind, and a good photo do not mark it', async () => {
    let n = 0
    installImageCapture(() => ({
      takePhoto: vi.fn(async () => {
        n++
        if (n === 1) throw new DOMException('Internal error', 'UnknownError')
        if (n === 3 || n === 4) throw new DOMException('bad', 'InvalidStateError')
        return new Blob(['photo'])
      }),
    }))
    const t = liveTrack()
    expect(await takeStill(t)).toBeInstanceOf(Blob) // 1 refused, 2 retry ok
    expect(await takeStill(t)).toBeNull() // 3, 4 InvalidStateError
    await Promise.resolve()
    expect(await takeStill(t)).toBeInstanceOf(Blob)
    expect(photoStuck(t)).toBe(false)
  })
})

describe('sharpestFrame', () => {
  it('keeps the sharpest of three and releases the other two', async () => {
    const first = square(100)
    h.nextScores = [300, 200]
    const { canvas, score } = await sharpestFrame(video, first, { gapMs: 1 })
    expect(score).toBe(300)
    expect(canvas).toBe(h.grabs[0])
    expect(first).toMatchObject({ width: 0, height: 0 })
    expect(h.grabs[1]).toMatchObject({ width: 0, height: 0 })
    expect(h.grabs[0]).toMatchObject({ width: 1080, height: 1080 })
  })

  it('stops grabbing once the camera stops (Done mid-burst)', async () => {
    let live = true
    const first = square(100)
    h.nextScores = [50]
    const p = sharpestFrame(video, first, { gapMs: 200, live: () => live })
    await vi.waitFor(() => expect(h.grabs).toHaveLength(1), { interval: 5 })
    live = false
    const { canvas } = await p
    expect(h.grabs).toHaveLength(1)
    expect(canvas).toBe(first)
  })

  it('where pixels cannot be read back to rank, the frame at the tap is the shot', async () => {
    const first = square(NaN)
    const { canvas } = await sharpestFrame(video, first, { gapMs: 1 })
    expect(canvas).toBe(first)
    expect(h.grabs).toHaveLength(0)
  })
})

describe('acquire and develop', () => {
  /** A 32x32 'scene': each rotation of it is a different pattern. */
  function scene(seed: number): Float32Array {
    const out = new Float32Array(1024)
    let x = seed
    for (let i = 0; i < out.length; i++) {
      x = (x * 1103515245 + 12345) % 2147483648
      out[i] = x % 256
    }
    return out
  }
  /** The photo, as the camera turned it: its thumb at `rot` matches the scene when rot = `fix`. */
  function photoOf(spare: unknown, view: Float32Array, fix: number, width = 4032, height = 3024) {
    const blob = new Blob(['photo'])
    const bitmap = { width, height, close: vi.fn() }
    h.bitmaps.set(blob, bitmap)
    h.thumb = (src, rot) => (src === spare ? view : src === bitmap ? (rot === fix ? view : scene(100 + rot)) : null)
    return { blob, bitmap }
  }
  const landscape = video // 1920x1440
  const portrait = { videoWidth: 1440, videoHeight: 1920 } as HTMLVideoElement

  it('a photo: framed from the full photo, and the frame from the tap released', async () => {
    const first = square(100)
    const { blob, bitmap } = photoOf(first, scene(1), 0)
    installImageCapture(() => ({ takePhoto: vi.fn(async () => blob) }))
    const before = shotPaths().still
    const shot = await acquire(landscape, liveTrack(), first)
    expect(shot.kind).toBe('still')
    await develop(shot)
    expect(h.turned).toEqual([{ bitmap, side: 3024, rotation: 0 }])
    expect(bitmap.close).toHaveBeenCalled()
    expect(first).toMatchObject({ width: 0, height: 0 })
    expect(h.grabs).toHaveLength(0)
    expect(shotPaths().still).toBe(before + 1)
  })

  it('a photo that came back sideways to a portrait preview is turned, not thrown away (review, 6 Dec)', async () => {
    const first = square(100)
    const { blob } = photoOf(first, scene(2), 90) // landscape 4032x3024 for a portrait preview
    installImageCapture(() => ({ takePhoto: vi.fn(async () => blob) }))
    await develop(await acquire(portrait, liveTrack(), first))
    expect(h.turned).toEqual([expect.objectContaining({ rotation: 90, side: 3024 })])
    expect(h.encoded).toEqual([])
  })

  it('an upside-down photo of the same shape is turned too', async () => {
    const first = square(100)
    const { blob } = photoOf(first, scene(3), 180)
    installImageCapture(() => ({ takePhoto: vi.fn(async () => blob) }))
    await develop(await acquire(landscape, liveTrack(), first))
    expect(h.turned).toEqual([expect.objectContaining({ rotation: 180 })])
  })

  it('a 16:9 preview: the photo is cut to 16:9 first, so its square shows what the preview square did', async () => {
    const first = square(100)
    const { blob } = photoOf(first, scene(4), 0)
    installImageCapture(() => ({ takePhoto: vi.fn(async () => blob) }))
    const wide = { videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement
    await develop(await acquire(wide, liveTrack(), first))
    // 4032x3024 cut to 16:9 is 4032x2268; its centre square is 2268, not 3024.
    expect(h.turned).toEqual([expect.objectContaining({ side: 2268 })])
  })

  it('a photo showing another scene than the tap (the next Bulk item) gives way to the tap frame', async () => {
    const first = square(100)
    const blob = new Blob(['next item'])
    const bitmap = { width: 4032, height: 3024, close: vi.fn() }
    h.bitmaps.set(blob, bitmap)
    h.thumb = (src, rot) => (src === first ? scene(5) : scene(200 + rot))
    installImageCapture(() => ({ takePhoto: vi.fn(async () => blob) }))
    await develop(await acquire(landscape, liveTrack(), first))
    expect(h.turned).toEqual([])
    expect(h.encoded).toEqual([first])
    expect(bitmap.close).toHaveBeenCalled()
    expect(first).toMatchObject({ width: 0, height: 0 })
  })

  it('a sideways photo with no pixels to compare: the tap frame, and two of them stop the camera being asked', async () => {
    const takePhoto = vi.fn(async () => {
      const blob = new Blob(['sideways'])
      h.bitmaps.set(blob, { width: 4032, height: 3024, close: vi.fn() })
      return blob
    })
    installImageCapture(() => ({ takePhoto }))
    const t = liveTrack()
    for (let i = 0; i < 3; i++) {
      const first = square(100)
      await develop(await acquire(portrait, t, first, { burst: false }))
      expect(h.encoded.at(-1)).toBe(first)
    }
    expect(h.turned).toEqual([])
    // The 3rd shot did not pay for a photo it could not use.
    expect(takePhoto).toHaveBeenCalledTimes(2)
  })

  it('a photo smaller than the frame (Safari asked no size): the frame', async () => {
    const first = square(100)
    const { blob } = photoOf(first, scene(6), 0, 640, 480)
    installImageCapture(() => ({ takePhoto: vi.fn(async () => blob) }))
    await develop(await acquire(landscape, liveTrack(), first))
    expect(h.turned).toEqual([])
    expect(h.encoded).toEqual([first])
  })

  it('a photo that will not decode: the frame from the tap instead', async () => {
    const photo = new Blob(['broken'])
    installImageCapture(() => ({ takePhoto: vi.fn(async () => photo) }))
    const first = square(100)
    await expect(develop(await acquire(video, liveTrack(), first))).resolves.toBeInstanceOf(Blob)
    expect(h.encoded).toEqual([first])
    expect(first).toMatchObject({ width: 0, height: 0 })
  })

  it('no photo: the sharpest frame, encoded and released', async () => {
    const first = square(100)
    h.nextScores = [500, 10]
    const shot = await acquire(video, liveTrack(), first, {})
    expect(shot.kind).toBe('frame')
    await develop(shot)
    expect(h.encoded).toEqual([h.grabs[0]])
    expect([first, ...h.grabs].every((c) => c.width === 0 && c.height === 0)).toBe(true)
  })

  it('no photo and no burst (Bulk Add): the frame at the tap, no later frames', async () => {
    const first = square(100)
    h.nextScores = [500, 600]
    const shot = await acquire(video, liveTrack(), first, { burst: false })
    expect(shot).toEqual({ kind: 'frame', canvas: first })
    expect(h.grabs).toHaveLength(0)
  })
})

describe('after a photo (iPad, 7 Dec: "the screen seems to zoom in")', () => {
  const settle = () => new Promise((r) => setTimeout(r, AFTER_PHOTO_CHECK_MS + 50))
  /** A track whose settings read `before` until the photo is taken, then `after`. */
  function trackAround(before: { width: number; height: number }, after: { width: number; height: number }) {
    let shape = before
    const track = {
      readyState: 'live',
      getSettings: () => ({ ...shape }),
      applyConstraints: vi.fn(async () => {
        shape = before
      }),
    }
    installImageCapture(() => ({
      getPhotoCapabilities: vi.fn(async () => ({ imageWidth: { max: 4032 }, imageHeight: { max: 3024 } })),
      takePhoto: vi.fn(async () => {
        shape = after
        return new Blob(['photo'])
      }),
    }))
    return track
  }
  const logged = () => vi.mocked(recordPush).mock.calls.map((c) => c[0].error)
  afterEach(() => {
    Reflect.deleteProperty(window, 'visualViewport')
  })

  it('reshaped: a change of shape, not a turn or a resize', () => {
    expect(reshaped({ width: 1920, height: 1440 }, { width: 1920, height: 1080 })).toBe(true)
    expect(reshaped({ width: 1920, height: 1440 }, { width: 1440, height: 1920 })).toBe(false)
    expect(reshaped({ width: 1920, height: 1440 }, { width: 4032, height: 3024 })).toBe(false)
    expect(reshaped(null, { width: 1920, height: 1080 })).toBe(false)
  })

  it('a preview the photo left another shape is asked back to the shape it was opened with, and logged', async () => {
    const track = trackAround({ width: 1920, height: 1440 }, { width: 1920, height: 1080 })
    expect(await takeStill(track as unknown as MediaStreamTrack)).toBeInstanceOf(Blob)
    await settle()
    expect(track.applyConstraints).toHaveBeenCalledTimes(1)
    expect(track.applyConstraints).toHaveBeenCalledWith({
      aspectRatio: { ideal: 4 / 3 },
      width: { ideal: 1920 },
      height: { ideal: 1440 },
    })
    expect(logged()).toContain('preview reshaped by a photo (1920x1440 to 1920x1080)')
    expect(track.getSettings()).toEqual({ width: 1920, height: 1440 })
  })

  it('a preview that kept its shape is left alone', async () => {
    const track = trackAround({ width: 1920, height: 1440 }, { width: 1920, height: 1440 })
    await takeStill(track as unknown as MediaStreamTrack)
    await settle()
    expect(track.applyConstraints).not.toHaveBeenCalled()
  })

  it('a reading taken while the next photo is being taken is not a reshape', async () => {
    // Bulk add: the next Take lands within the check's delay. WebKit then
    // reports the photo format's size (here 16:9), muted, until it is done.
    let shape = { width: 1920, height: 1440 }
    let finish: ((b: Blob) => void) | null = null
    let calls = 0
    const track = {
      readyState: 'live',
      getSettings: () => ({ ...shape }),
      applyConstraints: vi.fn(async () => {}),
    }
    installImageCapture(() => ({
      getPhotoCapabilities: vi.fn(async () => ({ imageWidth: { max: 4032 }, imageHeight: { max: 3024 } })),
      takePhoto: vi.fn(() => {
        if (++calls === 1) return Promise.resolve(new Blob(['photo']))
        shape = { width: 3840, height: 2160 }
        return new Promise<Blob>((r) => (finish = r))
      }),
    }))
    const t = track as unknown as MediaStreamTrack
    expect(await takeStill(t)).toBeInstanceOf(Blob)
    const next = takeStill(t, 5000)
    await settle()
    expect(calls).toBe(2)
    expect(track.applyConstraints).not.toHaveBeenCalled()
    expect(logged().filter((e) => e?.includes('to 3840x2160'))).toEqual([])
    shape = { width: 1920, height: 1440 }
    finish!(new Blob(['photo']))
    await next
  })

  it('a page left zoomed in after a shot goes to the Log', async () => {
    Object.defineProperty(window, 'visualViewport', { value: { scale: 1.5 }, configurable: true })
    const track = trackAround({ width: 1920, height: 1440 }, { width: 1920, height: 1440 })
    await takeStill(track as unknown as MediaStreamTrack)
    await settle()
    expect(logged()).toContain('page zoomed in after a shot (x1.50)')
  })
})
