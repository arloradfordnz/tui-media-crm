import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient, getAuthUser } from '@/lib/supabase-admin'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()
  if (!admin) return NextResponse.json({ error: 'Server missing SUPABASE_SERVICE_ROLE_KEY' }, { status: 500 })
  await admin.from('connected_accounts').delete().eq('platform', 'xero')

  return NextResponse.redirect(new URL('/dashboard/money', req.url))
}
