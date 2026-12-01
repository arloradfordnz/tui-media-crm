// NZ calendar day helpers that are safe to import from client components.

/** Today's NZ date, YYYY-MM-DD. */
export function nzToday(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })
}
