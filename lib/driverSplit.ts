// Driver modalities and how a trip's fare is shared. Shared by the CRM and
// the admin API. Percentages live in the commission_rates table — never here.

import { FL_TAX_RATE_PERCENT } from '@/lib/tax'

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
  external_cost: number | null
}

// A finished leg, with its numbers frozen (see trip_settlements).
export interface Settlement {
  id: string
  lead_id: string
  leg: Leg
  trip_date: string
  customer_name: string
  route: string
  provider: Provider
  driver_id: string | null
  driver_name: string | null
  vehicle_name: string | null
  modality: Modality | null
  price: number
  tax_included: boolean
  net_amount: number
  company_pct: number | null
  provider_amount: number
  company_amount: number
  settled_at: string
  paid_at: string | null
}

// One line of the Trips sheet: a leg, who did it and its numbers if finished.
export interface SheetRow {
  lead_id: string
  leg: Leg
  date: string
  time: string | null
  customer_name: string
  route: string
  lead_status: string | null
  price: number
  net: number
  done: boolean
  assignment: {
    provider: Provider
    driver_id: string | null
    driver_name: string | null
    vehicle_name: string | null
    modality: Modality | null
    external_cost: number | null
  } | null
  settlement: Settlement | null
  // The reservation's price was edited after the trip finished.
  price_changed: boolean
}

// Why a finished leg has no numbers yet.
export type UnsettledReason = 'no_assignment' | 'no_cost' | 'no_type' | 'no_price' | 'no_date'

export const UNSETTLED_LABELS: Record<UnsettledReason, string> = {
  no_assignment: 'Choose who did this trip',
  no_cost: 'Enter what Uber charged',
  no_type: 'Set the driver’s type in the Drivers tab',
  no_price: 'The reservation has no price',
  no_date: 'The reservation has no trip date',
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

export interface FareLead {
  amount_usd?: number | null
  trip_type?: string | null
  outbound_amount?: number | null
  payment_source?: string | null
  status?: string | null
}

// Stripe and QuickBooks reservations store the fare before tax (the tax is
// added at checkout). Cash, external platforms and hotel packages are typed in
// as the full amount collected, so the 7% is already inside the price.
export function priceIncludesTax(lead: FareLead): boolean {
  return lead.payment_source === 'cash' || lead.payment_source === 'external' || lead.status === 'hotel_b2b'
}

// Price of each leg and what is left to share once the tax is out. The return
// is the remainder, so both legs always add up to the reservation.
export function legFares(lead: FareLead) {
  const total = Number(lead.amount_usd || 0)
  const roundTrip = lead.trip_type === 'round-trip'
  const amounts = legAmounts(total, roundTrip, lead.outbound_amount)
  const taxIncluded = priceIncludesTax(lead)
  const net = (n: number) => (taxIncluded ? Math.round(cents(n) / (1 + FL_TAX_RATE_PERCENT / 100)) : cents(n))
  const out = net(amounts.outbound)
  return {
    taxIncluded,
    stale: amounts.stale,
    outbound: { price: amounts.outbound, net: out / 100 },
    return: { price: amounts.return, net: roundTrip ? (net(total) - out) / 100 : 0 },
  }
}

// What the company keeps on an Uber trip. Negative = it cost more than the fare.
export function uberProfit(net: number, cost: number) {
  return (cents(net) - cents(cost)) / 100
}

export const money = (n: number) =>
  `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
