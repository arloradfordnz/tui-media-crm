-- More than one person in a client's portal.
--
-- client_users was one login per client (a unique index on client_id). The
-- main contact keeps that login; anyone else added from the client record can
-- watch, download and ask for revisions on the same client's work.
--
-- is_primary marks the main contact's login, the one "Send account setup"
-- creates and re-sends. Every existing row is a main contact.
alter table client_users add column if not exists name text;
alter table client_users add column if not exists is_primary boolean not null default false;
-- Safe as a blanket update: the unique index below this still holds here, so
-- every client has at most one row.
update client_users set is_primary = true;

drop index if exists client_users_client_id_key;
create unique index if not exists client_users_primary_key on client_users (client_id) where is_primary;
create index if not exists client_users_client_id_idx on client_users (client_id);
