'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Button from '@/components/ui/Button'
import { CalendarRangeFilter } from '@/components/CalendarPicker'
import { formatDateUS, timeStringToMinutes } from '@/lib/dateUtils'
import {
  MODALITY_LABELS, money, resolveModality, splitFare, uberProfit,
  type CommissionRate, type Driver, type Leg, type Settlement, type SheetRow, type TripAssignment, type Vehicle,
} from '@/lib/driverSplit'

// CRM "Trips" tab: one row per trip, like a spreadsheet. Who did it, whether it
// finished and what each side gets are all answered in the row itself.

interface Sheet { rows: SheetRow[]; owed: Settlement[] }
interface Numbers { provider: number; company: number; companyPct: number | null }

const CARD = { background: 'var(--bg)', border: '1px solid var(--surface)' }
const FIELD = 'w-full rounded-lg bg-[var(--bg-deep)] border border-[var(--surface-alt)] p-2.5 text-sm text-white outline-none focus:border-[var(--gold)] disabled:opacity-60'
const COLUMNS = 'xl:grid xl:grid-cols-[minmax(0,2.3fr)_minmax(0,0.9fr)_minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)] xl:gap-4'
const TH = 'py-2 px-3 text-xs uppercase tracking-widest font-medium text-[var(--text-muted)] whitespace-nowrap'
const GREEN = '#4ade80'
const RED = '#f87171'
const YELLOW = '#facc15'

const keyOf = (r: { lead_id: string; leg: Leg }) => `${r.lead_id}:${r.leg}`
export const profitColor = (n: number) => (n < 0 ? RED : GREEN)
export const trips = (n: number) => `${n} trip${n === 1 ? '' : 's'}`
const cents = (n: number) => Math.round(n * 100)
const total = (list: number[]) => list.reduce((t, n) => t + cents(n), 0) / 100
export const day = (d: Date) => d.toLocaleDateString('en-CA')
export const monthRange = (offset: number) => {
  const now = new Date()
  return { from: day(new Date(now.getFullYear(), now.getMonth() + offset, 1)), to: day(new Date(now.getFullYear(), now.getMonth() + offset + 1, 0)) }
}
export const PRESETS = [
  { label: 'Today', range: () => ({ from: day(new Date()), to: day(new Date()) }) },
  { label: 'This month', range: () => monthRange(0) },
  { label: 'Last month', range: () => monthRange(-1) },
]
const byTime = (a: SheetRow, b: SheetRow) => {
  const x = timeStringToMinutes(a.time)
  const y = timeStringToMinutes(b.time)
  return (x === y ? 0 : x < y ? -1 : 1) || a.customer_name.localeCompare(b.customer_name)
}

