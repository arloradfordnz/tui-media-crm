-- Job locations.
--
-- A job used to have one free-text shoot_location. Two things outgrew it:
--   1. A retainer month has more than one shoot, often at different sites, so
--      a job needs a list of places rather than one.
--   2. The mileage log for IRD needs a return distance for every trip, and
--      working that out by hand from a free-text "by Bunnings" was the job
--      this table exists to remove.
--
-- Each row is one place on one job. The address comes from the Places
-- autocomplete on the job page (Google when GOOGLE_MAPS_API_KEY is set,
-- OpenStreetMap otherwise), lat/lng are what it resolved to, and return_km is
-- the road distance home -> site -> home, computed once when the row is saved
-- and stored so the mileage log never depends on a maps API being up.
--
-- jobs.shoot_location stays, and is kept equal to the first row's address by
-- the server actions: the calendar sync, portal, proposals and the assistant
-- all read it, and none of them care about the second site.
create table if not exists job_locations (
  id             uuid primary key default gen_random_uuid(),
  job_id         uuid not null references jobs(id) on delete cascade,
  position       integer not null default 0,
  address        text not null,
  -- The provider's own id for the place (a Google place_id, or "osm:<type>:<id>"),
  -- kept so a later re-route can skip the geocode.
  place_id       text,
  lat            double precision,
  lng            double precision,
  -- Home -> site -> home, by road. Null until it has been worked out.
  return_km      numeric(6, 1),
  drive_minutes  integer,
  -- Optional: the day this particular shoot happened. A retainer job's two
  -- shoots are on different days, and the mileage log is per day.
  shoot_date     date,
  distance_source text,
  created_at     timestamptz not null default now()
);

create index if not exists job_locations_job_id_idx on job_locations(job_id, position);

alter table job_locations enable row level security;
create policy "admin_all" on job_locations for all to authenticated
  using (is_admin()) with check (is_admin());

-- Carry every existing free-text location across as the job's first place, so
-- old jobs show their location in the new list. No coordinates, so no distance
-- yet: the job page offers a one-click "work out distance" for these.
insert into job_locations (job_id, position, address, shoot_date)
select j.id, 0, btrim(j.shoot_location), (j.shoot_date at time zone 'Pacific/Auckland')::date
from jobs j
where j.shoot_location is not null
  and btrim(j.shoot_location) <> ''
  and not exists (select 1 from job_locations l where l.job_id = j.id);
