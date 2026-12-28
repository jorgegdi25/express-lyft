import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase'
import { requireAdmin } from '@/lib/adminAuth'
import { MODALITIES } from '@/lib/driverSplit'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied
  const { data, error } = await supabaseAdmin.from('commission_rates').select('modality, company_pct').order('modality')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json((data || []).map(r => ({ ...r, company_pct: Number(r.company_pct) })))
}

// Body: { rates: [{ modality, company_pct }] }. The driver's share is implied.
export async function PUT(req: NextRequest) {
  const denied = requireAdmin(req)
  if (denied) return denied
  const { rates } = await req.json()
  if (!Array.isArray(rates) || rates.length === 0) {
    return NextResponse.json({ error: 'Missing rates' }, { status: 400 })
  }
  for (const r of rates) {
    if (!MODALITIES.includes(r?.modality) || typeof r.company_pct !== 'number' || !(r.company_pct >= 0 && r.company_pct <= 100)) {
      return NextResponse.json({ error: 'Each percentage must be a number from 0 to 100' }, { status: 400 })
    }
  }
  const { error } = await supabaseAdmin.from('commission_rates').upsert(
    rates.map((r: any) => ({ modality: r.modality, company_pct: r.company_pct, updated_at: new Date().toISOString() }))
  )
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ success: true })
}
