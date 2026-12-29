import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase'
import { requireAdmin } from '@/lib/adminAuth'
import { legFares, resolveModality, type Leg, type UnsettledReason } from '@/lib/driverSplit'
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

const LEAD_COLUMNS = 'id, customer_name, pickup, destination, return_pickup, return_destination, date, return_date, trip_type, status, service_type, amount_usd, outbound_amount, payment_source, outbound_done, return_done'

// GET ?lead_id=     → the closed trips of one reservation
// GET ?from=&to=    → { settlements, owed, unsettled } for trips in that period
//   owed: every unpaid driver trip, whatever its date
//   unsettled: finished trips that are not counted yet, and why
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

    const [inPeriod, unpaid, doneLeads] = await Promise.all([
      allRows(() => supabaseAdmin.from('trip_settlements').select('*').gte('trip_date', from).lte('trip_date', to)),
      allRows(() => supabaseAdmin.from('trip_settlements').select('*').eq('provider', 'driver').is('paid_at', null)),
      allRows(() => supabaseAdmin.from('leads').select(LEAD_COLUMNS)
        .or(`and(outbound_done.eq.true,date.gte.${from},date.lte.${to}),and(return_done.eq.true,return_date.gte.${from},return_date.lte.${to})`)),
    ])

    const doneIds = doneLeads.map(l => l.id)
    const [closed, assigned, periodLeads] = await Promise.all([
      byIds('trip_settlements', 'id, lead_id, leg', 'lead_id', doneIds),
      byIds('trip_assignments', 'id, lead_id, leg, provider, modality, external_cost, drivers(name, modality), vehicles(owner)', 'lead_id', doneIds),
      byIds('leads', LEAD_COLUMNS, 'id', inPeriod.map(s => s.lead_id)),
    ])

    const closedKeys = new Set(closed.map(s => `${s.lead_id}:${s.leg}`))
    const assignedBy = new Map(assigned.map(a => [`${a.lead_id}:${a.leg}`, a]))
    const unsettled = doneLeads.filter(isTransport).flatMap(l => {
      const legs: Leg[] = l.trip_type === 'round-trip' ? ['outbound', 'return'] : ['outbound']
      return legs.flatMap(leg => {
        const date = leg === 'return' ? l.return_date : l.date
        if (!l[`${leg}_done`] || !date || date < from || date > to || closedKeys.has(`${l.id}:${leg}`)) return []
        const a = assignedBy.get(`${l.id}:${leg}`)
        const reason: UnsettledReason | null = !a ? 'no_assignment'
          : !(Number(l.amount_usd) > 0) ? 'no_price'
          : a.provider === 'uber' ? (a.external_cost === null ? 'no_cost' : null)
          : a.modality || resolveModality(a.vehicles, a.drivers?.modality ?? null) ? null : 'no_type'
        return [{
          lead_id: l.id, leg, trip_date: date, customer_name: l.customer_name, reason,
          route: leg === 'return'
            ? `${l.return_pickup || l.destination} → ${l.return_destination || l.pickup}`
            : `${l.pickup} → ${l.destination}`,
        }]
      })
    })

    const leadBy = new Map(periodLeads.map(l => [l.id, l]))
    const settlements = inPeriod.map(row => {
      const s = toSettlement(row)
      const l = leadBy.get(s.lead_id)
      const fare = l && legFares(l)
      return {
        ...s,
        lead_status: l?.status ?? null,
        // The reservation was edited after the trip was closed.
        price_changed: !!fare && (fare[s.leg].price !== s.price || fare[s.leg].net !== s.net_amount),
      }
    })
    return NextResponse.json({ settlements, owed: unpaid.map(toSettlement), unsettled })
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
