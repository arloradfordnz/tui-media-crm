/**
 * Shared, intentionally-tiny markdown renderer used by the portal, the AI
 * assistant chat bubble, and the PDF body. Supports the subset that documents
 * actually use:
 *   # Heading       → <h2>
 *   ## Subheading   → <h3>
 *   ### Small head  → <h4>
 *   **bold**        → <strong>
 *
 * All untrusted input is HTML-escaped before any tags are inserted, so the
 * output is safe to feed into `dangerouslySetInnerHTML`.
 */

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Inline-only: escape + bold. Use for short strings that mustn't break across lines. */
export function renderInline(text: string): string {
  return escapeHtml(text).replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
}

