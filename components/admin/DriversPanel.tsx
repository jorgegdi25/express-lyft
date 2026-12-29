'use client'

import { useState } from 'react'
import { X } from 'lucide-react'
import Button from '@/components/ui/Button'
import { VEHICLE_LABELS } from '@/lib/vehicles'
import { MODALITIES, MODALITY_LABELS, splitFare, type CommissionRate, type Driver, type Modality, type Vehicle } from '@/lib/driverSplit'

// CRM "Drivers" tab: drivers and their type, the vehicles they use, and the
// percentage each side keeps. Trips are assigned from Dispatch.

const INPUT = 'w-full rounded-lg bg-[var(--bg-deep)] border border-[var(--surface-alt)] p-2.5 text-sm text-white outline-none focus:border-[var(--gold)]'
const CARD = { background: 'var(--bg)', border: '1px solid var(--surface)' }
const STATUS_LABELS: Record<string, string> = { available: 'Available', on_trip: 'On Trip', off_duty: 'Off Duty' }
const STATUS_COLORS: Record<string, string> = { available: '#4ade80', on_trip: '#facc15' }

type DriverDraft = { id?: string; name: string; phone: string; modality: Modality | ''; vehicle_id: string; status: string }
type VehicleDraft = { id?: string; name: string; vehicle_type: string; license_plate: string; owner: 'company' | 'driver' }

const EMPTY_DRIVER: DriverDraft = { name: '', phone: '', modality: '', vehicle_id: '', status: 'available' }
// Picked in the car list to add one along with the driver.
const NEW_CAR = 'new'
const ownerFor = (m: Modality | '') => (m === 'company_vehicle' ? 'company' as const : 'driver' as const)
const EMPTY_VEHICLE: VehicleDraft = { name: '', vehicle_type: 'sedan_suv', license_plate: '', owner: 'company' }

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
      {label}
      <span className="font-normal normal-case tracking-normal">{children}</span>
    </label>
  )
}

