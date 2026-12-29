'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Button from '@/components/ui/Button'
import { CalendarRangeFilter } from '@/components/CalendarPicker'
import { formatDateUS } from '@/lib/dateUtils'
import { MODALITY_LABELS, UNSETTLED_LABELS, money, type Leg, type Settlement, type UnsettledReason } from '@/lib/driverSplit'

// CRM "Trip Profit" tab: what the company, the drivers and Uber got from every
// finished trip, and which drivers are still owed money.

type Row = Settlement & { lead_status: string | null; price_changed: boolean }
interface Unsettled { lead_id: string; leg: Leg; trip_date: string; customer_name: string; route: string; reason: UnsettledReason | null }
interface Report { settlements: Row[]; owed: Settlement[]; unsettled: Unsettled[] }

const CARD = { background: 'var(--bg)', border: '1px solid var(--surface)' }
const TH = 'py-2 px-3 text-xs uppercase tracking-widest font-medium text-[var(--text-muted)] whitespace-nowrap'
const GREEN = '#4ade80'
const RED = '#f87171'
const YELLOW = '#facc15'
const COLLECTED = ['paid', 'hotel_b2b']

const typeOf = (s: Settlement) => (s.provider === 'uber' ? 'uber' : s.modality!)
const TYPES = [
  { key: 'company_vehicle', label: MODALITY_LABELS.company_vehicle },
  { key: 'own_vehicle', label: MODALITY_LABELS.own_vehicle },
  { key: 'uber', label: 'Uber' },
] as const

// Added in cents so long lists don't drift.
const sum = (rows: Settlement[], key: 'net_amount' | 'provider_amount' | 'company_amount') =>
  rows.reduce((t, r) => t + Math.round(r[key] * 100), 0) / 100
const day = (d: Date) => d.toLocaleDateString('en-CA')
const monthRange = (offset: number) => {
  const now = new Date()
  return { from: day(new Date(now.getFullYear(), now.getMonth() + offset, 1)), to: day(new Date(now.getFullYear(), now.getMonth() + offset + 1, 0)) }
}
const PRESETS = [
  { label: 'This month', range: () => monthRange(0) },
  { label: 'Last month', range: () => monthRange(-1) },
  { label: 'This year', range: () => ({ from: `${new Date().getFullYear()}-01-01`, to: `${new Date().getFullYear()}-12-31` }) },
]
const trips = (n: number) => `${n} trip${n === 1 ? '' : 's'}`
const profitColor = (n: number) => (n < 0 ? RED : GREEN)

