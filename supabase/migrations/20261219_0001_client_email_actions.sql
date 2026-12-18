-- One-tap actions on client emails.
--
-- When lib/client-mail.ts reads a client email it now also asks whether there
-- is one concrete thing the CRM could do about it: put an agreed shoot in the
-- calendar, move a booking they asked to move, or add a reminder. The
-- suggestion is stored here and Your week shows it as a button. Nothing runs
-- until Arlo taps it.
--
--   suggested_action  {type, label, title, date, start_time, ...} or null
--   action_checked    true once the email has been looked at for an action,
--                     so mail filed before this migration is looked at once
--   action_done_at    set when the button was used
--   action_result     what it made or changed (event_id / todo_id, and the
--                     previous date and times for a move), so it can be undone

alter table client_emails add column if not exists suggested_action jsonb;
alter table client_emails add column if not exists action_checked boolean not null default false;
alter table client_emails add column if not exists action_done_at timestamptz;
alter table client_emails add column if not exists action_result jsonb;
