// Which redirect URIs an OAuth client may register.
//
// Registration is open (Claude registers itself), so this list is what stops an
// unknown site from registering and then putting a convincing consent screen in
// front of the owner. Only Claude's own callback hosts and loopback (Claude
// Code, MCP Inspector) are accepted. A loopback redirect can only deliver the
// code to the machine of whoever clicked, and PKCE makes the code useless
// without the verifier.
//
// MCP_EXTRA_REDIRECT_HOSTS (comma-separated hostnames, https only) adds more
// without a code change. It is a list of public hostnames, not a secret.

const BUILT_IN_HOSTS = ['claude.ai', 'claude.com']

export function isAllowedRedirectUri(uri: string): boolean {
  let u: URL
  try { u = new URL(uri) } catch { return false }
  if (u.hash || u.username || u.password) return false
  if (u.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  if (u.protocol !== 'https:') return false
  const extra = (process.env.MCP_EXTRA_REDIRECT_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)
  return [...BUILT_IN_HOSTS, ...extra].includes(u.hostname.toLowerCase())
}
