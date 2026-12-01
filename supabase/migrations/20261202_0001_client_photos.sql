-- Client photos.
--
-- Photos Arlo hands over to a client (stills from a shoot, behind the scenes)
-- that are not deliverables: nothing to approve, no revisions, no job needed.
-- They are uploaded on the client record's Photos tab and show as a gallery in
-- the client portal. The object lives in R2 under photos/<client id>/, and
-- file_name holds that key. The R2 retention sweep only looks at
-- delivery_files, so these stay until Arlo deletes them.
create table if not exists client_photos (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references clients(id) on delete cascade,
  file_name      text not null,
  original_name  text not null,
  mime_type      text,
  size           bigint,
  -- 'uploading' until the browser's PUT to R2 succeeds, then 'ready'. Only
  -- ready photos show in the portal.
  status         text not null default 'uploading',
  created_at     timestamptz not null default now()
);

create index if not exists client_photos_client_id_idx on client_photos(client_id, created_at desc);

alter table client_photos enable row level security;
create policy "admin_all" on client_photos for all to authenticated
  using (is_admin()) with check (is_admin());
