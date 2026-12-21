import { CORS, MCP_PATH, SCOPE, json, originOf, resourceFor } from '@/lib/mcp/config'

// RFC 9728: tells an MCP client which authorization server protects /api/mcp.
export const dynamic = 'force-dynamic'

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS })

export function GET(req: Request) {
  const origin = originOf(req)
  return json({
    resource: resourceFor(origin),
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
    scopes_supported: [SCOPE],
    resource_name: `Tui Media CRM (${MCP_PATH})`,
  })
}
