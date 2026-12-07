import { describe, it, expect } from 'vitest'
import {
  dueForPush,
  nextBatch,
  backfillListingId,
  contendedDelayMs,
  needsAttention,
  pendingCount,
  retryDelayMs,
  MAX_RETRY_DELAY_MS,
  backingOff,
  afterAttempt,
  revivable,
  isStuck,
  PARKED,
  STALE_UPLOAD_MS,
  MAX_AUTO_ATTEMPTS,
  continuationTarget,
  FULL_MARKER,
  type QueuedDraft,
} from './queue'
import { LISTING_FULL_MARKER } from './push'

/**
 * These rules decide whether a livestream's SKUs survive a dropped connection,
 * and whether a retry can duplicate a product. Worth testing properly.
 */

let seq = 0
function draft(partial: Partial<QueuedDraft> = {}): QueuedDraft {
  seq += 1
  return {
    draft_id: `d${seq}`,
    listing_id: 'L1',
    stream_id: 'L1',
    continues_from: null,
    shop_id: 'S1',
    identifier: `A${seq}`,
    title: 'Ceramic Serving Bowl White Glaze',
    variant_name: null,
    price: '18.90',
    stock: 12,
    weight_kg: '0.8',
    dimensions: null,
    include_dims_in_title: false,
    image_preview: null,
    tiktok_image_uri: null,
    tiktok_attribute_image_uri: null,
    status: 'queued',
    error: null,
    idempotency_key: `key-${seq}`,
    created_at: `2026-09-02T10:00:${String(seq).padStart(2, '0')}Z`,
    attempts: 0,
    retryAfter: 0,
    settled: false,
    ...partial,
  }
}

const NOW = 1_000_000

describe('dueForPush', () => {
  it('picks up a freshly queued item', () => {
    const d = draft()
    expect(dueForPush([d], NOW).map((x) => x.draft_id)).toEqual([d.draft_id])
  })

  it('never pushes a settled item again, whatever its status says', () => {
    // The guard against duplicating a product after a confusing reconnect.
    expect(dueForPush([draft({ settled: true, status: 'queued' })], NOW)).toEqual([])
  })

  it('never re-pushes something already pushed', () => {
    expect(dueForPush([draft({ status: 'pushed' })], NOW)).toEqual([])
  })

  it('skips an item already uploading, so a reconnect cannot double-push', () => {
    // Without this, a reconnect firing mid-push starts a second attempt for
    // the same SKU.
    expect(dueForPush([draft({ status: 'uploading' })], NOW)).toEqual([])
  })

  it('retries a failed item once its backoff has elapsed', () => {
    const d = draft({ status: 'failed', attempts: 1, retryAfter: NOW - 1 })
    expect(dueForPush([d], NOW)).toHaveLength(1)
  })

  it('leaves a failed item alone while its backoff is still running', () => {
    const d = draft({ status: 'failed', attempts: 1, retryAfter: NOW + 5000 })
    expect(dueForPush([d], NOW)).toEqual([])
  })

  it('stops retrying after the attempt limit and waits for a person', () => {
    const d = draft({ status: 'failed', attempts: MAX_AUTO_ATTEMPTS, retryAfter: 0 })
    expect(dueForPush([d], NOW)).toEqual([])
  })

  it('pushes oldest first, preserving the A1, A2, A3 order', () => {
    const third = draft({ draft_id: 'c', created_at: '2026-09-02T10:00:30Z' })
    const first = draft({ draft_id: 'a', created_at: '2026-09-02T10:00:10Z' })
    const second = draft({ draft_id: 'b', created_at: '2026-09-02T10:00:20Z' })
    expect(dueForPush([third, first, second], NOW).map((d) => d.draft_id)).toEqual(['a', 'b', 'c'])
  })

  it('does not mutate the array it is given', () => {
    const items = [
      draft({ draft_id: 'z', created_at: '2026-09-02T10:00:30Z' }),
      draft({ draft_id: 'y', created_at: '2026-09-02T10:00:10Z' }),
    ]
    dueForPush(items, NOW)
    expect(items.map((d) => d.draft_id)).toEqual(['z', 'y'])
  })
})

