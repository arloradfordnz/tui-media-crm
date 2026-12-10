import { createClient } from '@supabase/supabase-js'
const s = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
const { data, error } = await s.from('client_photos').select('client_id, original_name, mime_type, size, status, created_at').order('created_at')
console.log(error, JSON.stringify(data, null, 1))
