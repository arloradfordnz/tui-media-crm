import { CORS, SCOPE, json, originOf } from '@/lib/mcp/config'

// RFC 8414 authorization server metadata. Public clients with PKCE only.
export const dynamic = 'force-dynamic'

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS })

export function GET(req: Request) {
  const origin = originOf(req)
  return json({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
    authorization_response_iss_parameter_supported: true,
  })
}
