import Link from 'next/link'

// Any URL that matches no route. Kept plain: it can be reached signed out, so
// it must not depend on the dashboard shell or a session.
export default function NotFound() {
  return (
    <main
      className="flex items-center justify-center"
      style={{ minHeight: '100dvh', padding: 24, background: 'var(--bg-base)' }}
    >
      <div className="card" style={{ maxWidth: 420, textAlign: 'center' }}>
        <p className="label" style={{ marginBottom: 6 }}>404</p>
        <h2 style={{ marginBottom: 8 }}>Page not found</h2>
        <p className="text-sm" style={{ color: 'var(--text-secondary)', marginBottom: 20 }}>
          The link may be old, or the page has moved.
        </p>
        <Link href="/dashboard" className="btn-primary">Go to dashboard</Link>
      </div>
    </main>
  )
}
