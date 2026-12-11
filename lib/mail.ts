import { getGoogleAccount, googleFetch, mapLimit, type GoogleAccount } from '@/lib/google'
import { CRM_HEADER } from '@/lib/gmail-send'

// Read-only access to the connected Gmail inbox (lib/google.ts), for the
// client-mail sync and Tui's email tools. The scope is gmail.readonly, so
// nothing here can mark a message read, label it or delete it: Arlo reads his
// own mail in Gmail, this only gives the CRM and the assistant awareness of it.

const API = 'https://gmail.googleapis.com/gmail/v1/users/me'

// The headers that mean "this was sent to a list, not to you".
//
// List-Unsubscribe is the strong one: every bulk sender sets it, because Gmail
// and Yahoo require it of anyone sending at volume. Precedence: bulk and
// Auto-Submitted cover the older and the machine-generated cases.
//
// This replaced a denylist of sender domains, which is a game you cannot win:
// it was already letting posts-recaps@mail.instagram.com through, and the next
// one would have been some address nobody had thought of.
const BULK_HEADERS = ['List-Unsubscribe', 'List-Id', 'Precedence', 'Auto-Submitted']
const ENVELOPE_HEADERS = ['Subject', 'From', 'To', 'Cc', 'Message-ID', ...BULK_HEADERS]

// Several reads at once, under Gmail's per-user rate (about 50 reads a second).
const CONCURRENCY = 8

export type EmailSummary = {
  subject: string
  from: string
  date: string | null
  unread: boolean
  flagged: boolean
  /** True when the message carries a header only bulk senders set. See BULK_HEADERS. */
  bulk: boolean
  /** Recipients (to + cc), lowercased. Only used to cross-reference Sent in
   *  the client-mail sync; empty for inbox messages. */
  to: string[]
  /** Display names, where the headers have them. */
  fromName?: string
  toName?: string
}

type Header = { name: string; value: string }
type Part = { mimeType?: string; filename?: string; body?: { data?: string; attachmentId?: string }; parts?: Part[]; headers?: Header[] }
type GmailMessage = { id: string; labelIds?: string[]; internalDate?: string; payload?: Part & { headers?: Header[] } }

const header = (m: GmailMessage, name: string) =>
  m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? ''

/** `"Sam Johnson" <sam@x.co.nz>` → name and lowercased address. */
function parseMailbox(v: string): { name?: string; address?: string } {
  const angle = /^\s*"?([^"<]*?)"?\s*<([^>]+)>/.exec(v)
  if (angle) return { name: angle[1].trim() || undefined, address: angle[2].trim().toLowerCase() }
  const bare = /[^\s<>,;"]+@[^\s<>,;"]+/.exec(v)
  return { address: bare?.[0].toLowerCase() }
}

const addresses = (v: string) => (v.match(/[^\s<>,;"]+@[^\s<>,;"]+/g) ?? []).map((a) => a.toLowerCase())

function summarise(m: GmailMessage): EmailSummary {
  const from = parseMailbox(header(m, 'From'))
  const to = parseMailbox(header(m, 'To'))
  return {
    subject: header(m, 'Subject') || '(no subject)',
    from: from.address ?? from.name ?? 'unknown',
    date: m.internalDate ? new Date(Number(m.internalDate)).toISOString() : null,
    unread: !!m.labelIds?.includes('UNREAD'),
    flagged: !!m.labelIds?.includes('STARRED'),
    bulk: BULK_HEADERS.some((h) => header(m, h) !== ''),
    to: [...addresses(header(m, 'To')), ...addresses(header(m, 'Cc'))],
    fromName: from.name,
    toName: to.name,
  }
}

/** Ids of the newest `limit` messages under a label (INBOX, SENT), newest first. */
async function listIds(account: GoogleAccount, label: string, limit: number, q?: string): Promise<string[]> {
  const ids: string[] = []
  let pageToken: string | undefined
  while (ids.length < limit) {
    const params = new URLSearchParams({ labelIds: label, maxResults: String(Math.min(500, limit - ids.length)) })
    if (q) params.set('q', q)
    if (pageToken) params.set('pageToken', pageToken)
    const page = await googleFetch<{ messages?: { id: string }[]; nextPageToken?: string }>(account, `${API}/messages?${params}`)
    ids.push(...(page.messages ?? []).map((m) => m.id))
    if (!page.nextPageToken) break
    pageToken = page.nextPageToken
  }
  return ids
}

function getMetadata(account: GoogleAccount, id: string, headers = ENVELOPE_HEADERS) {
  const params = new URLSearchParams({ format: 'metadata' })
  for (const h of headers) params.append('metadataHeaders', h)
  return googleFetch<GmailMessage>(account, `${API}/messages/${id}?${params}`)
}

const getFull = (account: GoogleAccount, id: string) => googleFetch<GmailMessage>(account, `${API}/messages/${id}?format=full`)

/** Newest `limit` messages under a label, envelope only. */
async function fetchEnvelopes(account: GoogleAccount, label: string, limit: number): Promise<GmailMessage[]> {
  const ids = await listIds(account, label, limit)
  return mapLimit(ids, CONCURRENCY, (id) => getMetadata(account, id))
}

/** Never throws: no Google account, or Gmail failing, reads as nothing. */
async function withAccount<T>(fn: (account: GoogleAccount) => Promise<T>): Promise<T | null> {
  const account = await getGoogleAccount()
  if (!account) {
    console.error('[mail] No Google account connected (Settings → Google).')
    return null
  }
  try {
    return await fn(account)
  } catch (err) {
    console.error('[mail] Gmail error:', err instanceof Error ? err.message : err)
    return null
  }
}

