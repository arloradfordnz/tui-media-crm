'use server'

import { revalidatePath } from 'next/cache'
import { createServerSupabaseClient } from '@/lib/supabase'
import { createEvent as createEventRecord, deleteEvent as deleteEventRecord, updateEvent } from '@/lib/crm/events'

// The Calendar page's buttons. What a write actually does lives in
// lib/crm/events.ts, which the MCP tools call too.

export async function createEvent(prevState: { error?: string } | undefined, formData: FormData) {
  const title = formData.get('title') as string
  const date = formData.get('date') as string
  if (!title || !date) return { error: 'Title and date are required.' }

  const supabase = await createServerSupabaseClient()
  const res = await createEventRecord(supabase, {
    title,
    eventType: formData.get('eventType') as string,
    date,
    startTime: formData.get('startTime') as string,
    endTime: formData.get('endTime') as string,
    notes: formData.get('notes') as string,
    jobId: formData.get('jobId') as string,
    clientId: formData.get('clientId') as string,
  })
  if (res.error) return { error: res.error }

  revalidatePath('/dashboard/calendar')
  revalidatePath('/dashboard')
  return {}
}

export async function deleteEvent(eventId: string) {
  const supabase = await createServerSupabaseClient()
  await deleteEventRecord(supabase, eventId)
  revalidatePath('/dashboard/calendar')
  revalidatePath('/dashboard')
}

export async function updateEventLinks(eventId: string, clientId: string, jobId: string): Promise<{ error?: string }> {
  const supabase = await createServerSupabaseClient()
  const res = await updateEvent(supabase, eventId, { jobId: jobId || null, clientId: clientId || null })
  if (res.error) return { error: res.error }
  revalidatePath('/dashboard/calendar')
  revalidatePath('/dashboard')
  return {}
}
