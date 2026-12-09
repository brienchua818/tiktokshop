// @vitest-environment node
/**
 * The Ads tab never names a TikTok address the phone could hand to the TikTok
 * app (www.tiktok.com, seller.tiktok.com/ulink, vm.tiktok.com, an app
 * scheme). Paid in the iOS app, Apple adds about 30%. Only the two web
 * payment hosts in src/ads/topup.ts may appear. Scans the source, so a new
 * link added anywhere under src/ads fails here with the file named.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The allowed hosts, written out here rather than imported: topup.ts is
 * browser code, and this list is what a reviewer approved, so a change to it
 * has to be made in two places on purpose.
 */
const ALLOWED = new Set(['ads.tiktok.com', 'business.tiktok.com'])
const allowed = (url: string) => {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && ALLOWED.has(u.hostname)
  } catch {
    return false
  }
}

function sources(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) sources(p, out)
    else if (/\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p)) out.push(p)
  }
  return out
}

describe('TikTok addresses in the Ads tab', () => {
  it('are only ads.tiktok.com or business.tiktok.com, and never an app scheme', () => {
    const files = sources('src/ads')
    expect(files.length).toBeGreaterThan(3)
    const bad: string[] = []
    for (const f of files) {
      const text = readFileSync(f, 'utf8')
      for (const m of text.matchAll(/[a-z][a-z0-9+.-]*:\/\/[^\s'"`)]*tiktok[^\s'"`)]*/gi)) {
        if (!allowed(m[0])) bad.push(`${f}: ${m[0]}`)
      }
      if (/snssdk|tiktok:\/\//i.test(text)) bad.push(`${f}: app scheme`)
    }
    expect(bad).toEqual([])
  })
})
