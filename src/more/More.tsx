import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type DriveLinks } from '../lib/api'
import { sessionMsLeft } from '../lib/script-api'
import { resetDevice, unpushedCount } from '../offline/queue'
import type { SignedInUser } from '../types'
import Icon, { type IconName } from '../ui/Icon'
import type { ThemeChoice } from '../lib/theme'
import { setSkin, useSkin, type Skin } from '../lib/skin'
import { setAutoEnhance, useAutoEnhance, useEnhancePaused } from '../capture/autoEnhance'
import { useActiveTrip } from '../factory/ActiveTrip'

/**
 * Everything that is not listing or orders.
 *
 * It exists because the old two-row header carried Sign out next to the shop
 * picker, in the exact spot a right thumb lands — the most destructive control
 * in the app in the easiest place to hit by accident. Moving it here bought
 * back 52 px at the top of every screen and put a deliberate two taps in front
 * of signing out.
 */
export default function More({
  user,
  theme,
  onTheme,
  onSignOut,
}: {
  user: SignedInUser & { role?: string; admin?: boolean; links?: DriveLinks }
  theme: ThemeChoice
  onTheme: (choice: ThemeChoice) => void
  onSignOut: () => void
}) {
  const [links, setLinks] = useState<DriveLinks | null>(user.links ?? null)
  const [pendingUsers, setPendingUsers] = useState<number | null>(null)
  // The trip in force, on the Factories & trips row: seen before a live starts.
  const trip = useActiveTrip()

  // The links come with whoami, but a session restored from storage skipped
  // that response — so ask once rather than showing rows that go nowhere.
  useEffect(() => {
    if (links) return
    api
      .me()
      .then((me) => setLinks(me.links ?? null))
      .catch(() => setLinks(null))
  }, [links])

  // The count on the Users row. Admins only: the backend refuses the rest,
  // and a badge nobody can act on is noise.
  useEffect(() => {
    if (!user.admin) return
    api
      .users()
      .then((rows) => setPendingUsers(rows.filter((r) => r.role === 'pending').length))
      .catch(() => setPendingUsers(null))
  }, [user.admin])

  const sessionHours = Math.floor(sessionMsLeft() / 3_600_000)
  const sessionNote =
    sessionMsLeft() > 0
      ? `${user.email} · signed in for ${sessionHours > 0 ? `another ${sessionHours}h` : 'less than an hour'}`
      : user.email

  return (
    <div className="space-y-3">
      <section className="bg-raised border border-line2 rounded-xl p-3 space-y-2.5">
        <p className="text-xs font-semibold tracking-wide text-muted uppercase">Appearance</p>
        <div className="flex gap-1 p-1 rounded-xl bg-sunken border border-line2" role="group" aria-label="Appearance">
          <ThemeButton current={theme} value="auto" label="Auto" icon="auto" onPick={onTheme} />
          <ThemeButton current={theme} value="day" label="Day" icon="sun" onPick={onTheme} />
          <ThemeButton current={theme} value="dark" label="Dark" icon="moon" onPick={onTheme} />
        </div>
        <p className="text-xs text-faint">
          Auto follows the phone. Day for a bright factory floor, dark for the evening stream.
          Remembered on this device.
        </p>
      </section>

      <DisplayStyle />

      <AutoEnhance />

      <section className="bg-raised border border-line2 rounded-xl overflow-hidden divide-y divide-hair">
        {user.admin && (
          <Row
            to="/more/users"
            icon="users"
            label="Users"
            detail={
              pendingUsers === null
                ? 'Approve, block or remove access'
                : pendingUsers > 0
                  ? `${pendingUsers} waiting for approval`
                  : 'Everyone is approved'
            }
            badge={pendingUsers ?? 0}
          />
        )}
        {/* Factory trips (9 Dec): each trip's letters and the factory locked
            onto each listing. Everyone sees it; only admins change it. */}
        <Row
          to="/more/factories"
          icon="tag"
          label="Factories & trips"
          detail={trip.known ? (trip.name ? `Active trip: ${trip.name}` : 'No trip is active') : "Each trip's letters, and every listing's factory"}
        />
        {links && (
          <>
            <Row href={links.sheet} icon="sheet" label="Data sheet" detail="Listings, SKUs, orders and the log" />
            <Row href={links.exports} icon="download" label="Exports folder" detail="Every purchase order, by date" />
            <Row href={links.photos} icon="image" label="Product photos" detail="Every photo taken in the app" />
          </>
        )}
        <Row to="/more/about" icon="info" label="About and error codes" detail="What a TS- code means, and what to do" />
      </section>

      <ResetDevice />

      <section className="bg-raised border border-line2 rounded-xl overflow-hidden">
        <button
          onClick={onSignOut}
          className="w-full flex items-center gap-3 px-3 h-14 text-left active:bg-chip"
        >
          <Icon name="sign-out" className="text-muted" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm text-fg">Sign out</span>
            <span className="block text-xs text-faint truncate">{sessionNote}</span>
          </span>
        </button>
      </section>
    </div>
  )
}

