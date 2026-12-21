export default async function AuthError({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const { m } = await searchParams
  return (
    <div className="min-h-screen flex items-center justify-center px-6" style={{ background: 'var(--bg-base)' }}>
      <div className="w-full max-w-sm">
        <h1 className="text-xl font-semibold mb-3" style={{ color: 'var(--text-primary)' }}>Can&apos;t connect</h1>
        <div className="alert alert-danger">{(m ?? 'This authorisation request is not valid.').slice(0, 200)}</div>
      </div>
    </div>
  )
}
