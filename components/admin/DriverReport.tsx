'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Download } from 'lucide-react'
import Button from '@/components/ui/Button'
import { CalendarRangeFilter } from '@/components/CalendarPicker'
import { PRESETS, day, monthRange, profitColor, trips } from '@/components/admin/TripsSheet'
import { formatDateUS } from '@/lib/dateUtils'
import { buildDriverReport, carLabel, downloadExcel, downloadPdf, EVERYONE, paidLabel, periodLabel, shareLabel, UBER } from '@/lib/driverReport'
import { money, type Driver, type Settlement, type SheetRow } from '@/lib/driverSplit'

// CRM "Driver Report" tab: read only. Pick a driver and dates, see every
// finished trip with its split, and download it to share.

const CARD = { background: 'var(--bg)', border: '1px solid var(--surface)' }
const TH = 'py-2 px-3 text-xs font-medium text-[var(--text-muted)] whitespace-nowrap'
const TD = 'py-3 px-3 text-sm text-[#ddd] align-top'
const LINE = { borderTop: '1px solid var(--surface)' }
const YELLOW = '#facc15'
const GREEN = '#4ade80'

export default function DriverReport({ password, refreshKey, drivers, onOpenTrips, notify }: {
  password: string
  refreshKey: string
  drivers: Driver[]
  onOpenTrips: () => void
  notify: (message: string, type?: 'success' | 'error' | 'info') => void
}) {
  const [range, setRange] = useState(() => monthRange(0))
  const [who, setWho] = useState(EVERYONE)
  const [data, setData] = useState<{ from: string; to: string; rows: SheetRow[]; owed: Settlement[] } | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState('')

  useEffect(() => {
    let current = true
    setError('')
    fetch(`/api/admin/settlements?from=${range.from}&to=${range.to}`, { cache: 'no-store', headers: { authorization: `Bearer ${password}` } })
      .then(async res => {
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.error || 'Could not load the report')
        if (current) setData({ ...range, ...body })
      })
      .catch(e => { if (current) { setData(null); setError(e.message) } })
    return () => { current = false }
  }, [password, range, refreshKey])

  // Never show one period's numbers under another period's dates.
  const report = useMemo(() => (data && data.from === range.from && data.to === range.to
    ? buildDriverReport({ ...data, drivers, who, today: day(new Date()) })
    : null), [data, range, drivers, who])

  const download = useCallback(async (kind: string, run: () => Promise<void>) => {
    setSaving(kind)
    try { await run() } catch { notify(`Could not create the ${kind} file. Try again.`, 'error') }
    setSaving('')
  }, [notify])

  const all = who === EVERYONE
  const t = report?.totals
  const cards = !t ? [] : [
    { label: 'Finished trips', value: String(t.trips), note: `${money(t.fares)} in fares, before tax` },
    { label: all ? 'Drivers and Uber' : who === UBER ? 'Uber charged' : 'Driver earned', value: money(t.provider), note: 'In this period' },
    { label: 'Company earned', value: money(t.company), note: 'In this period', color: profitColor(t.company) },
    ...(who === UBER ? [] : [{
      label: all ? 'Still owed to drivers' : 'Still owed', value: money(t.owed), color: t.owed > 0 ? YELLOW : GREEN,
      note: `${money(t.paid)} already paid${report!.owedOtherDates > 0 ? `. Also owed from other dates: ${money(report!.owedOtherDates)}` : ''}`,
    }]),
  ]

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold mb-1" style={{ fontFamily: 'Georgia, serif' }}>Driver Report</h1>
        <p className="text-sm text-[var(--text-muted)]">Choose a driver and the dates. You will see how much each trip gives the driver and the company.</p>
      </div>

      <section className="rounded-xl p-4 sm:p-5 flex items-end gap-4 flex-wrap" style={CARD}>
        <label className="text-xs text-[var(--text-muted)]">Driver
          <select value={who} onChange={e => setWho(e.target.value)} className="block mt-1 min-w-[220px] rounded-lg bg-[var(--bg-deep)] border border-[var(--surface-alt)] p-2.5 text-sm text-white outline-none focus:border-[var(--gold)]">
            <option value={EVERYONE}>All drivers and Uber</option>
            {[...drivers].sort((a, b) => a.name.trim().localeCompare(b.name.trim())).map(d => <option key={d.id} value={d.id}>{d.name.trim()}</option>)}
            <option value={UBER}>Uber</option>
          </select>
        </label>
        <div>
          <p className="text-xs text-[var(--text-muted)] mb-1">Dates</p>
          <div className="flex items-center gap-2 flex-wrap">
            <CalendarRangeFilter from={range.from} to={range.to} onChange={(from, to) => { if (from && to) setRange({ from, to }) }} />
            {PRESETS.map(p => {
              const r = p.range()
              const on = r.from === range.from && r.to === range.to
              return (
                <button key={p.label} type="button" aria-pressed={on} onClick={() => setRange(r)} className="px-3 py-2 rounded-lg border text-xs font-bold transition-colors"
                  style={on ? { borderColor: 'var(--gold)', color: 'var(--gold-light)' } : { borderColor: 'var(--border)', color: 'var(--text-subtle)' }}>{p.label}</button>
              )
            })}
          </div>
        </div>
        <div className="flex gap-2 flex-wrap xl:ml-auto">
          <Button variant="primary" icon={<Download size={14} />} disabled={!report?.trips.length || !!saving} onClick={() => download('PDF', () => downloadPdf(report!))}>{saving === 'PDF' ? 'Creating…' : 'Download PDF'}</Button>
          <Button icon={<Download size={14} />} disabled={!report?.trips.length || !!saving} onClick={() => download('Excel', () => downloadExcel(report!))}>{saving === 'Excel' ? 'Creating…' : 'Download Excel'}</Button>
        </div>
      </section>

      {error && <p role="alert" className="text-sm text-[#f87171]">{error}</p>}
      {!report && !error && <p className="text-sm text-[var(--text-muted)]">Loading…</p>}

      {report && (
        <>
          <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {cards.map(c => (
              <div key={c.label} className="rounded-xl p-5" style={CARD}>
                <p className="text-sm text-[var(--text-muted)]">{c.label}</p>
                <p className="text-3xl font-bold mt-1" style={{ color: c.color || '#fff' }}>{c.value}</p>
                <p className="text-xs text-[var(--text-muted)] mt-1">{c.note}</p>
              </div>
            ))}
          </section>

          {report.notCounted > 0 && (
            <p className="text-sm" style={{ color: YELLOW }}>
              {trips(report.notCounted)} not counted because something is missing or not marked “Finished”.{' '}
              <button type="button" onClick={onOpenTrips} className="underline underline-offset-4 font-bold">Complete them in Trips</button>
            </p>
          )}

          {report.trips.length === 0 && (
            <section className="rounded-xl p-6" style={CARD}>
              <p className="text-sm text-[var(--text-muted)]">{all ? 'No finished trips' : `No finished trips for ${report.name}`} in {periodLabel(report)}. Try other dates.</p>
            </section>
          )}

          {all && report.people.length > 0 && (
            <section className="rounded-xl p-5" style={CARD}>
              <h2 className="text-base font-bold text-white mb-3">Totals for each driver</h2>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead><tr><th className={`${TH} text-left`}>Who</th>{['Trips', 'Fares, no tax', 'Driver / Uber gets', 'Company gets', 'Paid', 'Still owed'].map(h => <th key={h} className={`${TH} text-right`}>{h}</th>)}</tr></thead>
                  <tbody>
                    {report.people.map(p => (
                      <tr key={p.id} style={LINE}>
                        <td className={TD}><button type="button" title="See this report" onClick={() => setWho(p.id)} className="font-bold text-white underline decoration-dotted underline-offset-4 hover:text-[var(--gold-light)] text-left">{p.name}</button></td>
                        <td className={`${TD} text-right`}>{p.trips}</td>
                        <td className={`${TD} text-right`}>{money(p.fares)}</td>
                        <td className={`${TD} text-right`}>{money(p.provider)}</td>
                        <td className={`${TD} text-right font-bold`} style={{ color: profitColor(p.company) }}>{money(p.company)}</td>
                        <td className={`${TD} text-right`}>{p.id === UBER ? '—' : money(p.paid)}</td>
                        <td className={`${TD} text-right`} style={p.owed > 0 ? { color: YELLOW } : undefined}>{p.id === UBER ? '—' : money(p.owed)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {report.trips.length > 0 && (
            <section className="rounded-xl p-5" style={CARD}>
              <div className="flex items-baseline justify-between gap-3 flex-wrap mb-3">
                <h2 className="text-base font-bold text-white">{all ? 'Every trip' : `Trips by ${report.name}`}</h2>
                {!all && <button type="button" onClick={() => setWho(EVERYONE)} className="text-sm underline underline-offset-4 text-[var(--gold-light)]">Back to all drivers</button>}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead><tr>
                    {['Date', ...(all ? ['Who'] : []), 'Customer', 'Car'].map(h => <th key={h} className={`${TH} text-left`}>{h}</th>)}
                    {['Fare, no tax', who === UBER ? 'Uber charged' : all ? 'Driver / Uber gets' : 'Driver gets', 'Company gets', 'Driver paid?'].map(h => <th key={h} className={`${TH} text-right`}>{h}</th>)}
                  </tr></thead>
                  <tbody>
                    {report.trips.map(s => (
                      <tr key={s.id} style={LINE}>
                        <td className={`${TD} whitespace-nowrap`}>{formatDateUS(s.trip_date)}</td>
                        {all && <td className={`${TD} font-bold`}>{s.provider === 'uber' ? 'Uber' : s.driver_name || 'Driver'}</td>}
                        <td className={TD}><span className="font-bold text-white">{s.customer_name}</span><span className="block text-xs text-[var(--text-muted)] mt-1">{s.leg === 'return' ? 'Return · ' : ''}{s.route}</span></td>
                        <td className={TD}>{carLabel(s)}</td>
                        <td className={`${TD} text-right`}>{money(s.net_amount)}</td>
                        <td className={`${TD} text-right`}>{money(s.provider_amount)}{s.company_pct !== null && <span className="block text-xs text-[var(--text-muted)]">{shareLabel(s)}</span>}</td>
                        <td className={`${TD} text-right font-bold`} style={{ color: profitColor(s.company_amount) }}>{money(s.company_amount)}{s.company_pct !== null && <span className="block text-xs font-normal text-[var(--text-muted)]">{s.company_pct}%</span>}</td>
                        <td className={`${TD} text-right whitespace-nowrap`} style={s.provider === 'uber' ? undefined : { color: s.paid_at ? GREEN : YELLOW }}>{paidLabel(s)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}
