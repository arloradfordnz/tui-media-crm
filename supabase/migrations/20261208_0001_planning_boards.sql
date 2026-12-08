-- Planning boards.
--
-- One board per job: a moodboard and storyboard canvas, a two-column script and
-- a shot list for an Arlo Radford film, or a monthly ideas board for a social
-- content client. Only Arlo edits, so the whole board is one jsonb document
-- (`doc`) saved in one write, with `version` as a guard against two open tabs
-- overwriting each other. Nothing is collaborative, and a relational table per
-- card type would turn every drag into a dozen writes.
--
-- Two things are kept OUT of doc on purpose, because something other than the
-- editor writes them:
--   * shot_done — ticks from the shot list on a phone on set. If they lived in
--     doc, the laptop's next autosave would undo them.
--   * idea_status — a client approving or knocking back an idea in the portal.
create table if not exists plan_boards (
  id            uuid primary key default gen_random_uuid(),
  job_id        uuid not null references jobs(id) on delete cascade,
  client_id     uuid references clients(id) on delete set null,
  -- 'film' (canvas, script, shot list) or 'ideas' (a month of social ideas).
  kind          text not null default 'film' check (kind in ('film', 'ideas')),
  template      text,
  title         text not null default '',
  doc           jsonb not null default '{"items": [], "script": []}'::jsonb,
  version       integer not null default 1,
  shot_done     jsonb not null default '{}'::jsonb,
  -- { "<idea id>": { "status": "approved" | "changes", "at": "..." } }
  idea_status   jsonb not null default '{}'::jsonb,
  -- Set when Arlo puts the board on the client's portal; null hides it.
  shared_at     timestamptz,
  -- The whole board: null (not asked yet), 'approved' or 'changes'.
  approval      text check (approval in ('approved', 'changes')),
  approved_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create unique index if not exists plan_boards_job_id_key on plan_boards(job_id);
create index if not exists plan_boards_client_id_idx on plan_boards(client_id) where shared_at is not null;

-- Images on a board. The object lives in R2 under plans/<board id>/, already
-- converted from HEIC and scaled down to 2400px in the browser, so the canvas
-- can show the file itself without a separate preview.
create table if not exists plan_assets (
  id             uuid primary key default gen_random_uuid(),
  board_id       uuid not null references plan_boards(id) on delete cascade,
  file_name      text not null,
  original_name  text not null,
  mime_type      text,
  size           bigint,
  width          integer,
  height         integer,
  status         text not null default 'uploading',
  created_at     timestamptz not null default now()
);

create index if not exists plan_assets_board_id_idx on plan_assets(board_id);

-- Comments from the client (and Arlo's replies). item_id points at the idea or
-- shot card the comment is about, or is null for the board as a whole.
create table if not exists plan_comments (
  id          uuid primary key default gen_random_uuid(),
  board_id    uuid not null references plan_boards(id) on delete cascade,
  item_id     text,
  author      text not null check (author in ('client', 'arlo')),
  body        text not null,
  created_at  timestamptz not null default now()
);

create index if not exists plan_comments_board_id_idx on plan_comments(board_id, created_at);

alter table plan_boards   enable row level security;
alter table plan_assets   enable row level security;
alter table plan_comments enable row level security;

-- Arlo only. The portal reads and writes through the service role after
-- matching the client's token, like every other portal table.
drop policy if exists "admin_all" on plan_boards;
create policy "admin_all" on plan_boards for all to authenticated
  using ((select is_admin())) with check ((select is_admin()));
drop policy if exists "admin_all" on plan_assets;
create policy "admin_all" on plan_assets for all to authenticated
  using ((select is_admin())) with check ((select is_admin()));
drop policy if exists "admin_all" on plan_comments;
create policy "admin_all" on plan_comments for all to authenticated
  using ((select is_admin())) with check ((select is_admin()));
