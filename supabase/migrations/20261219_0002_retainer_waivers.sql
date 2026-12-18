-- Waived retainer months.
--
-- The content backlog (lib/content-backlog.ts) counts a past month's videos
-- from portal uploads, so a month Arlo and the client agreed to skip still
-- read as owed, on Your week and in Tui's answers, and there was nowhere to
-- record the agreement: Tui could only say it in chat. A row here makes that
-- month owe nothing. Tui writes them (waive_retainer_month); removing the row
-- brings the month back.

create table if not exists retainer_waivers (
  client_id   uuid not null references clients(id) on delete cascade,
  -- 'YYYY-MM', the same month key the backlog uses.
  month       text not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  reason      text,
  created_at  timestamptz not null default now(),
  primary key (client_id, month)
);

alter table retainer_waivers enable row level security;
create policy "admin_all" on retainer_waivers for all to authenticated
  using (is_admin()) with check (is_admin());
