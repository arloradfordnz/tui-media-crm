-- Did the shoot happen, and where was it.
--
-- A shoot on the calendar was only ever a plan. Once the day passed nothing
-- asked whether it went ahead, so a cancelled shoot still counted toward the
-- client's month and the mileage log, and one with no address stayed that way.
-- Your week now asks (lib/shoot-check.ts), and the answers live here.
--
--   shoot_outcome   null = not answered, 'happened', 'missed' (did not go ahead)
--   shoot_outcome_at when it was answered
--   location, return_km, distance_source
--                   where it was, for a shoot with no job. A shoot with a job
--                   keeps using job_locations.
--   from_job        this row is the mirror of jobs.shoot_date
--                   (lib/job-calendar.ts). Without it the sync treated any
--                   shoot linked to a job as the mirror, so saving a job with
--                   no shoot date deleted shoots logged by hand against it.

alter table events add column if not exists shoot_outcome text
  check (shoot_outcome in ('happened', 'missed'));
alter table events add column if not exists shoot_outcome_at timestamptz;
alter table events add column if not exists location text;
alter table events add column if not exists return_km numeric(6, 1);
alter table events add column if not exists distance_source text;
alter table events add column if not exists from_job boolean not null default false;

-- The mirror is the shoot on the same NZ day as its job's shoot date.
update events e
set from_job = true
from jobs j
where e.job_id = j.id
  and e.event_type = 'shoot'
  and j.shoot_date is not null
  and (e.date at time zone 'Pacific/Auckland')::date = (j.shoot_date at time zone 'Pacific/Auckland')::date;

-- A past shoot entered on or after its own day was logged because it happened.
update events
set shoot_outcome = 'happened', shoot_outcome_at = created_at
where event_type = 'shoot'
  and shoot_outcome is null
  and (date at time zone 'Pacific/Auckland')::date < (now() at time zone 'Pacific/Auckland')::date
  and (created_at at time zone 'Pacific/Auckland')::date >= (date at time zone 'Pacific/Auckland')::date;

-- Rescheduling asks the question again. In the database because the date is
-- written from several places (the job, the calendar, Tui, client emails).
-- Correcting the day of a shoot that did happen keeps its answer.
create or replace function reset_shoot_outcome() returns trigger
language plpgsql set search_path = public as $$
declare
  new_day date := (new.date at time zone 'Pacific/Auckland')::date;
begin
  if old.shoot_outcome is not null
     and new.shoot_outcome is not distinct from old.shoot_outcome
     and new_day is distinct from (old.date at time zone 'Pacific/Auckland')::date
     and (old.shoot_outcome = 'missed' or new_day > (now() at time zone 'Pacific/Auckland')::date)
  then
    new.shoot_outcome := null;
    new.shoot_outcome_at := null;
  end if;
  return new;
end $$;

drop trigger if exists events_reset_shoot_outcome on events;
create trigger events_reset_shoot_outcome
  before update of date on events
  for each row execute function reset_shoot_outcome();
