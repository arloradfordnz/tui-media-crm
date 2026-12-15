// Whether a file is a video, from its MIME type or, failing that, its name.
// Kept free of server imports so the upload form can use it too.
export function isVideoMime(mime: string | null | undefined, name?: string | null) {
  if (mime?.toLowerCase().startsWith('video/')) return true
  const n = (name || '').toLowerCase()
  return ['.mp4', '.mov', '.m4v', '.webm'].some((x) => n.endsWith(x))
}