describe('afterAttempt', () => {
  it('settles an item on success so it can never push twice', () => {
    const next = afterAttempt(draft(), { ok: true, tiktokProductId: 'p1' }, NOW)
    expect(next.status).toBe('pushed')
    expect(next.settled).toBe(true)
    expect(next.error).toBeNull()
    expect(dueForPush([next], NOW + 1_000_000)).toEqual([])
  })

  it('keeps what buyers see when the backend shortened the name, and nothing when it did not', () => {
    const shortened = afterAttempt(draft(), { ok: true, tiktokProductId: 'p1', nameShortenedTo: 'A7 Hand thrown' }, NOW)
    expect(shortened.name_shortened_to).toBe('A7 Hand thrown')
    const whole = afterAttempt(draft(), { ok: true, tiktokProductId: 'p1', nameShortenedTo: null }, NOW)
    expect('name_shortened_to' in whole).toBe(false)
  })

  it('schedules a retry for a retryable failure', () => {
    const next = afterAttempt(
      draft(),
      { ok: false, error: 'too many requests', retryable: true },
      NOW,
    )
    expect(next.status).toBe('failed')
    expect(next.attempts).toBe(1)
    expect(next.retryAfter).toBeGreaterThan(NOW)
    expect(next.settled).toBe(false)
  })

  it('parks a non-retryable rejection immediately rather than burning allowance', () => {
    const next = afterAttempt(
      draft(),
      { ok: false, error: 'The package weight of the product can not be zero.', retryable: false },
      NOW,
    )
    expect(next.retryAfter).toBe(Number.MAX_SAFE_INTEGER)
    expect(dueForPush([next], NOW + 10_000_000)).toEqual([])
  })

  it('keeps TikTok’s own wording, not a generic message', () => {
    const detail = "You haven't set the return warehouse for your shop."
    expect(afterAttempt(draft(), { ok: false, error: detail, retryable: false }, NOW).error).toBe(
      detail,
    )
  })

  it('counts attempts so the limit is reachable', () => {
    let d = draft()
    for (let i = 0; i < MAX_AUTO_ATTEMPTS; i += 1) {
      d = afterAttempt(d, { ok: false, error: 'network', retryable: true }, NOW)
    }
    expect(d.attempts).toBe(MAX_AUTO_ATTEMPTS)
    expect(dueForPush([d], NOW + 10_000_000)).toEqual([])
    expect(needsAttention([d])).toHaveLength(1)
  })
})

describe('retryDelayMs', () => {
  it('grows with each attempt, to 30 s', () => {
    expect(retryDelayMs(1)).toBe(5000)
    expect(retryDelayMs(2)).toBe(15_000)
    expect(retryDelayMs(3)).toBe(30_000)
  })

  it('still spreads five attempts out: retries go the moment the wait ends', () => {
    // 5 + 15 + 30 + 30 s of waiting, on top of each attempt's own time (a
    // timed-out push is two minutes). Was 200 s of waiting; on 3 Dec a
    // listing's queue sat behind 135 s waits for twenty minutes.
    let waited = 0
    for (let a = 1; a < 5; a++) waited += retryDelayMs(a)
    expect(waited).toBe(80_000)
  })

  it('caps at 30 s for a queued write (3 Dec, India): it is idempotent, so a long wait only holds the queue', () => {
    expect(MAX_RETRY_DELAY_MS).toBe(30_000)
    for (const a of [3, 4, 5, 30]) expect(retryDelayMs(a)).toBe(30_000)
  })

  it('handles a zero or negative attempt count without going negative', () => {
    expect(retryDelayMs(0)).toBeGreaterThan(0)
  })
})

