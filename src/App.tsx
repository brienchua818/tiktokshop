import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { ApiError, api, SignedOutMeanwhile, type Me } from './lib/api'
import { getSessionToken, hasCredential, hasLiveSession, sessionMsLeft, setIdToken, setSessionToken } from './lib/script-api'
import { forgetBoot, readBoot, rememberMe, rememberShops } from './lib/boot-cache'
import { forgetAccount } from './auth/google'
import { useOnlineStatus } from './hooks/useOnlineStatus'
import { allDrafts, needsAttention, onDraftsWritten, pendingCount, reviveOrphanedUploads } from './offline/queue'
import { onQueueChange, startQueueRunner } from './offline/runner'
import type { Shop, SignedInUser } from './types'
import SignIn from './auth/SignIn'
import LiveListing from './live-listing/LiveListing'
import Orders from './orders/Orders'
import LivePill from './live-sales/LivePill'
import More from './more/More'
import Users from './more/Users'
import FactoryTrips from './more/FactoryTrips'
import { AdminContext } from './lib/admin'
import About from './more/About'
import Profit from './profit/Profit'
import Prices from './prices/Prices'
import Icon, { type IconName } from './ui/Icon'
import ErrorBoundary from './ui/ErrorBoundary'
import { apply, readChoice, resolve, store, systemPrefersDark, watchSystem, type ThemeChoice } from './lib/theme'
import { useAppUpdate } from './lib/pwa'
import VersionLabel from './ui/VersionLabel'
import { BUILD, compactVersionLabel, isBuildInfo, type BuildInfo } from './lib/version'
import { useTopRefresh } from './lib/top-refresh'
import { CheckedAge } from './ui/CheckedAge'
import { useSkin } from './lib/skin'
import { ADS_ON } from './ads/flag'
import { adsTabVisible } from './ads/access'

/**
 * The Ads tab (GMV Max prototype, 6 Dec): fetched only when the tab is opened
 * (and not precached: vite.config), so Classic and non-admins never download
 * it. With the flag off there is no import at all, so it is not even built.
 */
const Ads = ADS_ON ? lazy(() => import('./ads/Ads')) : null

/** How often the header re-reads the queue when nothing has said it changed. */
const QUEUE_FALLBACK_POLL_MS = 10_000

/** Check in again once the session has less than this left. */
const SESSION_RENEW_MS = 2 * 3600_000
/** And no more often than this while it does. */
const SESSION_RENEW_GAP_MS = 10 * 60_000

