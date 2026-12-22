# Claude connector (MCP server)

`/api/mcp` is a remote MCP server (Streamable HTTP, stateless) so Claude can use
the CRM as a custom connector. Connector URL: `<app URL>/api/mcp`.

## Auth
OAuth 2.1 with this app as the authorization server (`lib/mcp/oauth.ts`):
dynamic client registration, authorization code + PKCE (S256), rotating refresh
tokens. Only a signed-in **admin** can approve a connection (`/oauth/authorize`,
using the normal CRM login). Tokens are random and stored hashed in
`mcp_oauth_tokens`; no secret or key lives in code or env. Every request
re-checks that the token's user is still an admin. Redirect URIs are limited to
claude.ai / claude.com and loopback (`MCP_EXTRA_REDIRECT_HOSTS` adds hosts).

Revoke everything: `update mcp_oauth_tokens set revoked_at = now() where revoked_at is null;`

## Tools
Read: list/get clients, leads, jobs, events. Write: create/update/delete event,
create/update job, update client, add lead. They call `lib/crm/*`, the same
functions the dashboard's actions call. Tools that email a client are the four
named `*_sends_to_client`. There is no tool that deletes a client or job.

Event writes push to the chosen Google calendar immediately
(`lib/crm/calendar.ts`) and report the outcome in the tool result.

## Audit log
Every tool call is a row in `mcp_tool_calls` (time, tool, kind, input, result,
status, duration). The row is written before the tool runs; a write is refused if
it can't be recorded.

## Wider CRM tools (lib/mcp/assistant-tools.ts)

Reuses the Tui assistant's executor for todos, documents, proposals, contracts, deliverables, subscriptions,
Xero invoices (list/create draft/approve) and `crm_read`/`crm_write`. It is an allow-list: no deletes
(`crm_write` delete is refused), no void/payment removal, no repeating-invoice creation. Emailing an invoice is
`send_xero_invoice_sends_to_client`, two-step: first call returns a preview, second call with `confirmed: true` sends.

## Video uploads (lib/crm/delivery-upload.ts)

1. `create_delivery_upload` checks the deliverable and the file, and returns a one-hour R2 link for that one file. R2
   refuses a different size or type. Up to 5 GB in a single PUT, straight to R2, never through this app.
2. PUT the file with every header in `upload_headers`.
3. `finish_delivery_upload` checks the object and its size, writes the `delivery_files` row as `not_sent`, and makes the
   thumbnail with ffmpeg. The row id is derived from the storage path, so repeating it cannot make a second file.

`not_sent` is a draft: `lib/delivery-visibility.ts` keeps it out of the portal, share links, reminders and retainer
counts. The owner watches it at `/dashboard/deliveries/<file id>`. Neither tool contacts the client.
`delivery_sends_to_client` does: it puts the draft in the portal and emails the client, once however often it is called. The upload link is replaced with `[not logged]` in the audit log.
