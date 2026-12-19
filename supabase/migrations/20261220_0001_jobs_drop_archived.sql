-- Jobs no longer have an "archived" status.
--
-- Archived and Delivered both meant "done", and the only difference was that
-- Archived hid the job from the Active list, so finishing a job took a second
-- manual step nobody could remember the rule for. Archived was also where
-- jobs that never went ahead ended up, which Money and the forecast relied on.
--
-- Now: Delivered (or Handed over) is the end of a job, and the Jobs list
-- moves those to a Done tab by itself. Cancelled is the new status for a job
-- that didn't happen.
--
-- Existing archived jobs: anything never delivered with nothing in it to
-- deliver is a job that didn't go ahead, so it becomes Cancelled. Everything
-- else was finished work and becomes Delivered. delivered_at is left alone,
-- because revenue figures bucket by it and stamping today would count old
-- work as this month's.

update jobs
set status = 'cancelled'
where status = 'archived'
  and delivered_at is null
  and not exists (select 1 from deliverables d where d.job_id = jobs.id);

update jobs
set status = 'delivered'
where status = 'archived';
