import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { signedUploadUrl, deleteObject } from '@/lib/r2'
import { sendPortalDeliveryEmail } from '@/lib/email'
import { NextRequest, after } from 'next/server'
import { isPhotoMime, makeThumb, markThumbReady, thumbKey } from '@/lib/thumbs'
import { APP_URL } from '@/lib/app-config'

// Step 1: client requests a presigned PUT URL and creates a pending DB row.
// Step 2: client PUTs the file directly to R2 (bypasses this server — no size limit).
// Step 3: client calls PATCH to flip the row from 'uploading' to 'not_sent'.
export async function POST(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const supabase = await createServerSupabaseClient()
  const body = await request.json()
  const { deliverableId, fileName, fileSize, mimeType, versionLabel, notes } = body

  if (!deliverableId || !fileName || !mimeType) {
    return Response.json({ error: 'deliverableId, fileName and mimeType are required.' }, { status: 400 })
  }

  const timestamp = Date.now()
  const safeName = String(fileName).replace(/[^a-zA-Z0-9._-]/g, '_')
  const storageKey = `${deliverableId}/${timestamp}_${safeName}`

  let uploadUrl: string
  try {
    uploadUrl = await signedUploadUrl(storageKey, mimeType)
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 })
  }

  const { data: record, error: dbError } = await supabase.from('delivery_files').insert({
    deliverable_id: deliverableId,
    file_name: storageKey,
    original_name: fileName,
    file_url: null,
    size: fileSize ?? null,
    mime_type: mimeType,
    version_label: versionLabel || 'first_cut',
    personal_note: notes || null,
    delivery_status: 'uploading',
  }).select('id, original_name, version_label, delivery_status, created_at, file_url, personal_note').single()

  if (dbError) {
    return Response.json({ error: dbError.message }, { status: 500 })
  }

  return Response.json({ fileId: record.id, uploadUrl, storageKey, file: record })
}

// Called by the browser after the R2 PUT succeeds.
export async function PATCH(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const supabase = await createServerSupabaseClient()
  // notify: false for each file of a batch, so a client sent ten headshots
  // gets one email and Arlo one notification, not ten.
  // announceOnly: the batch's closing call, made for a file that was already
  // finalised. It sends the email and notification without logging the file
  // in the activity feed a second time.
  const { fileId, notify = true, announceOnly = false } = await request.json()

  if (!fileId) {
    return Response.json({ error: 'fileId is required.' }, { status: 400 })
  }

  // Flip to 'sent' so the file shows on the portal and kicks off the client email.
  const { data: record, error } = await supabase
    .from('delivery_files')
    .update({ delivery_status: 'sent' })
    .eq('id', fileId)
    .select('id, deliverable_id, original_name, version_label, delivery_status, created_at, file_url, personal_note, file_name, mime_type')
    .single()

  if (error) {
    return Response.json({ error: error.message }, { status: 500 })
  }

  // A photo's gallery preview, made once the response is on its way so the
  // upload doesn't wait on it (lib/thumbs.ts). If it fails, the portal makes
  // it on first view instead.
  if (!announceOnly && record.file_name && isPhotoMime(record.mime_type, record.original_name)) {
    after(() => makeThumb(record.file_name)
      .then(() => markThumbReady(supabase, 'd', record.id))
      .catch((e) => console.error('[deliverables/upload thumb]', e)))
  }

  // Fire the client email + activity/notification records (best-effort; don't block the response on failure).
  try {
    const { data: deliverable } = await supabase
      .from('deliverables')
      .select('job_id, title')
      .eq('id', record.deliverable_id)
      .single()

    if (deliverable) {
      const { data: job } = await supabase
        .from('jobs')
        .select('name, client_id, clients(name, email, portal_token)')
        .eq('id', deliverable.job_id)
        .single()

      if (job) {
        const client = job.clients as unknown as { name: string; email: string | null; portal_token: string | null }
        const portalUrl = client.portal_token ? `${APP_URL}/portal/client/${client.portal_token}` : null

        if (notify && client.email && portalUrl) {
          await sendPortalDeliveryEmail(client.email, client.name, job.name, portalUrl, job.client_id, deliverable.job_id, undefined, deliverable.title)
        }

        if (!announceOnly) await supabase.from('activities').insert({
          action: 'delivery_sent',
          details: `Delivery "${record.original_name}" sent to client for "${job.name}"`,
          job_id: deliverable.job_id,
          client_id: job.client_id,
        })
        if (notify) await supabase.from('notifications').insert({
          title: 'Delivery Sent',
          message: `New file delivered to client for "${job.name}"`,
          type: 'delivery_sent',
          job_id: deliverable.job_id,
          client_id: job.client_id,
        })
      }
    }
  } catch (e) {
    console.error('[deliverables/upload PATCH email]', e)
  }

  return Response.json({ file: record })
}

// Removes one file: the job page's remove button, and the cleanup of a pending
// row whose R2 PUT failed.
export async function DELETE(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const supabase = await createServerSupabaseClient()
  const { fileId } = await request.json()

  if (!fileId) {
    return Response.json({ error: 'fileId is required.' }, { status: 400 })
  }

  const { data: file } = await supabase
    .from('delivery_files')
    .select('file_name')
    .eq('id', fileId)
    .single()

  // The row first: if that fails, the file is still there to play.
  const { error } = await supabase.from('delivery_files').delete().eq('id', fileId)
  if (error) {
    return Response.json({ error: error.message }, { status: 500 })
  }

  if (file?.file_name) {
    await Promise.allSettled([deleteObject(file.file_name), deleteObject(thumbKey(file.file_name))])
  }

  return Response.json({ ok: true })
}
