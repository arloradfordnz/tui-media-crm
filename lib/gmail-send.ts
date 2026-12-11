import { getGoogleAccount, googleFetch } from '@/lib/google'

/**
 * Send one HTML email through the connected Gmail account.
 *
 * It goes out from the account itself, so it sits in Sent and a reply comes
 * straight back to the inbox. Every message carries X-Tui-CRM, which is how
 * lib/mail.ts tells the CRM's automatic emails apart from ones Arlo wrote: a
 * "your video is ready" email is not him answering a client.
 */

export const CRM_HEADER = 'X-Tui-CRM'

/** RFC 2047: subjects and names carry macrons and dashes, which a raw header
 *  cannot. An encoded word may be at most 75 characters, so a long subject is
 *  split into several, on character boundaries, folded onto new lines. */
function encodeWord(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return s
  const words: string[] = []
  let chunk = ''
  for (const ch of s) {
    if (Buffer.byteLength(chunk + ch) > 45) { words.push(chunk); chunk = '' }
    chunk += ch
  }
  if (chunk) words.push(chunk)
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ')
}

function quoteName(name: string): string {
  const encoded = encodeWord(name)
  return encoded === name ? `"${name.replace(/(["\\])/g, '\\$1')}"` : encoded
}

/** Base64 body lines wrapped at 76 characters, as MIME expects. */
function base64Lines(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n')
}

function htmlToPlain(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => {
      const label = text.replace(/<[^>]+>/g, '').trim()
      return label && label !== href ? `${label} (${href})` : href
    })
    .replace(/<br\s*\/?>|<\/(p|div|tr|h[1-6]|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function buildMime({ fromName, fromAddress, to, subject, html }: { fromName: string; fromAddress: string; to: string; subject: string; html: string }): string {
  const boundary = `tui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return [
    `From: ${quoteName(fromName)} <${fromAddress}>`,
    `To: ${to}`,
    `Subject: ${encodeWord(subject)}`,
    'MIME-Version: 1.0',
    `${CRM_HEADER}: 1`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(htmlToPlain(html)),
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(html),
    `--${boundary}--`,
    '',
  ].join('\r\n')
}

export class EmailNotConfigured extends Error {}

/** Sends, or throws: EmailNotConfigured when no Google account is connected. */
export async function sendGmail(msg: { fromName: string; to: string; subject: string; html: string }): Promise<void> {
  const account = await getGoogleAccount()
  if (!account) throw new EmailNotConfigured('Email is not set up: connect Google in Settings.')
  const raw = Buffer.from(buildMime({ ...msg, fromAddress: account.email })).toString('base64url')
  await googleFetch(account, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    body: JSON.stringify({ raw }),
  })
}
