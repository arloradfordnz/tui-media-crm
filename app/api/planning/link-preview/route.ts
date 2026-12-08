import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { providerOf, youtubeId } from '@/lib/planning'

// A title and a picture for a reference link on a board.
//
// YouTube and Vimeo answer oEmbed, which is reliable. Anything else gets its
// page read for og:title / og:image. Instagram and Pinterest often refuse a
// server, in which case the card falls back to the site's name and the link
// itself, which is still a usable reference.

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?$|.*\.internal$|.*\.local$)/i

async function fetchText(url: string, ms = 5000): Promise<string | null> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LinkPreview/1.0)', Accept: 'text/html,application/json' },
    })
    if (!res.ok || !res.body) return null
    // Only the head of the page matters; stop reading after ~400KB.
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    while (size < 400_000) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      size += value.length
    }
    reader.cancel().catch(() => {})
    return new TextDecoder().decode(Buffer.concat(chunks))
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function meta(html: string, prop: string): string | null {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*>`, 'i')
  const tag = html.match(re)?.[0]
  const content = tag?.match(/content=["']([^"']*)["']/i)?.[1]
  return content ? decode(content) : null
}

function decode(s: string) {
  return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}

export async function GET(request: Request) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const raw = new URL(request.url).searchParams.get('url') ?? ''
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return Response.json({ error: 'Not a link.' }, { status: 400 })
  }
  if (!/^https?:$/.test(url.protocol) || PRIVATE_HOST.test(url.hostname)) return Response.json({ error: 'Not a link.' }, { status: 400 })

  const provider = providerOf(url.toString())
  const fallback = { title: url.hostname.replace(/^www\./, '') + url.pathname.replace(/\/$/, ''), thumb: null as string | null, provider }

  const yt = youtubeId(url.toString())
  if (yt) {
    const json = await fetchText(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url.toString())}`)
    let title = fallback.title
    try { title = JSON.parse(json ?? '').title || title } catch { /* keep fallback */ }
    return Response.json({ title, thumb: `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`, provider })
  }
  if (provider === 'Vimeo') {
    const json = await fetchText(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(url.toString())}`)
    try {
      const o = JSON.parse(json ?? '')
      return Response.json({ title: o.title || fallback.title, thumb: o.thumbnail_url || null, provider })
    } catch {
      return Response.json(fallback)
    }
  }

  const html = await fetchText(url.toString())
  if (!html) return Response.json(fallback)
  const title = meta(html, 'og:title') || meta(html, 'twitter:title') || decode(html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ?? '') || fallback.title
  let thumb = meta(html, 'og:image') || meta(html, 'twitter:image')
  if (thumb) {
    try { thumb = new URL(thumb, url).toString() } catch { thumb = null }
  }
  return Response.json({ title: title.slice(0, 200), thumb, provider })
}
