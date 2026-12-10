import Link from 'next/link'

// Shown inside the dashboard shell when a page calls notFound(), such as a
// client, job or document that was deleted or never existed.
export default function DashboardNotFound() {
  return (
    <div className="flex items-center justify-center" style={{ minHeight: '60vh' }}>
      <div className="card animate-fade-in" style={{ maxWidth: 460, textAlign: 'center' }}>
        <h2 style={{ marginBottom: 8 }}>Nothing here</h2>
        <p className="text-sm" style={{ color: 'var(--text-secondary)', marginBottom: 20 }}>
          This record has been deleted, or the link is wrong.
        </p>
        <Link href="/dashboard" className="btn-primary">Back to dashboard</Link>
      </div>
    </div>
  )
}
