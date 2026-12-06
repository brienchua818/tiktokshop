// @vitest-environment happy-dom
/**
 * Studio's photo: one big square, the four actions laid over it.
 *
 * Brien, 29 Nov: "the photo taken should be a square… the camera, voice,
 * photo, ai name buttons could appear as an overlay button over the taken
 * photo… allow the photo to be big, be square, and not take up more screen
 * space". Classic keeps its 112 px square with the buttons beside it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setSkin } from '../lib/skin'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const cam = vi.hoisted(() => ({
  live: false,
  ready: false,
  blurry: false,
  busy: false,
  focusable: false,
  focusAt: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  shoot: vi.fn(async () => {}),
}))
vi.mock('./useCamera', () => ({
  useCamera: () => ({
    live: cam.live,
    ready: cam.ready,
    blurry: cam.blurry,
    busy: cam.busy,
    focusable: cam.focusable,
    focusRing: null,
    focusAt: cam.focusAt,
    error: '',
    videoRef: { current: null },
    fileRef: { current: null },
    start: cam.start,
    stop: cam.stop,
    shoot: cam.shoot,
    fromFile: vi.fn(),
  }),
}))

import PhotoBlock, { ActionButton } from './PhotoBlock'

let root: Root | null = null
let el: HTMLElement

async function render(preview: string | null) {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => {
    root!.render(
      <PhotoBlock
        preview={preview}
        busy={false}
        onCapture={() => {}}
        identifier="BRI38"
        voice={<ActionButton onClick={() => {}} tone="voice" icon="mic">Voice</ActionButton>}
        aiName={<ActionButton onClick={() => {}} disabled={!preview} tone="plain" icon="sparkle">AI name</ActionButton>}
      />,
    )
  })
}
const button = (text: string) =>
  [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined

beforeEach(() => {
  document.body.innerHTML = ''
  cam.live = false
  cam.ready = false
  cam.blurry = false
  cam.busy = false
  cam.focusable = false
  cam.start.mockReset()
  cam.focusAt.mockReset()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  setSkin('classic')
})

describe('Studio', () => {
  beforeEach(() => setSkin('studio'))

  it('is a square with the four actions inside it, along the bottom', async () => {
    await render(null)
    const square = el.querySelector('.aspect-square')!
    expect(square).not.toBeNull()
    for (const name of ['Camera', 'Voice', 'Photos', 'AI name']) {
      const b = button(name)!
      expect(square.contains(b)).toBe(true)
    }
    const strip = button('Photos')!.parentElement!
    expect(strip.className).toContain('absolute')
    expect(strip.className).toContain('bottom-3')
    // Brien's order, 29 Nov: Voice, AI name, Photos, Camera (at the right).
    expect([...strip.children].map((c) => c.textContent?.trim())).toEqual(['Voice', 'AI name', 'Photos', 'Camera'])
    // Translucent dark pill for the plain ones, lime for Camera, purple Voice.
    expect(button('Photos')!.className).toContain('bg-black/70')
    expect(button('Camera')!.className).toContain('bg-accent')
    expect(button('Voice')!.className).toContain('bg-voice')
    // AI name keeps its own disabled rule (no photo yet).
    expect(button('AI name')!.disabled).toBe(true)
  })

  it('says which SKU is next, in a pill on the photo', async () => {
    await render(null)
    const pill = [...el.querySelectorAll('span')].find((s) => s.textContent === 'NextBRI38')!
    expect(pill).toBeDefined()
    expect(pill.className).toContain('pointer-events-none')
    expect(pill.querySelector('.text-identifier')?.textContent).toBe('BRI38')
  })

  it('opens the camera from the empty square, which stops above the buttons', async () => {
    await render(null)
    const tap = el.querySelector('[aria-label="Take a photo"]') as HTMLButtonElement
    expect(tap.textContent).toContain('Tap to take a photo')
    // Not under the button strip, so the two never share pixels.
    expect(tap.className).toContain('bottom-[4.5rem]')
    await act(async () => tap.click())
    expect(cam.start).toHaveBeenCalledTimes(1)
  })

  it('reads Retake once a photo is taken, and shows the photo full-bleed', async () => {
    await render('blob:photo')
    expect(button('Camera')).toBeUndefined()
    const retake = button('Retake')!
    expect(retake.className).toContain('bg-black/70')
    await act(async () => retake.click())
    expect(cam.start).toHaveBeenCalledTimes(1)
    expect(el.querySelector('img[alt="Product"]')!.className).toContain('object-cover')
    expect(el.querySelector('[aria-label="Retake photo"]')).not.toBeNull()
  })

  it('swaps Camera and Voice for Take and Cancel while the camera is live', async () => {
    cam.live = true
    cam.ready = true
    await render(null)
    expect(button('Take')).toBeDefined()
    expect(button('Cancel')).toBeDefined()
    expect(button('Voice')).toBeUndefined()
    expect(el.querySelector('.aspect-square video')).not.toBeNull()
  })
})

describe('Classic is unchanged', () => {
  it('keeps the 112 px square beside a two-by-two grid, no pill, Camera even with a photo', async () => {
    await render('blob:photo')
    expect(el.querySelector('.aspect-square')).toBeNull()
    expect(el.querySelector('button.w-28.h-28')).not.toBeNull()
    expect(button('Photos')!.parentElement!.className).toContain('grid-cols-2')
    expect(button('Camera')).toBeDefined()
    expect(button('Retake')).toBeUndefined()
    expect(el.textContent).not.toContain('BRI38')
  })
})

describe('sharper photos (6 Dec)', () => {
  it('Studio: a blurry shot gets a hint pill on the photo, not a control; none on a sharp one', async () => {
    setSkin('studio')
    await render('blob:photo')
    expect(el.textContent).not.toContain('Looks blurry')
    await act(async () => root?.unmount())
    cam.blurry = true
    await render('blob:photo')
    const pill = [...el.querySelectorAll('span')].find((s) => s.textContent === 'Looks blurry — retake?')!
    expect(pill).toBeDefined()
    expect(pill.className).toContain('pointer-events-none')
    expect(button('Retake')).toBeDefined()
  })

  it('Classic: the same hint on the 112 px photo, so nothing under it moves (review, 6 Dec); tapping the photo retakes', async () => {
    await render('blob:photo')
    const before = el.innerHTML
    await act(async () => root?.unmount())
    cam.blurry = true
    await render('blob:photo')
    const square = el.querySelector('button.w-28.h-28') as HTMLButtonElement
    const badge = [...square.querySelectorAll('span')].find((s) => s.textContent === 'Looks blurry — retake?')!
    expect(badge.className).toContain('pointer-events-none')
    expect(badge.className).toContain('absolute')
    expect(square.getAttribute('aria-label')).toBe('Retake photo')
    // Nothing else in the block changed.
    expect(el.innerHTML.replace(badge.outerHTML, '')).toBe(before)
  })

  it('Take says "Hold still…" and is disabled while the full photo is taken, in both looks', async () => {
    for (const skin of ['classic', 'studio'] as const) {
      setSkin(skin)
      cam.live = true
      cam.ready = true
      cam.busy = false
      await render(null)
      expect(button('Take')?.disabled).toBe(false)
      await act(async () => root?.unmount())
      cam.busy = true
      await render(null)
      expect(button('Take')).toBeUndefined()
      expect(button('Hold still…')?.disabled).toBe(true)
      await act(async () => root?.unmount())
      root = null
    }
  })

  it('tap to focus only where the camera takes it, and above the Studio buttons', async () => {
    setSkin('studio')
    cam.live = true
    cam.ready = true
    await render(null)
    expect(el.querySelector('[data-testid="focus-tap"]')).toBeNull()
    await act(async () => root?.unmount())
    cam.focusable = true
    await render(null)
    const tap = el.querySelector('[data-testid="focus-tap"]') as HTMLElement
    expect(tap.className).toContain('bottom-[4.5rem]')
    await act(async () => tap.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 6 })))
    expect(cam.focusAt).toHaveBeenCalledWith(5, 6, expect.anything())
  })

  it('Classic: no focus layer at all where focus cannot be set (every iPhone and iPad)', async () => {
    cam.live = true
    cam.ready = true
    await render(null)
    expect(el.querySelector('[data-testid="focus-tap"]')).toBeNull()
  })
})
