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
  start: vi.fn(),
  stop: vi.fn(),
  shoot: vi.fn(async () => {}),
}))
vi.mock('./useCamera', () => ({
  useCamera: () => ({
    live: cam.live,
    ready: cam.ready,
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
  cam.start.mockReset()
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
