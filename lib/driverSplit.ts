// Driver modalities and how a trip's fare is shared. Shared by the CRM and
// the admin API. Percentages live in the commission_rates table — never here.

export type Modality = 'company_vehicle' | 'own_vehicle'
export type Leg = 'outbound' | 'return'
export type Provider = 'driver' | 'uber'

export const MODALITIES: Modality[] = ['company_vehicle', 'own_vehicle']

export const MODALITY_LABELS: Record<Modality, string> = {
  company_vehicle: 'Company vehicle',
  own_vehicle: 'Own vehicle',
}

export interface Vehicle {
  id: string
  name: string
  vehicle_type: string
  license_plate: string | null
  owner: 'company' | 'driver'
  active: boolean
}

export interface Driver {
  id: string
  name: string
  phone: string
  vehicle_type: string
  license_plate: string
  status: string
  modality: Modality | null
  vehicle_id: string | null
  active: boolean
}

export interface CommissionRate {
  modality: Modality
  company_pct: number
}

export interface TripAssignment {
  id: string
  lead_id: string
  leg: Leg
  provider: Provider
  driver_id: string | null
  vehicle_id: string | null
  modality: Modality | null
}

const cents = (n: number) => Math.round(n * 100)

// The car decides the split: a driver who normally brings their own car but
// takes a company one today is paid as "company vehicle" for that trip.
export function resolveModality(vehicle: Pick<Vehicle, 'owner'> | null | undefined, driverModality: Modality | null): Modality | null {
  if (vehicle) return vehicle.owner === 'company' ? 'company_vehicle' : 'own_vehicle'
  return driverModality
}

// Fare per leg. A round trip is split in half unless the CRM set the outbound
// price by hand; the return is always the remainder, so both add up to the
// total to the cent. `stale` = the hand-set price no longer fits the total
// (the reservation was lowered afterwards), so it falls back to half.
export function legAmounts(total: number, isRoundTrip: boolean, outboundAmount?: number | null) {
  const t = cents(total || 0)
  if (!isRoundTrip) return { outbound: t / 100, return: 0, stale: false }
  const manual = outboundAmount === null || outboundAmount === undefined ? null : cents(Number(outboundAmount))
  const stale = manual !== null && (manual < 0 || manual > t)
  const out = manual === null || stale ? Math.round(t / 2) : manual
  return { outbound: out / 100, return: (t - out) / 100, stale }
}

// The driver gets the remainder so the two shares always add up to the fare.
export function splitFare(amount: number, companyPct: number) {
  const a = cents(amount)
  const company = Math.round((a * companyPct) / 100)
  return { company: company / 100, driver: (a - company) / 100 }
}
