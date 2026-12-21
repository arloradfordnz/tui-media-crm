import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase-admin'
import { ACCESS_TTL_MS, CODE_TTL_MS, REFRESH_TTL_MS, SCOPE } from '@/lib/mcp/config'
import { isAllowedRedirectUri } from '@/lib/mcp/redirect'

// OAuth 2.1 authorization server for the MCP connector: authorization code +
// PKCE (S256 only), public clients, rotating refresh tokens. Tokens are opaque
// random strings and only their sha256 is stored, so there is no signing key
// and nothing secret in code or env. Who may approve a connection is decided
// by app/oauth/authorize (a signed-in admin); who may USE one is re-checked on
// every request in verifyAccessToken.

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const secret = (prefix: string) => `${prefix}_${randomBytes(32).toString('base64url')}`

export function db(): SupabaseClient {
  const admin = createAdminClient()
  if (!admin) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set.')
  return admin
}

export type OAuthError = { error: string; error_description: string; status: number }
const fail = (error: string, error_description: string, status = 400): OAuthError => ({ error, error_description, status })

// ── Clients ──────────────────────────────────────────────────────────────────

const MAX_UNUSED_CLIENTS = 100

export async function registerClient(input: { client_name?: unknown; redirect_uris?: unknown }) {
  const uris = Array.isArray(input.redirect_uris) ? input.redirect_uris.filter((u): u is string => typeof u === 'string') : []
  if (uris.length === 0 || uris.length > 5) return fail('invalid_redirect_uri', 'Provide 1 to 5 redirect_uris.')
  if (!uris.every(isAllowedRedirectUri)) return fail('invalid_redirect_uri', 'A redirect URI is not on the allow-list for this server.')
  const name = (typeof input.client_name === 'string' ? input.client_name : '').trim().slice(0, 100) || 'MCP client'

  const admin = db()
  // Registrations that never led to a token are dropped after a day, and the
  // total is capped, so the open endpoint cannot be used to fill the table.
  await admin.from('mcp_oauth_clients').delete().is('last_used_at', null).lt('created_at', new Date(Date.now() - 86_400_000).toISOString())
  const { count } = await admin.from('mcp_oauth_clients').select('client_id', { count: 'exact', head: true }).is('last_used_at', null)
  if ((count ?? 0) >= MAX_UNUSED_CLIENTS) return fail('temporarily_unavailable', 'Too many pending registrations. Try again later.', 429)

  const client_id = secret('tmcp_c')
  const { error } = await admin.from('mcp_oauth_clients').insert({ client_id, client_name: name, redirect_uris: uris })
  if (error) return fail('server_error', 'Could not register the client.', 500)
  return { client_id, client_name: name, redirect_uris: uris }
}

export async function getClient(clientId: string) {
  if (!clientId) return null
  const { data } = await db().from('mcp_oauth_clients').select('client_id, client_name, redirect_uris').eq('client_id', clientId).maybeSingle()
  return (data as { client_id: string; client_name: string; redirect_uris: string[] } | null) ?? null
}

// ── Authorisation codes ──────────────────────────────────────────────────────

export const validChallenge = (c: string) => /^[A-Za-z0-9_-]{43}$/.test(c)

export async function createAuthCode(p: { clientId: string; userId: string; redirectUri: string; codeChallenge: string; resource: string }): Promise<string | null> {
  const code = secret('tmcp_ac')
  const { error } = await db().from('mcp_oauth_codes').insert({
    code_hash: sha256(code), client_id: p.clientId, user_id: p.userId, redirect_uri: p.redirectUri,
    code_challenge: p.codeChallenge, scope: SCOPE, resource: p.resource, expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
  })
  return error ? null : code
}

function pkceOk(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false
  const a = Buffer.from(createHash('sha256').update(verifier).digest('base64url'))
  const b = Buffer.from(challenge)
  return a.length === b.length && timingSafeEqual(a, b)
}

export type TokenSet = { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string }

async function issueTokens(p: { clientId: string; userId: string; resource: string; familyId: string }): Promise<TokenSet | null> {
  const access = secret('tmcp_at')
  const refresh = secret('tmcp_rt')
  const now = Date.now()
  const base = { family_id: p.familyId, client_id: p.clientId, user_id: p.userId, scope: SCOPE, resource: p.resource }
  const { error } = await db().from('mcp_oauth_tokens').insert([
    { ...base, token_hash: sha256(access), kind: 'access', expires_at: new Date(now + ACCESS_TTL_MS).toISOString() },
    { ...base, token_hash: sha256(refresh), kind: 'refresh', expires_at: new Date(now + REFRESH_TTL_MS).toISOString() },
  ])
  if (error) return null
  await db().from('mcp_oauth_clients').update({ last_used_at: new Date(now).toISOString() }).eq('client_id', p.clientId)
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: SCOPE }
}

