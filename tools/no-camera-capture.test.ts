/**
 * No photo library picker in the app forces the camera.
 *
 * Brien, 17 Oct, on an iPhone: "Photos" opened the camera. Its input carried
 * `capture="environment"`, which tells the phone to skip the photo library, and
 * iOS obeys it. Checked across every source file, because a second picker added
 * with the same attribute would break the same way on every iPhone.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SRC = 'src'

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sources(path, out)
    else if (/\.tsx$/.test(path) && !/\.test\.tsx$/.test(path)) out.push(path)
  }
  return out
}

describe('file pickers', () => {
  // Whole <input …/> elements, since an attribute sits on its own line.
  function inputs(): { where: string; tag: string }[] {
    const out: { where: string; tag: string }[] = []
    for (const file of sources(SRC)) {
      const text = readFileSync(file, 'utf8')
      for (const m of text.matchAll(/<input\b[\s\S]*?\/>/g)) {
        out.push({ where: `${file}:${text.slice(0, m.index).split('\n').length}`, tag: m[0] })
      }
    }
    return out
  }

  it('only a camera-only input sets capture, and every library picker leaves it off', () => {
    const all = inputs()
    expect(all.length).toBeGreaterThan(3)
    // A dedicated "Take photo" button may open the camera (Bulk Add, 29 Nov):
    // its input says so in its test id. Anything else, the photo library
    // picker above all, must not, or iOS skips the library.
    const bad = all
      .filter((i) => /\scapture[=\s/>]/.test(i.tag))
      .filter((i) => !/data-testid="[\w-]*camera-input"/.test(i.tag) || /\smultiple\b/.test(i.tag))
      .map((i) => i.where)
    expect(bad).toEqual([])
  })

  it('the single-listing Photos picker has no capture', () => {
    const lib = inputs().filter((i) => i.tag.includes('photo-library-input'))
    expect(lib).toHaveLength(1)
    expect(lib[0]?.tag).not.toMatch(/\scapture/)
  })
})
