import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase'
import { requireAdmin } from '@/lib/adminAuth'
import { resolveModality } from '@/lib/driverSplit'

export const dynamic = 'force-dynamic'

const PAGE = 1000

// GET            → every assignment (paged: Supabase caps a query at 1000 rows)
// GET ?lead_id=  → the reassignment history of one reservation
export async function GET(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied

  const leadId = req.nextUrl.searchParams.get('lead_id')
  if (leadId) {
    const { data, error } = await supabaseAdmin
      .from('trip_assignment_history')
      .select('*')
      .eq('lead_id', leadId)
      .order('created_at', { ascending: false })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json(data)
  }

  const all: any[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabaseAdmin
      .from('trip_assignments')
      .select('id, lead_id, leg, provider, driver_id, vehicle_id, modality')
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    all.push(...(data || []))
    if (!data || data.length < PAGE) break
  }
  return NextResponse.json(all)
}

async function label(a: { provider: string; driver_id: string | null; vehicle_id: string | null } | null): Promise<string> {
  if (!a) return 'Unassigned'
  if (a.provider === 'uber') return 'Uber'
  const [{ data: d }, { data: v }] = await Promise.all([
    supabaseAdmin.from('drivers').select('name').eq('id', a.driver_id!).maybeSingle(),
    a.vehicle_id ? supabaseAdmin.from('vehicles').select('name').eq('id', a.vehicle_id).maybeSingle() : Promise.resolve({ data: null as any }),
  ])
  return `${(d?.name || 'Unknown driver').trim()}${v?.name ? ` (${v.name})` : ''}`
}

// Assign, reassign or clear one leg.
// Body: { lead_id, leg, provider: 'driver' | 'uber' | null, driver_id?, vehicle_id?, reason? }
export async function PUT(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied

  const { lead_id, leg, provider, driver_id, vehicle_id, reason } = await req.json()
  if (!lead_id || (leg !== 'outbound' && leg !== 'return')) {
    return NextResponse.json({ error: 'Missing reservation or leg' }, { status: 400 })
  }
  if (provider !== 'driver' && provider !== 'uber' && provider !== null) {
    return NextResponse.json({ error: 'provider must be driver, uber or null' }, { status: 400 })
  }
  if (provider === 'driver' && !driver_id) {
    return NextResponse.json({ error: 'Choose a driver' }, { status: 400 })
  }

  const [leadRes, prevRes] = await Promise.all([
    supabaseAdmin.from('leads').select('id, trip_type').eq('id', lead_id).maybeSingle(),
    supabaseAdmin.from('trip_assignments').select('*').eq('lead_id', lead_id).eq('leg', leg).maybeSingle(),
  ])
  const readError = leadRes.error || prevRes.error
  if (readError) return NextResponse.json({ error: readError.message }, { status: 500 })
  if (!leadRes.data) return NextResponse.json({ error: 'Reservation not found' }, { status: 404 })
  if (leg === 'return' && leadRes.data.trip_type !== 'round-trip') {
    return NextResponse.json({ error: 'This reservation has no return trip' }, { status: 400 })
  }
  const prev = prevRes.data

  let next: any = null
  if (provider === 'uber') {
    next = { provider: 'uber', driver_id: null, vehicle_id: null, modality: null }
  } else if (provider === 'driver') {
    const { data: driver } = await supabaseAdmin.from('drivers').select('id, modality, active').eq('id', driver_id).maybeSingle()
    // A deactivated driver can stay on a trip they already have, not get new ones.
    if (!driver || (!driver.active && prev?.driver_id !== driver.id)) {
      return NextResponse.json({ error: 'Driver not found or inactive' }, { status: 400 })
    }
    let vehicle: any = null
    if (vehicle_id) {
      vehicle = (await supabaseAdmin.from('vehicles').select('id, owner').eq('id', vehicle_id).maybeSingle()).data
      if (!vehicle) return NextResponse.json({ error: 'Vehicle not found' }, { status: 400 })
    }
    const modality = resolveModality(vehicle, driver.modality)
    if (!modality) {
      return NextResponse.json({ error: 'This driver has no type yet. Set it in the Drivers tab first.' }, { status: 400 })
    }
    next = { provider: 'driver', driver_id: driver.id, vehicle_id: vehicle?.id ?? null, modality }
  }

  let assignment: any = null
  if (next) {
    const { data, error } = await supabaseAdmin
      .from('trip_assignments')
      .upsert({ lead_id, leg, ...next, updated_at: new Date().toISOString() }, { onConflict: 'lead_id,leg' })
      .select('id, lead_id, leg, provider, driver_id, vehicle_id, modality')
      .single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    assignment = data
  } else if (prev) {
    const { error } = await supabaseAdmin.from('trip_assignments').delete().eq('id', prev.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const changed = (prev?.provider ?? null) !== (next?.provider ?? null)
    || (prev?.driver_id ?? null) !== (next?.driver_id ?? null)
    || (prev?.vehicle_id ?? null) !== (next?.vehicle_id ?? null)
  if (changed) {
    const [from_label, to_label] = await Promise.all([label(prev), label(next)])
    const { error } = await supabaseAdmin
      .from('trip_assignment_history')
      .insert([{ lead_id, leg, from_label, to_label, reason: String(reason || '').trim() || null }])
    if (error) return NextResponse.json({ error: `Assigned, but the history was not saved: ${error.message}` }, { status: 500 })
  }

  // leads.assigned_driver_id predates per-leg assignments; keep it mirroring
  // the outbound driver so anything still reading it stays right.
  if (leg === 'outbound') {
    const { error } = await supabaseAdmin.from('leads').update({ assigned_driver_id: next?.driver_id ?? null }).eq('id', lead_id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ success: true, assignment })
}

// Outbound price of a round trip. null = back to half and half.
export async function PATCH(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied

  const { lead_id, outbound_amount } = await req.json()
  if (!lead_id) return NextResponse.json({ error: 'Missing reservation' }, { status: 400 })
  const { data: lead, error: readError } = await supabaseAdmin
    .from('leads').select('trip_type, amount_usd').eq('id', lead_id).maybeSingle()
  if (readError) return NextResponse.json({ error: readError.message }, { status: 500 })
  if (!lead) return NextResponse.json({ error: 'Reservation not found' }, { status: 404 })
  if (outbound_amount !== null) {
    if (lead.trip_type !== 'round-trip') return NextResponse.json({ error: 'Only round trips can be split' }, { status: 400 })
    if (typeof outbound_amount !== 'number' || !(outbound_amount >= 0) || outbound_amount > Number(lead.amount_usd || 0)) {
      return NextResponse.json({ error: 'The outbound price must be between $0 and the reservation total' }, { status: 400 })
    }
  }
  const value = outbound_amount === null ? null : Math.round(outbound_amount * 100) / 100
  const { error } = await supabaseAdmin.from('leads').update({ outbound_amount: value }).eq('id', lead_id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ success: true, outbound_amount: value })
}
