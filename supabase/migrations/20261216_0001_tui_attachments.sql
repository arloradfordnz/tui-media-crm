-- tui_attachments
--
-- Files Arlo drops into the Tui chat (a cut, a batch of stills). The browser
-- uploads each one to R2 the moment it is dropped, under tui-inbox/<id>/, so
-- by the time he says "put that in Sky's portal" the bytes are already there
-- and the upload_to_portal tool only has to point a delivery_files (or
-- client_photos) row at the same key. Nothing is copied.
--
-- A row that is never used is swept by the R2 retention cron after a few
-- days, object and all. Once used, used_at is set and the object belongs to
-- the delivery_files / client_photos row from then on (retention works off
-- those rows, as before).
create table if not exists tui_attachments (
  id             uuid primary key default gen_random_uuid(),
  storage_key    text not null,
  original_name  text not null,
  mime_type      text,
  size           bigint,
  -- 'uploading' until the browser's PUT succeeds, then 'ready'.
  status         text not null default 'uploading',
  -- A video's poster frame was stored at thumbs/<storage_key>.jpg.
  poster_ready   boolean not null default false,
  -- Where it went, once upload_to_portal has used it.
  used_at        timestamptz,
  used_for       text,
  created_at     timestamptz not null default now()
);

create index if not exists tui_attachments_unused_idx on tui_attachments(created_at) where used_at is null;

alter table tui_attachments enable row level security;
create policy "admin_all" on tui_attachments for all to authenticated
  using (is_admin()) with check (is_admin());
