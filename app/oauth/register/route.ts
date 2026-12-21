import { CORS, json } from '@/lib/mcp/config'
import { registerClient } from '@/lib/mcp/oauth'

// RFC 7591 dynamic client registration. Open by design (Claude registers
// itself), harmless on its own: redirect URIs are allow-listed and a client
// gets no token until the signed-in owner approves it on the consent screen.
export const dynamic = 'force-dynamic'

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS })

export async function POST(req: Request) {
  let body: Record<string, unknown>
  try { body = await req.json() } catch { return json({ error: 'invalid_client_metadata', error_description: 'Body must be JSON.' }, 400) }
  const r = await registerClient(body ?? {})
  if ('error' in r) return json({ error: r.error, error_description: r.error_description }, r.status)
  return json({
    client_id: r.client_id,
    client_name: r.client_name,
    redirect_uris: r.redirect_uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    client_id_issued_at: Math.floor(Date.now() / 1000),
  }, 201)
}
