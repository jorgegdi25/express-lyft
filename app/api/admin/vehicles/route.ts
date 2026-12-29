import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase'
import { countRows, requireAdmin } from '@/lib/adminAuth'
import { VEHICLE_LABELS } from '@/lib/vehicles'

export const dynamic = 'force-dynamic'

function parse(body: any): { row?: Record<string, unknown>; error?: string } {
  const name = String(body.name || '').trim()
  if (!name) return { error: 'Vehicle name is required' }
  if (!VEHICLE_LABELS[body.vehicle_type]) return { error: 'Invalid vehicle type' }
  if (body.owner !== 'company' && body.owner !== 'driver') return { error: 'Owner must be company or driver' }
  return {
    row: {
      name,
      vehicle_type: body.vehicle_type,
      owner: body.owner,
      license_plate: String(body.license_plate || '').trim() || null,
      active: body.active !== false,
    },
  }
}

export async function GET(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied
  const { data, error } = await supabaseAdmin.from('vehicles').select('*').order('name')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data)
}

export async function POST(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied
  const { row, error: invalid } = parse(await req.json())
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 })
  const { data, error } = await supabaseAdmin.from('vehicles').insert([row!]).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ success: true, vehicle: data })
}

export async function PUT(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied
  const body = await req.json()
  if (!body.id) return NextResponse.json({ error: 'Missing ID' }, { status: 400 })
  const { row, error: invalid } = parse(body)
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 })
  const { data, error } = await supabaseAdmin.from('vehicles').update(row!).eq('id', body.id).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ success: true, vehicle: data })
}

// Only a car no trip has used can be deleted; the others are deactivated, so
// past trips keep saying which car did them.
export async function DELETE(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied
  const { id } = await req.json().catch(() => ({}))
  if (!id) return NextResponse.json({ error: 'Missing ID' }, { status: 400 })
  const used = await countRows('trip_assignments', 'vehicle_id', id)
  if (used.error) return NextResponse.json({ error: used.error }, { status: 500 })
  if (used.count) return NextResponse.json({ error: 'This car already has trips', in_use: true }, { status: 409 })
  const { error } = await supabaseAdmin.from('vehicles').delete().eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ success: true })
}
