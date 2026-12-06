import { useEffect, useState } from 'react'
import Sheet from './Sheet'
import Icon from '../ui/Icon'
import { applyChange, precheck, recheck, type CampaignView, type Change, type ChangeEntry, type ShopView } from './dashboard'
import {
  checkBudget,
  checkRoasBid,
  checkTurnOn,
  DAILY_BUDGET_CAP_SGD,
  LOW_BALANCE_DAYS,
  MAX_ROAS_BID,
  MIN_DAILY_BUDGET_SGD,
  MIN_ROAS_BID,
  parseAmount,
} from './rules'
import { money, sgd, target, targetNumber, times } from './metrics'
import { APPLE_WARNING, openTopUp, TOP_UP_PAGES, type TopUpPage } from './topup'
import type { AdsSource, GmvMaxCampaign } from './types'

/**
 * The Ads tab's three sheets: a campaign's detail (edit budget and ROI
 * target), the on/off confirmation, and Top up.
 *
 * A change always goes edit → confirm → (a second confirm for a big budget
 * change) → a fresh read and re-check (precheck) → send → read back →
 * result. Values are absolute ("to S$80/day") and exact (S$80.40 is never
 * asked as S$80), the result says what the source shows after, and a lost
 * answer reads "not sure it went through", with a button to check again.
 */

const typeLabel = (c: GmvMaxCampaign) => (c.shopping_ads_type === 'LIVE' ? 'LIVE GMV Max' : 'Product GMV Max')
const round2 = (v: number) => Math.round(v * 100) / 100

/** "Change HZ budget from S$50 to S$80/day?" Exact: S$80.40 is never asked as S$80. */
export function changeQuestion(shop: string, change: Change): string {
  if (change.field === 'budget') return `Change ${shop} budget from ${money(change.from)} to ${money(change.to)}/day?`
  if (change.field === 'roas_bid') return `Change ${shop} ROI target from ${target(change.from)} to ${target(change.to)}?`
  return change.to === 'ENABLE' ? `Turn on this ${shop} campaign?` : `Turn off this ${shop} campaign?`
}

/**
 * What a change came to. Worded from the source: the prototype's test copy
 * never claims TikTok confirmed anything, since nothing reached TikTok.
 */
export function resultLine(e: ChangeEntry, testData: boolean): string {
  const c = e.change
  const now =
    c.field === 'budget' ? `${money(c.to)}/day` : c.field === 'roas_bid' ? `an ROI target of ${target(c.to)}` : c.to === 'ENABLE' ? 'it on' : 'it off'
  if (e.outcome !== 'confirmed') return 'Not sure it went through. Check again before changing it a second time.'
  return testData ? `Done (test copy): now shows ${now}.` : `Done: TikTok now shows ${now}.`
}

const savingLine = (testData: boolean) => (testData ? 'Saving to the test copy, then reading it back…' : 'Sending to TikTok, then reading it back…')

/**
 * The second confirm for a big change replaces the first in the same sheet,
 * so the second half of a double tap could land on it. It waits this long
 * after it appears before it takes a tap (and sits on the other side).
 */
export const ARM_AFTER_MS = 600
function useArmed(active: boolean): boolean {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    setArmed(false)
    if (!active) return
    const t = setTimeout(() => setArmed(true), ARM_AFTER_MS)
    return () => clearTimeout(t)
  }, [active])
  return armed
}

