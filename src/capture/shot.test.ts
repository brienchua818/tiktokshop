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
import { acquire, develop, photoSettings, sharpestFrame, takeStill, STILL_MAX_H, STILL_MAX_W } from './shot'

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

  it('two failures on a camera and it stops asking that camera', async () => {
    const takePhoto = vi.fn(async () => {
      throw new Error('Internal error')
    })
    installImageCapture(() => ({ takePhoto }))
    const t = liveTrack()
    expect(await takeStill(t)).toBeNull()
    expect(await takeStill(t)).toBeNull()
    expect(await takeStill(t)).toBeNull()
    expect(takePhoto).toHaveBeenCalledTimes(2)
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
  it('a photo: encoded from the photo, and the frame from the tap released', async () => {
    const photo = new Blob(['photo'])
    installImageCapture(() => ({ takePhoto: vi.fn(async () => photo) }))
    const first = square(100)
    const shot = await acquire(video, liveTrack(), first)
    expect(shot.kind).toBe('still')
    await develop(shot)
    expect(h.encoded).toEqual([photo])
    expect(first).toMatchObject({ width: 0, height: 0 })
    expect(h.grabs).toHaveLength(0)
  })

  it('a photo that will not decode: the frame from the tap instead', async () => {
    const photo = new Blob(['broken'])
    h.encodeFails.add(photo)
    installImageCapture(() => ({ takePhoto: vi.fn(async () => photo) }))
    const first = square(100)
    await expect(develop(await acquire(video, liveTrack(), first))).resolves.toBeInstanceOf(Blob)
    expect(h.encoded).toEqual([photo, first])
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

  it('the photo must come back the way up the preview was; a sideways one gives way to the tap frame', async () => {
    const photo = new Blob(['sideways'])
    installImageCapture(() => ({ takePhoto: vi.fn(async () => photo) }))
    const portrait = { videoWidth: 1440, videoHeight: 1920 } as HTMLVideoElement
    const first = square(100)
    const shot = await acquire(portrait, liveTrack(), first)
    h.encodeFails.add(photo)
    await develop(shot)
    expect(h.opts[0]).toEqual({ orientation: 'portrait' })
    expect(h.encoded).toEqual([photo, first])
  })
})
