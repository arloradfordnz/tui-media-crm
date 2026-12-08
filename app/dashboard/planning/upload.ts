'use client'

// Getting an image onto a board: HEIC to JPEG, scaled down, colours pulled
// out, then the usual presigned PUT to R2.
//
// HEIC is converted here because Chrome hands an iPhone .heic over with an
// EMPTY file.type and can't display it anyway (the bug ClientPhotos.tsx hit).
// Scaling to 2400px on the long side keeps a moodboard of fifty camera JPEGs
// from being a gigabyte to pan around, and means the canvas can show the file
// itself with no preview step.

export type BoardAsset = { id: string; url: string | null; width: number | null; height: number | null; name: string }

const MAX_SIDE = 2400
const IMAGE_EXT: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  avif: 'image/avif', heic: 'image/heic', heif: 'image/heif',
}

function extOf(name: string) {
  const dot = name.lastIndexOf('.')
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase()
}

export function isImageFile(f: File) {
  return f.type.startsWith('image/') || extOf(f.name) in IMAGE_EXT
}

function isHeic(f: File) {
  const t = f.type.toLowerCase()
  return t === 'image/heic' || t === 'image/heif' || extOf(f.name) === 'heic' || extOf(f.name) === 'heif'
}

function baseName(name: string) {
  const e = extOf(name)
  return (e ? name.slice(0, name.length - e.length - 1) : name) || 'image'
}

type Prepared = { file: File; width: number; height: number; colors: string[] }

export async function prepareImage(original: File): Promise<Prepared> {
  let file = original
  if (isHeic(file)) {
    // Loaded only when a HEIC turns up: the decoder is a few MB of wasm.
    const { heicTo } = await import('heic-to')
    const jpeg = await heicTo({ blob: file, type: 'image/jpeg', quality: 0.9 })
    file = new File([jpeg], `${baseName(file.name)}.jpg`, { type: 'image/jpeg' })
  } else if (!file.type) {
    file = new File([file], file.name, { type: IMAGE_EXT[extOf(file.name)] ?? 'image/jpeg' })
  }

  // A GIF would lose its animation through a canvas, so it goes up as it is.
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) return { file, width: 0, height: 0, colors: [] }
  const { width, height } = bitmap
  const colors = extractPalette(bitmap)
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height))
  if (file.type === 'image/gif' || (scale === 1 && file.size < 1_500_000)) {
    bitmap.close()
    return { file, width, height, colors }
  }
  const w = Math.round(width * scale)
  const h = Math.round(height * scale)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h)
  bitmap.close()
  const keepPng = file.type === 'image/png'
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, keepPng ? 'image/png' : 'image/jpeg', 0.86))
  if (!blob) return { file, width, height, colors }
  const out = new File([blob], keepPng ? file.name : `${baseName(file.name)}.jpg`, { type: blob.type })
  return { file: out, width: w, height: h, colors }
}

/**
 * Five colours that describe an image: bucket a small copy's pixels, take the
 * most common buckets, and skip any too close to one already picked so a
 * photo of a white wall doesn't come back as five whites.
 */
export function extractPalette(source: CanvasImageSource, count = 5): string[] {
  const size = 64
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return []
  try {
    ctx.drawImage(source, 0, 0, size, size)
    const { data } = ctx.getImageData(0, 0, size, size)
    const buckets = new Map<number, { n: number; r: number; g: number; b: number }>()
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue
      const r = data[i], g = data[i + 1], b = data[i + 2]
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
      const e = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 }
      e.n++; e.r += r; e.g += g; e.b += b
      buckets.set(key, e)
    }
    const sorted = [...buckets.values()].sort((a, b) => b.n - a.n).map((e) => [e.r / e.n, e.g / e.n, e.b / e.n])
    const picked: number[][] = []
    for (const c of sorted) {
      if (picked.every((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) > 48)) picked.push(c)
      if (picked.length === count) break
    }
    return picked.map(([r, g, b]) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase())
  } catch {
    // A cross-origin image without CORS headers taints the canvas.
    return []
  }
}

export async function uploadBoardImage(boardId: string, original: File): Promise<{ asset: BoardAsset; colors: string[] }> {
  const prepared = await prepareImage(original)
  const { colors } = prepared
  let { file, width, height } = prepared
  // The route takes up to ~4MB. A big PNG or GIF can still be over that after
  // scaling, so it goes up as a JPEG instead (a GIF loses its animation).
  if (file.size > 4_000_000) {
    const bitmap = await createImageBitmap(file).catch(() => null)
    if (bitmap) {
      const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(bitmap.width * scale)
      canvas.height = Math.round(bitmap.height * scale)
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      bitmap.close()
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.82))
      if (blob) { file = new File([blob], `${baseName(file.name)}.jpg`, { type: 'image/jpeg' }); width = canvas.width; height = canvas.height }
    }
  }
  const form = new FormData()
  form.set('boardId', boardId)
  form.set('file', file)
  form.set('width', String(width || ''))
  form.set('height', String(height || ''))
  const res = await fetch('/api/planning/assets', { method: 'POST', body: form })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || `Upload failed (${res.status})`)
  // Show the local copy straight away rather than waiting on R2 for bytes we already have.
  const asset: BoardAsset = { ...json.asset, url: URL.createObjectURL(file), width: width || json.asset.width, height: height || json.asset.height }
  return { asset, colors }
}
