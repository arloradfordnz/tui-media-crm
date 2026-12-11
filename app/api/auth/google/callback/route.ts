import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/supabase-admin'
import { exchangeCode, fetchAccountEmail, saveConnection, SCOPES, googleRedirectUri } from '@/lib/google'

export const dynamic = 'force-dynamic'

function back(req: NextRequest, params: Record<string, string>) {
  const url = new URL('/dashboard/settings', req.url)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  const res = NextResponse.redirect(url)
  res.cookies.delete('google_oauth_state')
  return res
}

export async function GET(req: NextRequest) {
  if (!(await getAuthUser())) return NextResponse.redirect(new URL('/login', req.url))

  const p = req.nextUrl.searchParams
  if (p.get('error')) return back(req, { google_error: p.get('error') === 'access_denied' ? 'Google sign-in was cancelled.' : p.get('error')! })
  const code = p.get('code')
  const state = p.get('state')
  if (!code || !state || state !== req.cookies.get('google_oauth_state')?.value) {
    return back(req, { google_error: 'The sign-in did not come back the way it went out. Try again in a fresh tab.' })
  }

  try {
    const tokens = await exchangeCode(code, googleRedirectUri(req.nextUrl.origin))
    // Unticking a permission on Google's screen still "succeeds"; say which.
    const granted = new Set((tokens.scope ?? '').split(' '))
    const missing = SCOPES.filter((s) => !granted.has(s))
    if (missing.length) {
      return back(req, { google_error: 'Some permissions were left unticked. Connect again and allow Gmail and Calendar access.' })
    }
    const email = await fetchAccountEmail(tokens.access_token)
    const saveError = await saveConnection(email, tokens)
    if (saveError) return back(req, { google_error: saveError })
    return back(req, { google: 'connected' })
  } catch (err) {
    return back(req, { google_error: `Google sign-in failed: ${err instanceof Error ? err.message : 'unknown error'}` })
  }
}
