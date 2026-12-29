import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase'
import { countRows, requireAdmin } from '@/lib/adminAuth'
import { MODALITIES } from '@/lib/driverSplit'

export const dynamic = 'force-dynamic'

// Drivers with trips are never deleted, only deactivated (active: false), so
// those trips keep their name.
const FIELDS = ['name', 'phone', 'vehicle_type', 'license_plate', 'status', 'modality', 'vehicle_id', 'active']

function pick(body: any): Record<string, unknown> {
  const row: Record<string, unknown> = {}
  for (const f of FIELDS) if (body[f] !== undefined) row[f] = body[f] === '' && f === 'vehicle_id' ? null : body[f]
  return row
}

export async function GET(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied
  const { data, error } = await supabaseAdmin.from('drivers').select('*').order('name', { ascending: true })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data)
}

export async function POST(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied
  const row = pick(await req.json())
  if (!String(row.name || '').trim()) return NextResponse.json({ error: 'Driver name is required' }, { status: 400 })
  if (!MODALITIES.includes(row.modality as any)) return NextResponse.json({ error: 'Choose the driver type' }, { status: 400 })
  const { data, error } = await supabaseAdmin.from('drivers').insert([row]).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ success: true, driver: data })
}

export async function PUT(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied
  const body = await req.json()
  if (!body.id) return NextResponse.json({ error: 'Missing ID' }, { status: 400 })
  const row = pick(body)
  if (row.modality !== undefined && !MODALITIES.includes(row.modality as any)) {
    return NextResponse.json({ error: 'Choose the driver type' }, { status: 400 })
  }
  const { data, error } = await supabaseAdmin.from('drivers').update(row).eq('id', body.id).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ success: true, driver: data })
}

// Only a driver without trips can be deleted. Their own car goes with them,
// unless a trip or another driver uses it.
export async function DELETE(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied
  const { id } = await req.json().catch(() => ({}))
  if (!id) return NextResponse.json({ error: 'Missing ID' }, { status: 400 })
  const used = await Promise.all([
    countRows('trip_assignments', 'driver_id', id),
    countRows('trip_settlements', 'driver_id', id),
    countRows('leads', 'assigned_driver_id', id),
  ])
  const failed = used.find(u => u.error)
  if (failed) return NextResponse.json({ error: failed.error }, { status: 500 })
  if (used.some(u => u.count)) return NextResponse.json({ error: 'This driver already has trips', in_use: true }, { status: 409 })

  const { data: driver, error } = await supabaseAdmin.from('drivers').delete().eq('id', id).select('vehicle_id').maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  let vehicleDeleted: string | null = null
  if (driver?.vehicle_id) {
    const [trips, others] = await Promise.all([
      countRows('trip_assignments', 'vehicle_id', driver.vehicle_id),
      countRows('drivers', 'vehicle_id', driver.vehicle_id),
    ])
    if (!trips.error && !others.error && !trips.count && !others.count) {
      const { data } = await supabaseAdmin.from('vehicles').delete().eq('id', driver.vehicle_id).eq('owner', 'driver').select('id')
      vehicleDeleted = data?.[0]?.id ?? null
    }
  }
  return NextResponse.json({ success: true, vehicle_deleted: vehicleDeleted })
}
