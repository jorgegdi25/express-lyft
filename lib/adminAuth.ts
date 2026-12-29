import { supabaseAdmin } from '@/lib/supabase'
import { NextRequest, NextResponse } from 'next/server'

// Returns a 401 response when the request lacks the admin password, else null.
export function requireAdmin(req: NextRequest): NextResponse | null {
  const expected = process.env.ADMIN_PASSWORD
  if (expected && req.headers.get('authorization') === `Bearer ${expected}`) return null
  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
}

// How many rows point at a record, to refuse deleting one that is in use.
export async function countRows(table: string, column: string, id: string): Promise<{ count: number; error: string | null }> {
  const { count, error } = await supabaseAdmin.from(table).select('*', { count: 'exact', head: true }).eq(column, id)
  return { count: count ?? 0, error: error?.message ?? (count === null ? 'Could not check its trips' : null) }
}