export default function TripProfitPanel({ password, refreshKey, onOpenTrip, notify, confirm }: {
  password: string
  refreshKey: string
  onOpenTrip: (leadId: string) => void
  notify: (message: string, type?: 'success' | 'error' | 'info') => void
  confirm: (message: string, options?: { danger?: boolean }) => Promise<boolean>
}) {
  const [range, setRange] = useState(() => monthRange(0))
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('all')
  const [saving, setSaving] = useState(false)
  const [reloads, setReloads] = useState(0)

  useEffect(() => {
    // Ignore a slow answer for a period that is no longer selected.
    let current = true
    fetch(`/api/admin/settlements?from=${range.from}&to=${range.to}`, { headers: { authorization: `Bearer ${password}` }, cache: 'no-store' })
      .then(async res => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Could not load the report')
        if (current) { setReport(data); setError('') }
      })
      .catch(e => { if (current) { setReport(null); setError(e.message) } })
    return () => { current = false }
  }, [password, range, refreshKey, reloads])

  const send = useCallback(async (url: string, method: string, body: object) => {
    setSaving(true)
    try {
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', authorization: `Bearer ${password}` }, body: JSON.stringify(body) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not save')
      return data
    } catch (e: any) {
      notify(e.message, 'error')
      return null
    } finally {
      setSaving(false)
      setReloads(n => n + 1)
    }
  }, [password, notify])

  const setPaid = async (rows: Settlement[], paid: boolean, question: string) => {
    if (!(await confirm(question, { danger: !paid }))) return
    if (await send('/api/admin/settlements', 'PATCH', { ids: rows.map(r => r.id), paid })) notify(paid ? 'Marked as paid' : 'Marked as unpaid', 'success')
  }

  const driverRows = useMemo(() => {
    if (!report) return []
    const map = new Map<string, { id: string; name: string; done: Settlement[]; owed: Settlement[] }>()
    const entry = (s: Settlement) => {
      const e = map.get(s.driver_id!) || { id: s.driver_id!, name: s.driver_name || 'Driver', done: [], owed: [] }
      map.set(e.id, e)
      return e
    }
    report.settlements.filter(s => s.provider === 'driver').forEach(s => entry(s).done.push(s))
    report.owed.forEach(s => entry(s).owed.push(s))
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name))
  }, [report])

  const rows = report?.settlements || []
  const driverTrips = rows.filter(r => r.provider === 'driver')
  const uberTrips = rows.filter(r => r.provider === 'uber')
  const net = sum(rows, 'net_amount')
  const profit = sum(rows, 'company_amount')
  // A driver who isn't in this period any more falls back to every trip.
  const activeFilter = filter === 'all' || TYPES.some(t => t.key === filter) || driverRows.some(d => d.id === filter) ? filter : 'all'
  const shown = rows
    .filter(r => activeFilter === 'all' || typeOf(r) === activeFilter || r.driver_id === activeFilter)
    .sort((a, b) => b.trip_date.localeCompare(a.trip_date) || a.customer_name.localeCompare(b.customer_name))

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold mb-1" style={{ fontFamily: 'Georgia, serif' }}>Trip Profit</h1>
        <p className="text-sm text-[var(--text-muted)]">What the company kept from each finished trip, after tax, drivers and Uber.</p>
      </div>

      <section className="rounded-xl p-5 flex items-center gap-3 flex-wrap" style={CARD}>
        <CalendarRangeFilter from={range.from} to={range.to} onChange={(from, to) => { if (from && to) setRange({ from, to }) }} />
        {PRESETS.map(p => (
          <button key={p.label} onClick={() => setRange(p.range())}
            className="px-2.5 py-1.5 rounded-lg border border-[var(--border)] text-[11px] font-bold uppercase tracking-wider text-[var(--text-subtle)] hover:text-[var(--gold-light)] hover:border-[var(--gold)] transition-colors">
            {p.label}
          </button>
        ))}
        <span className="text-xs text-[var(--text-faint)]">By trip date</span>
      </section>

      {error && <p role="alert" className="text-sm" style={{ color: RED }}>{error}</p>}
      {!report && !error && <p className="text-sm text-[var(--text-muted)]">Loading…</p>}

      {report && (
        <>
          {report.unsettled.length > 0 && (
            <section className="rounded-xl p-5" style={{ background: 'rgba(250,204,21,0.06)', border: '1px solid rgba(250,204,21,0.35)' }}>
              <h2 className="text-sm font-bold" style={{ color: YELLOW }}>{trips(report.unsettled.length)} done but not counted yet</h2>
              <ul className="mt-3 flex flex-col gap-2">
                {report.unsettled.map(u => (
                  <li key={`${u.lead_id}-${u.leg}`} className="flex items-center justify-between gap-3 flex-wrap text-sm">
                    <span className="min-w-0 text-[#ddd]">
                      <b className="text-white">{u.customer_name}</b> · {formatDateUS(u.trip_date)}{u.leg === 'return' ? ' · return' : ''}
                      <span className="block text-xs text-[var(--text-muted)]">{u.reason ? UNSETTLED_LABELS[u.reason] : 'Ready to be counted'}</span>
                    </span>
                    {u.reason === 'no_assignment' || u.reason === 'no_cost'
                      ? <Button size="sm" variant="secondary" onClick={() => onOpenTrip(u.lead_id)}>{u.reason === 'no_cost' ? 'Enter Uber cost' : 'Assign'}</Button>
                      : !u.reason && <Button size="sm" variant="secondary" disabled={saving} onClick={() => send('/api/admin/trip-completion', 'PUT', { lead_id: u.lead_id, leg: u.leg, done: true })}>Count it</Button>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {[
              { label: 'Fares without tax', value: net, color: '#fff', caption: `${trips(rows.length)} done` },
              { label: 'For drivers', value: sum(driverTrips, 'provider_amount'), color: '#fff', caption: trips(driverTrips.length) },
              { label: 'Paid to Uber', value: sum(uberTrips, 'provider_amount'), color: '#fff', caption: trips(uberTrips.length) },
              { label: 'Company profit', value: profit, color: profitColor(profit), caption: net > 0 ? `${((profit / net) * 100).toFixed(1)}% of the fares` : 'no trips in this period' },
            ].map(c => (
              <div key={c.label} className="rounded-xl p-6 flex flex-col gap-2" style={CARD}>
                <p className="text-xs uppercase tracking-wider font-semibold text-[var(--text-muted)]">{c.label}</p>
                <p className="text-3xl font-bold" style={{ color: c.color }}>{money(c.value)}</p>
                <p className="text-xs text-[var(--text-faint)]">{c.caption}</p>
              </div>
            ))}
          </section>

          <section className="rounded-xl p-6" style={CARD}>
            <h2 className="text-sm font-bold uppercase tracking-wider mb-4 text-[var(--text-muted)]">By type of trip</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr>
                  <th className={`${TH} text-left`}>Type</th><th className={`${TH} text-right`}>Trips</th><th className={`${TH} text-right`}>Fares</th>
                  <th className={`${TH} text-right`}>Driver / Uber</th><th className={`${TH} text-right`}>Company</th><th className={`${TH} text-right`}>Company %</th>
                </tr></thead>
                <tbody>
                  {TYPES.map(t => {
                    const own = rows.filter(r => typeOf(r) === t.key)
                    const fares = sum(own, 'net_amount')
                    const company = sum(own, 'company_amount')
                    return (
                      <tr key={t.key} style={{ borderTop: '1px solid var(--surface)' }}>
                        <td className="py-3 px-3 font-bold text-white">{t.label}</td>
                        <td className="py-3 px-3 text-right text-[#ddd]">{own.length}</td>
                        <td className="py-3 px-3 text-right text-[#ddd]">{money(fares)}</td>
                        <td className="py-3 px-3 text-right text-[#ddd]">{money(sum(own, 'provider_amount'))}</td>
                        <td className="py-3 px-3 text-right font-bold" style={{ color: own.length ? profitColor(company) : 'var(--text-faint)' }}>{money(company)}</td>
                        <td className="py-3 px-3 text-right text-[#ddd]">{fares > 0 ? `${((company / fares) * 100).toFixed(1)}%` : '—'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-xl p-6" style={CARD}>
            <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-muted)]">Driver payments</h2>
            <p className="text-xs text-[var(--text-faint)] mt-1 mb-4">“Owed” includes unpaid trips from any date. Marking as paid only keeps the record; it does not send money.</p>
            {driverRows.length === 0 ? <p className="text-sm text-[var(--text-muted)]">No driver trips in this period and nothing owed.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr>
                    <th className={`${TH} text-left`}>Driver</th><th className={`${TH} text-right`}>Trips</th><th className={`${TH} text-right`}>Earned</th>
                    <th className={`${TH} text-right`}>Already paid</th><th className={`${TH} text-right`}>Owed</th><th className={TH} />
                  </tr></thead>
                  <tbody>
                    {driverRows.map(d => {
                      const owed = sum(d.owed, 'provider_amount')
                      return (
                        <tr key={d.id} style={{ borderTop: '1px solid var(--surface)' }}>
                          <td className="py-3 px-3 font-bold text-white">{d.name}</td>
                          <td className="py-3 px-3 text-right text-[#ddd]">{d.done.length}</td>
                          <td className="py-3 px-3 text-right text-[#ddd]">{money(sum(d.done, 'provider_amount'))}</td>
                          <td className="py-3 px-3 text-right text-[#ddd]">{money(sum(d.done.filter(s => s.paid_at), 'provider_amount'))}</td>
                          <td className="py-3 px-3 text-right font-bold" style={{ color: d.owed.length ? YELLOW : 'var(--text-faint)' }}>{money(owed)}</td>
                          <td className="py-3 px-3 text-right">
                            {d.owed.length > 0 && (
                              <Button size="sm" variant="success" disabled={saving}
                                onClick={() => setPaid(d.owed, true, `Mark ${money(owed)} to ${d.name} as paid? It covers ${trips(d.owed.length)}, including any from other dates.`)}>
                                Mark all paid
                              </Button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="rounded-xl p-6" style={CARD}>
            <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
              <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-muted)]">Trips</h2>
              <select aria-label="Show trips" value={activeFilter} onChange={e => setFilter(e.target.value)}
                className="rounded-lg bg-[var(--bg-deep)] border border-[var(--surface-alt)] p-2 text-sm text-white outline-none focus:border-[var(--gold)]">
                <option value="all">All trips</option>
                <optgroup label="Type">{TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}</optgroup>
                {driverRows.length > 0 && <optgroup label="Driver">{driverRows.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</optgroup>}
              </select>
            </div>
            {shown.length === 0 ? <p className="text-sm text-[var(--text-muted)]">No finished trips here. Mark a trip as done in Dispatch to see it.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr>
                    <th className={`${TH} text-left`}>Date</th><th className={`${TH} text-left`}>Customer</th><th className={`${TH} text-left`}>Who did it</th>
                    <th className={`${TH} text-right`}>Fare</th><th className={`${TH} text-right`}>Driver / Uber</th><th className={`${TH} text-right`}>Company</th><th className={`${TH} text-right`}>Driver payment</th>
                  </tr></thead>
                  <tbody>
                    {shown.map(s => (
                      <tr key={s.id} className="align-top" style={{ borderTop: '1px solid var(--surface)' }}>
                        <td className="py-3 px-3 text-[#ddd] whitespace-nowrap">{formatDateUS(s.trip_date)}</td>
                        <td className="py-3 px-3 min-w-[180px]">
                          <button onClick={() => onOpenTrip(s.lead_id)} className="font-bold text-white text-left hover:text-[var(--gold-light)]">{s.customer_name}{s.leg === 'return' ? ' ↩' : ''}</button>
                          <p className="text-xs text-[var(--text-muted)]">{s.route}</p>
                          {!COLLECTED.includes(s.lead_status || '') && <p className="text-xs" style={{ color: YELLOW }}>{s.lead_status === 'deposit_paid' ? 'Customer still owes the balance' : 'Customer has not paid'}</p>}
                          {s.price_changed && <p className="text-xs" style={{ color: YELLOW }}>Price edited after this trip was done; these are the original numbers</p>}
                        </td>
                        <td className="py-3 px-3 text-[#ddd]">
                          {s.provider === 'uber' ? 'Uber' : s.driver_name}
                          {s.provider === 'driver' && <p className="text-xs text-[var(--text-muted)]">{MODALITY_LABELS[s.modality!]}{s.vehicle_name ? ` · ${s.vehicle_name}` : ''}</p>}
                        </td>
                        <td className="py-3 px-3 text-right text-[#ddd]">{money(s.net_amount)}</td>
                        <td className="py-3 px-3 text-right text-[#ddd]">{money(s.provider_amount)}{s.company_pct !== null && <p className="text-xs text-[var(--text-muted)]">{Math.round((100 - s.company_pct) * 100) / 100}%</p>}</td>
                        <td className="py-3 px-3 text-right font-bold" style={{ color: profitColor(s.company_amount) }}>{money(s.company_amount)}{s.company_pct !== null && <p className="text-xs font-normal text-[var(--text-muted)]">{s.company_pct}%</p>}</td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          {s.provider === 'uber' ? <span className="text-[var(--text-faint)]">—</span> : s.paid_at ? (
                            <button disabled={saving} title="Mark as unpaid" className="text-xs font-bold hover:underline" style={{ color: GREEN }}
                              onClick={() => setPaid([s], false, `Mark ${money(s.provider_amount)} to ${s.driver_name} as unpaid again?`)}>
                              Paid {new Date(s.paid_at).toLocaleDateString('en-US')}
                            </button>
                          ) : (
                            <Button size="sm" variant="secondary" disabled={saving} onClick={() => setPaid([s], true, `Mark ${money(s.provider_amount)} to ${s.driver_name} as paid?`)}>Mark paid</Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
