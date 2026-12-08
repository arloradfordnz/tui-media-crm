'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { PenTool } from 'lucide-react'
import { useToast } from '@/components/Toast'

// The job's way into Planning: open its board, or start one from the template
// that suits the job. A button rather than a link while there's no board, so a
// prefetch can never create one.
export default function PlanButton({ jobId, boardId }: { jobId: string; boardId: string | null }) {
  const router = useRouter()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  if (boardId) return <Link href={`/dashboard/planning/${boardId}`} className="btn-secondary"><PenTool className="w-4 h-4" /> Plan</Link>
  async function start() {
    setBusy(true)
    const res = await fetch('/api/planning/boards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setBusy(false); toast({ tone: 'error', title: json.error || "Couldn't start a board" }); return }
    router.push(`/dashboard/planning/${json.id}`)
  }
  return <button type="button" className="btn-secondary" onClick={start} disabled={busy}><PenTool className="w-4 h-4" /> {busy ? 'Starting…' : 'Plan'}</button>
}
