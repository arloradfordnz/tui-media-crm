import { createHash, createHmac } from 'crypto'
import { S3Client } from '@aws-sdk/client-s3'
import { PutObjectCommand, DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

const endpoint = process.env.R2_ENDPOINT
const accessKeyId = process.env.R2_ACCESS_KEY_ID
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY
const bucket = process.env.R2_BUCKET

if (!endpoint || !accessKeyId || !secretAccessKey || !bucket) {
  // Fail loudly at import time so misconfiguration surfaces on first request
  // rather than as a cryptic signing error later.
  console.warn('[r2] Missing one of R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET')
}

export const R2_BUCKET = bucket!

export const r2 = new S3Client({
  region: 'auto',
  endpoint,
  credentials: {
    accessKeyId: accessKeyId!,
    secretAccessKey: secretAccessKey!,
  },
})

export async function signedUploadUrl(key: string, contentType: string, expiresInSeconds = 60 * 60) {
  return getSignedUrl(
    r2,
    new PutObjectCommand({ Bucket: R2_BUCKET, Key: key, ContentType: contentType }),
    { expiresIn: expiresInSeconds }
  )
}

// Metadata name (x-amz-meta-...) recording the size an upload was issued for.
const EXPECTED_SIZE = 'expected-size'

// A PUT link for exactly one file: R2 refuses it unless the length, type and
// expected-size header match what was signed. Returns the headers the uploader
// must send. The size is also kept on the object, so whoever finishes the
// upload can check it without having to be told.
export async function signedExactUpload(key: string, contentType: string, size: number, expiresInSeconds: number) {
  const url = await getSignedUrl(
    r2,
    new PutObjectCommand({ Bucket: R2_BUCKET, Key: key, ContentType: contentType, ContentLength: size, Metadata: { [EXPECTED_SIZE]: String(size) } }),
    {
      expiresIn: expiresInSeconds,
      signableHeaders: new Set(['host', 'content-type', 'content-length', `x-amz-meta-${EXPECTED_SIZE}`]),
      unhoistableHeaders: new Set([`x-amz-meta-${EXPECTED_SIZE}`]),
    },
  )
  return { url, headers: { 'Content-Type': contentType, 'Content-Length': String(size), [`x-amz-meta-${EXPECTED_SIZE}`]: String(size) } }
}

/** What is stored at a key, or null when nothing is. Other failures throw. */
export async function storedObject(key: string): Promise<{ size: number; contentType: string; expectedSize: number | null } | null> {
  try {
    const h = await r2.send(new HeadObjectCommand({ Bucket: R2_BUCKET, Key: key }))
    const expected = h.Metadata?.[EXPECTED_SIZE]
    return { size: h.ContentLength ?? 0, contentType: h.ContentType ?? '', expectedSize: expected ? Number(expected) : null }
  } catch (e) {
    if ((e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null
    throw e
  }
}

// Download links are signed here rather than through the SDK's presigner.
//
// getSignedUrl runs the whole S3 middleware stack and derives the signing key
// from scratch for every URL, and the portal asks for up to three URLs per
// file: a client with a couple of hundred files was spending a noticeable
// slice of every page render just signing. A SigV4 query signature is one
// SHA-256 and one HMAC once the day's signing key is cached.
//
// The signing time is also rounded down (to the day, for the usual 7-day
// link). The SDK stamped the current second, so every visit produced
// different URLs for the same files and the browser re-downloaded every
// gallery thumbnail each time. Rounded, the URL for a file stays the same
// for a day and the cached copy gets used.

const r2Host = (() => {
  try { return `${bucket}.${new URL(endpoint!).host}` } catch { return '' }
})()

// RFC 3986, which is what SigV4 wants (encodeURIComponent leaves !'()* alone).
function enc(s: string) {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

const keyCache = new Map<string, Buffer>()
function signingKey(day: string) {
  let k = keyCache.get(day)
  if (!k) {
    const h = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest()
    k = h(h(h(h(`AWS4${secretAccessKey}`, day), 'auto'), 's3'), 'aws4_request')
    keyCache.clear()
    keyCache.set(day, k)
  }
  return k
}

export function presignGet(key: string, expiresInSeconds: number, extra: Record<string, string> = {}) {
  if (!r2Host || !accessKeyId || !secretAccessKey) throw new Error('R2 is not configured')
  // At most a seventh of the lifetime, so a link always has 6/7 of it left.
  const step = Math.min(86400, Math.max(60, Math.floor(expiresInSeconds / 7)))
  const t = new Date(Math.floor(Date.now() / 1000 / step) * step * 1000)
  const amzDate = t.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const day = amzDate.slice(0, 8)
  const scope = `${day}/auto/s3/aws4_request`
  const params: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD',
    'X-Amz-Credential': `${accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresInSeconds),
    'X-Amz-SignedHeaders': 'host',
    ...extra,
  }
  const query = Object.keys(params)
    .map((k) => [enc(k), enc(params[k])] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const path = '/' + key.split('/').map(enc).join('/')
  const canonical = ['GET', path, query, `host:${r2Host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, createHash('sha256').update(canonical).digest('hex')].join('\n')
  const signature = createHmac('sha256', signingKey(day)).update(toSign).digest('hex')
  return `https://${r2Host}${path}?${query}&X-Amz-Signature=${signature}`
}

export async function signedDownloadUrl(key: string, expiresInSeconds = 60 * 60 * 24 * 7) {
  return presignGet(key, expiresInSeconds)
}

// Force-download URL — sets Content-Disposition: attachment so mobile browsers
// (iOS Safari, Android Chrome) save the file instead of opening it inline.
// The HTML `download` attribute is ignored for cross-origin links, so we need
// the header on the response itself.
export async function signedDownloadUrlAttachment(key: string, filename?: string, expiresInSeconds = 60 * 60 * 24 * 7) {
  const name = (filename || key.split('/').pop() || 'download').replace(/["\\\r\n]/g, '')
  // A plain-ASCII filename for older browsers, plus filename* (RFC 6266) so
  // names with macrons or dashes ("Ōtautahi — Final.mp4") save as written
  // instead of garbled. The bytes are the stored object, untouched.
  const ascii = name.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').trim() || 'download'
  return presignGet(key, expiresInSeconds, {
    'response-content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
  })
}

export async function deleteObject(key: string) {
  await r2.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: key }))
}