export default function TripsSheet({ password, refreshKey, drivers, vehicles, rates, onOpenTrip, onOpenReport, onAssigned, onDone, notify, confirm }: {
  password: string
  refreshKey: string
  drivers: Driver[]
  vehicles: Vehicle[]
  rates: CommissionRate[]
  onOpenTrip: (leadId: string) => void
  onOpenReport: () => void
  onAssigned: (leadId: string, leg: Leg, a: TripAssignment | null) => void
  onDone: (leadId: string, leg: Leg, done: boolean) => void
  notify: (message: string, type?: 'success' | 'error' | 'info') => void
  confirm: (message: string, options?: { danger?: boolean }) => Promise<boolean>
}) {
  const [range, setRange] = useState(() => monthRange(0))
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('all')
  // Rows answered while "To complete" is on stay put, so the result can be seen.
  const [touched, setTouched] = useState<Set<string>>(new Set())
  const [reloads, setReloads] = useState(0)
  const queues = useRef(new Map<string, Promise<void>>())
  const pending = useRef(0)
  const changes = useRef(0)

  const request = useCallback(async (url: string, method = 'GET', body?: object) => {
    const res = await fetch(url, {
      method, cache: 'no-store',
      headers: { 'Content-Type': 'application/json', authorization: `Bearer ${password}` },
      body: body && JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'Could not save')
    return data
  }, [password])

  useEffect(() => {
    let current = true
    const startedAt = changes.current
    request(`/api/admin/settlements?from=${range.from}&to=${range.to}`)
      // An answer older than the latest click would undo it on screen.
      .then(data => { if (current && startedAt === changes.current) { setSheet(data); setError('') } })
      .catch(e => { if (current) { setSheet(null); setError(e.message) } })
    return () => { current = false }
  }, [request, range, refreshKey, reloads])

  // Show the answer at once and save behind it. Saves of one row go in order:
  // typing Uber's price and ticking "Finished" right after must not cross.
  const change = (row: SheetRow, patch: Partial<SheetRow>, save: () => Promise<void>) => {
    const key = keyOf(row)
    changes.current++
    pending.current++
    setTouched(prev => new Set(prev).add(key))
    setSheet(prev => prev && { ...prev, rows: prev.rows.map(r => (keyOf(r) === key ? { ...r, ...patch } : r)) })
    const next = (queues.current.get(key) || Promise.resolve())
      .then(save)
      .catch(e => notify(e.message, 'error'))
      .finally(() => { if (--pending.current === 0) setReloads(n => n + 1) })
    queues.current.set(key, next)
  }

  const assign = (row: SheetRow, who: string, cost: number | null = null) => {
    const driver = drivers.find(d => d.id === who)
    const vehicle = vehicles.find(v => v.id === driver?.vehicle_id && v.active)
    const assignment: SheetRow['assignment'] = who === 'uber'
      ? { provider: 'uber', driver_id: null, driver_name: null, vehicle_name: null, modality: null, external_cost: cost }
      : driver
        ? { provider: 'driver', driver_id: driver.id, driver_name: driver.name.trim(), vehicle_name: vehicle?.name ?? null, modality: resolveModality(vehicle, driver.modality), external_cost: null }
        : null
    change(row, { assignment, settlement: null }, async () => {
      const data = await request('/api/admin/trip-assignments', 'PUT', {
        lead_id: row.lead_id, leg: row.leg,
        ...(who === 'uber' ? { provider: 'uber', external_cost: cost } : driver ? { provider: 'driver', driver_id: driver.id, vehicle_id: vehicle?.id ?? null } : { provider: null }),
      })
      onAssigned(row.lead_id, row.leg, data.assignment)
    })
  }

  const finish = (row: SheetRow, done: boolean) => change(row, { done, ...(done ? {} : { settlement: null }) }, async () => {
    await request('/api/admin/trip-completion', 'PUT', { lead_id: row.lead_id, leg: row.leg, done })
    onDone(row.lead_id, row.leg, done)
  })

  const pay = async (row: SheetRow, paid: boolean) => {
    const s = row.settlement
    if (!s) return
    if (!paid && !(await confirm(`Mark ${money(s.provider_amount)} to ${s.driver_name} as unpaid again?`, { danger: true }))) return
    change(row, { settlement: { ...s, paid_at: paid ? new Date().toISOString() : null } }, async () => {
      await request('/api/admin/settlements', 'PATCH', { ids: [s.id], paid })
    })
  }

  const payAll = async (name: string, owed: Settlement[]) => {
    const amount = money(total(owed.map(s => s.provider_amount)))
    if (!(await confirm(`Mark ${amount} to ${name} as paid? It covers ${trips(owed.length)}, including any from other dates.`))) return
    try {
      await request('/api/admin/settlements', 'PATCH', { ids: owed.map(s => s.id), paid: true })
      notify('Marked as paid', 'success')
    } catch (e: any) {
      notify(e.message, 'error')
    }
    setReloads(n => n + 1)
  }

  // Frozen numbers once finished; before that, what today's percentages give.
  const numbersOf = (row: SheetRow): Numbers | null => {
    const s = row.settlement
    if (s) return { provider: s.provider_amount, company: s.company_amount, companyPct: s.company_pct }
    const a = row.assignment
    if (!a || row.price <= 0) return null
    if (a.provider === 'uber') return a.external_cost === null ? null : { provider: a.external_cost, company: uberProfit(row.net, a.external_cost), companyPct: null }
    const pct = rates.find(r => r.modality === a.modality)?.company_pct
    if (pct === undefined) return null
    const share = splitFare(row.net, pct)
    return { provider: share.driver, company: share.company, companyPct: pct }
  }
  const missingOf = (row: SheetRow): string | null => {
    if (row.settlement) return null
    if (row.price <= 0) return 'This reservation has no price'
    if (!row.assignment) return 'Choose who did it'
    if (row.assignment.provider === 'uber' && row.assignment.external_cost === null) return 'Enter what Uber charged'
    if (row.assignment.provider === 'driver' && !row.assignment.modality) return 'Set this driver’s type in Drivers'
    return row.done ? null : 'Tick “Finished” when the trip ends'
  }

  const today = day(new Date())
  const rows = useMemo(() => sheet?.rows || [], [sheet])
  const finished = rows.filter(r => r.done && !missingOf(r)).map(r => ({ row: r, n: numbersOf(r)! })).filter(x => x.n)
  const incomplete = rows.filter(r => r.date <= today && missingOf(r))
  const earned = total(finished.map(x => x.n.company))
  const owedTotal = total((sheet?.owed || []).map(s => s.provider_amount))

  const people = useMemo(() => {
    const map = new Map<string, { id: string; name: string; done: Settlement[]; owed: Settlement[] }>()
    const entry = (s: Settlement) => {
      const e = map.get(s.driver_id!) || { id: s.driver_id!, name: s.driver_name || 'Driver', done: [], owed: [] }
      map.set(e.id, e)
      return e
    }
    rows.forEach(r => { if (r.settlement?.provider === 'driver') entry(r.settlement).done.push(r.settlement) })
    sheet?.owed.forEach(s => entry(s).owed.push(s))
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name))
  }, [rows, sheet])

  const activeFilter = ['all', 'todo', 'uber'].includes(filter) || people.some(p => p.id === filter) ? filter : 'all'
  const shown = rows.filter(r =>
    activeFilter === 'all' ? true
    : activeFilter === 'todo' ? incomplete.includes(r) || touched.has(keyOf(r))
    : activeFilter === 'uber' ? r.assignment?.provider === 'uber'
    : r.assignment?.driver_id === activeFilter)
  const upcoming = shown.filter(r => r.date > today).sort((a, b) => a.date.localeCompare(b.date) || byTime(a, b))
  const days = Array.from(new Set(shown.filter(r => r.date <= today).map(r => r.date))).sort().reverse()
  const pickFilter = (f: string) => { setFilter(f); setTouched(new Set()) }

  const renderRow = (r: SheetRow) => (
    <TripRow
      key={keyOf(r)} row={r} numbers={numbersOf(r)} missing={r.date <= today ? missingOf(r) : null} drivers={drivers}
      onAssign={(who, cost) => assign(r, who, cost)} onFinish={done => finish(r, done)} onPay={paid => pay(r, paid)} onOpen={() => onOpenTrip(r.lead_id)}
    />
  )

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold mb-1" style={{ fontFamily: 'Georgia, serif' }}>Trips</h1>
          <p className="text-sm text-[var(--text-muted)]">For each trip, choose who did it and tick when it finished. The math is done for you.</p>
        </div>
        <Button onClick={onOpenReport}>See driver report</Button>
      </div>

      {error && <p role="alert" className="text-sm" style={{ color: RED }}>{error}</p>}
      {!sheet && !error && <p className="text-sm text-[var(--text-muted)]">Loading…</p>}

      {sheet && (
        <>
          <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-xl p-5" style={CARD}>
              <p className="text-sm text-[var(--text-muted)]">Company earned</p>
              <p className="text-3xl font-bold mt-1" style={{ color: profitColor(earned) }}>{money(earned)}</p>
              <p className="text-xs text-[var(--text-faint)] mt-1">{trips(finished.length)} finished in this period</p>
            </div>
            <div className="rounded-xl p-5" style={CARD}>
              <p className="text-sm text-[var(--text-muted)]">Owed to drivers</p>
              <p className="text-3xl font-bold mt-1 text-white">{money(owedTotal)}</p>
              <p className="text-xs text-[var(--text-faint)] mt-1">{trips(sheet.owed.length)} not paid yet, any date</p>
            </div>
            <button type="button" aria-pressed={activeFilter === 'todo'} onClick={() => pickFilter(activeFilter === 'todo' ? 'all' : 'todo')}
              className="rounded-xl p-5 text-left hover:brightness-125 transition-all" style={{ ...CARD, ...(activeFilter === 'todo' ? { borderColor: 'var(--gold)' } : {}) }}>
              <p className="text-sm text-[var(--text-muted)]">Trips to complete</p>
              <p className="text-3xl font-bold mt-1" style={{ color: incomplete.length ? YELLOW : GREEN }}>{incomplete.length}</p>
              <p className="text-xs text-[var(--text-faint)] mt-1">{activeFilter === 'todo' ? 'Showing only these. Show all' : incomplete.length ? 'Show only these' : 'All done in this period'}</p>
            </button>
          </section>

          <section className="rounded-xl p-4 sm:p-5" style={CARD}>
            <div className="flex items-center gap-2 flex-wrap mb-4">
              <CalendarRangeFilter from={range.from} to={range.to} onChange={(from, to) => { if (from && to) setRange({ from, to }) }} />
              {PRESETS.map(p => {
                const r = p.range()
                const on = r.from === range.from && r.to === range.to
                return (
                  <button key={p.label} type="button" aria-pressed={on} onClick={() => setRange(r)} className="px-3 py-2 rounded-lg border text-xs font-bold transition-colors"
                    style={on ? { borderColor: 'var(--gold)', color: 'var(--gold-light)' } : { borderColor: 'var(--border)', color: 'var(--text-subtle)' }}>{p.label}</button>
                )
              })}
              <select aria-label="Show" value={activeFilter} onChange={e => pickFilter(e.target.value)} className={`${FIELD} !w-auto sm:ml-auto`}>
                <option value="all">All trips</option>
                <option value="todo">To complete</option>
                <option value="uber">Uber</option>
                {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>

            <div className={`hidden ${COLUMNS} text-xs text-[var(--text-muted)] pb-2 px-1`}>
              <span>Trip</span><span className="text-right">Fare, no tax</span><span>Who did it?</span><span className="text-right">Driver / Uber</span><span className="text-right">Company</span><span>Finished?</span><span>Driver paid?</span>
            </div>
            {days.map(d => (
              <Fragment key={d}>
                <h2 className="text-sm font-bold text-[var(--gold-light)] pt-4 pb-2 px-1" style={{ borderTop: '1px solid var(--surface)' }}>{d === today ? 'Today' : formatDateUS(d)}</h2>
                {shown.filter(r => r.date === d).sort(byTime).map(renderRow)}
              </Fragment>
            ))}
            {days.length === 0 && (
              <p className="text-sm text-[var(--text-muted)] py-6 px-1">{activeFilter === 'todo' ? 'Nothing to complete in this period.' : upcoming.length ? 'No trips up to today in this period.' : 'No trips in this period.'}</p>
            )}
            {upcoming.length > 0 && (
              <details className="mt-3 pt-4" style={{ borderTop: '1px solid var(--surface)' }}>
                <summary className="text-sm font-bold text-[var(--gold-light)] cursor-pointer px-1">Coming up: {trips(upcoming.length)}</summary>
                {upcoming.map(renderRow)}
              </details>
            )}
          </section>

          {people.length > 0 && (
            <section className="rounded-xl p-5" style={CARD}>
              <h2 className="text-base font-bold text-white">Pay your drivers</h2>
              <p className="text-xs text-[var(--text-muted)] mt-1 mb-3">Pay them as you normally do, then mark it here. This only keeps the record.</p>
              {people.map(p => (
                <div key={p.id} className="flex items-center justify-between gap-3 flex-wrap py-3" style={{ borderTop: '1px solid var(--surface)' }}>
                  <div>
                    <p className="font-bold text-white">{p.name}</p>
                    <p className="text-xs text-[var(--text-muted)]">{trips(p.done.length)} in this period, {money(total(p.done.map(s => s.provider_amount)))} earned</p>
                  </div>
                  {p.owed.length > 0 ? (
                    <div className="flex items-center gap-3">
                      <span className="text-sm text-[#ddd]">Owed <b style={{ color: YELLOW }}>{money(total(p.owed.map(s => s.provider_amount)))}</b></span>
                      <Button size="sm" variant="success" onClick={() => payAll(p.name, p.owed)}>Mark all paid</Button>
                    </div>
                  ) : <span className="text-sm" style={{ color: GREEN }}>All paid</span>}
                </div>
              ))}
            </section>
          )}

          {finished.length > 0 && (
            <details className="rounded-xl p-5" style={CARD}>
              <summary className="text-base font-bold text-white cursor-pointer">Compare company cars, own cars and Uber</summary>
              <div className="overflow-x-auto mt-3">
                <table className="w-full text-sm">
                  <thead><tr><th className={`${TH} text-left`}>Type</th><th className={`${TH} text-right`}>Trips</th><th className={`${TH} text-right`}>Fares</th><th className={`${TH} text-right`}>Driver / Uber</th><th className={`${TH} text-right`}>Company</th><th className={`${TH} text-right`}>Company %</th></tr></thead>
                  <tbody>
                    {([['company_vehicle', MODALITY_LABELS.company_vehicle], ['own_vehicle', MODALITY_LABELS.own_vehicle], ['uber', 'Uber']] as const).map(([key, label]) => {
                      const own = finished.filter(x => (x.row.assignment?.provider === 'uber' ? 'uber' : x.row.settlement?.modality ?? x.row.assignment?.modality) === key)
                      const fares = total(own.map(x => x.row.net))
                      const company = total(own.map(x => x.n.company))
                      return (
                        <tr key={key} style={{ borderTop: '1px solid var(--surface)' }}>
                          <td className="py-3 px-3 font-bold text-white">{label}</td>
                          <td className="py-3 px-3 text-right text-[#ddd]">{own.length}</td>
                          <td className="py-3 px-3 text-right text-[#ddd]">{money(fares)}</td>
                          <td className="py-3 px-3 text-right text-[#ddd]">{money(total(own.map(x => x.n.provider)))}</td>
                          <td className="py-3 px-3 text-right font-bold" style={{ color: own.length ? profitColor(company) : 'var(--text-faint)' }}>{money(company)}</td>
                          <td className="py-3 px-3 text-right text-[#ddd]">{fares > 0 ? `${((company / fares) * 100).toFixed(1)}%` : '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </>
      )}
    </div>
  )
}

function TripRow({ row, numbers, missing, drivers, onAssign, onFinish, onPay, onOpen }: {
  row: SheetRow
  numbers: Numbers | null
  missing: string | null
  drivers: Driver[]
  onAssign: (who: string, cost?: number | null) => void
  onFinish: (done: boolean) => void
  onPay: (paid: boolean) => void
  onOpen: () => void
}) {
  const a = row.assignment
  const who = !a ? '' : a.provider === 'uber' ? 'uber' : a.driver_id!
  const paid = !!row.settlement?.paid_at
  const savedCost = a?.external_cost === null || a?.external_cost === undefined ? '' : String(a.external_cost)
  const [cost, setCost] = useState(savedCost)
  useEffect(() => { setCost(savedCost) }, [savedCost])

  const costValid = cost.trim() !== '' && Number(cost) >= 0
  const typing = who === 'uber' && cost !== savedCost
  const saveCost = () => {
    if (!typing) return
    if (cost.trim() === '') onAssign('uber', null)
    else if (costValid) onAssign('uber', cents(Number(cost)) / 100)
    else setCost(savedCost)
  }
  // Follow the number while it is being typed.
  const n = typing ? (costValid ? { provider: Number(cost), company: uberProfit(row.net, Number(cost)), companyPct: null } : null) : numbers
  const final = !!row.settlement || (row.done && !missing)
  const label = 'xl:hidden text-xs text-[var(--text-muted)] block mb-1'

  return (
    <div data-trip={row.customer_name} className={`grid grid-cols-2 gap-x-4 gap-y-3 ${COLUMNS} items-start py-4 px-1`} style={{ borderTop: '1px solid var(--surface)' }}>
      <div className="col-span-2 xl:col-span-1 min-w-0">
        <button type="button" onClick={onOpen} title="Change the car, split a round trip or see the history" className="font-bold text-white text-left hover:text-[var(--gold-light)] underline decoration-dotted underline-offset-4">{row.customer_name}</button>
        <p className="text-xs text-[var(--text-muted)] mt-1">{row.leg === 'return' ? 'Return · ' : ''}{formatDateUS(row.date)}, {row.time || 'no time'}</p>
        <p className="text-xs text-[var(--text-muted)]">{row.route}</p>
        {row.lead_status !== 'paid' && row.lead_status !== 'hotel_b2b' && <p className="text-xs mt-1" style={{ color: YELLOW }}>{row.lead_status === 'deposit_paid' ? 'Customer still owes the balance' : 'Customer has not paid'}</p>}
        {row.price_changed && <p className="text-xs mt-1" style={{ color: YELLOW }}>Price edited after this trip finished; these are the original numbers</p>}
      </div>

      <div className="col-span-2 xl:col-span-1 xl:text-right text-sm text-[#ddd]"><span className={label}>Fare, no tax</span>{money(row.net)}</div>

      <div className="col-span-2 xl:col-span-1 flex flex-col gap-2">
        <label>
          <span className="sr-only">Who did {row.customer_name}’s trip?</span>
          <span aria-hidden="true" className={label}>Who did it?</span>
          <select className={FIELD} value={who} disabled={paid} onChange={e => onAssign(e.target.value)} style={!who && missing ? { borderColor: YELLOW } : undefined}>
            <option value="">Choose…</option>
            {drivers.filter(d => d.active !== false || d.id === who).map(d => (
              <option key={d.id} value={d.id} disabled={!d.modality && d.id !== who}>
                {d.name.trim()} {d.modality ? `(${d.modality === 'own_vehicle' ? 'own car' : 'company car'})` : '(set type in Drivers)'}
              </option>
            ))}
            <option value="uber">Uber</option>
          </select>
        </label>
        {who === 'uber' && (
          <label className="text-xs text-[var(--text-muted)]">What did Uber charge?
            <input type="number" inputMode="decimal" min={0} step="0.01" placeholder="$" className={`${FIELD} mt-1`} value={cost} onChange={e => setCost(e.target.value)} onBlur={saveCost}
              onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} style={!cost && missing ? { borderColor: YELLOW } : undefined} />
          </label>
        )}
        {a?.provider === 'driver' && a.vehicle_name && <p className="text-xs text-[var(--text-muted)]">{a.vehicle_name}{a.modality ? `, ${a.modality === 'own_vehicle' ? 'own car' : 'company car'}` : ''}</p>}
        {missing && !(typing && costValid && missing.startsWith('Enter')) && <p className="text-xs" style={{ color: YELLOW }}>{missing}</p>}
      </div>

      <div className="xl:text-right text-sm" style={{ color: n ? '#ddd' : 'var(--text-faint)' }}>
        <span className={label}>{who === 'uber' ? 'Uber gets' : 'Driver gets'}</span>
        {n ? money(n.provider) : '—'}
        {n && n.companyPct !== null && <p className="text-xs text-[var(--text-muted)]">{Math.round((100 - n.companyPct) * 100) / 100}%</p>}
      </div>
      <div className="xl:text-right text-sm font-bold" style={{ color: n ? profitColor(n.company) : 'var(--text-faint)' }}>
        <span className={`${label} font-normal`}>Company</span>
        {n ? money(n.company) : '—'}
        {n && n.companyPct !== null && <p className="text-xs font-normal text-[var(--text-muted)]">{n.companyPct}%</p>}
        {n && n.company < 0 && <p className="text-xs font-normal">Loss</p>}
      </div>

      <label className="flex items-center gap-2 text-sm text-[#ddd] cursor-pointer min-h-[40px]">
        <input type="checkbox" className="w-6 h-6 accent-[var(--gold)]" checked={row.done} disabled={paid} onChange={e => onFinish(e.target.checked)} />
        Finished
      </label>

      <div className="text-sm min-h-[40px] flex items-center">
        {who === 'uber' || !who ? <span className="text-[var(--text-faint)]">—</span>
          : paid ? <button type="button" title="Mark as unpaid" onClick={() => onPay(false)} className="font-bold hover:underline text-left" style={{ color: GREEN }}>Paid {new Date(row.settlement!.paid_at!).toLocaleDateString('en-US')}</button>
          : row.settlement ? <Button size="sm" variant="secondary" onClick={() => onPay(true)}>Mark paid</Button>
          : <span className="text-xs text-[var(--text-faint)]">{final ? 'Saving…' : 'When it finishes'}</span>}
      </div>
    </div>
  )
}