/**
 * Clear this phone's local state.
 *
 * A last resort, and said so on the button. Drafts are handed to the backend
 * as soon as it holds the record, so a phone should no longer accumulate
 * anything worth clearing — this is for the case where one has anyway, and the
 * alternative is reinstalling the app in the middle of a factory floor.
 *
 * Two taps, and it refuses outright while anything is unpushed: those drafts
 * are the only copy in existence, and losing one loses a SKU somebody said out
 * loud on air. That refusal is the point of the button having a screen at all.
 */
function ResetDevice() {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [unpushed, setUnpushed] = useState<number | null>(null)

  useEffect(() => {
    if (!asking) return
    void unpushedCount().then(setUnpushed).catch(() => setUnpushed(null))
  }, [asking])

  async function run() {
    setBusy(true)
    setError('')
    try {
      const { cleared } = await resetDevice()
      setResult(
        cleared === 0
          ? 'Nothing to clear — this phone was already reading from the backend.'
          : `Cleared ${cleared} finished SKU${cleared === 1 ? '' : 's'}. The listing now comes from the backend.`,
      )
      setAsking(false)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="bg-raised border border-line2 rounded-xl overflow-hidden">
      {!asking ? (
        <button
          onClick={() => {
            setAsking(true)
            setResult('')
            setError('')
          }}
          className="w-full flex items-center gap-3 px-3 h-14 text-left active:bg-chip"
        >
          <Icon name="refresh" className="text-muted" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm text-fg">Reset this device</span>
            <span className="block text-xs text-faint truncate">
              {result || 'Clear what this phone remembers and read the listing fresh'}
            </span>
          </span>
        </button>
      ) : (
        <div className="p-3 space-y-2.5">
          <p className="text-sm text-fg">Clear this phone&rsquo;s local copy?</p>
          <p className="text-xs text-faint">
            Nothing on TikTok changes, and nothing in the Sheet changes. The listing is read again
            from the backend afterwards.
          </p>
          {unpushed !== null && unpushed > 0 && (
            <p className="text-xs text-warn bg-warn-tint border border-warn-line rounded-lg px-3 py-2">
              {unpushed} SKU{unpushed === 1 ? '' : 's'} on this phone {unpushed === 1 ? 'has' : 'have'} not
              reached TikTok yet, so this will refuse. Let the queue finish first.
            </p>
          )}
          {error && (
            <p className="text-xs text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2">{error}</p>
          )}
          <div className="flex gap-2">
            <button
              onClick={() => setAsking(false)}
              className="flex-1 min-h-11 rounded-lg border border-line text-sm text-fg2"
            >
              Cancel
            </button>
            <button
              onClick={() => void run()}
              disabled={busy}
              className="flex-1 min-h-11 rounded-lg bg-bad/90 hover:bg-bad disabled:opacity-50 text-sm text-white"
            >
              {busy ? 'Clearing\u2026' : 'Clear'}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

/**
 * Classic or Studio, per device (Brien, 29 Nov). Classic is the app as it was
 * and stays the default; Studio is the new look. Both do exactly the same
 * things, so switching back is always safe.
 */
function DisplayStyle() {
  const skin = useSkin()
  const pick = (s: Skin) => () => setSkin(s)
  const style = (s: Skin) =>
    `flex-1 min-h-10 rounded-lg flex flex-col items-center justify-center px-2 py-1.5 text-sm ${
      skin === s ? 'bg-raised border border-line text-fg font-semibold' : 'text-faint'
    }`
  return (
    <section className="bg-raised border border-line2 rounded-xl p-3 space-y-2.5">
      <p className="text-xs font-semibold tracking-wide text-muted uppercase">Display style</p>
      <div className="flex gap-1 p-1 rounded-xl bg-sunken border border-line2" role="group" aria-label="Display style">
        <button onClick={pick('classic')} aria-pressed={skin === 'classic'} className={style('classic')}>
          Classic
        </button>
        <button onClick={pick('studio')} aria-pressed={skin === 'studio'} className={style('studio')}>
          Studio
        </button>
      </div>
      <p className="text-xs text-faint">
        Classic is the app as you know it. Studio is the new look: the photo first, labelled fields,
        clearer stock and sales. Same features either way. Remembered on this device.
      </p>
    </section>
  )
}

/**
 * Auto-enhance, per device, on unless turned off (Brien, 6 Dec: photos
 * brighter and cleaner without slowing a listing). It applies to photos taken
 * or picked from now on; one already taken stays as it was.
 */
function AutoEnhance() {
  const on = useAutoEnhance()
  const paused = useEnhancePaused()
  const style = (selected: boolean) =>
    `flex-1 min-h-10 rounded-lg flex items-center justify-center px-2 py-1.5 text-sm ${
      selected ? 'bg-raised border border-line text-fg font-semibold' : 'text-faint'
    }`
  return (
    <section className="bg-raised border border-line2 rounded-xl p-3 space-y-2.5">
      <p className="text-xs font-semibold tracking-wide text-muted uppercase">Auto-enhance photos</p>
      <div className="flex gap-1 p-1 rounded-xl bg-sunken border border-line2" role="group" aria-label="Auto-enhance photos">
        <button onClick={() => setAutoEnhance(true)} aria-pressed={on} className={style(on)}>
          On
        </button>
        <button onClick={() => setAutoEnhance(false)} aria-pressed={!on} className={style(!on)}>
          Off
        </button>
      </div>
      <p className="text-xs text-faint">
        Brighter whites, truer colour and a little more depth, done on this device before upload, so
        listing is no slower. Photos taken from now on. Remembered on this device.
      </p>
      {on && paused && (
        <p className="text-xs text-warn" role="status">
          Paused for now: this phone took too long to enhance. Photos are saved as taken until the app is
          opened again.
        </p>
      )}
    </section>
  )
}

function ThemeButton({
  current,
  value,
  label,
  icon,
  onPick,
}: {
  current: ThemeChoice
  value: ThemeChoice
  label: string
  icon: IconName
  onPick: (choice: ThemeChoice) => void
}) {
  const on = current === value
  return (
    <button
      onClick={() => onPick(value)}
      aria-pressed={on}
      className={`flex-1 min-h-10 rounded-lg flex items-center justify-center gap-1.5 text-sm ${
        on ? 'bg-raised border border-line text-fg font-semibold' : 'text-faint'
      }`}
    >
      <Icon name={icon} size={18} />
      {label}
    </button>
  )
}

/**
 * One settings row. Either goes somewhere in the app (`to`) or opens something
 * in Drive (`href`) — never neither, so there is no row that does nothing.
 */
function Row({
  to,
  href,
  icon,
  label,
  detail,
  badge = 0,
}: {
  to?: string
  href?: string
  icon: IconName
  label: string
  detail: string
  badge?: number
}) {
  const inner = (
    <>
      <Icon name={icon} className="text-muted" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-fg">{label}</span>
        <span className="block text-xs text-faint truncate">{detail}</span>
      </span>
      {badge > 0 && <span className="text-xs font-semibold text-warn">{badge}</span>}
      <Icon name="chevron-right" size={16} className="text-ghost" />
    </>
  )
  const shell = 'flex items-center gap-3 px-3 h-14 active:bg-chip'
  if (to) {
    return (
      <Link to={to} className={shell}>
        {inner}
      </Link>
    )
  }
  return (
    <a href={href} target="_blank" rel="noreferrer" className={shell}>
      {inner}
    </a>
  )
}
