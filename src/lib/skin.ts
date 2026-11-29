import { useSyncExternalStore } from 'react'

/**
 * The display style: Classic or Studio.
 *
 * Brien, 29 Nov: "build this skin now, and let the user choose … sheerah can
 * use the old, i can use the new … we wont have to worry that the app may have
 * issues since we are keeping the old uxui". So Classic is the app exactly as
 * it was, and the default; Studio is the new look (graphite, one lime accent,
 * the photo first, labelled fields). Every Studio difference is either a CSS
 * override under `[data-skin='studio']` or a branch on `useSkin() === 'studio'`,
 * so a phone on Classic runs the same code paths as before.
 *
 * Per device, like the day/dark choice: the same person may want Studio on
 * their iPad and Classic on a borrowed phone.
 */
export type Skin = 'classic' | 'studio'

const KEY = 'tikshop.skin'
const FONT_ID = 'tikshop-studio-font'
const FONT_URL =
  'https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&family=Doto:wght@700;900&display=swap'

export function isSkin(value: unknown): value is Skin {
  return value === 'classic' || value === 'studio'
}

/** What this device chose; Classic when nothing was chosen. */
export function readSkin(): Skin {
  try {
    const stored = localStorage.getItem(KEY)
    return isSkin(stored) ? stored : 'classic'
  } catch {
    return 'classic'
  }
}

let current: Skin = typeof window === 'undefined' ? 'classic' : readSkin()
const listeners = new Set<() => void>()

/**
 * Paint the skin onto the document. Classic is the ABSENCE of the attribute,
 * so a page where this never runs is exactly the old app.
 */
export function applySkin(skin: Skin): void {
  const root = document.documentElement
  if (skin === 'studio') {
    root.setAttribute('data-skin', 'studio')
    // The font is only fetched for Studio. Offline, or blocked, the system
    // font stands in and nothing else changes.
    if (!document.getElementById(FONT_ID)) {
      const link = document.createElement('link')
      link.id = FONT_ID
      link.rel = 'stylesheet'
      link.href = FONT_URL
      document.head.appendChild(link)
    }
  } else {
    root.removeAttribute('data-skin')
  }
}

export function setSkin(skin: Skin): void {
  current = skin
  try {
    localStorage.setItem(KEY, skin)
  } catch {
    // Private mode: it holds for this visit.
  }
  applySkin(skin)
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The current skin, re-rendering when it changes. */
export function useSkin(): Skin {
  return useSyncExternalStore(subscribe, () => current, () => 'classic')
}
