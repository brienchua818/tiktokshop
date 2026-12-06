/** The build stamp on every screen (Brien, 6 Dec): its format, and that the build fixed it. */
import { describe, it, expect } from 'vitest'
import { BUILD, buildStamp, compactVersionLabel, isBuildInfo, shortCommit, versionLabel } from './version'

describe('build version', () => {
  it('reads the build time in Singapore time, day month hh:mm', () => {
    // 06:05 UTC is 14:05 in Singapore.
    expect(buildStamp('2026-12-06T06:05:00.000Z')).toBe('6 Dec 14:05')
    // Past 16:00 UTC is already the next day in Singapore.
    expect(buildStamp('2026-12-31T16:30:00.000Z')).toBe('1 Jan 00:30')
    // 24-hour clock, minutes padded.
    expect(buildStamp('2026-03-01T15:07:00.000Z')).toBe('1 Mar 23:07')
  })

  it('full form carries the commit, compact form only the time', () => {
    const info = { time: '2026-12-06T06:05:00.000Z', commit: 'f705a2a' }
    expect(versionLabel(info)).toBe('v6 Dec 14:05 · f705a2a')
    expect(compactVersionLabel(info)).toBe('6 Dec 14:05')
    expect(versionLabel({ time: '', commit: '' })).toBe('vunknown time · dev')
  })

  it('takes a short commit only from something shaped like one', () => {
    expect(shortCommit('F705A2A91c0ffee')).toBe('f705a2a')
    expect(shortCommit('  f705a2a\n')).toBe('f705a2a')
    expect(shortCommit('')).toBe('')
    expect(shortCommit(undefined)).toBe('')
    expect(shortCommit('main')).toBe('')
  })

  it('is stamped by the build (vite define), not left at its fallback', () => {
    // Which commit it should be is checked against git in tools/version-stamp.test.ts.
    expect(Number.isNaN(Date.parse(BUILD.time))).toBe(false)
    expect(versionLabel(BUILD)).toMatch(/^v\d{1,2} [A-Z][a-z]{2} \d{2}:\d{2} · ([0-9a-f]{7}|dev)$/)
  })

  it('recognises the version.json shape and nothing else', () => {
    expect(isBuildInfo({ time: 't', commit: 'c', label: 'x' })).toBe(true)
    expect(isBuildInfo(null)).toBe(false)
    expect(isBuildInfo({ time: 1, commit: 'c' })).toBe(false)
    expect(isBuildInfo('<!doctype html>')).toBe(false)
  })
})
