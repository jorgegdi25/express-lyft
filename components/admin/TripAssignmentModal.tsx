'use client'

import { useCallback, useEffect, useState } from 'react'
import { X } from 'lucide-react'
import Button from '@/components/ui/Button'
import { formatDateUS } from '@/lib/dateUtils'
import {
  legAmounts, legFares, money, resolveModality, splitFare, uberProfit, MODALITY_LABELS,
  type CommissionRate, type Driver, type Leg, type Settlement, type TripAssignment, type Vehicle,
} from '@/lib/driverSplit'

// Assign who does each leg of a reservation: a driver (with a car) or Uber.
// The outbound and the return are independent, so either can be reassigned
// when nobody is available.

const INPUT = 'w-full rounded-lg bg-[var(--bg-deep)] border border-[var(--surface-alt)] p-2.5 text-sm text-white outline-none focus:border-[var(--gold)]'

export interface AssignableLead {
  id: string
  customer_name: string
  pickup: string
  destination: string
  date?: string
  time?: string
  return_date?: string
  return_time?: string
  return_pickup?: string | null
  return_destination?: string | null
  trip_type?: string
  amount_usd?: number
  service_type?: string | null
  payment_source?: string | null
  status?: string | null
  outbound_amount?: number | null
}

interface HistoryRow { id: string; leg: Leg; from_label: string; to_label: string; reason: string | null; created_at: string }

const LEG_LABELS: Record<Leg, string> = { outbound: 'Outbound', return: 'Return' }