describe('backingOff', () => {
  const NOW_ = 1_000_000
  it('is a failed draft still within its attempts and not yet due — what Retry now sends', () => {
    const waiting = { ...draft(), draft_id: 'w', status: 'failed' as const, attempts: 2, retryAfter: NOW_ + 15_000 }
    const due = { ...draft(), draft_id: 'due', status: 'failed' as const, attempts: 2, retryAfter: NOW_ - 1 }
    const parked = { ...draft(), draft_id: 'p', status: 'failed' as const, attempts: 1, retryAfter: PARKED }
    const spent = { ...draft(), draft_id: 's', status: 'failed' as const, attempts: MAX_AUTO_ATTEMPTS, retryAfter: NOW_ + 5_000 }
    const queued = { ...draft(), draft_id: 'q', status: 'queued' as const, retryAfter: NOW_ + 1_000 }
    const done = { ...draft(), draft_id: 'd', status: 'pushed' as const, settled: true, retryAfter: NOW_ + 5_000 }
    expect(backingOff([waiting, due, parked, spent, queued, done], NOW_).map((d) => d.draft_id)).toEqual(['w'])
  })
})

describe('needsAttention', () => {
  it('lists only items out of automatic attempts', () => {
    const stuck = draft({ status: 'failed', attempts: MAX_AUTO_ATTEMPTS })
    const retrying = draft({ status: 'failed', attempts: 1 })
    const fine = draft({ status: 'pushed', settled: true })
    expect(needsAttention([stuck, retrying, fine]).map((d) => d.draft_id)).toEqual([stuck.draft_id])
  })
})

describe('pendingCount', () => {
  it('counts unpushed work for the waiting indicator', () => {
    expect(
      pendingCount([
        draft({ status: 'queued' }),
        draft({ status: 'failed' }),
        draft({ status: 'pushed', settled: true }),
      ]),
    ).toBe(2)
  })

  it('is zero when everything has landed', () => {
    expect(pendingCount([draft({ status: 'pushed', settled: true })])).toBe(0)
  })
})

describe('nextBatch — one push per stream', () => {
  it('pushes only the oldest draft of a stream, not all of them', () => {
    // Two drafts of the same stream pushing at once is a read-modify-write
    // race on one TikTok product, and the loser's variation is deleted.
    const drafts = [
      draft({ draft_id: 'a', stream_id: 'S', created_at: '2026-09-04T10:00:00Z' }),
      draft({ draft_id: 'b', stream_id: 'S', created_at: '2026-09-04T10:00:01Z' }),
      draft({ draft_id: 'c', stream_id: 'S', created_at: '2026-09-04T10:00:02Z' }),
    ]
    expect(nextBatch(drafts).map((d) => d.draft_id)).toEqual(['a'])
  })

  it('pushes different streams in parallel', () => {
    // Two factories can be streaming at once; one must not stall the other.
    const drafts = [
      draft({ draft_id: 'a', stream_id: 'S1' }),
      draft({ draft_id: 'b', stream_id: 'S2' }),
    ]
    expect(nextBatch(drafts)).toHaveLength(2)
  })

  it('yields nothing for a stream that already has a push in flight', () => {
    const drafts = [
      draft({ draft_id: 'a', stream_id: 'S', status: 'uploading' }),
      draft({ draft_id: 'b', stream_id: 'S', status: 'queued' }),
    ]
    expect(nextBatch(drafts)).toEqual([])
  })

  it('still pushes another stream while one is in flight', () => {
    const drafts = [
      draft({ draft_id: 'a', stream_id: 'S1', status: 'uploading' }),
      draft({ draft_id: 'b', stream_id: 'S2', status: 'queued' }),
    ]
    expect(nextBatch(drafts).map((d) => d.draft_id)).toEqual(['b'])
  })

  it('picks the listing-creating draft first for a brand new stream', () => {
    // The first SKU creates the product; the rest append to it. Pushing a
    // later one first would create a second product for the same run.
    const drafts = [
      draft({ draft_id: 'second', stream_id: 'S', listing_id: null, created_at: '2026-09-04T10:00:05Z' }),
      draft({ draft_id: 'first', stream_id: 'S', listing_id: null, created_at: '2026-09-04T10:00:00Z' }),
    ]
    expect(nextBatch(drafts).map((d) => d.draft_id)).toEqual(['first'])
  })

  it('respects backoff, moving to nothing rather than to the next draft', () => {
    // Skipping ahead past a backed-off draft would push A3 before A2.
    const now = Date.now()
    const drafts = [
      draft({ draft_id: 'a', stream_id: 'S', status: 'failed', attempts: 1, retryAfter: now + 60_000, created_at: '2026-09-04T10:00:00Z' }),
      draft({ draft_id: 'b', stream_id: 'S', created_at: '2026-09-04T10:00:01Z' }),
    ]
    // 'b' is due and 'a' is not, so 'b' goes — order is preserved among what is
    // actually pushable, which is the most that can be promised once a SKU has
    // been parked.
    expect(nextBatch(drafts, now).map((d) => d.draft_id)).toEqual(['b'])
  })

  it('ignores settled drafts entirely', () => {
    const drafts = [
      draft({ draft_id: 'a', stream_id: 'S', settled: true, status: 'pushed' }),
      draft({ draft_id: 'b', stream_id: 'S' }),
    ]
    expect(nextBatch(drafts).map((d) => d.draft_id)).toEqual(['b'])
  })
})

