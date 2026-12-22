-- MCP server: OAuth state and the tool-call audit log
--
-- /api/mcp lets Claude use the CRM as a custom connector. It is protected by
-- OAuth 2.1 (authorization code + PKCE), with the CRM itself as the
-- authorization server: only a signed-in admin can approve a connection
-- (app/oauth/authorize), so no key or secret lives anywhere but the database.
--
-- Everything secret is stored HASHED (sha256). A database leak therefore does
-- not hand out working tokens. None of the OAuth tables has a policy: with RLS
-- on and no policy, only the service role (which bypasses RLS) can touch them,
-- and the service role is only ever used by the OAuth routes and /api/mcp.
--
-- mcp_tool_calls is the record of what Claude did. It is written by the
-- service role and readable by an admin (so it can be shown in the dashboard
-- later, or read in the Supabase table editor today).

-- ── Registered clients (dynamic client registration, RFC 7591) ──────────────
-- Claude registers itself the first time the connector is added. Registering
-- grants nothing: a client can only get a token if the admin approves it on
-- the consent screen. redirect_uris are checked against an allow-list in
-- lib/mcp/redirect.ts at registration AND again at authorisation.
create table if not exists mcp_oauth_clients (
  client_id      text primary key,
  client_name    text not null,
  redirect_uris  text[] not null,
  created_at     timestamptz not null default now(),
  last_used_at   timestamptz
);

-- ── Authorisation codes: single use, ten minutes, bound to PKCE ─────────────
create table if not exists mcp_oauth_codes (
  code_hash       text primary key,
  client_id       text not null references mcp_oauth_clients(client_id) on delete cascade,
  user_id         uuid not null,
  redirect_uri    text not null,
  code_challenge  text not null,
  scope           text not null default 'crm',
  resource        text not null,
  expires_at      timestamptz not null,
  used_at         timestamptz,
  created_at      timestamptz not null default now()
);
create index if not exists mcp_oauth_codes_expires_idx on mcp_oauth_codes (expires_at);

-- ── Access and refresh tokens ───────────────────────────────────────────────
-- family_id ties together every token descended from one approval. Refresh
-- tokens rotate: using one revokes it and issues the next. Presenting a
-- refresh token that was already rotated means it was copied, so the whole
-- family is revoked.
--
-- To cut Claude off immediately:
--   update mcp_oauth_tokens set revoked_at = now() where revoked_at is null;
create table if not exists mcp_oauth_tokens (
  id          uuid primary key default gen_random_uuid(),
  token_hash  text not null unique,
  kind        text not null check (kind in ('access', 'refresh')),
  family_id   uuid not null,
  client_id   text not null references mcp_oauth_clients(client_id) on delete cascade,
  user_id     uuid not null,
  scope       text not null default 'crm',
  resource    text not null,
  expires_at  timestamptz not null,
  revoked_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists mcp_oauth_tokens_family_idx on mcp_oauth_tokens (family_id);
create index if not exists mcp_oauth_tokens_expires_idx on mcp_oauth_tokens (expires_at);

-- ── What Claude did ─────────────────────────────────────────────────────────
-- One row per tools/call, inserted BEFORE the tool runs (a write never runs
-- unless its row was written) and completed afterwards with the result. A row
-- stuck at status 'started' means the function died mid-call.
create table if not exists mcp_tool_calls (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  tool         text not null,
  -- 'read' | 'write' | 'client' (sends to a client)
  kind         text not null check (kind in ('read', 'write', 'client')),
  status       text not null default 'started' check (status in ('started', 'ok', 'error')),
  user_id      uuid,
  client_id    text,
  input        jsonb,
  -- Text, not jsonb: a long result is truncated, and a truncated JSON document
  -- is no longer JSON.
  result       text,
  duration_ms  integer
);
create index if not exists mcp_tool_calls_created_idx on mcp_tool_calls (created_at desc);
create index if not exists mcp_tool_calls_tool_idx on mcp_tool_calls (tool, created_at desc);

alter table mcp_oauth_clients enable row level security;
alter table mcp_oauth_codes   enable row level security;
alter table mcp_oauth_tokens  enable row level security;
alter table mcp_tool_calls    enable row level security;

drop policy if exists "admin_read" on mcp_tool_calls;
create policy "admin_read" on mcp_tool_calls for select to authenticated
  using ((select public.is_admin()));

-- Same posture as every other table here (20261013_0001, 20261020_0002).
revoke all on mcp_oauth_clients, mcp_oauth_codes, mcp_oauth_tokens, mcp_tool_calls from anon;
