import { CORS, json, originOf, resourceFor } from '@/lib/mcp/config'
import { exchangeCode, refreshTokens } from '@/lib/mcp/oauth'

export const dynamic = 'force-dynamic'

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS })

export async function POST(req: Request) {
  const type = req.headers.get('content-type') ?? ''
  let p: Record<string, string> = {}
  try {
    if (type.includes('application/json')) {
      const b = await req.json()
      for (const [k, v] of Object.entries(b ?? {})) if (typeof v === 'string') p[k] = v
    } else {
      p = Object.fromEntries([...(await req.formData()).entries()].filter(([, v]) => typeof v === 'string')) as Record<string, string>
    }
  } catch { return json({ error: 'invalid_request', error_description: 'Unreadable body.' }, 400) }

  // Public clients: PKCE is the proof, any client_secret sent is ignored.
  const clientId = p.client_id ?? ''
  // The audience is always this server's MCP URL. A client that names another resource is refused.
  const resource = resourceFor(originOf(req))
  if (p.resource && p.resource.replace(/\/+$/, '') !== resource) return json({ error: 'invalid_target', error_description: 'Unknown resource.' }, 400)

  let result
  if (p.grant_type === 'authorization_code') {
    result = await exchangeCode({ code: p.code ?? '', clientId, redirectUri: p.redirect_uri ?? '', codeVerifier: p.code_verifier ?? '', resource })
  } else if (p.grant_type === 'refresh_token') {
    result = await refreshTokens({ refreshToken: p.refresh_token ?? '', clientId, resource })
  } else {
    return json({ error: 'unsupported_grant_type', error_description: 'Use authorization_code or refresh_token.' }, 400)
  }
  if ('error' in result) return json({ error: result.error, error_description: result.error_description }, result.status, { Pragma: 'no-cache' })
  return json(result, 200, { Pragma: 'no-cache' })
}