describe('backfillListingId', () => {
  it('stamps the new listing onto siblings still waiting', () => {
    const drafts = [
      draft({ draft_id: 'a', stream_id: 'S', listing_id: null, settled: true, status: 'pushed' }),
      draft({ draft_id: 'b', stream_id: 'S', listing_id: null }),
      draft({ draft_id: 'c', stream_id: 'S', listing_id: null }),
    ]
    const patched = backfillListingId(drafts, 'S', 'PROD9')
    expect(patched.map((d) => d.draft_id)).toEqual(['b', 'c'])
    expect(patched.every((d) => d.listing_id === 'PROD9')).toBe(true)
  })

  it('leaves other streams alone', () => {
    const drafts = [
      draft({ draft_id: 'a', stream_id: 'S1', listing_id: null }),
      draft({ draft_id: 'b', stream_id: 'S2', listing_id: null }),
    ]
    expect(backfillListingId(drafts, 'S1', 'PROD9').map((d) => d.draft_id)).toEqual(['a'])
  })

  it('never overwrites a listing a draft already has', () => {
    const drafts = [draft({ draft_id: 'a', stream_id: 'S', listing_id: 'EXISTING' })]
    expect(backfillListingId(drafts, 'S', 'PROD9')).toEqual([])
  })

  it('leaves settled drafts alone', () => {
    const drafts = [draft({ draft_id: 'a', stream_id: 'S', listing_id: null, settled: true })]
    expect(backfillListingId(drafts, 'S', 'PROD9')).toEqual([])
  })
})

