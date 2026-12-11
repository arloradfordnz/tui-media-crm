import { NextRequest, NextResponse } from 'next/server'
import { randomBytes } from 'crypto'
import { getAuthUser } from '@/lib/supabase-admin'
import { buildAuthUrl, googleConfigured, googleRedirectUri } from '@/lib/google'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  if (!(await getAuthUser())) return NextResponse.redirect(new URL('/login', req.url))
  if (!googleConfigured()) {
    return NextResponse.redirect(new URL('/dashboard/settings?google_error=GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set', req.url))
  }

  const state = randomBytes(24).toString('hex')
  const res = NextResponse.redirect(buildAuthUrl(state, googleRedirectUri(req.nextUrl.origin)))
  // CSRF check for the callback. SameSite=None so the cookie survives the
  // cross-site hop back from accounts.google.com (same as Xero's).
  const isHttps = req.nextUrl.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https'
  res.cookies.set('google_oauth_state', state, {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? 'none' : 'lax',
    maxAge: 600,
    path: '/',
  })
  return res
}