export default function App() {
  const [user, setUser] = useState<SignedInUser | null>(null)
  const [checkingSession, setCheckingSession] = useState(true)
  const [shops, setShops] = useState<Shop[]>([])
  /** True while the shop list on screen came from memory, not the backend. */
  const shopsFromMemory = useRef(false)
  /** Why the shop list could not be read, if it could not. */
  const [shopsError, setShopsError] = useState('')
  /** Bumped to ask again after a failure, without a full reload. */
  const [shopsReload, setShopsReload] = useState(0)
  const [shopId, setShopId] = useState<string | null>(null)
  const [pending, setPending] = useState(0)
  /** Of those, the ones that stopped and need a person (refused, or out of tries). */
  const [stuck, setStuck] = useState(0)
  const [theme, setTheme] = useState<ThemeChoice>(readChoice)
  const skin = useSkin()
  const online = useOnlineStatus()
  // Leaving a screen that failed to draw tries the next one afresh.
  const { pathname } = useLocation()

  /**
   * Paint the palette, and keep following the phone while the choice is auto.
   *
   * `systemTick` exists only to re-run this when the phone flips at sunset:
   * matchMedia has no React binding, so the listener bumps a counter and the
   * effect below does the work.
   */
  const [systemTick, setSystemTick] = useState(0)
  useEffect(() => watchSystem(() => setSystemTick((n) => n + 1)), [])
  useEffect(() => {
    apply(resolve(theme, systemPrefersDark()))
  }, [theme, systemTick])

  const chooseTheme = useCallback((choice: ThemeChoice) => {
    setTheme(choice)
    store(choice)
  }, [])

  // A token kept from an earlier visit may still be good. Ask the backend
  // rather than trusting it: only the backend knows whether the account is
  // still approved, and an unapproved one must land on the sign-in screen with
  // its explanation, not inside the app with everything failing.
  useEffect(() => {
    // A backend session from earlier today, or a Google token from this tab —
    // either is enough to ask. The session is the one that makes reopening the
    // app during a stream silent rather than a sign-in screen.
    if (!hasCredential()) {
      setCheckingSession(false)
      return
    }

    /**
     * Open on what we remembered, and ask the backend behind it.
     *
     * This call used to gate the whole app. It pays the Apps Script floor
     * (1.5s at best, 8-31s when Google is slow) plus a Users-tab read, and it
     * sat in front of `shops`, which sat in front of the listing screen — three
     * waits in a row that Brien timed at a minute. On a phone signed in earlier
     * today the answer is almost always what it was, so the app opens on that
     * immediately and corrects itself if the backend says otherwise.
     *
     * Only with a LIVE backend session: a bare Google token has not been
     * checked against the allowlist yet, so that path still waits. See
     * boot-cache.ts for why a remembered role cannot grant anything.
     */
    const remembered = hasLiveSession() ? readBoot(getSessionToken()) : null
    if (remembered?.me) {
      setUser(remembered.me)
      if (remembered.shops) {
        setShops(remembered.shops)
        shopsFromMemory.current = true
        // The selected shop too, or the listing screen would still sit waiting
        // for the network to say which shop to open.
        const last = localStorage.getItem('tikshop.shop')
        const pick = remembered.shops.find((x) => x.shop_id === last) ?? remembered.shops[0]
        setShopId(pick?.shop_id ?? null)
      }
      setCheckingSession(false)
    }

    api
      .me()
      .then((me) => {
        rememberMe(getSessionToken(), me)
        setUser(me.approved ? me : null)
      })
      .catch((e: unknown) => {
        // Asked for by whoever signed out since. Nothing of theirs may land.
        if (e instanceof SignedOutMeanwhile) return
        /**
         * Only sign out when the credential is actually dead.
         *
         * This used to drop both credentials on ANY failure, which made a
         * slow morning indistinguishable from a revoked account: one request
         * exceeding its deadline on factory wifi, and the whole team was back
         * at the sign-in screen with a good 14-hour session thrown away.
         * That is Brien's "the app seems to time out after being used for a
         * while, forcing us to log in again".
         *
         * A timeout, a dropped connection or a backend that is merely
         * misconfigured leaves the session intact, so it is kept and the app
         * asks again on the next action. `isCredentialDead` is the narrow
         * question, and only the backend's own code can answer it.
         */
        if (e instanceof ApiError && e.isCredentialDead) {
          setIdToken(null)
          setSessionToken(null)
          forgetBoot()
          setUser(null)
          return
        }
        /**
         * A slow or failed check does not sign out a phone that opened on a
         * remembered, still-live session. That is the whole point of opening
         * on it: the backend being slow is not evidence anything changed.
         * Without a remembered session there is nothing to show, so it falls
         * back to the sign-in screen as before.
         */
        if (!remembered?.me) setUser(null)
      })
      .finally(() => setCheckingSession(false))
  }, [])

  useEffect(() => {
    if (!user) return
    setShopsError('')
    /**
     * Retried inside `api.shops`, because this one call gates the app.
     *
     * It ran exactly once at sign-in, so a single blip left the whole app
     * showing no shops until somebody thought to fully reload the page —
     * which is what happened to Brien on 14 Sep, and a reload is what fixed
     * it. Every other call in the app is either retried by the queue or has a
     * button behind it; this one had neither, on the path that blocks
     * listing, orders and everything else.
     *
     * The retry used to live here, which meant it protected this call and
     * nothing else — so `whoami` kept the original fault and killed sign-in
     * on 15 Sep. It is now `retryRead` in api.ts, shared by every read the
     * app cannot open without.
     */
    let cancelled = false

    const apply = (rows: Shop[]) => {
      setShops(rows)
      shopsFromMemory.current = false
      rememberShops(getSessionToken(), rows)
      // Remember the last shop across sessions: the team works one brand at
      // a time and re-picking it every morning is friction for nothing.
      const remembered = localStorage.getItem('tikshop.shop')
      const valid = rows.find((s) => s.shop_id === remembered) ?? rows[0]
      setShopId(valid?.shop_id ?? null)
    }

    /**
     * Already here, if the backend sent them with whoami — which saves a
     * whole round trip on a first sign-in, the one case with nothing
     * remembered to show meanwhile. An older backend does not send them, and
     * then they are asked for, exactly as before. Only ever FRESH: the
     * remembered copy of a person carries no shops (see rememberMe), so a
     * remembered list is never re-saved here as if the backend had just said it.
     */
    const sent = (user as { shops?: Shop[] }).shops
    if (sent && sent.length) {
      apply(sent)
      return
    }

    api
      .shops()
      .then((rows) => {
        if (cancelled) return
        apply(rows)
      })
      .catch((e: unknown) => {
        if (e instanceof SignedOutMeanwhile) return
        /**
         * A failed shops call is not "you have no shops".
         *
         * The backend serves the three shops from a constant, so the list is
         * NEVER legitimately empty — which means the empty state below could
         * only ever appear after a failure, and it told Brien on 14 Sep that
         * no shops were connected while all three were connected and working.
         * Swallowing the error made a transport problem look like a
         * configuration one.
         */
        if (cancelled) return
        // Keep a list already shown from memory: a slow refresh is not
        // evidence the shops went away. Only an empty screen gets the error.
        if (shopsFromMemory.current) return
        setShops([])
        setShopsError(e instanceof ApiError ? e.display : String(e))
      })

    return () => {
      cancelled = true
    }
  }, [user, shopsReload])

  const refreshPending = useCallback(() => {
    /**
     * Revival is safe here because it no longer depends on when it runs.
     *
     * This function is on a one-second interval AND is the queue-change
     * callback, so an earlier version of this line un-marked pushes that were
     * still in flight and handed them back to the pusher. `revivable` now
     * requires the row's own `uploading_at` stamp to be older than any live
     * push could be, so a timer cannot mistake one for the other.
     */
    reviveOrphanedUploads()
      .catch(() => 0)
      .then(() => allDrafts())
      .then((drafts) => {
        // Split, because "N waiting" over SKUs that will never move on their
        // own is a screen that says the queue is working when it is not.
        const needYou = needsAttention(drafts).length
        setStuck(needYou)
        setPending(pendingCount(drafts) - needYou)
      })
      .catch(() => {
        /* IndexedDB unavailable (private window): the indicator just stays at 0. */
      })
  }, [])

  useEffect(() => {
    refreshPending()
    /**
     * Read when the queue changes, not once a second (29 Nov audit).
     *
     * It polled every second because IndexedDB has no change events: with
     * the sender's own reads, about three opens and full scans a second for a
     * whole stream. Every write in this tab now says so (`onDraftsWritten`),
     * coalesced so a push's several stamps make one read. The slow timer is
     * for what this tab cannot hear: another tab's writes, and an orphaned
     * upload coming due for revival.
     */
    let soon: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      if (soon !== undefined) return
      soon = setTimeout(() => {
        soon = undefined
        refreshPending()
      }, 250)
    }
    const timer = setInterval(refreshPending, QUEUE_FALLBACK_POLL_MS)
    const unsubscribe = onQueueChange(refreshPending)
    const unwritten = onDraftsWritten(schedule)
    return () => {
      clearInterval(timer)
      if (soon !== undefined) clearTimeout(soon)
      unsubscribe()
      unwritten()
    }
  }, [refreshPending])

  /**
   * The queue's sender runs for as long as somebody is signed in, whatever
   * screen they are on. It used to live inside the listing screen and stop
   * with it — and stop for good when a save landed mid-push. Not started for
   * a signed-out phone: a push without a credential would be refused, and a
   * refusal parks the SKU.
   */
  useEffect(() => {
    if (!user) return
    return startQueueRunner()
  }, [user])

  /**
   * Keep the sign-in alive for as long as the app is open, and say so when it
   * is gone.
   *
   * The backend's session is good for fourteen hours from the last check-in,
   * and the app only checked in when it opened. A phone or iPad left open
   * past that was still showing the app, but every call — every push — was
   * refused: the queue said "N waiting" and nothing moved. Now, in the last
   * two hours, it checks in again (every check-in hands back a fresh session),
   * and if the sign-in is gone anyway it goes to the sign-in screen. The
   * queue is kept, and goes on its own once someone signs in.
   */
  useEffect(() => {
    if (!user) return
    let renewing = false
    let lastTry = 0
    const tick = () => {
      // A check-in still out may be bringing a fresh session: the sign-in is
      // not gone until it has answered.
      if (renewing) return
      if (!hasCredential()) {
        // Dropped, not left to age out: that moves the credential epoch, so
        // nothing asked for under it can act on whoever signs in next.
        setSessionToken(null)
        forgetBoot()
        setUser(null)
        return
      }
      const left = sessionMsLeft()
      if (!hasLiveSession() || left > SESSION_RENEW_MS || Date.now() - lastTry < SESSION_RENEW_GAP_MS) return
      renewing = true
      lastTry = Date.now()
      api
        .me()
        .then((me) => {
          rememberMe(getSessionToken(), me)
          if (!me.approved) setUser(null)
        })
        .catch((e: unknown) => {
          // As at app start: only a credential the backend calls dead is
          // dropped (the next tick then shows sign-in). A slow or failed
          // check-in changes nothing — the session it would have replaced is
          // still good, and the next tick tries again.
          // Not the phone's own "nothing to send": that is the session
          // reaching its last minute, which the next tick handles.
          if (e instanceof ApiError && e.isCredentialDead && e.code !== 'NO_CREDENTIAL_ON_DEVICE') {
            setIdToken(null)
            setSessionToken(null)
          }
        })
        .finally(() => {
          renewing = false
        })
    }
    tick()
    const timer = setInterval(tick, 5_000)
    return () => clearInterval(timer)
  }, [user])

  function chooseShop(id: string) {
    setShopId(id)
    localStorage.setItem('tikshop.shop', id)
  }

  function signOut() {
    /**
     * Order matters, and it used to be the wrong way round.
     *
     * The backend's session is a signed statement, not a server-side record,
     * so dropping it here IS signing out. Forgetting the account with Google
     * is the second, lesser half: it stops Google silently signing us straight
     * back in on the next visit.
     *
     * `setUser(null)` used to sit BEHIND `await forgetAccount()`, which loads
     * Google's script. When that script cannot load — a blocked domain, a
     * captive portal, a dead connection — the await never settles and Sign out
     * did nothing at all. On a shared phone that is somebody else's session
     * left open, so it is not a cosmetic failure.
     *
     * Signing out is now local and immediate, and Google is told afterwards on
     * a best-effort basis. Found by the audit's dead-button check, not by
     * reading.
     */
    setIdToken(null)
    setSessionToken(null)
    // Nothing remembered may survive a sign-out, on a phone that may be shared.
    forgetBoot()
    setUser(null)
    void forgetAccount()
  }

  /**
   * Signed in on the sign-in screen: remember them now, as a reopen would.
   *
   * Only the startup check used to remember anybody, so after a real sign-in
   * the NEXT open still waited the full round trip — every morning, and after
   * every hand-over on a shared phone. Only the open after that was fast.
   */
  const signedIn = useCallback((me: Me) => {
    rememberMe(getSessionToken(), me)
    setUser(me)
  }, [])

  if (checkingSession) {
    return (
      <div className="min-h-screen flex items-center justify-center text-faint text-sm">
        Loading…
      </div>
    )
  }

  if (!user) return <SignIn onSignedIn={signedIn} />

  const shop = shops.find((s) => s.shop_id === shopId) ?? null
  // Admins, in Studio, with the flag on (ads/access.ts). Anywhere else there
  // is no tab and no route, so Classic renders exactly as before.
  const showAds = adsTabVisible({ flag: ADS_ON, skin, admin: (user as { admin?: boolean }).admin === true })

  return (
    <div className="min-h-dvh flex flex-col bg-ink">
      {/*
        One 44 px strip, where the old header took two rows and 96 px.
        Everything here is READ, not tapped — which is why it can live at the
        top of a phone while every action moved to the bottom.
      */}
      <header className="sticky top-[var(--moved-h,0px)] z-20 bg-surface/95 backdrop-blur border-b border-line">
        <div className="flex items-center gap-2 px-3 h-11 max-w-5xl mx-auto w-full">
          {/* Shops are labelled by brand, because that is how the team thinks
              about them — not by TikTok's numeric shop id. */}
          {/* A chip as wide as the brand on it, not as wide as the longest
              brand in the list (Brien, 29 Nov: "the drop down for brands
              seems too big"). The real select lies invisibly over the chip,
              full height, so the tap target stays 44px and the phone's own
              picker still opens; the chip only shows what is chosen. */}
          {/* Not on the Ads screen: it has its own HZ / TM / PM / All picker,
              and a second shop picker there, which changed nothing, read as a
              contradiction. Only Studio admins ever reach /ads. */}
          {!(showAds && pathname === '/ads') && (
          <div className="relative shrink-0 min-w-0 max-w-[45%] h-11 flex items-center">
            <select
              aria-label="Brand"
              value={shopId ?? ''}
              onChange={(e) => chooseShop(e.target.value)}
              className="peer absolute inset-0 w-full h-full opacity-0 cursor-pointer appearance-none"
            >
              {shops.length === 0 && <option value="">No shops yet</option>}
              {shops.map((s) => (
                <option key={s.shop_id} value={s.shop_id}>
                  {s.brand}
                  {s.authorised ? '' : ' (not connected)'}
                </option>
              ))}
            </select>
            <span
              aria-hidden="true"
              className="relative pointer-events-none flex items-center gap-1 min-w-0 h-8 pl-3 pr-2 rounded-full bg-raised border border-line text-[15px] font-semibold text-fg peer-focus-visible:border-accent"
            >
              <span className="truncate">
                {shops.length === 0
                  ? 'No shops yet'
                  : `${shop?.brand ?? ''}${shop && !shop.authorised ? ' (not connected)' : ''}`}
              </span>
              <Icon name="chevron-down" size={14} className="shrink-0 text-muted" />
            </span>
          </div>
          )}

          {/* What this phone's LIVE has sold (Brien, 29 Nov), beside the
              brand it is for. Renders nothing until there is a sale. */}
          {/* Fenced off: a pill that fails to draw shows nothing, rather than
              taking every screen and the queue's sender with it (29 Nov audit). */}
          {shop && (
            <ErrorBoundary key={shop.shop_id} fallback={null}>
              <LivePill shopId={shop.shop_id} />
            </ErrorBoundary>
          )}

          {/* Desktop and iPad have room for the tabs up here, and no reach
              problem to solve — so the bottom bar is hidden there instead. */}
          <nav className="hidden md:flex items-center gap-1 ml-2">
            <TopTab to="/live-listing">Listing</TopTab>
            <TopTab to="/orders">Orders</TopTab>
            <TopTab to="/profit">Profit</TopTab>
            <TopTab to="/prices">Prices</TopTab>
            {showAds && <TopTab to="/ads">Ads</TopTab>}
            <TopTab to="/more">More</TopTab>
          </nav>

          <div className="ml-auto flex items-center gap-2 shrink-0">
            {/* Two separate signals. "Offline" is the network; "waiting" is
                unpushed work, which can be non-zero even when online. */}
            {!online && (
              <span className="text-xs px-2 h-7 inline-flex items-center rounded-lg bg-warn-tint text-warn">
                Offline
              </span>
            )}
            {pending > 0 && (
              <span
                className="text-xs px-2 h-7 inline-flex items-center gap-1.5 rounded-lg bg-info-tint text-info"
                title="SKUs saved on this device that have not reached TikTok yet"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-info" />
                {pending} waiting
              </span>
            )}
            {stuck > 0 && (
              <span
                className="text-xs px-2 h-7 inline-flex items-center gap-1.5 rounded-lg bg-warn-tint text-warn whitespace-nowrap"
                title="SKUs that stopped and need someone to look: open the listing to see why"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-warn" />
                {stuck} need{stuck === 1 ? 's' : ''} you
              </span>
            )}
            <TopRefreshControl />
          </div>
        </div>
        {/* Which build this is (Brien, 6 Dec): part of the header, so it is
            wherever the header is, notch or no notch. */}
        <VersionLabel placement="header" />
      </header>

      <UpdateBar />

      {/* pb-16 on phones clears the tab bar; md:pb-4 drops it where the bar is
          hidden. Without it the last SKU in the queue sits under the tabs. */}
      <main className="flex-1 px-3 pt-2 pb-16 md:pb-4 max-w-5xl mx-auto w-full">
        {!shop && shops.length === 0 ? (
          <div className="py-10 text-center space-y-3">
            {shopsError ? (
              <>
                <p className="text-sm text-bad">Could not read the shop list.</p>
                <p className="text-xs text-faint px-4">{shopsError}</p>
                <p className="text-xs text-ghost px-4">
                  The shops themselves are fine — this is the app failing to ask.
                </p>
                <button
                  onClick={() => setShopsReload((n) => n + 1)}
                  className="min-h-11 px-4 rounded-lg bg-accent hover:bg-accent-hover text-sm font-medium text-white"
                >
                  Try again
                </button>
              </>
            ) : (
              <p className="text-sm text-faint">Loading shops…</p>
            )}
          </div>
        ) : (
          // A screen that fails to draw shows a Reload card in its place; the
          // header, the tabs and the queue's sender carry on (29 Nov audit).
          <ErrorBoundary resetKey={pathname}>
          <AdminContext.Provider value={!!(user as SignedInUser & { admin?: boolean }).admin}>
          <Routes>
            <Route path="/" element={<Navigate to="/live-listing" replace />} />
            <Route
              path="/live-listing"
              element={shop ? <LiveListing shop={shop} onQueueChange={refreshPending} /> : null}
            />
            <Route path="/orders" element={shop ? <Orders shop={shop} /> : null} />
            <Route path="/profit" element={<Profit />} />
            <Route path="/prices" element={<Prices />} />
            {showAds && Ads && (
              <Route
                path="/ads"
                element={
                  <Suspense fallback={<p className="text-sm text-faint py-10 text-center">Loading…</p>}>
                    <Ads user={user} />
                  </Suspense>
                }
              />
            )}
            <Route
              path="/more"
              element={
                <More
                  user={user}
                  theme={theme}
                  onTheme={chooseTheme}
                  onSignOut={signOut}
                />
              }
            />
            <Route path="/more/users" element={<Users me={user} />} />
            <Route path="/more/about" element={<About />} />
            <Route path="/more/factories" element={<FactoryTrips me={user} />} />
            <Route path="*" element={<Navigate to="/live-listing" replace />} />
          </Routes>
          </AdminContext.Provider>
          </ErrorBoundary>
        )}
      </main>

      <TabBar pending={pending} ads={showAds} />
    </div>
  )
}