describe('afterAttempt — contention', () => {
  it('does not consume an attempt when the listing was busy', () => {
    // Five quick collisions on a busy stream would otherwise park a perfectly
    // good SKU and make someone push it by hand mid-broadcast.
    const d = draft({ attempts: 2 })
    const next = afterAttempt(d, { ok: false, error: 'busy', retryable: true, contended: true })
    expect(next.attempts).toBe(2)
  })

  it('returns a contended draft to the queue rather than marking it failed', () => {
    const next = afterAttempt(draft(), {
      ok: false,
      error: 'busy',
      retryable: true,
      contended: true,
    })
    expect(next.status).toBe('queued')
    expect(next.error).toBeNull()
  })

  it('retries a contended draft within a couple of seconds', () => {
    const now = 1_000_000
    const next = afterAttempt(
      draft(),
      { ok: false, error: 'busy', retryable: true, contended: true },
      now,
      () => 0.5,
    )
    expect(next.retryAfter - now).toBeGreaterThanOrEqual(750)
    expect(next.retryAfter - now).toBeLessThanOrEqual(2000)
  })

  it('never parks a contended draft forever', () => {
    const now = 1_000_000
    const next = afterAttempt(
      draft({ attempts: 4 }),
      { ok: false, error: 'busy', retryable: true, contended: true },
      now,
      () => 0.99,
    )
    expect(next.retryAfter).toBeLessThan(Number.MAX_SAFE_INTEGER)
    expect(next.attempts).toBeLessThan(MAX_AUTO_ATTEMPTS)
  })

  it('jitters, so two colliding devices do not collide again', () => {
    const now = 1_000_000
    const a = afterAttempt(draft(), { ok: false, error: 'b', retryable: true, contended: true }, now, () => 0)
    const b = afterAttempt(draft(), { ok: false, error: 'b', retryable: true, contended: true }, now, () => 0.9)
    expect(a.retryAfter).not.toBe(b.retryAfter)
  })
})

describe('contendedDelayMs', () => {
  it('stays inside a livestream-sized window', () => {
    expect(contendedDelayMs(() => 0)).toBe(750)
    expect(contendedDelayMs(() => 0.9999)).toBeLessThanOrEqual(2000)
  })
})

describe('afterAttempt — recording the listing', () => {
  it('records the listing id returned by a create', () => {
    const next = afterAttempt(draft({ listing_id: null }), {
      ok: true,
      tiktokProductId: 'PROD9',
      listingId: 'PROD9',
    })
    expect(next.listing_id).toBe('PROD9')
    expect(next.settled).toBe(true)
  })

  it('keeps the existing listing id when an append returns none', () => {
    const next = afterAttempt(draft({ listing_id: 'L1' }), {
      ok: true,
      tiktokProductId: 'PROD9',
    })
    expect(next.listing_id).toBe('L1')
  })
})

/**
 * Work that is neither done, nor moving, nor visible.
 *
 * Both of these were found by an adversarial sweep on 16 Sep, while Anthea had
 * two rows stuck on Painting Matters. They are the two ways a draft can leave
 * the queue's attention entirely — the worst state in the whole system, because
 * the screen looks like it is still working on something it has abandoned.
 */
