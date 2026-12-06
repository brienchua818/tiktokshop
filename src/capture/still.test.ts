/**
 * A full photo is framed as the preview square was: turned the right way up,
 * cut to the video's shape, and checked against the tap's frame (review,
 * 6 Dec).
 */
import { describe, it, expect } from 'vitest'
import { correlation, photoSquareSide, pickRotation, rotationsFor } from './still'

describe('photoSquareSide', () => {
  const photo = { width: 4032, height: 3024 }
  it('same shape as the video: the centre square of the photo', () => {
    expect(photoSquareSide(photo, 0, { width: 1920, height: 1440 })).toBe(3024)
    expect(photoSquareSide(photo, 90, { width: 1440, height: 1920 })).toBe(3024)
  })
  it('a 16:9 video is the sensor cut on its short side: the square shrinks to match', () => {
    expect(photoSquareSide(photo, 0, { width: 1920, height: 1080 })).toBe(2268)
    // Portrait phone, sideways photo, 9:16 video.
    expect(photoSquareSide(photo, 90, { width: 1080, height: 1920 })).toBe(2268)
  })
  it('a video wider than the photo would show: cut on the long side instead', () => {
    expect(photoSquareSide({ width: 4000, height: 1000 }, 0, { width: 4, height: 3 })).toBe(1000)
  })
  it('no video size: the centre square', () => {
    expect(photoSquareSide(photo, 0, null)).toBe(3024)
  })
})

describe('correlation', () => {
  it('1 for the same picture, whatever its exposure; 0 for a flat one', () => {
    const a = [1, 5, 2, 8, 3]
    expect(correlation(a, a)).toBeCloseTo(1)
    expect(correlation(a, a.map((v) => v * 2 + 40))).toBeCloseTo(1)
    expect(correlation(a, a.map((v) => -v))).toBeCloseTo(-1)
    expect(correlation(a, [3, 3, 3, 3, 3])).toBe(0)
  })
})

describe('rotationsFor', () => {
  it('the shape-keeping turns first, then the others; all four when shape says nothing', () => {
    expect(rotationsFor({ width: 4032, height: 3024 }, { width: 1920, height: 1440 })).toEqual([0, 180, 90, 270])
    expect(rotationsFor({ width: 4032, height: 3024 }, { width: 1440, height: 1920 })).toEqual([90, 270, 0, 180])
    expect(rotationsFor({ width: 3000, height: 3000 }, { width: 1440, height: 1920 })).toEqual([0, 90, 180, 270])
    expect(rotationsFor({ width: 4032, height: 3024 }, null)).toEqual([0, 90, 180, 270])
  })
})

describe('pickRotation', () => {
  it('the best match wins; a candidate with no thumbnail is skipped; none at all is null', () => {
    const spare = [1, 9, 2, 7, 3, 8]
    const best = pickRotation(spare, [
      { rotation: 0, thumb: [9, 1, 7, 2, 8, 3] },
      { rotation: 180, thumb: null },
      { rotation: 90, thumb: [2, 18, 4, 14, 6, 16] },
    ])
    expect(best?.rotation).toBe(90)
    expect(best?.match).toBeCloseTo(1)
    expect(pickRotation(spare, [{ rotation: 0, thumb: null }])).toBeNull()
  })
  it('a flat picture either side cannot be compared: a plain sheet filling the frame is not "another scene"', () => {
    const flat = [100, 101, 100, 99, 100, 101]
    const busy = [1, 90, 2, 70, 3, 80]
    expect(pickRotation(flat, [{ rotation: 0, thumb: busy }])).toBeNull()
    expect(pickRotation(busy, [{ rotation: 0, thumb: flat }])).toBeNull()
  })
})