export default function DriversPanel({ password, drivers, vehicles, rates, onDriverSaved, onVehicleSaved, onRatesSaved, notify, confirm }: {
  password: string
  drivers: Driver[]
  vehicles: Vehicle[]
  rates: CommissionRate[]
  onDriverSaved: (d: Driver) => void
  onVehicleSaved: (v: Vehicle) => void
  onRatesSaved: (r: CommissionRate[]) => void
  notify: (message: string, type?: 'success' | 'error' | 'info') => void
  confirm: (message: string, options?: { danger?: boolean }) => Promise<boolean>
}) {
  const [driver, setDriver] = useState<DriverDraft | null>(null)
  const [newCar, setNewCar] = useState<VehicleDraft>({ ...EMPTY_VEHICLE })
  const [vehicle, setVehicle] = useState<VehicleDraft | null>(null)
  const [rateDraft, setRateDraft] = useState<Record<string, string> | null>(null)
  const [saving, setSaving] = useState(false)

  const addingCar = driver?.vehicle_id === NEW_CAR

  async function send(url: string, method: string, body: unknown) {
    setSaving(true)
    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', authorization: `Bearer ${password}` },
        body: JSON.stringify(body),
      })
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

  const saveDriver = async () => {
    if (!driver) return
    let linked = vehicles.find(v => v.id === driver.vehicle_id)
    if (addingCar) {
      const created = await send('/api/admin/vehicles', 'POST', { ...newCar, owner: ownerFor(driver.modality), active: true })
      if (!created) return
      linked = created.vehicle as Vehicle
      onVehicleSaved(linked)
      // If the driver fails to save, trying again must not add the car twice.
      setDriver({ ...driver, vehicle_id: linked.id })
    }
    const data = await send('/api/admin/drivers', driver.id ? 'PUT' : 'POST', {
      ...driver,
      vehicle_id: linked?.id ?? '',
      // Keep the driver's own vehicle text in step with the linked vehicle.
      ...(linked ? { vehicle_type: linked.vehicle_type, license_plate: linked.license_plate || '' } : {}),
    })
    if (!data) return
    onDriverSaved(data.driver)
    setDriver(null)
    notify('Driver saved', 'success')
  }

  const setDriverActive = async (d: Driver, active: boolean) => {
    if (!active && !(await confirm(`Deactivate ${d.name.trim()}? They can’t be given new trips, but their past trips stay on record.`, { danger: true }))) return
    const data = await send('/api/admin/drivers', 'PUT', { id: d.id, active })
    if (data) onDriverSaved(data.driver)
  }

  const saveVehicle = async () => {
    if (!vehicle) return
    const current = vehicles.find(v => v.id === vehicle.id)
    const data = await send('/api/admin/vehicles', vehicle.id ? 'PUT' : 'POST', { ...vehicle, active: current?.active ?? true })
    if (!data) return
    onVehicleSaved(data.vehicle)
    setVehicle(null)
    notify('Vehicle saved', 'success')
  }

  const setVehicleActive = async (v: Vehicle, active: boolean) => {
    const data = await send('/api/admin/vehicles', 'PUT', { ...v, active })
    if (data) onVehicleSaved(data.vehicle)
  }

  const pctOf = (m: Modality) => rates.find(r => r.modality === m)?.company_pct
  const draftValid = !!rateDraft && MODALITIES.every(m => {
    const n = Number(rateDraft[m])
    return rateDraft[m]?.trim() !== '' && n >= 0 && n <= 100
  })
  const saveRates = async () => {
    if (!rateDraft || !draftValid) return
    const next = MODALITIES.map(m => ({ modality: m, company_pct: Number(rateDraft[m]) }))
    if (!(await send('/api/admin/commission-rates', 'PUT', { rates: next }))) return
    onRatesSaved(next)
    setRateDraft(null)
    notify('Percentages saved', 'success')
  }

  const active = drivers.filter(d => d.active !== false)
  const inactive = drivers.filter(d => d.active === false)
  const unclassified = active.filter(d => !d.modality).length

  const renderDriver = (d: Driver) => {
    const v = vehicles.find(x => x.id === d.vehicle_id)
    const isActive = d.active !== false
    const color = STATUS_COLORS[d.status] || '#a1a1aa'
    return (
      <div key={d.id} className="rounded-2xl p-5 flex flex-col gap-4" style={{ ...CARD, opacity: isActive ? 1 : 0.6 }}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-bold text-white text-lg truncate">{d.name}</h3>
            <p className="text-xs text-[var(--text-muted)]">{d.phone}</p>
          </div>
          <span className="text-xs px-2 py-1 rounded border shrink-0" style={{ color, borderColor: `${color}60` }}>
            {isActive ? STATUS_LABELS[d.status] || d.status : 'Inactive'}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <p className="text-[10px] uppercase font-bold text-[var(--text-faint)] tracking-wider mb-1">Type</p>
            <p style={{ color: d.modality ? '#ddd' : '#facc15' }}>{d.modality ? MODALITY_LABELS[d.modality] : 'Not set'}</p>
          </div>
          <div>
            <p className="text-[10px] uppercase font-bold text-[var(--text-faint)] tracking-wider mb-1">Vehicle</p>
            <p className="text-[#ddd]">{v ? v.name : VEHICLE_LABELS[d.vehicle_type] || '—'}</p>
            <p className="text-xs text-[var(--text-muted)] uppercase">{v ? v.license_plate : d.license_plate}</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => openDriver({ id: d.id, name: d.name, phone: d.phone || '', modality: d.modality || '', vehicle_id: d.vehicle_id || '', status: d.status })}>Edit</Button>
          <Button size="sm" variant={isActive ? 'danger' : 'success'} disabled={saving} onClick={() => setDriverActive(d, !isActive)}>{isActive ? 'Deactivate' : 'Reactivate'}</Button>
        </div>
      </div>
    )
  }

  // A driver's usual car has to match their type; other company cars can
  // still be picked trip by trip in Dispatch.
  const choicesFor = (modality: Modality, d: DriverDraft) => vehicles.filter(v =>
    (v.active || v.id === d.vehicle_id) && v.owner === ownerFor(modality)
    // Someone else's own car is not a choice.
    && (modality === 'company_vehicle' || !drivers.some(x => x.vehicle_id === v.id && x.id !== d.id)))
  const vehicleChoices = driver?.modality ? choicesFor(driver.modality, driver) : []
  const driverKeeps = (m: Modality) => {
    const pct = pctOf(m)
    return pct === undefined ? '' : ` (driver keeps ${Math.round((100 - pct) * 100) / 100}%)`
  }
  const openDriver = (d: DriverDraft) => { setNewCar({ ...EMPTY_VEHICLE }); setDriver(d) }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold mb-1" style={{ fontFamily: 'Georgia, serif' }}>Drivers</h1>
          <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Drivers, vehicles and how each fare is shared. Assign trips from Trips or Dispatch.</p>
        </div>
        <Button variant="primary" onClick={() => openDriver({ ...EMPTY_DRIVER })}>+ New Driver</Button>
      </div>

      {unclassified > 0 && (
        <p className="rounded-xl px-4 py-3 text-sm" style={{ color: '#facc15', background: 'rgba(250,204,21,0.08)', border: '1px solid rgba(250,204,21,0.25)' }}>
          {unclassified} driver{unclassified === 1 ? ' has' : 's have'} no type yet. Edit them and choose whose car they drive.
        </p>
      )}

      {driver && (
        <section className="p-6 rounded-2xl flex flex-col gap-5" style={CARD}>
          <div className="flex justify-between">
            <h2 className="text-lg font-bold text-white">{driver.id ? 'Edit Driver' : 'New Driver'}</h2>
            <button aria-label="Close" onClick={() => setDriver(null)} className="text-[var(--text-muted)] hover:text-white"><X size={20} /></button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Field label="Driver name"><input className={INPUT} value={driver.name} onChange={e => setDriver({ ...driver, name: e.target.value })} /></Field>
            <Field label="Phone number"><input className={INPUT} value={driver.phone} onChange={e => setDriver({ ...driver, phone: e.target.value })} /></Field>
            <Field label="Whose car do they drive?">
              <select className={INPUT} value={driver.modality} onChange={e => {
                const modality = e.target.value as Modality
                const free = choicesFor(modality, { ...driver, vehicle_id: '' })
                setDriver({ ...driver, modality, vehicle_id: free.length ? '' : NEW_CAR })
              }}>
                <option value="" disabled>Choose…</option>
                <option value="own_vehicle">Their own car{driverKeeps('own_vehicle')}</option>
                <option value="company_vehicle">A company car{driverKeeps('company_vehicle')}</option>
              </select>
            </Field>
            {driver.modality && (
              <Field label="Which car?">
                <select className={INPUT} value={driver.vehicle_id} onChange={e => setDriver({ ...driver, vehicle_id: e.target.value })}>
                  <option value="">Not decided yet</option>
                  {vehicleChoices.map(v => <option key={v.id} value={v.id}>{v.name}{v.license_plate ? ` · ${v.license_plate}` : ''}</option>)}
                  <option value={NEW_CAR}>+ Add a new car</option>
                </select>
              </Field>
            )}
            {addingCar && (
              <>
                <Field label="Car name"><input className={INPUT} value={newCar.name} placeholder="e.g. White Logan" onChange={e => setNewCar({ ...newCar, name: e.target.value })} /></Field>
                <Field label="Car category">
                  <select className={INPUT} value={newCar.vehicle_type} onChange={e => setNewCar({ ...newCar, vehicle_type: e.target.value })}>
                    {Object.entries(VEHICLE_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </Field>
                <Field label="License plate (optional)"><input className={INPUT} value={newCar.license_plate} onChange={e => setNewCar({ ...newCar, license_plate: e.target.value })} /></Field>
              </>
            )}
            {driver.id && <Field label="Status">
              <select className={INPUT} value={driver.status} onChange={e => setDriver({ ...driver, status: e.target.value })}>
                {Object.entries(STATUS_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </Field>}
          </div>
          <div className="flex justify-end">
            <Button variant="primary" onClick={saveDriver} disabled={saving || !driver.name.trim() || !driver.phone.trim() || !driver.modality || (addingCar && !newCar.name.trim())}>{saving ? 'Saving…' : 'Save Driver'}</Button>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {active.length === 0 && <p className="col-span-full p-10 text-center rounded-2xl text-[var(--text-muted)]" style={{ border: '1px dashed var(--border-soft)' }}>No active drivers.</p>}
        {active.map(renderDriver)}
      </div>
      {inactive.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm text-[var(--text-muted)]">Inactive drivers ({inactive.length})</summary>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 mt-4">{inactive.map(renderDriver)}</div>
        </details>
      )}

      <section className="p-6 rounded-2xl flex flex-col gap-5" style={CARD}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-white">Vehicles</h2>
          <Button size="sm" onClick={() => setVehicle({ ...EMPTY_VEHICLE })}>+ Add Vehicle</Button>
        </div>
        {vehicle && (
          <div className="rounded-xl p-4 flex flex-col gap-4" style={{ background: 'var(--surface)' }}>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <Field label="Name"><input className={INPUT} value={vehicle.name} placeholder="e.g. Black Suburban" onChange={e => setVehicle({ ...vehicle, name: e.target.value })} /></Field>
              <Field label="Category">
                <select className={INPUT} value={vehicle.vehicle_type} onChange={e => setVehicle({ ...vehicle, vehicle_type: e.target.value })}>
                  {Object.entries(VEHICLE_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </Field>
              <Field label="License plate"><input className={INPUT} value={vehicle.license_plate} onChange={e => setVehicle({ ...vehicle, license_plate: e.target.value })} /></Field>
              <Field label="Belongs to">
                <select className={INPUT} value={vehicle.owner} onChange={e => setVehicle({ ...vehicle, owner: e.target.value as 'company' | 'driver' })}>
                  <option value="company">The company</option>
                  <option value="driver">A driver</option>
                </select>
              </Field>
            </div>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setVehicle(null)}>Cancel</Button>
              <Button size="sm" variant="primary" onClick={saveVehicle} disabled={saving || !vehicle.name.trim()}>Save Vehicle</Button>
            </div>
          </div>
        )}
        {vehicles.length === 0 ? <p className="text-sm text-[var(--text-muted)]">No vehicles yet.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead><tr className="text-[10px] uppercase tracking-wider text-[var(--text-faint)]">
                <th className="py-2 pr-4">Vehicle</th><th className="py-2 pr-4">Category</th><th className="py-2 pr-4">Plate</th><th className="py-2 pr-4">Belongs to</th><th />
              </tr></thead>
              <tbody>
                {vehicles.map(v => (
                  <tr key={v.id} style={{ borderTop: '1px solid var(--surface)', opacity: v.active ? 1 : 0.5 }}>
                    <td className="py-3 pr-4 font-semibold text-white">{v.name}</td>
                    <td className="py-3 pr-4 text-[#ddd]">{VEHICLE_LABELS[v.vehicle_type] || v.vehicle_type}</td>
                    <td className="py-3 pr-4 text-[#ddd] uppercase">{v.license_plate || '—'}</td>
                    <td className="py-3 pr-4 text-[#ddd]">{v.owner === 'company' ? 'Company' : drivers.filter(d => d.vehicle_id === v.id).map(d => d.name.trim()).join(', ') || 'Driver'}</td>
                    <td className="py-3 text-right whitespace-nowrap">
                      <Button size="sm" variant="ghost" onClick={() => setVehicle({ id: v.id, name: v.name, vehicle_type: v.vehicle_type, license_plate: v.license_plate || '', owner: v.owner })}>Edit</Button>
                      <Button size="sm" variant="ghost" disabled={saving} onClick={() => setVehicleActive(v, !v.active)}>{v.active ? 'Deactivate' : 'Reactivate'}</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="p-6 rounded-2xl flex flex-col gap-5" style={CARD}>
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-white">Fare split</h2>
            <p className="text-xs mt-1 text-[var(--text-muted)]">Uber has no percentage: the company keeps the fare minus what Uber charged.</p>
          </div>
          {!rateDraft && rates.length > 0 && <Button size="sm" onClick={() => setRateDraft(Object.fromEntries(MODALITIES.map(m => [m, String(pctOf(m) ?? '')])))}>Edit</Button>}
        </div>
        {rates.length === 0 ? <p className="text-sm text-[var(--text-muted)]">The percentages could not be loaded.</p> : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {MODALITIES.map(m => {
              const pct = rateDraft ? Number(rateDraft[m]) : pctOf(m) ?? 0
              const ok = pct >= 0 && pct <= 100
              const ex = splitFare(50, ok ? pct : 0)
              return (
                <div key={m} className="rounded-xl p-4 flex flex-col gap-3" style={{ background: 'var(--surface)' }}>
                  <p className="font-bold text-white">{MODALITY_LABELS[m]}</p>
                  <div className="flex items-center gap-6 text-sm text-[#ddd]">
                    <label className="flex items-center gap-2">Company
                      {rateDraft
                        ? <input type="number" min={0} max={100} aria-label={`${MODALITY_LABELS[m]}: company percentage`} className={`${INPUT} !w-20`} value={rateDraft[m]} onChange={e => setRateDraft({ ...rateDraft, [m]: e.target.value })} />
                        : <b className="text-[var(--gold-light)]">{pct}</b>}%
                    </label>
                    <span>Driver <b className="text-[var(--gold-light)]">{ok ? Math.round((100 - pct) * 100) / 100 : '—'}</b>%</span>
                  </div>
                  {ok && <p className="text-xs text-[var(--text-muted)]">On a $50 trip: company ${ex.company.toFixed(2)}, driver ${ex.driver.toFixed(2)}</p>}
                </div>
              )
            })}
          </div>
        )}
        {rateDraft && (
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setRateDraft(null)}>Cancel</Button>
            <Button size="sm" variant="primary" onClick={saveRates} disabled={saving || !draftValid}>Save Percentages</Button>
          </div>
        )}
      </section>
    </div>
  )
}