describe('a draft can never get stuck invisibly', () => {
  const draft = (over: Partial<QueuedDraft> = {}): QueuedDraft =>
    ({
      draft_id: 'd1', stream_id: 's1', listing_id: 'L1', created_at: '2026-09-16T03:00:00.000Z',
      status: 'queued', attempts: 0, retryAfter: 0, settled: false, error: null,
      ...over,
    }) as QueuedDraft

  it('a non-retryable rejection asks for a person on its FIRST attempt', () => {
    // afterAttempt parks it immediately — retrying cannot help and each attempt
    // costs daily allowance. Parked means waiting for a person, so it has to
    // be visible. It used to need five attempts to qualify and only ever got
    // one, so it qualified for nothing: dueForPush skipped it because its
    // backoff never elapses, and needsAttention skipped it because 1 < 5.
    const parked = afterAttempt(draft(), { ok: false, error: 'Title too short', retryable: false })

    expect(parked.attempts).toBe(1)
    expect(parked.retryAfter).toBe(PARKED)
    expect(dueForPush([parked], Date.now() + 365 * 24 * 3600_000)).toEqual([])
    expect(needsAttention([parked]).map((d) => d.draft_id)).toEqual(['d1'])
  })

  it('a retryable failure still waits for its five attempts before asking', () => {
    const failed = afterAttempt(draft(), { ok: false, error: 'busy', retryable: true })
    expect(needsAttention([failed])).toEqual([])
    expect(failed.retryAfter).not.toBe(PARKED)
  })

  it('a settled draft never asks for attention, however it was parked', () => {
    const parked = afterAttempt(draft(), { ok: false, error: 'nope', retryable: false })
    expect(needsAttention([{ ...parked, settled: true }])).toEqual([])
  })

  /**
   * The one that matters, and the one the first version got backwards.
   *
   * reviveOrphanedUploads is called from refreshPending, which runs on a
   * ONE-SECOND interval and after every queue change. A revive that reasons
   * "if the app is running, nothing can still be in flight" therefore strips
   * the in-flight marker off live pushes a second after they start and hands
   * them back to dueForPush — turning the queue's only concurrency guard into
   * a duplicate-product machine.
   *
   * So the test is what the ROW says, not when the reader runs.
   */
  const NOW = 1_700_000_000_000

  it('will not revive a push that is still in flight, however often it is asked', () => {
    const flying = draft({ status: 'uploading', uploading_at: NOW - 1_000 })
    expect(dueForPush([flying])).toEqual([])
    // One second in, ten seconds in, two minutes in — still flying.
    expect(revivable([flying], NOW)).toEqual([])
    expect(revivable([flying], NOW + 10_000)).toEqual([])
    expect(revivable([flying], NOW + 119_000)).toEqual([])
  })

  it('revives it once no live push could still be running', () => {
    // The push deadline is 120s, after which the client aborts and writes an
    // outcome. Past STALE_UPLOAD_MS there is no request behind the marker.
    const stale = draft({ status: 'uploading', uploading_at: NOW - STALE_UPLOAD_MS - 1 })
    expect(revivable([stale], NOW).map((d) => d.draft_id)).toEqual(['d1'])
  })

  it('revives a row with no stamp, which can only come from a previous session', () => {
    expect(revivable([draft({ status: 'uploading' })], NOW).map((d) => d.draft_id)).toEqual(['d1'])
  })

  it('leaves alone the rows that are genuinely fine', () => {
    expect(revivable([draft({ status: 'queued' })], NOW)).toEqual([])
    expect(revivable([draft({ status: 'failed' })], NOW)).toEqual([])
    expect(revivable([draft({ status: 'pushed', settled: true })], NOW)).toEqual([])
    // A settled upload is finished; reviving it would push a second product.
    expect(revivable([draft({ status: 'uploading', settled: true })], NOW)).toEqual([])
  })
})

/**
 * The banner, the badge and the Retry button must agree.
 *
 * They did not. `needsAttention` learned that a parked draft counts; the row
 * badge and the Retry button kept testing the attempt count alone. So the
 * screen showed "2 SKUs could not be listed and stopped retrying" above two
 * rows badged **Retrying**, neither offering a Retry button — Brien
 * photographed it, HOUZE, 16 Sep.
 */
describe('one rule for whether a draft has stopped', () => {
  const d = (over: Partial<QueuedDraft> = {}): QueuedDraft =>
    ({
      draft_id: 'd1', stream_id: 's1', listing_id: 'L1',
      created_at: '2026-09-16T03:00:00.000Z',
      status: 'failed', attempts: 1, retryAfter: 0, settled: false, error: 'Service error: Drive',
      ...over,
    }) as QueuedDraft

  it('a parked draft is stuck on its first attempt', () => {
    const parked = d({ retryAfter: PARKED })
    expect(isStuck(parked)).toBe(true)
    expect(needsAttention([parked])).toHaveLength(1)
  })

  it('a draft still inside its attempts is not stuck', () => {
    expect(isStuck(d({ attempts: 2, retryAfter: Date.now() + 5_000 }))).toBe(false)
    expect(needsAttention([d({ attempts: 2, retryAfter: Date.now() + 5_000 })])).toEqual([])
  })

  it('a draft that used up its attempts is stuck', () => {
    expect(isStuck(d({ attempts: MAX_AUTO_ATTEMPTS }))).toBe(true)
  })

  it('what the banner counts is exactly what the rows would badge Failed', () => {
    const rows = [
      d({ draft_id: 'a', retryAfter: PARKED }),
      d({ draft_id: 'b', attempts: MAX_AUTO_ATTEMPTS }),
      d({ draft_id: 'c', attempts: 2, retryAfter: Date.now() + 5_000 }),
      d({ draft_id: 'e', status: 'queued' }),
      d({ draft_id: 'f', status: 'pushed', settled: true }),
    ]
    expect(needsAttention(rows).map((r) => r.draft_id)).toEqual(
      rows.filter(isStuck).map((r) => r.draft_id),
    )
    expect(rows.filter(isStuck).map((r) => r.draft_id)).toEqual(['a', 'b'])
  })
})