/**
 * The bottom tab bar: navigation where a thumb already is.
 *
 * Phones only. On an iPad there is no reach problem to solve and the tabs sit
 * in the top strip instead, so this hides at `md`. `pb-[env(safe-area-…)]`
 * keeps it clear of the home indicator rather than under it.
 */
function TabBar({ pending, ads }: { pending: number; ads: boolean }) {
  const tabs: { to: string; label: string; icon: IconName; badge?: number }[] = [
    { to: '/live-listing', label: 'Listing', icon: 'list', badge: pending },
    { to: '/orders', label: 'Orders', icon: 'receipt' },
    { to: '/profit', label: 'Profit', icon: 'sliders' },
    { to: '/prices', label: 'Prices', icon: 'tag' },
    // A sixth tab, Studio admins only (ads/access.ts).
    ...(ads ? [{ to: '/ads', label: 'Ads', icon: 'chart' as IconName }] : []),
    { to: '/more', label: 'More', icon: 'dots' },
  ]
  return (
    <nav
      className="md:hidden fixed bottom-0 left-0 right-0 z-20 flex items-stretch bg-surface border-t border-line pb-[env(safe-area-inset-bottom)]"
      aria-label="Sections"
    >
      {tabs.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          className={({ isActive }) =>
            `relative flex-1 flex flex-col items-center justify-center gap-0.5 h-14 text-[11px] ${
              isActive ? 'text-accent font-semibold' : 'text-faint'
            }`
          }
        >
          <Icon name={tab.icon} size={22} />
          {tab.label}
          {/* A count on the tab, so unpushed work is visible from any screen —
              the old app only showed it in the header of the page you were on. */}
          {tab.badge ? (
            <span className="absolute top-1.5 right-[calc(50%-1.5rem)] min-w-4 h-4 px-1 rounded-full bg-info text-[10px] font-semibold text-ink flex items-center justify-center">
              {tab.badge}
            </span>
          ) : null}
        </NavLink>
      ))}
    </nav>
  )
}

