import { spawn } from 'child_process'
import ffmpegPath from 'ffmpeg-static'
import { PutObjectCommand } from '@aws-sdk/client-s3'
import { presignGet, r2, R2_BUCKET } from '@/lib/r2'
import { thumbKey } from '@/lib/thumbs'
import type { AttachmentFrame } from './attachments'

// The fallback for a file dropped into Tui that the browser could not open
// (a ProRes master in Chrome, a phone's HEVC, a browser that just stalls).
// By then the file is in R2, so ffmpeg reads it from a presigned URL with
// range requests: a frame costs a seek and a few hundred KB, not the whole
// file, which is why this is fine for a 2 GB master and the browser path is
// still tried first (it is free and instant when it works).
//
// Same sizes and counts as the browser (lib/tui/attachment-client.ts), so the
// model cannot tell which made them.

const FRAME_MAX = 768
const PHOTO_MAX = 1280
const POSTER_MAX = 640
const PER_FRAME_MS = 25000
const PARALLEL = 4

export type ServerPreview = {
  width?: number
  height?: number
  duration?: number
  frames: AttachmentFrame[]
  posterMade: boolean
}

function framesFor(duration: number) {
  if (duration <= 10) return 4
  if (duration <= 30) return 6
  if (duration <= 90) return 10
  return 14
}

// Fits the long side to `max`, never enlarging, keeping even dimensions.
const fit = (max: number) =>
  `scale='if(gt(iw,ih),min(iw,${max}),-2)':'if(gt(iw,ih),-2,min(ih,${max}))'`

function run(args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) return reject(new Error('ffmpeg is not available on this server'))
    const p = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    let err = ''
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs)
    p.stdout.on('data', (d: Buffer) => out.push(d))
    p.stderr.on('data', (d: Buffer) => { if (err.length < 20000) err += d.toString() })
    p.on('error', (e) => { clearTimeout(t); reject(e) })
    p.on('close', (code) => { clearTimeout(t); resolve({ code, stdout: Buffer.concat(out), stderr: err }) })
  })
}

// `ffmpeg -i` with no output prints the stream info and exits 1; that is the
// probe (ffmpeg-static ships no ffprobe).
async function probe(url: string) {
  const { stderr } = await run(['-hide_banner', '-i', url], 20000)
  const d = stderr.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/)
  const duration = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : undefined
  const s = stderr.match(/Stream #[^\n]*Video:[^\n]*?, (\d{2,5})x(\d{2,5})/)
  let width = s ? Number(s[1]) : undefined
  let height = s ? Number(s[2]) : undefined
  // A phone clip shot upright is stored sideways with a rotation flag;
  // ffmpeg turns the frames, so report the size as it is seen.
  const rot = stderr.match(/rotation of (-?\d+(?:\.\d+)?) degrees/)
  if (rot && Math.abs(Math.round(Number(rot[1]))) % 180 === 90) [width, height] = [height, width]
  return { duration: duration && duration > 0 ? duration : undefined, width, height }
}

async function grab(url: string, at: number | null, max: number, quality: number) {
  const args = ['-v', 'error']
  if (at !== null && at > 0) args.push('-ss', at.toFixed(2))
  args.push('-i', url, '-frames:v', '1', '-an', '-vf', fit(max), '-q:v', String(quality), '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1')
  const { code, stdout } = await run(args, PER_FRAME_MS)
  if (code !== 0 || stdout.length < 100) throw new Error('No frame at ' + (at ?? 0))
  return stdout
}

async function inBatches<T, R>(list: T[], size: number, fn: (x: T) => Promise<R>) {
  const out: PromiseSettledResult<R>[] = []
  for (let i = 0; i < list.length; i += size) out.push(...(await Promise.allSettled(list.slice(i, i + size).map(fn))))
  return out
}

export async function serverPreview(storageKey: string, kind: 'image' | 'video', opts: { makePoster: boolean }): Promise<ServerPreview> {
  const url = await presignGet(storageKey, 15 * 60)

  if (kind === 'image') {
    const [info, jpg] = await Promise.all([probe(url), grab(url, null, PHOTO_MAX, 3)])
    return { width: info.width, height: info.height, frames: [{ data: jpg.toString('base64') }], posterMade: false }
  }

  const info = await probe(url)
  const dur = info.duration ?? 0
  const n = dur > 0 ? framesFor(dur) : 1
  const times = Array.from({ length: n }, (_, i) => (dur > 0 ? (dur * (i + 0.5)) / n : 0))

  const [results, posterMade] = await Promise.all([
    inBatches(times, PARALLEL, (t) => grab(url, t, FRAME_MAX, 5)),
    opts.makePoster ? makePoster(url, storageKey, dur) : Promise.resolve(false),
  ])
  const frames: AttachmentFrame[] = []
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') frames.push({ t: Math.round(times[i] * 10) / 10, data: r.value.toString('base64') })
  })
  if (!frames.length) throw new Error('ffmpeg could not read a frame from this file')
  return { width: info.width, height: info.height, duration: info.duration, frames, posterMade }
}

/** Makes a stored video's poster on its own, for uploads no browser handled. */
export async function posterFor(storageKey: string): Promise<boolean> {
  const url = presignGet(storageKey, 15 * 60)
  const { duration } = await probe(url)
  return makePoster(url, storageKey, duration ?? 0)
}

// The portal's poster frame, when the browser could not make one at upload.
// Same place and moment as lib/video-poster.ts: a second in, or a quarter of
// the way into a very short clip.
async function makePoster(url: string, storageKey: string, duration: number) {
  try {
    const jpg = await grab(url, duration > 0 ? Math.min(1, duration * 0.25) : null, POSTER_MAX, 4)
    await r2.send(new PutObjectCommand({
      Bucket: R2_BUCKET,
      Key: thumbKey(storageKey),
      Body: jpg,
      ContentType: 'image/jpeg',
      CacheControl: 'public, max-age=31536000, immutable',
    }))
    return true
  } catch {
    return false
  }
}