export default function TripAssignmentModal({ password, lead, drivers, vehicles, rates, assignments, onAssigned, onOutboundAmount, onNotify, onClose, notify }: {
  password: string
  lead: AssignableLead
  drivers: Driver[]
  vehicles: Vehicle[]
  rates: CommissionRate[]
  assignments: TripAssignment[]
  onAssigned: (leg: Leg, a: TripAssignment | null) => void
  onOutboundAmount: (value: number | null) => void
  onNotify: (driver: Driver, leg: Leg) => void
  onClose: () => void
  notify: (message: string, type?: 'success' | 'error' | 'info') => void
}) {
  const roundTrip = lead.trip_type === 'round-trip'
  const isTransport = !lead.service_type || lead.service_type === 'transport'
  const total = Number(lead.amount_usd || 0)
  const amounts = legAmounts(total, roundTrip, lead.outbound_amount)
  const fares = legFares(lead)
  const [price, setPrice] = useState(amounts.outbound.toFixed(2))
  const [saving, setSaving] = useState(false)
  const [history, setHistory] = useState<HistoryRow[]>([])
  const [closed, setClosed] = useState<Settlement[]>([])

  const headers = { 'Content-Type': 'application/json', authorization: `Bearer ${password}` }

  const loadHistory = useCallback(async () => {
    const options: RequestInit = { headers: { authorization: `Bearer ${password}` }, cache: 'no-store' }
    const [res, closedRes] = await Promise.all([
      fetch(`/api/admin/trip-assignments?lead_id=${lead.id}`, options),
      fetch(`/api/admin/settlements?lead_id=${lead.id}`, options),
    ])
    if (res.ok) setHistory(await res.json())
    if (closedRes.ok) setClosed(await closedRes.json())
  }, [lead.id, password])
  useEffect(() => { loadHistory() }, [loadHistory])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const send = async (method: string, body: object) => {
    setSaving(true)
    try {
      const res = await fetch('/api/admin/trip-assignments', { method, headers, body: JSON.stringify({ lead_id: lead.id, ...body }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not save')
      return data
    } catch (err: any) {
      notify(err.message || 'Could not save', 'error')
      return null
    } finally {
      setSaving(false)
    }
  }

  const saveLeg = async (leg: Leg, body: object) => {
    const data = await send('PUT', { leg, ...body })
    if (!data) return false
    onAssigned(leg, data.assignment)
    loadHistory()
    notify(`${roundTrip ? LEG_LABELS[leg] : 'Trip'} updated`, 'success')
    return true
  }

  const savePrice = async (value: number | null) => {
    const data = await send('PATCH', { outbound_amount: value })
    if (!data) return
    onOutboundAmount(data.outbound_amount)
    setPrice(legAmounts(total, true, data.outbound_amount).outbound.toFixed(2))
    notify('Trip prices updated', 'success')
  }

  const priceNumber = Number(price)
  const priceValid = price.trim() !== '' && priceNumber >= 0 && priceNumber <= total
  const priceChanged = priceValid && Math.round(priceNumber * 100) !== Math.round(amounts.outbound * 100)
  const manualPrice = lead.outbound_amount !== null && lead.outbound_amount !== undefined

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Assign trip" className="bg-[var(--bg)] border border-[var(--border-soft)] rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between p-5 border-b border-[#222]">
          <div>
            <p className="text-[10px] uppercase tracking-widest text-[var(--gold)] font-bold mb-1">Assign trip</p>
            <h2 className="text-lg font-bold text-white">{lead.customer_name}</h2>
          </div>
          <button aria-label="Close" onClick={onClose} className="text-[var(--text-muted)] hover:text-white"><X size={20} /></button>
        </div>

        <div className="flex flex-col gap-5 p-5 overflow-y-auto">
          {roundTrip && isTransport && (
            <div className="rounded-xl p-4 flex flex-col gap-3" style={{ background: 'var(--surface)' }}>
              <p className="text-sm text-[#ddd]">Reservation total <b className="text-white">${total.toFixed(2)}</b> {fares.taxIncluded ? 'with tax included' : 'before tax'}, {manualPrice && !amounts.stale ? 'split by hand' : 'split in half'}.</p>
              {amounts.stale && <p className="text-xs" style={{ color: '#facc15' }}>The outbound price set by hand is higher than the new total, so the trip is split in half again.</p>}
              <div className="flex items-end gap-3 flex-wrap">
                <label className="text-xs text-[var(--text-muted)] flex flex-col gap-1">Outbound price
                  <input type="number" min={0} max={total} step="0.01" className={`${INPUT} !w-28`} value={price} onChange={e => setPrice(e.target.value)} />
                </label>
                <span className="text-xs text-[var(--text-muted)] pb-3">Return price <b className="text-sm text-white">{priceValid ? `$${(Math.round((total - priceNumber) * 100) / 100).toFixed(2)}` : '—'}</b></span>
                <Button size="sm" variant="primary" disabled={saving || !priceChanged || closed.length > 0} onClick={() => savePrice(priceNumber)}>Save prices</Button>
                {manualPrice && <Button size="sm" variant="ghost" disabled={saving || closed.length > 0} onClick={() => savePrice(null)}>Back to half and half</Button>}
              </div>
              {closed.length > 0 && <p className="text-xs text-[var(--text-muted)]">A trip is already done, so these prices are locked. Undo “Trip done” to change them.</p>}
              {!priceValid && <p className="text-xs" style={{ color: '#f87171' }}>Enter a price from $0 to ${total.toFixed(2)}.</p>}
            </div>
          )}

          {(roundTrip ? ['outbound', 'return'] as Leg[] : ['outbound'] as Leg[]).map(leg => {
            const current = assignments.find(a => a.leg === leg) || null
            return (
              <LegEditor
                // Remount when the saved assignment changes so the form resets to it.
                key={`${leg}-${current?.provider}-${current?.driver_id}-${current?.vehicle_id}-${current?.external_cost}`}
                title={roundTrip ? LEG_LABELS[leg] : 'Trip'}
                route={leg === 'return'
                  ? `${lead.return_pickup || lead.destination} → ${lead.return_destination || lead.pickup}`
                  : `${lead.pickup} → ${lead.destination}`}
                when={leg === 'return' ? `${formatDateUS(lead.return_date || '')} · ${lead.return_time || 'TBD'}` : `${formatDateUS(lead.date || '')} · ${lead.time || 'TBD'}`}
                fare={isTransport ? { ...fares[leg], taxIncluded: fares.taxIncluded } : null}
                closed={closed.find(c => c.leg === leg) || null}
                current={current}
                drivers={drivers}
                vehicles={vehicles}
                rates={rates}
                saving={saving}
                onSave={body => saveLeg(leg, body)}
                onNotify={d => onNotify(d, leg)}
              />
            )
          })}

          {history.length > 0 && (
            <div>
              <p className="text-[10px] uppercase tracking-widest font-bold text-[var(--text-faint)] mb-2">Changes</p>
              <ul className="flex flex-col gap-1.5 text-xs text-[var(--text-muted)]">
                {history.map(h => (
                  <li key={h.id}>
                    {new Date(h.created_at).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' })}{roundTrip ? ` · ${LEG_LABELS[h.leg]}` : ''} · {h.from_label} → <span className="text-[#ddd]">{h.to_label}</span>{h.reason ? ` · ${h.reason}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function LegEditor({ title, route, when, fare, closed, current, drivers, vehicles, rates, saving, onSave, onNotify }: {
  title: string
  route: string
  when: string
  fare: { price: number; net: number; taxIncluded: boolean } | null
  closed: Settlement | null
  current: TripAssignment | null
  drivers: Driver[]
  vehicles: Vehicle[]
  rates: CommissionRate[]
  saving: boolean
  onSave: (body: object) => Promise<boolean>
  onNotify: (driver: Driver) => void
}) {
  const saved = !current ? '' : current.provider === 'uber' ? 'uber' : current.driver_id || ''
  const [who, setWho] = useState(saved)
  const [vehicleId, setVehicleId] = useState(current?.vehicle_id || '')
  const savedCost = current?.external_cost === null || current?.external_cost === undefined ? '' : Number(current.external_cost).toFixed(2)
  const [cost, setCost] = useState(savedCost)
  const [reason, setReason] = useState('')

  const driver = drivers.find(d => d.id === who)
  const choices = vehicles.filter(v =>
    v.id === current?.vehicle_id || (v.active && (v.owner === 'company' || v.id === driver?.vehicle_id)))
  const modality = driver ? resolveModality(vehicles.find(v => v.id === vehicleId), driver.modality) : null
  const pct = rates.find(r => r.modality === modality)?.company_pct
  const share = fare && pct !== undefined ? splitFare(fare.net, pct) : null
  const costEntered = cost.trim() !== ''
  const costValid = !costEntered || Number(cost) >= 0
  const costChanged = costEntered !== (savedCost !== '') || Number(cost) !== Number(savedCost)
  const profit = who === 'uber' && fare && costEntered && costValid ? uberProfit(fare.net, Number(cost)) : null
  const changed = who !== saved || (!!driver && vehicleId !== (current?.vehicle_id || '')) || (who === 'uber' && costChanged)

  return (
    <section className="rounded-xl p-4 flex flex-col gap-3" style={{ border: '1px solid var(--border-soft)' }}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-bold text-white">{title}</h3>
          <p className="text-xs text-[var(--text-muted)] mt-1">{when}</p>
          <p className="text-xs text-[var(--text-muted)]">{route}</p>
        </div>
        {fare && (
          <div className="text-right shrink-0">
            <span className="text-lg font-bold text-white">{money(fare.price)}</span>
            <p className="text-xs text-[var(--text-muted)]">{fare.taxIncluded ? `${money(fare.net)} without tax` : 'before tax'}</p>
          </div>
        )}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="text-xs text-[var(--text-muted)] flex flex-col gap-1">Who does this trip
          <select className={INPUT} value={who} onChange={e => { const v = e.target.value; setWho(v); setVehicleId(drivers.find(d => d.id === v)?.vehicle_id || '') }}>
            <option value="">Unassigned</option>
            <optgroup label="Drivers">
              {drivers.filter(d => d.active !== false || d.id === saved).map(d => (
                <option key={d.id} value={d.id}>{d.name.trim()} · {d.modality ? MODALITY_LABELS[d.modality] : 'type not set'}</option>
              ))}
            </optgroup>
            <optgroup label="External"><option value="uber">Uber</option></optgroup>
          </select>
        </label>
        {driver && (
          <label className="text-xs text-[var(--text-muted)] flex flex-col gap-1">Vehicle
            <select className={INPUT} value={vehicleId} onChange={e => setVehicleId(e.target.value)}>
              <option value="">Not specified</option>
              {choices.map(v => <option key={v.id} value={v.id}>{v.name} · {v.owner === 'company' ? 'company' : 'driver’s own'}</option>)}
            </select>
          </label>
        )}
        {who === 'uber' && (
          <label className="text-xs text-[var(--text-muted)] flex flex-col gap-1">What Uber charged ($)
            <input type="number" min={0} step="0.01" className={INPUT} value={cost} onChange={e => setCost(e.target.value)} placeholder="You can add it later" />
          </label>
        )}
      </div>

      {driver && !modality && <p className="text-xs" style={{ color: '#facc15' }}>This driver has no type yet. Set it in the Drivers tab, or pick a vehicle.</p>}
      {share && modality && !(closed && !changed) && (
        <p className="text-sm text-[#ddd]">
          {MODALITY_LABELS[modality]}: driver <b className="text-white">{money(share.driver)}</b> ({Math.round((100 - pct!) * 100) / 100}%), company <b style={{ color: '#4ade80' }}>{money(share.company)}</b> ({pct}%)
          <span className="text-xs text-[var(--text-muted)]"> (estimate with today’s percentages)</span>
        </p>
      )}
      {who === 'uber' && fare && !(closed && !changed) && (profit === null
        ? <p className="text-xs text-[var(--text-muted)]">{costValid ? `The company keeps ${money(fare.net)} minus what Uber charges.` : 'Enter an amount from $0.'}</p>
        : <p className="text-sm text-[#ddd]">
            {money(fare.net)} − {money(Number(cost))} Uber = <b style={{ color: profit < 0 ? '#f87171' : '#4ade80' }}>{profit < 0 ? `the company loses ${money(-profit)}` : `the company earns ${money(profit)}`}</b>
          </p>)}
      {closed && !changed && (
        <p className="text-sm text-[#ddd]">
          Trip done: {closed.provider === 'uber' ? 'Uber' : 'driver'} <b className="text-white">{money(closed.provider_amount)}</b>, company <b style={{ color: closed.company_amount < 0 ? '#f87171' : '#4ade80' }}>{money(closed.company_amount)}</b>
          {closed.provider === 'driver' && <span className="text-xs text-[var(--text-muted)]"> · {closed.paid_at ? 'driver paid' : 'driver not paid yet'}</span>}
        </p>
      )}

      {changed && current && (
        <label className="text-xs text-[var(--text-muted)] flex flex-col gap-1">Reason for the change (optional)
          <input className={INPUT} value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Driver not available" />
        </label>
      )}
      <div className="flex gap-2 justify-end">
        {!changed && driver?.phone && <Button size="sm" variant="success" onClick={() => onNotify(driver)}>Notify on WhatsApp</Button>}
        <Button
          size="sm" variant="primary"
          disabled={saving || !changed || (!!driver && !modality) || (who === 'uber' && !costValid)}
          onClick={() => onSave(who === '' ? { provider: null, reason } : who === 'uber' ? { provider: 'uber', external_cost: costEntered ? Number(cost) : null, reason } : { provider: 'driver', driver_id: who, vehicle_id: vehicleId || null, reason })}
        >
          {current ? 'Save change' : 'Assign'}
        </Button>
      </div>
    </section>
  )
}