/** A tab in the top strip, for widths where the bottom bar is hidden. */
function TopTab({ to, children }: { to: string; children: React.ReactNode }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        `px-3 h-8 inline-flex items-center rounded-lg text-sm font-semibold ${
          isActive ? 'bg-accent text-white' : 'text-muted hover:text-fg'
        }`
      }
    >
      {children}
    </NavLink>
  )
}

/**
 * "A new version is ready" — shown, never forced.
 *
 * Reloading on its own would lose a half-typed SKU, and mid-broadcast that is
 * worse than running the previous build for another minute. So it waits to be
 * tapped, and stays put until it is: a bar that dismisses itself is a bar
 * nobody reads.
 */
function UpdateBar() {
  const { ready: swReady, apply } = useAppUpdate()
  const forced = auditUpdateBar()
  const ready = swReady || !!forced
  const fetched = useNextVersion(ready && !forced)
  const next = forced ?? fetched
  if (!ready) return null

  // One run of text that wraps as text, not three boxes that each wrap on
  // their own. The build it would update to is shown where there is room
  // (sm and up); on a phone upright it would only push the bar to 3 lines.
  // mt-2 leaves the gap the version tab hangs into off the header's bottom
  // line (VersionLabel.tsx), so the tab is drawn over neither the bar nor
  // its text.
  return (
    <button
      onClick={apply}
      data-testid="update-bar"
      className="w-full min-h-11 mt-2 bg-accent text-fg text-sm leading-5 px-4 py-2.5 text-center active:scale-[0.995] transition-transform"
    >
      <span className="font-medium">A new version is ready</span>
      {next && <span className="hidden sm:inline opacity-80 tabular-nums"> ({compactVersionLabel(next)})</span>}
      <span className="opacity-80"> — tap to update</span>
    </button>
  )
}

