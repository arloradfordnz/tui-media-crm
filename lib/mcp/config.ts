// Shared constants and URL helpers for the MCP server and its OAuth endpoints.

export const MCP_PATH = '/api/mcp'
export const SCOPE = 'crm'

export const CODE_TTL_MS = 5 * 60 * 1000
export const ACCESS_TTL_MS = 60 * 60 * 1000
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000

/**
 * The origin the caller used to reach this deployment (production, a preview,
 * or localhost), so the metadata and the token audience always agree with the
 * URL Claude was given. Vercel only routes hosts that belong to the project, so
 * a forged Host header cannot name someone else's origin.
 */
export function originOf(req: Request): string {
  const h = req.headers
  const host = h.get('x-forwarded-host') || h.get('host')
  if (host) {
    const proto = h.get('x-forwarded-proto')?.split(',')[0].trim() || (host.startsWith('localhost') || host.startsWith('127.') ? 'http' : 'https')
    return `${proto}://${host}`
  }
  return new URL(req.url).origin
}

export const resourceFor = (origin: string) => `${origin}${MCP_PATH}`
export const resourceMetadataUrl = (origin: string) => `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`

/** CORS for the public OAuth and metadata endpoints. Bearer tokens, no cookies, so * is safe. */
export const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version, Mcp-Session-Id',
  'Access-Control-Expose-Headers': 'WWW-Authenticate',
}

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS, ...extra },
  })
}
