// @vitest-environment happy-dom
/**
 * The camera request and tap to focus (Brien, 6 Dec: "can we have an auto
 * focus function on the camera… the photos all come out hazy").
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cameraConstraints, canFocusAtPoint, focusAtPoint, keepFocusing, tapToFramePoint } from './camera'

function track(caps: Record<string, unknown> | null) {
  return {
    getCapabilities: caps ? () => caps : undefined,
    applyConstraints: vi.fn(async () => {}),
  } as unknown as MediaStreamTrack & { applyConstraints: ReturnType<typeof vi.fn> }
}
function supports(constraints: Record<string, boolean>) {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: () => {}, getSupportedConstraints: () => constraints },
  })
}
afterEach(() => {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
})

describe('cameraConstraints', () => {
  const v = cameraConstraints().video as MediaTrackConstraints

  it('asks for the back camera by facing, never by device id or label', () => {
    // WebKit answers `environment` with the back multi-camera (Triple / Dual
    // Wide) where there is one, which switches lens for close-ups itself.
    expect(v.facingMode).toEqual({ ideal: 'environment' })
    expect(v.deviceId).toBeUndefined()
    expect(cameraConstraints().audio).toBe(false)
  })

  it('asks for 4:3, the shape of a full photo, at 1920x1440, all as ideals so no phone refuses', () => {
    expect(v.aspectRatio).toEqual({ ideal: 4 / 3 })
    expect(v.width).toEqual({ ideal: 1920 })
    expect(v.height).toEqual({ ideal: 1440 })
    for (const c of [v.aspectRatio, v.width, v.height, v.facingMode]) expect(c).not.toHaveProperty('exact')
  })
})

describe('tapToFramePoint', () => {
  const box = { width: 300, height: 300 }
  const frame = { width: 1920, height: 1440 } // shown object-fit: cover in a square

  it('the centre is the centre', () => {
    expect(tapToFramePoint(150, 150, box, frame)).toEqual({ x: 0.5, y: 0.5 })
  })

  it('the square shows the middle 3/4 of a 4:3 frame across, all of it down', () => {
    // 1920x1440 scaled to 400x300: 50 px cut off each side.
    expect(tapToFramePoint(0, 0, box, frame)).toEqual({ x: 0.125, y: 0 })
    expect(tapToFramePoint(300, 300, box, frame)).toEqual({ x: 0.875, y: 1 })
  })

  it('a portrait frame is cut top and bottom instead', () => {
    expect(tapToFramePoint(0, 0, box, { width: 1440, height: 1920 })).toEqual({ x: 0, y: 0.125 })
  })

  it('never leaves 0..1, and has an answer before the frame size is known', () => {
    const p = tapToFramePoint(-40, 900, box, frame)
    expect(p.x).toBeCloseTo(0.025)
    expect(p.y).toBe(1)
    expect(tapToFramePoint(-400, -400, box, frame)).toEqual({ x: 0, y: 0 })
    expect(tapToFramePoint(10, 10, box, { width: 0, height: 0 })).toEqual({ x: 0.5, y: 0.5 })
  })
})

describe('canFocusAtPoint', () => {
  it('Chrome on Android: points of interest and continuous focus', () => {
    supports({ pointsOfInterest: true })
    expect(canFocusAtPoint(track({ focusMode: ['manual', 'single-shot', 'continuous'] }))).toBe(true)
  })

  it('iPhone and iPad: WebKit has no focus control, so no tap target', () => {
    supports({ zoom: true, torch: true })
    expect(canFocusAtPoint(track({ zoom: { min: 0.5, max: 10 } }))).toBe(false)
  })

  it('a desktop camera that cannot focus continuously', () => {
    supports({ pointsOfInterest: true })
    expect(canFocusAtPoint(track({ focusMode: ['manual'] }))).toBe(false)
    expect(canFocusAtPoint(track(null))).toBe(false)
    expect(canFocusAtPoint(null)).toBe(false)
  })
})

describe('keepFocusing and focusAtPoint', () => {
  it('asks for continuous focus only where the camera offers it', async () => {
    const yes = track({ focusMode: ['continuous'] })
    const no = track({})
    await keepFocusing(yes)
    await keepFocusing(no)
    expect(yes.applyConstraints).toHaveBeenCalledWith({ advanced: [{ focusMode: 'continuous' }] })
    expect(no.applyConstraints).not.toHaveBeenCalled()
  })

  it('a refusal is not an error: the camera keeps its own focus', async () => {
    const t = track({ focusMode: ['continuous'] })
    t.applyConstraints.mockRejectedValue(new Error('OverconstrainedError'))
    await expect(keepFocusing(t)).resolves.toBeUndefined()
    await expect(focusAtPoint(t, 0.2, 0.3)).resolves.toBe(false)
  })

  it('focuses on the point with continuous focus, not single-shot (Chrome never triggers it)', async () => {
    const t = track({ focusMode: ['continuous'] })
    await expect(focusAtPoint(t, 0.2, 0.3)).resolves.toBe(true)
    expect(t.applyConstraints).toHaveBeenCalledWith({
      advanced: [{ focusMode: 'continuous', pointsOfInterest: [{ x: 0.2, y: 0.3 }] }],
    })
  })
})
