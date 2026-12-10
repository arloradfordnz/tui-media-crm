// Shared between the new-client form, the client record and the enquiry
// endpoint, so the three agree on what a category is called and what the
// industry suggestions are.

/**
 * What the business has on its books — not what it is currently selling.
 *
 * `video_ads` is the offer after the rebrand. `retainer` and `marketing` stay
 * because a handful of retainer clients are still running and will be until
 * they are given notice; dropping the category would orphan those records and
 * make the wind-down impossible to track. `one_off` covers everything from
 * before that isn't either.
 */
// The kind of work a client buys. The stored keys predate the labels:
// 'retainer' is monthly social media content (the backlog, reminders and the
// weekly briefing all key off it, so it keeps its name), and 'video_ads' is
// commercial work. 'marketing' is no longer offered but old rows still read.
export const CLIENT_CATEGORIES = [
  { value: 'retainer', label: 'Social media' },
  { value: 'video_ads', label: 'Commercial' },
  { value: 'events', label: 'Events' },
  { value: 'wedding', label: 'Weddings' },
  { value: 'one_off', label: 'One-off' },
] as const

export const CATEGORY_LABELS: Record<string, string> = {
  ...Object.fromEntries(CLIENT_CATEGORIES.map((c) => [c.value, c.label])),
  marketing: 'Marketing',
}

/**
 * The client's type as one label, the same on the Clients and Jobs lists.
 * Volunteer is a flag rather than a category of its own, because a volunteer
 * client can still be monthly social media (and the monthly machinery keys
 * off the 'retainer' category), so it rides along with the category.
 */
export function clientTypeLabel(category: string | null, volunteer: boolean): string | null {
  const base = category ? (CATEGORY_LABELS[category] ?? category.replace(/_/g, ' ')) : null
  if (volunteer) return base ? `${base} · Volunteer` : 'Volunteer'
  return base
}

/**
 * The Industry dropdown. 'Other' covers anything that broadly fits — the
 * rebrand copy names construction, marine, agriculture and tourism as the
 * work that suits best, but that is positioning for the website, not a rule
 * for the CRM. A client record that already holds some other value keeps it as
 * an extra option rather than losing it.
 */
export const INDUSTRIES = [
  'Construction & Trades',
  'Marine & Engineering',
  'Agriculture & Horticulture',
  'Tourism & Hospitality',
  'Automotive',
  'Property & Real Estate',
  'Professional Services',
  'Retail & Hospitality',
  'Other',
]

/**
 * Which of Arlo's two trading names the client sees: Tui Media (social
 * content, events) or Arlo Radford (weddings, testimonials, brand films,
 * commercial). It changes the portal, emails, PDFs and proposal pages through
 * lib/brand.ts. Invoicing does not change: everything is billed from the Tui
 * Media Xero account.
 */
export const BRANDS = [
  { value: 'tui_media', label: 'Tui Media' },
  { value: 'arlo_radford', label: 'Arlo Radford' },
] as const