/**
 * The UI audit's way to show the bar (tools/ui-audit.mjs): a real one needs
 * a service-worker update. localStorage `tikshop.audit.updateBar` holding a
 * build ({time, commit}) shows the bar as if that build were waiting.
 */
function auditUpdateBar(): BuildInfo | null {
  try {
    const raw = localStorage.getItem('tikshop.audit.updateBar')
    if (!raw) return null
    const v: unknown = JSON.parse(raw)
    return isBuildInfo(v) ? v : null
  } catch {
    return null
  }
}

/**
 * The build "A new version is ready" would update to, read from the
 * `version.json` the build writes beside the app (vite.config.ts). Optional:
 * offline, or an answer that is not a newer build, and the bar simply says
 * what it said before.
 */
export function useNextVersion(ready: boolean, current: BuildInfo = BUILD): BuildInfo | null {
  const [next, setNext] = useState<BuildInfo | null>(null)
  useEffect(() => {
    if (!ready) return
    let cancelled = false
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), 8_000)
    fetch('/version.json', { cache: 'no-store', signal: timeout.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: unknown) => {
        if (cancelled || !isBuildInfo(body)) return
        if (body.commit === current.commit && body.time === current.time) return
        setNext({ time: body.time, commit: body.commit })
      })
      .catch(() => {
        /* Decorative: the bar works without it. */
      })
      .finally(() => clearTimeout(timer))
    return () => {
      cancelled = true
      clearTimeout(timer)
      timeout.abort()
    }
  }, [ready, current])
  return next
}

/**
 * The listing screen's "updated … ago" and refresh, in the sticky top bar's right corner
 * (Brien, 4 Dec 2026). Shown only while the listing screen publishes it; same read, same
 * button rules as the one above the list.
 */
export function TopRefreshControl() {
  const t = useTopRefresh()
  if (!t) return null
  return (
    <span className="flex items-center gap-0.5 min-w-0">
      {t.at > 0 && <CheckedAge at={t.at} warnAfterMs={t.warnAfterMs} short={false} word="updated" title={t.title} />}
      <button
        type="button"
        onClick={t.refresh}
        disabled={t.busy}
        className={`min-h-11 min-w-11 -mr-2 inline-flex items-center justify-center rounded-lg disabled:opacity-50 ${t.stale ? 'text-warn' : 'text-fg2'}`}
        aria-label="Check TikTok for this listing (top bar)"
        title="Check TikTok for this listing"
      >
        <Icon name="refresh" size={20} className={t.checking ? 'animate-spin' : ''} />
      </button>
    </span>
  )
}
