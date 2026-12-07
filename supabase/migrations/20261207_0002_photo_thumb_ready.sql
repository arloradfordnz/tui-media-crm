-- Gallery previews (lib/thumbs.ts).
--
-- A photo's ~640px preview lives in R2 at thumbs/<file_name>.jpg. This flag
-- says it has been made, so the portal links straight to it, and only sends a
-- photo through /api/portal/thumb (which makes the preview) while it is false.
-- Without it the portal had to guess, and pointed every tile at a preview
-- that did not exist yet.
alter table delivery_files add column if not exists thumb_ready boolean not null default false;
alter table client_photos  add column if not exists thumb_ready boolean not null default false;