/** What became of each change, with "Check again" for any that are not sure. */
function Results({ entries, source, onChecked }: { entries: ChangeEntry[]; source: AdsSource; onChecked: (e: ChangeEntry) => void }) {
  const [checking, setChecking] = useState<number | null>(null)
  return (
    <ul className="space-y-2" aria-live="polite">
      {entries.map((e) => (
        <li
          key={e.id}
          className={`rounded-xl border px-3 py-2.5 text-sm ${e.outcome === 'confirmed' ? 'bg-ok-tint border-ok-line text-ok' : 'bg-warn-tint border-warn-line text-warn'}`}
        >
          <p className="flex items-start gap-2">
            <Icon name={e.outcome === 'confirmed' ? 'check' : 'warning'} size={18} className="mt-0.5" />
            <span className="min-w-0">{resultLine(e, !!source.testData)}</span>
          </p>
          {e.outcome === 'unsure' && (
            <button
              type="button"
              disabled={checking === e.id}
              onClick={async () => {
                setChecking(e.id)
                try {
                  onChecked(await recheck(source, e))
                } finally {
                  setChecking(null)
                }
              }}
              className="mt-2 min-h-11 px-3 rounded-lg border border-warn-line bg-surface text-sm font-semibold text-fg disabled:opacity-50"
            >
              {checking === e.id ? 'Checking…' : 'Check again'}
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

/** The fresh read before sending refused the change (precheck): nothing was sent. */
function Refused({ reason }: { reason: string }) {
  return (
    <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-xl px-3 py-2.5 flex items-start gap-2" role="alert">
      <Icon name="warning" size={18} className="mt-0.5" />
      <span className="min-w-0">{reason}</span>
    </p>
  )
}

function Stepper({
  label,
  text,
  onText,
  onStep,
  prefix,
  suffix,
  down,
  up,
}: {
  label: string
  text: string
  onText: (t: string) => void
  onStep: (v: number) => void
  prefix?: string
  suffix?: string
  down: number
  up: number
}) {
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        aria-label={`Lower ${label}`}
        onClick={() => onStep(down)}
        className="h-11 w-11 shrink-0 rounded-lg border border-line bg-sunken text-fg text-xl font-semibold"
      >
        −
      </button>
      <label className="relative flex-1 min-w-0">
        <span className="sr-only">{label}</span>
        {prefix && <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-faint">{prefix}</span>}
        <input
          value={text}
          inputMode="decimal"
          aria-label={label}
          onChange={(e) => onText(e.target.value)}
          className={`w-full h-11 rounded-lg bg-sunken border border-line text-fg font-semibold tabular-nums text-center outline-none focus:border-accent ${prefix ? 'pl-9' : 'pl-3'} ${suffix ? 'pr-12' : 'pr-3'}`}
        />
        {suffix && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm font-semibold text-muted">{suffix}</span>}
      </label>
      <button
        type="button"
        aria-label={`Raise ${label}`}
        onClick={() => onStep(up)}
        className="h-11 w-11 shrink-0 rounded-lg border border-line bg-sunken text-fg text-xl font-semibold"
      >
        +
      </button>
    </div>
  )
}

type Step = 'edit' | 'confirm' | 'again' | 'saving' | 'refused' | 'result'

const PRIMARY = 'flex-1 min-h-12 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-40 text-sm font-bold text-white'
const SECONDARY = 'flex-1 min-h-12 rounded-xl border border-line text-sm text-fg2'
const DONE = 'w-full min-h-12 rounded-xl border border-line text-sm font-semibold text-fg'

/** A campaign's detail: its figures, and its budget and ROI target to change. */
export function CampaignSheet({
  view,
  shopCampaigns,
  canControl,
  source,
  who,
  by = who,
  period,
  onClose,
  onChanged,
}: {
  view: CampaignView
  shopCampaigns: GmvMaxCampaign[]
  canControl: boolean
  source: AdsSource
  who: string
  by?: string
  /** The period the Ads screen is showing, named: "Last 7 days". */
  period: string
  onClose: () => void
  onChanged: () => void
}) {
  const c = view.campaign
  const test = !!source.testData
  const [budgetText, setBudgetText] = useState(String(c.budget))
  // To two places, as TikTok holds it: 5.25 stays 5.25, and is not a change.
  const [bidText, setBidText] = useState(targetNumber(c.roas_bid))
  const [step, setStep] = useState<Step>('edit')
  const [results, setResults] = useState<ChangeEntry[]>([])
  const [refusal, setRefusal] = useState('')
  const armed = useArmed(step === 'again')

  const budget = parseAmount(budgetText)
  const roasBid = parseAmount(bidText)
  const budgetChanged = Number.isFinite(budget) && Math.abs(budget - c.budget) >= 0.005
  const bidChanged = Number.isFinite(roasBid) && Math.abs(roasBid - c.roas_bid) >= 0.005
  const budgetCheck = budgetChanged ? checkBudget(shopCampaigns, c.campaign_id, budget) : null
  const bidCheck = bidChanged ? checkRoasBid(roasBid) : null
  const problem =
    (!Number.isFinite(budget) ? 'Type the budget as a number, like 80.' : '') ||
    (!Number.isFinite(roasBid) ? 'Type the ROI target as a number, like 5.5.' : '') ||
    (budgetCheck && !budgetCheck.ok && budgetCheck.reason) ||
    (bidCheck && !bidCheck.ok && bidCheck.reason) ||
    ''
  const canSave = canControl && !problem && (budgetChanged || bidChanged)
  const big = !!budgetCheck && budgetCheck.ok && budgetCheck.big

  // Exactly what is sent. The confirm, the second confirm, the result and the
  // log all print these numbers, so none of them can differ from the write.
  const changes: Change[] = [
    ...(budgetChanged ? [{ field: 'budget' as const, from: c.budget, to: round2(budget) }] : []),
    ...(bidChanged ? [{ field: 'roas_bid' as const, from: c.roas_bid, to: round2(roasBid) }] : []),
  ]
  const budgetTo = changes.find((x) => x.field === 'budget')?.to

  async function send() {
    setStep('saving')
    const ref = { shop: view.shop, advertiser_id: view.advertiser_id, campaign_id: c.campaign_id, campaign_name: c.campaign_name }
    const pre = await precheck(source, ref, changes)
    if (!pre.ok) {
      setRefusal(pre.reason)
      setStep('refused')
      onChanged()
      return
    }
    const done: ChangeEntry[] = []
    for (const change of changes) done.push(await applyChange(source, ref, change, who, by))
    setResults(done)
    setStep('result')
    onChanged()
  }

  const setBudget = (v: number) => setBudgetText(String(Math.max(0, Math.round(v))))
  const setBid = (v: number) => setBidText(targetNumber(Math.max(0, v)))

  const footer =
    step === 'edit' ? (
      <>
        {problem && (
          <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2" role="alert">
            {problem}
          </p>
        )}
        {canControl ? (
          <button type="button" disabled={!canSave} onClick={() => setStep('confirm')} className={`w-full ${PRIMARY}`}>
            Review change
          </button>
        ) : (
          <p className="text-sm text-muted">View only: changes are for admins.</p>
        )}
      </>
    ) : step === 'confirm' ? (
      <div className="flex gap-2">
        <button type="button" onClick={() => setStep('edit')} className={SECONDARY}>
          Back
        </button>
        <button type="button" onClick={() => (big ? setStep('again') : void send())} className={PRIMARY}>
          Yes, change it
        </button>
      </div>
    ) : step === 'again' ? (
      // Swapped round from the step before, so "Back" is where "Yes, change
      // it" was; and the confirm waits a moment before it takes a tap.
      <div className="flex gap-2">
        <button type="button" disabled={!armed} onClick={() => void send()} className={PRIMARY}>
          Yes, I’m sure
        </button>
        <button type="button" onClick={() => setStep('edit')} className={SECONDARY}>
          Back
        </button>
      </div>
    ) : step === 'result' || step === 'refused' ? (
      <button type="button" onClick={onClose} className={DONE}>
        Done
      </button>
    ) : null

  return (
    <Sheet title={c.campaign_name} onClose={onClose} footer={footer}>
      <p className="text-xs text-muted">
        {view.shop} · {typeLabel(c)} · {c.operation_status === 'ENABLE' ? 'On' : 'Off'}
      </p>

      <div className="grid grid-cols-3 gap-2">
        {(
          [
            ['Spend', sgd(view.range.spend)],
            ['GMV', sgd(view.range.revenue)],
            ['ROAS', times(view.range.roas)],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="min-w-0 rounded-xl bg-raised border border-line2 px-3 py-2">
            <p className="text-[11px] text-muted truncate">{label}</p>
            <p className="text-base font-bold tabular-nums text-fg truncate">{value}</p>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-faint -mt-1">{period}. ROAS is what TikTok calls ROI.</p>

      {step === 'edit' && (
        <>
          <section className="space-y-2" aria-label="Daily budget">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-sm font-semibold text-fg">Daily budget</p>
              <p className="text-xs text-faint truncate">now {money(c.budget)}/day</p>
            </div>
            <Stepper
              label="Daily budget in S$"
              text={budgetText}
              onText={setBudgetText}
              onStep={setBudget}
              prefix="S$"
              suffix="/day"
              down={(Number.isFinite(budget) ? budget : c.budget) - 5}
              up={(Number.isFinite(budget) ? budget : c.budget) + 5}
            />
            {c.recommended_budget !== undefined && (
              <button
                type="button"
                aria-pressed={Math.abs(budget - c.recommended_budget) < 0.005}
                onClick={() => setBudgetText(String(round2(c.recommended_budget!)))}
                className="min-h-11 px-3 rounded-lg border border-line bg-sunken text-sm text-fg2 aria-pressed:border-accent aria-pressed:text-fg"
              >
                TikTok recommends {money(c.recommended_budget)}/day
              </button>
            )}
          </section>

          <section className="space-y-2" aria-label="ROI target">
            <div className="flex items-baseline justify-between gap-2">
              <p className="min-w-0 text-sm font-semibold text-fg">
                ROI target <span className="font-normal text-xs text-faint">· the ROAS TikTok aims for</span>
              </p>
              <p className="text-xs text-faint shrink-0">now {target(c.roas_bid)}</p>
            </div>
            <Stepper
              label="ROI target"
              text={bidText}
              onText={setBidText}
              onStep={setBid}
              suffix="×"
              down={(Number.isFinite(roasBid) ? roasBid : c.roas_bid) - 0.1}
              up={(Number.isFinite(roasBid) ? roasBid : c.roas_bid) + 0.1}
            />
            {c.recommended_roas_bid !== undefined && (
              <button
                type="button"
                aria-pressed={Math.abs(roasBid - c.recommended_roas_bid) < 0.005}
                onClick={() => setBid(c.recommended_roas_bid!)}
                className="min-h-11 px-3 rounded-lg border border-line bg-sunken text-sm text-fg2 aria-pressed:border-accent aria-pressed:text-fg"
              >
                TikTok recommends {target(c.recommended_roas_bid)}
              </button>
            )}
            <p className="text-[11px] text-faint">
              Higher target: fewer, more profitable sales. Lower: more sales, less profit on each. Between {MIN_ROAS_BID}× and {MAX_ROAS_BID}×.
            </p>
          </section>

          <p className="text-[11px] text-faint">
            This app keeps each shop under {sgd(DAILY_BUDGET_CAP_SGD)}/day for all its ON campaigns together, and never below {sgd(MIN_DAILY_BUDGET_SGD)}/day for one.
          </p>
        </>
      )}

      {step === 'confirm' && (
        <section className="space-y-3" aria-label="Confirm">
          {changes.map((ch) => (
            <p key={ch.field} className="text-lg font-semibold text-fg leading-snug">
              {changeQuestion(view.shop, ch)}
            </p>
          ))}
          <p className="text-xs text-muted">
            {c.campaign_name}. {test ? 'Test copy only: nothing is sent to TikTok.' : 'TikTok applies it within minutes.'}
          </p>
        </section>
      )}

      {step === 'again' && budgetCheck?.ok && budgetTo !== undefined && (
        <section className="space-y-3" aria-label="Second check">
          <p className="text-sm text-warn bg-warn-tint border border-warn-line rounded-xl px-3 py-2.5 flex items-start gap-2">
            <Icon name="warning" size={18} className="mt-0.5" />
            <span className="min-w-0">
              A big change: {money(Math.abs(round2(budgetCheck.delta)))} a day {budgetCheck.delta > 0 ? 'more' : 'less'} than now, about{' '}
              {money(Math.abs(round2(budgetCheck.delta * 30)))} over a month.
            </span>
          </p>
          <p className="text-lg font-semibold text-fg leading-snug">
            Sure? {view.shop} budget to {money(budgetTo)}/day.
          </p>
        </section>
      )}

      {step === 'saving' && (
        <p className="text-sm text-muted py-2" role="status">
          {savingLine(test)}
        </p>
      )}

      {step === 'refused' && <Refused reason={refusal} />}

      {step === 'result' && <Results entries={results} source={source} onChecked={(e) => setResults((r) => r.map((x) => (x.id === e.id ? e : x)))} />}
    </Sheet>
  )
}

/**
 * On or off, confirmed first. Turning on is refused when it would break the
 * shop's cap. The change is fixed when the sheet opens: once it is made the
 * dashboard reloads with the campaign's new state, and the heading must still
 * say what was asked, not flip to the opposite question.
 */
export function ToggleSheet({
  view,
  shopCampaigns,
  source,
  who,
  by = who,
  onClose,
  onChanged,
}: {
  view: CampaignView
  shopCampaigns: GmvMaxCampaign[]
  source: AdsSource
  who: string
  by?: string
  onClose: () => void
  onChanged: () => void
}) {
  const c = view.campaign
  const test = !!source.testData
  const [change] = useState<Change>(() => ({
    field: 'status',
    from: c.operation_status,
    to: c.operation_status === 'ENABLE' ? 'DISABLE' : 'ENABLE',
  }))
  const turningOff = change.to === 'DISABLE'
  const allowed = turningOff ? ({ ok: true } as const) : checkTurnOn(shopCampaigns, c.campaign_id)
  const [step, setStep] = useState<'confirm' | 'saving' | 'refused' | 'result'>('confirm')
  const [results, setResults] = useState<ChangeEntry[]>([])
  const [refusal, setRefusal] = useState('')

  async function send() {
    setStep('saving')
    const ref = { shop: view.shop, advertiser_id: view.advertiser_id, campaign_id: c.campaign_id, campaign_name: c.campaign_name }
    const pre = await precheck(source, ref, [change])
    if (!pre.ok) {
      setRefusal(pre.reason)
      setStep('refused')
      onChanged()
      return
    }
    setResults([await applyChange(source, ref, change, who, by)])
    setStep('result')
    onChanged()
  }

  const footer =
    step === 'confirm' ? (
      <div className="flex gap-2">
        <button type="button" onClick={onClose} className={SECONDARY}>
          Cancel
        </button>
        <button
          type="button"
          disabled={!allowed.ok}
          onClick={() => void send()}
          className={`flex-1 min-h-12 rounded-xl text-sm font-bold text-white disabled:opacity-40 ${turningOff ? 'bg-bad-solid hover:bg-bad-solid-hover' : 'bg-accent hover:bg-accent-hover'}`}
        >
          {turningOff ? 'Yes, turn off' : 'Yes, turn on'}
        </button>
      </div>
    ) : step === 'result' || step === 'refused' ? (
      <button type="button" onClick={onClose} className={DONE}>
        Done
      </button>
    ) : null

  return (
    <Sheet title={turningOff ? 'Turn off campaign' : 'Turn on campaign'} onClose={onClose} footer={footer}>
      <p className="text-lg font-semibold text-fg leading-snug">{changeQuestion(view.shop, change)}</p>
      <p className="text-sm text-muted">
        {c.campaign_name} · {typeLabel(c)}
      </p>
      {step === 'confirm' && (
        <>
          <p className="text-xs text-faint">
            {turningOff
              ? `It stops spending within minutes. Spent today so far: ${sgd(view.today.spend, 2)}.`
              : `It starts spending again, up to ${money(c.budget)}/day, at an ROI target of ${target(c.roas_bid)}.`}
            {test ? ' Test copy only: nothing is sent to TikTok.' : ''}
          </p>
          {!allowed.ok && (
            <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2" role="alert">
              {allowed.reason}
            </p>
          )}
        </>
      )}
      {step === 'saving' && (
        <p className="text-sm text-muted py-2" role="status">
          {savingLine(test)}
        </p>
      )}
      {step === 'refused' && <Refused reason={refusal} />}
      {step === 'result' && <Results entries={results} source={source} onChecked={(e) => setResults([e])} />}
    </Sheet>
  )
}

/**
 * Top up: on TikTok's website only (topup.ts). Two pages, each opened in a new
 * browser tab; nothing is paid in this app and nothing opens the TikTok app.
 */
export function TopUpSheet({ shop, onClose, open }: { shop: ShopView; onClose: () => void; open?: typeof window.open }) {
  const low = shop.daysLeft !== null && shop.daysLeft < LOW_BALANCE_DAYS
  const go = (page: TopUpPage) => () => {
    openTopUp(page, open)
  }
  return (
    <Sheet title={`Top up ${shop.brand}`} onClose={onClose}>
      <div className="rounded-xl bg-raised border border-line2 px-3 py-2.5">
        <p className="text-xs text-muted">Ad account balance</p>
        <p className="text-2xl font-bold tabular-nums text-fg">{sgd(shop.balance, 2)}</p>
        <p className={`text-xs ${low ? 'text-warn' : 'text-faint'}`}>
          {shop.daysLeft === null ? 'No spend in the last 7 days.' : `Lasts about ${shop.daysLeft} day${shop.daysLeft === 1 ? '' : 's'} at current spend (${sgd(shop.dailySpend)}/day).`}
        </p>
      </div>
      <p className="text-sm text-warn bg-warn-tint border border-warn-line rounded-xl px-3 py-2.5 flex items-start gap-2">
        <Icon name="warning" size={18} className="mt-0.5" />
        <span className="min-w-0">{APPLE_WARNING}</span>
      </p>
      {(Object.keys(TOP_UP_PAGES) as TopUpPage[]).map((page) => (
        <button
          key={page}
          type="button"
          onClick={go(page)}
          data-topup-url={TOP_UP_PAGES[page].url}
          aria-label={`Open TikTok ${TOP_UP_PAGES[page].label} in the browser`}
          className="w-full min-h-14 px-3 py-2 rounded-xl bg-raised border border-line text-left flex items-center gap-3"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-fg">{TOP_UP_PAGES[page].label}</span>
            <span className="block text-xs text-faint">{TOP_UP_PAGES[page].hint}</span>
          </span>
          <Icon name="chevron-right" size={16} className="text-ghost" />
        </button>
      ))}
      <p className="text-[11px] text-faint">
        Opens in your browser (Safari on an iPhone or iPad), on {new URL(TOP_UP_PAGES.account.url).hostname} or{' '}
        {new URL(TOP_UP_PAGES.business.url).hostname}. Come back and refresh to see the new balance.
      </p>
    </Sheet>
  )
}
