import { redirect } from 'next/navigation'

// Finance was folded into Money. Old bookmarks, and Xero's OAuth return if a
// buyer's app is still registered with the old path, land here and are sent on
// with their query string (xero=connected, xero_error=...) intact.
export default async function FinanceRedirect({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(await searchParams)) {
    if (typeof v === 'string') params.set(k, v)
  }
  const qs = params.toString()
  redirect(qs ? `/dashboard/money?${qs}` : '/dashboard/money')
}
