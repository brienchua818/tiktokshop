// @vitest-environment happy-dom
/** The version on every screen, in both looks (Brien, 6 Dec). */
import { describe, it, expect, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import VersionLabel from './VersionLabel'
import About from '../more/About'
import { BUILD, versionLabel } from '../lib/version'
import type { Skin } from '../lib/skin'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let el: HTMLDivElement
afterEach(async () => {
  await act(async () => root.unmount())
  el.remove()
  document.documentElement.removeAttribute('data-skin')
})

async function mount(node: React.ReactNode) {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root.render(node))
}

describe('version label', () => {
  for (const skin of ['classic', 'studio'] as Skin[]) {
    it(`shows this build's version in ${skin}, pinned at the top and taking no taps`, async () => {
      // The attribute applySkin sets, without fetching Studio's font.
      if (skin === 'studio') document.documentElement.setAttribute('data-skin', 'studio')
      await mount(<VersionLabel />)
      const label = el.querySelector<HTMLElement>('[data-testid="app-version"]')!
      expect(label).not.toBeNull()
      expect(label.getAttribute('aria-label')).toBe(`Version ${versionLabel(BUILD)}`)
      expect(label.textContent).toContain(versionLabel(BUILD))
      const pinned = label.closest<HTMLElement>('.fixed')!
      expect(pinned.className).toContain('top-0')
      expect(pinned.className).toContain('pointer-events-none')
    })
  }

  it('shows the compact form on a narrow phone and the full form from 400 px', async () => {
    await mount(<VersionLabel build={{ time: '2026-12-06T06:05:00.000Z', commit: 'f705a2a' }} />)
    const [compact, full] = el.querySelectorAll('[data-testid="app-version"] > span')
    expect(compact!.textContent).toBe('6 Dec 14:05')
    expect(compact!.className).toContain('min-[400px]:hidden')
    expect(full!.textContent).toBe('v6 Dec 14:05 · f705a2a')
    expect(full!.className).toContain('hidden min-[400px]:inline')
  })

  it('is in More → About in full', async () => {
    await mount(
      <MemoryRouter>
        <About />
      </MemoryRouter>,
    )
    expect(el.querySelector('[data-testid="about-version"]')!.textContent).toBe(versionLabel(BUILD))
  })
})