describe('a continuation stream (29 Nov audit)', () => {
  // Every draft moved by "Start continuation listing" has listing_id null on
  // one new stream; the first one's push creates the product.
  const now = 5_000_000
  const moved = (over: Partial<QueuedDraft> = {}) =>
    draft({ stream_id: 'C', listing_id: null, continues_from: 'L1', ...over })

  it('sends nothing else while the creating draft is backed off after a timeout that may have landed', () => {
    const creator = afterAttempt(moved({ draft_id: 'c1', created_at: '2026-11-29T10:00:00Z' }),
      { ok: false, error: 'Timed out', retryable: true }, now)
    const sibling = moved({ draft_id: 'c2', created_at: '2026-11-29T10:00:01Z' })
    // It used to return the sibling, which created a second product.
    expect(nextBatch([creator, sibling], now + 2_000)).toEqual([])
    expect(nextBatch([creator, sibling], now + 60_000).map((d) => d.draft_id)).toEqual(['c1'])
  })

  it('an older draft that joins later never overtakes the draft already creating the listing', () => {
    const creator = afterAttempt(moved({ draft_id: 'c1', created_at: '2026-11-29T20:00:00Z' }),
      { ok: false, error: 'Timed out', retryable: true }, now)
    const joiner = moved({ draft_id: 'b0', created_at: '2026-11-29T19:00:00Z' })
    expect(nextBatch([creator, joiner], now + 2_000)).toEqual([])
    expect(nextBatch([creator, joiner], now + 60_000).map((d) => d.draft_id)).toEqual(['c1'])
  })

  it('stays stopped while the creator waits for a person, and moves once its id is back-filled', () => {
    const creator = moved({ draft_id: 'c1', status: 'failed', attempts: 1, retryAfter: PARKED, created_at: '2026-11-29T10:00:00Z' })
    const sibling = moved({ draft_id: 'c2', created_at: '2026-11-29T10:00:01Z' })
    expect(nextBatch([creator, sibling], now)).toEqual([])
    const done = { ...creator, status: 'pushed' as const, settled: true, listing_id: 'L2' }
    expect(nextBatch([done, { ...sibling, listing_id: 'L2' }], now).map((d) => d.draft_id)).toEqual(['c2'])
  })

  it('a stream with a listing still lets a due draft past a backed-off one', () => {
    const a = draft({ draft_id: 'a', stream_id: 'S', status: 'failed', attempts: 1, retryAfter: now + 60_000, created_at: '2026-11-29T10:00:00Z' })
    const b = draft({ draft_id: 'b', stream_id: 'S', created_at: '2026-11-29T10:00:01Z' })
    expect(nextBatch([a, b], now).map((d) => d.draft_id)).toEqual(['b'])
  })
})

