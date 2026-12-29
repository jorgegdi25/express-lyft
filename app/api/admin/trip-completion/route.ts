import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase'
import { requireAdmin } from '@/lib/adminAuth'
import { syncSettlement } from '@/lib/settlements'

export const dynamic = 'force-dynamic'

// Mark one leg as done (freezes who earns what) or undo it.
// Sending done: true again retries a trip that was missing something.
// Body: { lead_id, leg, done }
export async function PUT(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied

  const { lead_id, leg, done } = await req.json()
  if (!lead_id || (leg !== 'outbound' && leg !== 'return') || typeof done !== 'boolean') {
    return NextResponse.json({ error: 'Missing reservation, leg or done' }, { status: 400 })
  }

  const [leadRes, paidRes] = await Promise.all([
    supabaseAdmin.from('leads').select('trip_type, outbound_done, return_done').eq('id', lead_id).maybeSingle(),
    supabaseAdmin.from('trip_settlements').select('id').eq('lead_id', lead_id).eq('leg', leg).not('paid_at', 'is', null).maybeSingle(),
  ])
  const readError = leadRes.error || paidRes.error
  if (readError) return NextResponse.json({ error: readError.message }, { status: 500 })
  const lead = leadRes.data
  if (!lead) return NextResponse.json({ error: 'Reservation not found' }, { status: 404 })
  const roundTrip = lead.trip_type === 'round-trip'
  if (leg === 'return' && !roundTrip) return NextResponse.json({ error: 'This reservation has no return trip' }, { status: 400 })
  if (!done && paidRes.data) {
    return NextResponse.json({ error: 'The driver was already paid for this trip. Mark it as unpaid in Trip Profit first.' }, { status: 409 })
  }

  const flags = { outbound_done: !!lead.outbound_done, return_done: !!lead.return_done, [`${leg}_done`]: done }
  const updates = { [`${leg}_done`]: done, trip_completed: flags.outbound_done && (!roundTrip || flags.return_done) }
  const { error } = await supabaseAdmin.from('leads').update(updates).eq('id', lead_id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const { settlement, reason, error: settleError } = await syncSettlement(lead_id, leg)
  if (settleError) return NextResponse.json({ error: `Saved, but the profit was not calculated: ${settleError}` }, { status: 500 })
  return NextResponse.json({ success: true, lead: updates, settlement, unsettled: reason })
}
