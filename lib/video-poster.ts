'use client'

// Grabs one frame of a local video file as a small JPEG, for the portal's
// poster (app/api/deliverables/poster). Done in the browser at upload because
// the file is already here: on the server it would mean downloading the whole
// video and running ffmpeg. Returns null for anything this browser can't
// decode (ProRes in Chrome, say), and the portal does without.
export async function videoPoster(file: File, maxSize = 640): Promise<Blob | null> {
  const url = URL.createObjectURL(file)
  const v = document.createElement('video')
  const wait = (event: 'loadeddata' | 'seeked') => new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), 20000)
    v.addEventListener(event, () => { clearTimeout(t); resolve() }, { once: true })
    v.addEventListener('error', () => { clearTimeout(t); reject(new Error('decode')) }, { once: true })
  })
  try {
    v.muted = true
    v.playsInline = true
    v.preload = 'auto'
    v.src = url
    await wait('loadeddata')
    // A second in, past any fade from black, but inside a very short clip.
    const at = Number.isFinite(v.duration) ? Math.min(1, v.duration * 0.25) : 0
    if (at > 0) {
      v.currentTime = at
      await wait('seeked')
    }
    if (!v.videoWidth || !v.videoHeight) return null
    const scale = Math.min(1, maxSize / Math.max(v.videoWidth, v.videoHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(v.videoWidth * scale)
    canvas.height = Math.round(v.videoHeight * scale)
    canvas.getContext('2d')!.drawImage(v, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8))
  } catch {
    return null
  } finally {
    v.removeAttribute('src')
    v.load()
    URL.revokeObjectURL(url)
  }
}

// Makes the poster and stores it against the uploaded file. Best effort:
// a missing poster only means the portal falls back to the video itself.
export async function uploadVideoPoster(fileId: string, file: File) {
  const blob = await videoPoster(file)
  if (!blob) return
  const res = await fetch('/api/deliverables/poster', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileId }),
  })
  const { uploadUrl } = await res.json().catch(() => ({}))
  if (!res.ok || !uploadUrl) return
  const put = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob })
  if (!put.ok) return
  await fetch('/api/deliverables/poster', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileId }),
  })
}
