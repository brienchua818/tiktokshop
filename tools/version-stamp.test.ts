/**
 * The version on every screen names the commit the build was made from
 * (Brien, 6 Dec): Netlify's COMMIT_REF, else git's HEAD, else "dev". Here,
 * because only Node can ask git; src/lib/version.test.ts checks the format.
 */
import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'
import { BUILD, shortCommit } from '../src/lib/version.ts'

describe('build stamp', () => {
  it('carries the commit this tree is at, and a build time from this run', () => {
    let head = ''
    try {
      head = execSync('git rev-parse --short=7 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
    } catch {
      /* no git: "dev" is the right answer */
    }
    expect(BUILD.commit).toBe(shortCommit(process.env.COMMIT_REF) || shortCommit(head) || 'dev')
    // Stamped when the config loaded, minutes ago at most, not a fixed value.
    expect(Math.abs(Date.now() - Date.parse(BUILD.time))).toBeLessThan(30 * 60_000)
  })
})