/** Only an account that is still an admin (and not banned) may hold or use a token. */
async function stillAdmin(userId: string): Promise<boolean> {
  const { data } = await db().auth.admin.getUserById(userId)
  const u = data?.user
  if (!u || u.app_metadata?.role !== 'admin') return false
  const banned = (u as { banned_until?: string | null }).banned_until
  return !(banned && new Date(banned).getTime() > Date.now())
}

export async function exchangeCode(p: { code: string; clientId: string; redirectUri: string; codeVerifier: string; resource: string }): Promise<TokenSet | OAuthError> {
  if (!p.code || !p.codeVerifier) return fail('invalid_request', 'code and code_verifier are required.')
  // Single use, atomically: the row only comes back for the one caller that flips used_at.
  const { data } = await db().from('mcp_oauth_codes')
    .update({ used_at: new Date().toISOString() })
    .eq('code_hash', sha256(p.code)).is('used_at', null).gt('expires_at', new Date().toISOString())
    .select('client_id, user_id, redirect_uri, code_challenge, resource').maybeSingle()
  if (!data) return fail('invalid_grant', 'The code is invalid, expired or already used.')
  if (data.client_id !== p.clientId || data.redirect_uri !== p.redirectUri) return fail('invalid_grant', 'The code was not issued to this client and redirect URI.')
  if (!pkceOk(p.codeVerifier, data.code_challenge as string)) return fail('invalid_grant', 'PKCE verification failed.')
  if (data.resource !== p.resource) return fail('invalid_target', 'The resource does not match the one that was authorised.')
  if (!(await stillAdmin(data.user_id as string))) return fail('invalid_grant', 'This account is not allowed to use the connector.')
  const tokens = await issueTokens({ clientId: p.clientId, userId: data.user_id as string, resource: p.resource, familyId: randomUUID() })
  return tokens ?? fail('server_error', 'Could not issue tokens.', 500)
}

export async function refreshTokens(p: { refreshToken: string; clientId: string; resource: string }): Promise<TokenSet | OAuthError> {
  if (!p.refreshToken) return fail('invalid_request', 'refresh_token is required.')
  const admin = db()
  const { data: row } = await admin.from('mcp_oauth_tokens')
    .select('id, family_id, client_id, user_id, resource, expires_at, revoked_at').eq('token_hash', sha256(p.refreshToken)).eq('kind', 'refresh').maybeSingle()
  if (!row || row.client_id !== p.clientId) return fail('invalid_grant', 'Unknown refresh token.')
  const revokeFamily = () => admin.from('mcp_oauth_tokens').update({ revoked_at: new Date().toISOString() }).eq('family_id', row.family_id).is('revoked_at', null)

  // A rotated refresh token being presented again means it was copied: end the whole family.
  if (row.revoked_at) { await revokeFamily(); return fail('invalid_grant', 'This refresh token was already used.') }
  if (new Date(row.expires_at as string).getTime() < Date.now()) return fail('invalid_grant', 'The refresh token has expired.')
  if (row.resource !== p.resource) return fail('invalid_target', 'The resource does not match the one that was authorised.')
  if (!(await stillAdmin(row.user_id as string))) { await revokeFamily(); return fail('invalid_grant', 'This account is not allowed to use the connector.') }

  const { data: flipped } = await admin.from('mcp_oauth_tokens').update({ revoked_at: new Date().toISOString() }).eq('id', row.id).is('revoked_at', null).select('id')
  if (!flipped?.length) { await revokeFamily(); return fail('invalid_grant', 'This refresh token was already used.') }
  // The access token that came with it goes too; the new pair replaces both.
  await admin.from('mcp_oauth_tokens').update({ revoked_at: new Date().toISOString() }).eq('family_id', row.family_id).eq('kind', 'access').is('revoked_at', null)
  const tokens = await issueTokens({ clientId: p.clientId, userId: row.user_id as string, resource: p.resource, familyId: row.family_id as string })
  return tokens ?? fail('server_error', 'Could not issue tokens.', 500)
}

// ── Verifying a bearer token on /api/mcp ─────────────────────────────────────

export type Verified = { userId: string; clientId: string }

export async function verifyAccessToken(token: string, resource: string): Promise<Verified | null> {
  if (!token.startsWith('tmcp_at_')) return null
  const { data } = await db().from('mcp_oauth_tokens')
    .select('user_id, client_id, resource, expires_at, revoked_at').eq('token_hash', sha256(token)).eq('kind', 'access').maybeSingle()
  if (!data || data.revoked_at || data.resource !== resource) return null
  if (new Date(data.expires_at as string).getTime() < Date.now()) return null
  if (!(await stillAdmin(data.user_id as string))) return null
  return { userId: data.user_id as string, clientId: data.client_id as string }
}
