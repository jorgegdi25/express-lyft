import { NextRequest, NextResponse } from 'next/server'

// Returns a 401 response when the request lacks the admin password, else null.
export function requireAdmin(req: NextRequest): NextResponse | null {
  const expected = process.env.ADMIN_PASSWORD
  if (expected && req.headers.get('authorization') === `Bearer ${expected}`) return null
  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
}
