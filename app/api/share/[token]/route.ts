import { isClientVisible } from '@/lib/delivery-visibility'
import { NextRequest } from 'next/server'
import { createAdminClient } from '@/lib/supabase-admin'
import { signedDownloadUrlAttachment } from '@/lib/r2'
import { isPhotoMime, signedThumbUrl, thumbRouteUrl } from '@/lib/thumbs'

// A file's public download link. Approved videos used to be emailed to a
// client's marketing contact with one of these; that feature is gone, but
// links already sent keep working. Public: the share_token is the auth, and it opens that one file
// and nothing else — not the portal, not the other deliveries.
//
// Presigned R2 URLs expire after seven days, so the email can't carry one.
// This mints a fresh one on every click and redirects to it.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function gone(message: string, status = 404) {
  return new Response(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tui Media</title></head>` +
    `<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#060D1A;color:#EFF2F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:24px;text-align:center;">` +
    `<div><p style="font-size:18px;font-weight:600;margin:0 0 8px;">${message}</p>` +
    `<p style="color:#8996B2;font-size:14px;margin:0;">Email <a href="mailto:hello@tuimedia.nz" style="color:#EFF2F8;">hello@tuimedia.nz</a> and we'll send it again.</p></div></body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8' } },
  )
}

function esc(v: string) {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

type Admin = NonNullable<ReturnType<typeof createAdminClient>>

// ?set=1: a photo set approved with one Approve all. The email links here
// with the first photo's token, and this lists every approved photo in that
// deliverable, each downloading through its own share link. It opens only that
// one deliverable's approved files, never anything still awaiting a decision.
async function setPage(admin: Admin, deliverableId: string) {
  const { data: files } = await admin
    .from('delivery_files')
    .select('id, file_name, file_url, original_name, share_token, mime_type')
    .eq('deliverable_id', deliverableId)
    .eq('delivery_status', 'approved')
    .is('archived_at', null)
    .order('created_at', { ascending: true })
  if (!files?.length) return gone('These photos have been archived.', 410)

  const tiles = await Promise.all(files.map(async (f) => {
    const name = f.original_name || 'Photo'
    const href = `/api/share/${f.share_token}`
    // The small gallery preview (lib/thumbs.ts), never the full-size file: a
    // set can be over a hundred camera JPEGs. A preview not made yet is made
    // through the signed fallback route the portal uses.
    const photo = !!f.file_name && !f.file_url && isPhotoMime(f.mime_type, name)
    const thumb = photo ? await signedThumbUrl(f.file_name).catch(() => null) : null
    const fallback = photo ? thumbRouteUrl('d', f.id) : null
    return `<a href="${href}" style="display:block;text-decoration:none;color:#EFF2F8;">` +
      (thumb
        ? `<img src="${esc(thumb)}" alt="" loading="lazy"${fallback ? ` onerror="this.onerror=null;this.src='${esc(fallback)}'"` : ''} style="display:block;width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;background:#0E1A30;">`
        : `<div style="width:100%;aspect-ratio:1;border-radius:10px;background:#0E1A30;"></div>`) +
      `<span style="display:block;font-size:12px;color:#8996B2;margin-top:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(name)}</span></a>`
  }))

  return new Response(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Approved photos</title></head>` +
    `<body style="margin:0;background:#060D1A;color:#EFF2F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:24px;">` +
    `<div style="max-width:960px;margin:0 auto;">` +
    `<p style="font-size:18px;font-weight:600;margin:0 0 4px;">${files.length} approved photo${files.length === 1 ? '' : 's'}</p>` +
    `<p style="color:#8996B2;font-size:14px;margin:0 0 20px;">Tap a photo to download it.</p>` +
    `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:14px;">${tiles.join('')}</div>` +
    `</div></body></html>`,
    { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store' } },
  )
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!UUID.test(token)) return gone('This link isn’t valid.')

  const admin = createAdminClient()
  if (!admin) return gone('Downloads are unavailable right now.', 503)

  const { data: file } = await admin
    .from('delivery_files')
    .select('file_name, file_url, original_name, archived_at, deliverable_id, delivery_status')
    .eq('share_token', token)
    .single()

  if (!file || !isClientVisible(file.delivery_status)) return gone('This link isn’t valid.')
  if (req.nextUrl.searchParams.get('set') === '1' && file.deliverable_id) return setPage(admin, file.deliverable_id)
  if (file.archived_at) return gone('This video has been archived.', 410)

  // Legacy rows hold an external URL (e.g. Vimeo) instead of an R2 key.
  if (file.file_url && /^https?:\/\//.test(file.file_url)) return Response.redirect(file.file_url, 302)
  if (!file.file_name) return gone('This link isn’t valid.')

  const url = await signedDownloadUrlAttachment(file.file_name, file.original_name || undefined, 60 * 60)
  return Response.redirect(url, 302)
}