/** Most recent messages in the inbox, newest first. Envelope only. */
export async function fetchRecentEmails(limit = 15): Promise<EmailSummary[]> {
  return (await withAccount(async (a) => (await fetchEnvelopes(a, 'INBOX', limit)).map(summarise))) ?? []
}

/** Unread messages only, the subset most likely to need a look. */
export async function fetchUnreadEmails(limit = 15): Promise<EmailSummary[]> {
  const result = await withAccount(async (a) => {
    const ids = await listIds(a, 'INBOX', limit, 'is:unread')
    return (await mapLimit(ids, CONCURRENCY, (id) => getMetadata(a, id))).map(summarise)
  })
  return result ?? []
}

// ── Message text ────────────────────────────────────────────────────────────
//
// Tailoring a heading to what a client actually said needs the words, so the
// client sync and read_emails read bodies. The text is returned to the caller
// to be summarised and thrown away; it is never stored (see
// supabase/migrations/20261006_0001_client_emails.sql).

export type InboxMessage = EmailSummary & {
  /** RFC 822 Message-ID: the dedup key, since a sync re-reads the inbox.
   *  The same header the old IMAP reader keyed on, so earlier rows still match. */
  messageId: string
  /** Plain text, quoted history trimmed, capped. Empty when unreadable. */
  text: string
}

const TEXT_CAP = 4000

/** The best readable part: first text/plain, else first text/html. */
function pickText(part: Part | undefined): { data: string; html: boolean } | null {
  let html: string | null = null
  const walk = (p: Part): string | null => {
    if (p.parts?.length) {
      for (const child of p.parts) {
        const found = walk(child)
        if (found) return found
      }
      return null
    }
    if (p.filename || !p.body?.data) return null
    if (p.mimeType === 'text/plain') return p.body.data
    if (p.mimeType === 'text/html' && !html) html = p.body.data
    return null
  }
  if (!part) return null
  const plain = walk(part)
  if (plain) return { data: plain, html: false }
  return html ? { data: html, html: true } : null
}

function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
}

/** Drop the quoted thread below the new reply: it is history, not news. */
function stripQuoted(text: string): string {
  const lines = text.replace(/\r/g, '').split('\n')
  const out: string[] = []
  for (const line of lines) {
    if (/^On .+wrote:\s*$/i.test(line.trim()) || /^-{2,}\s*(Original|Forwarded) message/i.test(line.trim())) break
    if (line.trim().startsWith('>')) continue
    out.push(line)
  }
  return out.join('\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

function messageText(m: GmailMessage): string {
  const found = pickText(m.payload)
  if (!found) return ''
  const raw = Buffer.from(found.data, 'base64url').toString('utf8')
  return stripQuoted(found.html ? htmlToText(raw) : raw).slice(0, TEXT_CAP)
}

/**
 * Recent inbox messages WITH their text, plus Sent's envelopes so the caller
 * can tell which have been answered. `alreadyKnown` and `wantBody` keep body
 * reads to new mail the caller will use: on most syncs there is none.
 *
 * Sent leaves out the CRM's own automatic emails (they carry CRM_HEADER): a
 * "your video is ready" email is not Arlo answering the client.
 */
export async function fetchInboxForClientSync(
  limit: number,
  alreadyKnown: Set<string>,
  wantBody: (m: EmailSummary) => boolean = () => true,
): Promise<{ messages: InboxMessage[]; sent: EmailSummary[] } | null> {
  return withAccount(async (account) => {
    const [inbox, sentRaw] = await Promise.all([
      fetchEnvelopes(account, 'INBOX', limit),
      listIds(account, 'SENT', 150).then((ids) => mapLimit(ids, CONCURRENCY, (id) => getMetadata(account, id, ['To', 'Cc', CRM_HEADER]))),
    ])

    const messages: InboxMessage[] = await mapLimit(inbox, CONCURRENCY, async (m) => {
      const summary = summarise(m)
      const messageId = header(m, 'Message-ID')
      if (!messageId || summary.bulk) return null
      let text = ''
      if (!alreadyKnown.has(messageId) && wantBody(summary)) {
        text = messageText(await getFull(account, m.id).catch(() => m))
      }
      return { ...summary, messageId, text }
    }).then((all) => all.filter((m): m is InboxMessage => !!m))

    const sent = sentRaw.filter((m) => !header(m, CRM_HEADER)).map(summarise)
    return { messages, sent }
  })
}

/** Inbox messages WITH their text, for when Arlo asks Tui to read or
 *  summarise mail. Newest first. `search` matches subject or sender. */
export async function readInboxEmails(opts: { limit?: number; search?: string; unreadOnly?: boolean } = {}): Promise<(EmailSummary & { text: string })[]> {
  const limit = Math.min(Math.max(opts.limit ?? 5, 1), 10)
  const needle = opts.search?.toLowerCase().trim()
  const result = await withAccount(async (account) => {
    // Gmail's own search does the filtering, so this reads only what it shows.
    const q = [opts.unreadOnly ? 'is:unread' : '', needle ? `{subject:"${needle.replace(/"/g, '')}" from:"${needle.replace(/"/g, '')}"}` : ''].filter(Boolean).join(' ')
    const ids = await listIds(account, 'INBOX', limit, q || undefined)
    const full = await mapLimit(ids, CONCURRENCY, (id) => getFull(account, id))
    return full.map((m) => ({ ...summarise(m), text: messageText(m) }))
  })
  return result ?? []
}

/** True only if Gmail actually answers, for the integrations health check. */
export async function checkMailConnection(): Promise<boolean> {
  const result = await withAccount(async (account) => {
    await googleFetch(account, `${API}/profile`)
    return true
  })
  return result === true
}
