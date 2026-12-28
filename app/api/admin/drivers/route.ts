import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase'
import { requireAdmin } from '@/lib/adminAuth'
import { MODALITIES } from '@/lib/driverSplit'

export const dynamic = 'force-dynamic'

// Drivers are never deleted, only deactivated (active: false), so the trips
// they already did keep their name.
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
