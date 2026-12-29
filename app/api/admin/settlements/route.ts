import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase'
import { requireAdmin } from '@/lib/adminAuth'
import { legFares, resolveModality, type Leg, type SheetRow } from '@/lib/driverSplit'
import { isTransport, toSettlement } from '@/lib/settlements'

export const dynamic = 'force-dynamic'

const PAGE = 1000 // Supabase caps a query at 1000 rows
const CHUNK = 100 // ids per request, so the URL stays short
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

async function allRows(build: () => any): Promise<any[]> {
  const rows: any[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().order('id').range(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    rows.push(...data)
    if (data.length < PAGE) return rows
  }
}

async function byIds(table: string, columns: string, key: string, ids: string[]): Promise<any[]> {
  const unique = Array.from(new Set(ids))
  const chunks: string[][] = []
  for (let i = 0; i < unique.length; i += CHUNK) chunks.push(unique.slice(i, i + CHUNK))
  const found = await Promise.all(chunks.map(c => allRows(() => supabaseAdmin.from(table).select(columns).in(key, c))))
  return found.flat()
}

const CONFIRMED = ['paid', 'deposit_paid', 'hotel_b2b']
const LEAD_COLUMNS = 'id, customer_name, pickup, destination, return_pickup, return_destination, date, time, return_date, return_time, trip_type, status, service_type, amount_usd, outbound_amount, payment_source, outbound_done, return_done'

// GET ?lead_id=     → the closed trips of one reservation
// GET ?from=&to=    → { rows, owed } for the Trips sheet
//   rows: every trip in that period, finished or not
//   owed: every unpaid driver trip, whatever its date
export async function GET(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied

  const params = req.nextUrl.searchParams
  const leadId = params.get('lead_id')
  const from = params.get('from') || ''
  const to = params.get('to') || ''
  if (!leadId && !(ISO_DAY.test(from) && ISO_DAY.test(to))) {
    return NextResponse.json({ error: 'from and to must be dates' }, { status: 400 })
  }

  try {
    if (leadId) {
      const rows = await allRows(() => supabaseAdmin.from('trip_settlements').select('*').eq('lead_id', leadId))
      return NextResponse.json(rows.map(toSettlement))
    }

    const [inPeriod, unpaid, datedLeads] = await Promise.all([
      allRows(() => supabaseAdmin.from('trip_settlements').select('*').gte('trip_date', from).lte('trip_date', to)),
      allRows(() => supabaseAdmin.from('trip_settlements').select('*').eq('provider', 'driver').is('paid_at', null)),
      allRows(() => supabaseAdmin.from('leads').select(LEAD_COLUMNS)
        .or(`and(date.gte.${from},date.lte.${to}),and(return_date.gte.${from},return_date.lte.${to})`)),
    ])
    // A finished trip stays on the day it was done, even if the reservation's
    // date was edited later, so its reservation may not be in this period.
    const known = new Set(datedLeads.map(l => l.id))
    const others = await byIds('leads', LEAD_COLUMNS, 'id', inPeriod.map(s => s.lead_id).filter(id => !known.has(id)))
    const leads = [...datedLeads, ...others].filter(isTransport)
    const ids = leads.map(l => l.id)
    const [settled, assigned] = await Promise.all([
      byIds('trip_settlements', '*', 'lead_id', ids),
      byIds('trip_assignments', '*, drivers(name, modality), vehicles(name, owner)', 'lead_id', ids),
    ])
    const settledBy = new Map(settled.map(s => [`${s.lead_id}:${s.leg}`, toSettlement(s)]))
    const assignedBy = new Map(assigned.map(a => [`${a.lead_id}:${a.leg}`, a]))

    const rows: SheetRow[] = leads.flatMap(l => {
      const legs: Leg[] = l.trip_type === 'round-trip' ? ['outbound', 'return'] : ['outbound']
      const fares = legFares(l)
      return legs.flatMap(leg => {
        const s = settledBy.get(`${l.id}:${leg}`) || null
        const a = assignedBy.get(`${l.id}:${leg}`)
        const done = !!l[`${leg}_done`]
        const date = s ? s.trip_date : leg === 'return' ? l.return_date : l.date
        if (!date || date < from || date > to) return []
        // Unconfirmed reservations only matter once somebody works on them.
        if (!CONFIRMED.includes(l.status) && !a && !done) return []
        return [{
          lead_id: l.id, leg, date, done,
          time: (leg === 'return' ? l.return_time : l.time) || null,
          customer_name: l.customer_name || 'No name',
          route: s ? s.route : leg === 'return'
            ? `${l.return_pickup || l.destination} → ${l.return_destination || l.pickup}`
            : `${l.pickup} → ${l.destination}`,
          lead_status: l.status,
          price: s ? s.price : fares[leg].price,
          net: s ? s.net_amount : fares[leg].net,
          assignment: a ? {
            provider: a.provider,
            driver_id: a.driver_id,
            driver_name: a.drivers?.name?.trim() ?? null,
            vehicle_name: s ? s.vehicle_name : a.vehicles?.name ?? null,
            modality: s ? s.modality : a.modality ?? resolveModality(a.vehicles, a.drivers?.modality ?? null),
            external_cost: a.external_cost === null ? null : Number(a.external_cost),
          } : null,
          settlement: s,
          price_changed: !!s && (fares[leg].price !== s.price || fares[leg].net !== s.net_amount),
        }]
      })
    })
    return NextResponse.json({ rows, owed: unpaid.map(toSettlement) })
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }
}

// Record that drivers were paid (or undo it). It only keeps the record: no
// money moves from here. Body: { ids, paid }
export async function PATCH(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied

  const { ids, paid } = await req.json()
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(i => typeof i === 'string') || typeof paid !== 'boolean') {
    return NextResponse.json({ error: 'Missing trips or paid' }, { status: 400 })
  }
  const paidAt = paid ? new Date().toISOString() : null
  let updated = 0
  for (let i = 0; i < ids.length; i += CHUNK) {
    let q = supabaseAdmin.from('trip_settlements').update({ paid_at: paidAt }).in('id', ids.slice(i, i + CHUNK)).eq('provider', 'driver')
    if (paid) q = q.is('paid_at', null) // keep the original payment date
    const { data, error } = await q.select('id')
    if (error) return NextResponse.json({ error: error.message, updated }, { status: 500 })
    updated += data.length
  }
  return NextResponse.json({ success: true, updated })
}