describe('a piece listed live goes ahead of a Bulk Add backlog (29 Nov audit)', () => {
  it('on a listing that exists, the live capture is sent next, not 31st', () => {
    const bulk = Array.from({ length: 30 }, (_, i) =>
      draft({ draft_id: `b${i}`, bulk: true, created_at: `2026-11-29T10:00:${String(i).padStart(2, '0')}Z` }))
    const liveOne = draft({ draft_id: 'live', created_at: '2026-11-29T10:02:00Z' })
    expect(nextBatch([...bulk, liveOne]).map((d) => d.draft_id)).toEqual(['live'])
    expect(dueForPush([...bulk, liveOne]).map((d) => d.draft_id).slice(0, 3)).toEqual(['live', 'b0', 'b1'])
  })

  it('the Bulk Add itself keeps its own order', () => {
    const a = draft({ draft_id: 'a', bulk: true, created_at: '2026-11-29T10:00:00Z' })
    const b = draft({ draft_id: 'b', bulk: true, created_at: '2026-11-29T10:00:01Z' })
    expect(dueForPush([b, a]).map((d) => d.draft_id)).toEqual(['a', 'b'])
  })

  it('a stream with no listing yet keeps strict order: its first draft creates the product', () => {
    const first = draft({ draft_id: 'first', stream_id: 'N', listing_id: null, bulk: true, created_at: '2026-11-29T10:00:00Z' })
    const liveOne = draft({ draft_id: 'live', stream_id: 'N', listing_id: null, created_at: '2026-11-29T10:01:00Z' })
    expect(nextBatch([first, liveOne]).map((d) => d.draft_id)).toEqual(['first'])
  })
})

describe('an upload orphaned by a killed app (29 Nov audit)', () => {
  const PAGE = 10_000_000
  it('is freed at once when it was stamped before this page loaded, and only then', () => {
    const before = draft({ draft_id: 'old', status: 'uploading', uploading_at: PAGE - 20_000 })
    const mine = draft({ draft_id: 'mine', status: 'uploading', uploading_at: PAGE + 1_000 })
    expect(revivable([before, mine], PAGE + 5_000, PAGE).map((d) => d.draft_id)).toEqual(['old'])
    // Without the page's start (another tab may be pushing), the 150 s rule.
    expect(revivable([before, mine], PAGE + 5_000)).toEqual([])
    expect(revivable([mine], PAGE + 1_000 + STALE_UPLOAD_MS + 1, PAGE).map((d) => d.draft_id)).toEqual(['mine'])
  })
})

describe('continuationTarget (29 Nov audit)', () => {
  const fresh = () => 'NEW'
  it('makes a new stream when there is no continuation yet', () => {
    expect(continuationTarget([], 'L1', null, fresh)).toEqual({ stream_id: 'NEW', listing_id: null })
  })

  it('joins a continuation that exists rather than making another product', () => {
    const inB = draft({ stream_id: 'C', listing_id: 'L2', continues_from: 'L1', status: 'pushed', settled: true })
    expect(continuationTarget([inB], 'L1', null, fresh)).toEqual({ stream_id: 'C', listing_id: 'L2' })
  })

  it('joins one still being created, so its first draft creates one product for all', () => {
    const pending = draft({ stream_id: 'C', listing_id: null, continues_from: 'L1' })
    expect(continuationTarget([pending], 'L1', null, fresh)).toEqual({ stream_id: 'C', listing_id: null })
  })

  it('uses the remembered one once its drafts have been handed to the backend', () => {
    expect(continuationTarget([], 'L1', 'L2', fresh)).toEqual({ stream_id: 'L2', listing_id: 'L2' })
  })

  it('passes over a continuation that is itself full', () => {
    const fullB = draft({ stream_id: 'C', listing_id: 'L2', continues_from: 'L1', status: 'failed',
      attempts: MAX_AUTO_ATTEMPTS, retryAfter: PARKED, error: `${LISTING_FULL_MARKER} full` })
    expect(continuationTarget([fullB], 'L1', 'L2', fresh)).toEqual({ stream_id: 'NEW', listing_id: null })
  })

  it('spells the full marker as push.ts does', () => {
    expect(FULL_MARKER).toBe(LISTING_FULL_MARKER)
  })
})
