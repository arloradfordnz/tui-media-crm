import { after } from 'next/server'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { CORS, originOf, resourceFor, resourceMetadataUrl } from '@/lib/mcp/config'
import { db, verifyAccessToken } from '@/lib/mcp/oauth'
import { registerTools } from '@/lib/mcp/tools'

// The CRM as a remote MCP server (Streamable HTTP, stateless). Every request
// must carry a bearer token issued by this app's own OAuth flow
// (lib/mcp/oauth.ts) to an admin; anything else is refused before any MCP
// message is read.
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const unauthorized = (req: Request, why: string) =>
  new Response(JSON.stringify({ error: 'unauthorized', error_description: why }), {
    status: 401,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'WWW-Authenticate': `Bearer realm="tui-crm", resource_metadata="${resourceMetadataUrl(originOf(req))}"`,
      ...CORS,
    },
  })

async function handle(req: Request): Promise<Response> {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1]
  if (!bearer) return unauthorized(req, 'A bearer token is required.')
  let who
  try { who = await verifyAccessToken(bearer, resourceFor(originOf(req))) } catch (e) {
    console.error('[mcp] token check failed', e)
    return new Response(JSON.stringify({ error: 'server_error' }), { status: 500, headers: { 'Content-Type': 'application/json', ...CORS } })
  }
  if (!who) return unauthorized(req, 'The token is invalid, expired or revoked.')

  // No sessions: each request stands alone, which is what serverless needs.
  const server = new McpServer({ name: 'tui-media-crm', version: '1.0.0' })
  registerTools(server, { admin: db(), userId: who.userId, clientId: who.clientId, later: after })
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await server.connect(transport)
  const res = await transport.handleRequest(req)
  const headers = new Headers(res.headers)
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v)
  return new Response(res.body, { status: res.status, headers })
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS })
export const POST = handle
// No server-initiated streams or sessions to resume or end.
export const GET = (req: Request) => (req.headers.get('authorization') ? new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST' } }) : unauthorized(req, 'A bearer token is required.'))
export const DELETE = GET
