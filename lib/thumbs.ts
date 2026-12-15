import { createHmac, timingSafeEqual } from 'crypto'
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { r2, R2_BUCKET, signedDownloadUrl } from '@/lib/r2'

// Small previews for photo galleries, and poster frames for videos (made in
// the browser at upload, lib/video-poster.ts, and stored the same way).
//
// The portal gallery used to put the delivered file itself in every tile: a
// shoot of 116 camera JPEGs is a couple of gigabytes, and the grid sat as
// empty squares while Safari fetched them. Each photo now gets a ~640px JPEG
// beside it in R2 under thumbs/<original key>.jpg, made when the upload is
// finalised. Anything uploaded before that is made on first view, through
// /api/portal/thumb, and kept for every view after.

export const THUMB_PREFIX = 'thumbs/'
export function thumbKey(key: string) {
  return `${THUMB_PREFIX}${key}.jpg`
}

export async function thumbExists(key: string) {
  try {
    await r2.send(new HeadObjectCommand({ Bucket: R2_BUCKET, Key: thumbKey(key) }))
    return true
  } catch {
    return false
  }
}

// Reads the original from R2, writes the preview back. Throws if the file
// can't be decoded (a HEIC from a phone, a RAW), and the caller falls back to
// the original.
export async function makeThumb(key: string) {
  const sharp = (await import('sharp')).default
  const obj = await r2.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: key }))
  const input = Buffer.from(await obj.Body!.transformToByteArray())
  const out = await sharp(input, { failOn: 'none' })
    .rotate() // honour the camera's orientation tag before it is stripped
    .resize(640, 640, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 78, mozjpeg: true })
    .toBuffer()
  await r2.send(new PutObjectCommand({
    Bucket: R2_BUCKET,
    Key: thumbKey(key),
    Body: out,
    ContentType: 'image/jpeg',
    CacheControl: 'public, max-age=31536000, immutable',
  }))
  return thumbKey(key)
}

// Records that the preview exists, so the portal links to it directly.
type Admin = { from: (table: string) => { update: (v: Record<string, unknown>) => { eq: (c: string, v: string) => PromiseLike<unknown> } } }
export async function markThumbReady(admin: Admin, kind: ThumbKind, id: string) {
  await admin.from(kind === 'd' ? 'delivery_files' : 'client_photos').update({ thumb_ready: true }).eq('id', id)
}

export async function signedThumbUrl(key: string) {
  return signedDownloadUrl(thumbKey(key), 60 * 60 * 24 * 7)
}

// The fallback route is reached from the portal's <img> tags, so it can't
// lean on a session. Each link carries an expiring signature over the row it
// names instead, which is all it can unlock: a small preview of that file.
export type ThumbKind = 'd' | 'p' // delivery_files, client_photos
function secret() {
  const s = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!s) throw new Error('No signing secret')
  return s
}
function sig(kind: ThumbKind, id: string, exp: number) {
  return createHmac('sha256', secret()).update(`thumb:${kind}:${id}:${exp}`).digest('base64url')
}
export function thumbRouteUrl(kind: ThumbKind, id: string) {
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7
  return `/api/portal/thumb?k=${kind}&f=${encodeURIComponent(id)}&e=${exp}&s=${sig(kind, id, exp)}`
}
export function verifyThumbRequest(kind: string, id: string, exp: string, s: string): kind is ThumbKind {
  if (kind !== 'd' && kind !== 'p') return false
  const e = Number(exp)
  if (!id || !Number.isFinite(e) || e < Date.now() / 1000) return false
  const want = Buffer.from(sig(kind, id, e))
  const got = Buffer.from(s || '')
  return want.length === got.length && timingSafeEqual(want, got)
}

export function isPhotoMime(mime: string | null | undefined, name?: string | null) {
  if (mime?.toLowerCase().startsWith('image/')) return true
  const n = (name || '').toLowerCase()
  return ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.tif', '.tiff'].some((x) => n.endsWith(x))
}

// Shared with the browser (the upload form), so it lives on its own.
export { isVideoMime } from '@/lib/media-kind'
