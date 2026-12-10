-- A revision request names the exact video or photo it is about.
--
-- Until now a request hung off a deliverable ("Testimonial Film") or the whole
-- job, so with a first cut and a revised cut both up there was no telling
-- which one the client was talking about. The file is optional so older rows,
-- and any file deleted later, still read.
--
-- requested_by is the name of the person who asked, now that a client can
-- have more than one person in their portal (20261211_0002).
alter table revisions add column if not exists delivery_file_id uuid references delivery_files(id) on delete set null;
alter table revisions add column if not exists requested_by text;
create index if not exists revisions_delivery_file_idx on revisions (delivery_file_id);
