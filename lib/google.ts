import { cache } from 'react'
import { createAdminClient } from '@/lib/supabase-admin'

/**
 * The Google account the CRM works through: Gmail for sending and reading,
 * Google Calendar for the two-way calendar sync.
 *
 * One account, connected from Settings with Google's own sign-in (OAuth), and
 * stored like Xero's in connected_accounts (platform 'google'), which only the
 * service role can read. Nothing here uses a Google client library: the three
 * APIs are plain HTTPS and JSON, and googleapis is a very large dependency
 * for a handful of calls.
 *
 * ── Setting it up (once, in Google Cloud) ──────────────────────────────────
 *  1. console.cloud.google.com → a new project.
 *  2. APIs & Services → Library → enable the Gmail API and Google Calendar API.
 *  3. OAuth consent screen → User type INTERNAL (needs Google Workspace). An
 *     internal app skips Google's verification and its refresh token does not
 *     expire. On a personal @gmail.com it has to be External, and while it is
 *     "Testing" Google expires the refresh token every 7 days, so Settings
 *     will ask for a reconnect weekly.
 *  4. Credentials → OAuth client ID → Web application. Authorised redirect
 *     URIs: <your app URL>/api/auth/google/callback (and the localhost one
 *     for development).
 *  5. GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET into the environment.
 */

export const SCOPES = [
  // Send as the account (client emails, Arlo's own alerts).
  'https://www.googleapis.com/auth/gmail.send',
  // Read the inbox and Sent for client mail and Tui. Read-only: nothing the
  // CRM does can mark a message read, label it or delete it.
  'https://www.googleapis.com/auth/gmail.readonly',
  // Calendars to choose from, and events on the chosen one, both ways.
  'https://www.googleapis.com/auth/calendar',
]

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const PLATFORM = 'google'

export function googleConfigured(): boolean {
  return !!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET
}

/** Must match a redirect URI registered in Google Cloud exactly; the start
 *  and callback routes both derive it from the request's origin. */
export function googleRedirectUri(origin: string): string {
  return new URL('/api/auth/google/callback', origin).toString()
}

export function buildAuthUrl(state: string, redirectUri: string): string {
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID ?? '',
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    // offline + consent: Google only hands back a refresh token on a consent
    // screen, and a reconnect must get a fresh one too.
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  })
  return `${AUTH_URL}?${params}`
}

type TokenResponse = { access_token: string; expires_in: number; refresh_token?: string; scope?: string; token_type?: string }

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID ?? '',
      client_secret: process.env.GOOGLE_CLIENT_SECRET ?? '',
      ...body,
    }),
    signal: AbortSignal.timeout(15000),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error_description || json.error || `Google answered ${res.status}`)
  return json as TokenResponse
}

export function exchangeCode(code: string, redirectUri: string) {
  return tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri })
}

/** The signed-in Gmail address, which is also the account's id here. */
export async function fetchAccountEmail(accessToken: string): Promise<string> {
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw new Error(`Gmail profile returned ${res.status}`)
  return ((await res.json()) as { emailAddress: string }).emailAddress
}

export async function saveConnection(email: string, tokens: TokenResponse): Promise<string | null> {
  const admin = createAdminClient()
  if (!admin) return 'Server is missing SUPABASE_SERVICE_ROLE_KEY.'
  if (!tokens.refresh_token) return 'Google sent no refresh token. Remove the app at myaccount.google.com/permissions and connect again.'
  // One Google account at a time: connecting another replaces it.
  await admin.from('connected_accounts').delete().eq('platform', PLATFORM).neq('account_id', email)
  const { error } = await admin.from('connected_accounts').upsert(
    {
      platform: PLATFORM,
      account_id: email,
      account_name: email,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      token_type: tokens.token_type ?? 'Bearer',
      scope: tokens.scope ?? SCOPES.join(' '),
      expires_at: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
      meta: {},
    },
    { onConflict: 'platform,account_id' },
  )
  return error ? error.message : null
}

export type GoogleAccount = { email: string; accessToken: string }

/**
 * The connected account with an access token good for at least a minute, or
 * null when nothing is connected (or Google has revoked it). cache()d so one
 * request that sends an email and reads the inbox refreshes at most once.
 */
export const getGoogleAccount = cache(async (): Promise<GoogleAccount | null> => {
  const admin = createAdminClient()
  if (!admin || !googleConfigured()) return null
  const { data } = await admin
    .from('connected_accounts')
    .select('id, account_id, access_token, refresh_token, expires_at')
    .eq('platform', PLATFORM)
    .maybeSingle()
  if (!data?.refresh_token) return null

  const fresh = data.access_token && data.expires_at && new Date(data.expires_at).getTime() - Date.now() > 60_000
  if (fresh) return { email: data.account_id as string, accessToken: data.access_token as string }

  try {
    const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: data.refresh_token as string })
    await admin.from('connected_accounts').update({
      access_token: t.access_token,
      expires_at: new Date(Date.now() + t.expires_in * 1000).toISOString(),
      // Google does not rotate refresh tokens, but keep one if it sends it.
      ...(t.refresh_token ? { refresh_token: t.refresh_token } : {}),
      meta: {},
    }).eq('id', data.id)
    return { email: data.account_id as string, accessToken: t.access_token }
  } catch (err) {
    // invalid_grant: revoked, password changed, or a Testing app's 7 days up.
    console.error('[google] token refresh failed:', err instanceof Error ? err.message : err)
    await admin.from('connected_accounts').update({ meta: { error: err instanceof Error ? err.message : String(err), at: new Date().toISOString() } }).eq('id', data.id)
    return null
  }
})

/** The stored connection for the Settings card, without touching Google. */
export async function getGoogleStatus(): Promise<{ email: string; error: string | null } | null> {
  const admin = createAdminClient()
  if (!admin) return null
  const { data } = await admin.from('connected_accounts').select('account_id, meta').eq('platform', PLATFORM).maybeSingle()
  if (!data) return null
  const meta = (data.meta ?? {}) as { error?: string }
  return { email: data.account_id as string, error: meta.error ?? null }
}

export async function disconnectGoogle(): Promise<void> {
  const admin = createAdminClient()
  if (!admin) return
  const { data } = await admin.from('connected_accounts').select('refresh_token').eq('platform', PLATFORM).maybeSingle()
  if (data?.refresh_token) {
    // Best effort: tell Google too, so the app leaves the account's list.
    await fetch(`${REVOKE_URL}?token=${encodeURIComponent(data.refresh_token as string)}`, { method: 'POST', signal: AbortSignal.timeout(10000) }).catch(() => null)
  }
  await admin.from('connected_accounts').delete().eq('platform', PLATFORM)
}

export class GoogleApiError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

/** One authorised call to a Google API. Throws GoogleApiError on a non-2xx. */
export async function googleFetch<T = unknown>(account: GoogleAccount, url: string, init: RequestInit = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${account.accessToken}`,
        ...(init.body && typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
      signal: init.signal ?? AbortSignal.timeout(20000),
    })
    if (res.status === 204) return undefined as T
    if (res.ok) return (await res.json()) as T
    // Rate limits and Google's own hiccups get two more tries.
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)))
      continue
    }
    const body = await res.json().catch(() => null) as { error?: { message?: string } } | null
    throw new GoogleApiError(res.status, body?.error?.message ?? `Google answered ${res.status}`)
  }
}

/** Run `fn` over `items` with at most `limit` in flight. Gmail allows ~50 reads a second per user. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }))
  return out
}
