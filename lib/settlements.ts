import { supabaseAdmin } from '@/lib/supabase'
import {
  legFares, resolveModality, splitFare, uberProfit,
  type Leg, type Settlement, type UnsettledReason,
} from '@/lib/driverSplit'

// Server only. Keeps trip_settlements in line with one leg of a reservation.

const NUMERIC = ['price', 'net_amount', 'company_pct', 'provider_amount', 'company_amount'] as const

// Postgres numerics can arrive as strings.
export function toSettlement(row: any): Settlement {
  const s = { ...row }
  for (const k of NUMERIC) s[k] = row[k] === null ? null : Number(row[k])
  return s
}

interface Result { settlement: Settlement | null; reason: UnsettledReason | null; error?: string }

export function isTransport(lead: { service_type?: string | null }) {
  return !lead.service_type || lead.service_type === 'transport'
}

// Finished + everything known → freezes the numbers. Not finished → no numbers.
// Numbers already frozen are left alone unless `recalculate` (someone corrected
// who did the trip or what Uber charged), and never touched once paid.
export async function syncSettlement(leadId: string, leg: Leg, { recalculate = false } = {}): Promise<Result> {
  const fail = (e: { message: string }): Result => ({ settlement: null, reason: null, error: e.message })

  const [leadRes, assignRes, existingRes] = await Promise.all([
    supabaseAdmin.from('leads').select('*').eq('id', leadId).maybeSingle(),
    supabaseAdmin.from('trip_assignments')
      .select('*, drivers(name, modality), vehicles(name, owner)')
      .eq('lead_id', leadId).eq('leg', leg).maybeSingle(),
    supabaseAdmin.from('trip_settlements').select('*').eq('lead_id', leadId).eq('leg', leg).maybeSingle(),
  ])
  const readError = leadRes.error || assignRes.error || existingRes.error
  if (readError) return fail(readError)
  const lead = leadRes.data
  if (!lead) return { settlement: null, reason: null, error: 'Reservation not found' }
  const a = assignRes.data as any
  const existing = existingRes.data

  const done = leg === 'return' ? lead.return_done : lead.outbound_done
  if (existing && (existing.paid_at || (done && !recalculate))) return { settlement: toSettlement(existing), reason: null }

  const clear = async (reason: UnsettledReason | null): Promise<Result> => {
    if (existing) {
      const { error } = await supabaseAdmin.from('trip_settlements').delete().eq('id', existing.id).is('paid_at', null)
      if (error) return fail(error)
    }
    return { settlement: null, reason }
  }

  if (!done || !isTransport(lead)) return clear(null)
  const fare = legFares(lead)[leg]
  const tripDate = leg === 'return' ? lead.return_date : lead.date
  if (!a) return clear('no_assignment')
  if (!(Number(lead.amount_usd) > 0)) return clear('no_price')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tripDate || '')) return clear('no_date')

  let numbers
  if (a.provider === 'uber') {
    if (a.external_cost === null) return clear('no_cost')
    const cost = Number(a.external_cost)
    numbers = { modality: null, company_pct: null, provider_amount: cost, company_amount: uberProfit(fare.net, cost) }
  } else {
    const modality = a.modality ?? resolveModality(a.vehicles, a.drivers?.modality ?? null)
    if (!modality) return clear('no_type')
    const { data: rate, error } = await supabaseAdmin.from('commission_rates').select('company_pct').eq('modality', modality).single()
    if (error) return fail(error)
    const pct = Number(rate.company_pct)
    const share = splitFare(fare.net, pct)
    numbers = { modality, company_pct: pct, provider_amount: share.driver, company_amount: share.company }
  }

  const { data, error } = await supabaseAdmin
    .from('trip_settlements')
    .upsert({
      lead_id: leadId,
      leg,
      trip_date: tripDate,
      customer_name: lead.customer_name || 'No name',
      route: leg === 'return'
        ? `${lead.return_pickup || lead.destination} → ${lead.return_destination || lead.pickup}`
        : `${lead.pickup} → ${lead.destination}`,
      provider: a.provider,
      driver_id: a.driver_id,
      driver_name: a.drivers?.name?.trim() ?? null,
      vehicle_name: a.vehicles?.name ?? null,
      price: fare.price,
      tax_included: legFares(lead).taxIncluded,
      net_amount: fare.net,
      ...numbers,
      settled_at: new Date().toISOString(),
    }, { onConflict: 'lead_id,leg' })
    .select('*')
    .single()
  if (error) return fail(error)
  return { settlement: toSettlement(data), reason: null }
}
