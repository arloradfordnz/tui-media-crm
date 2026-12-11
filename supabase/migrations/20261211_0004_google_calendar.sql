-- Google Calendar replaces the iCloud calendar sync (lib/google-calendar.ts).
--
-- google_calendar_push remembers each CRM event written to Google: the Google
-- event id, which calendar it went to, and a hash of what was sent, so the sync
-- can tell a changed event from an unchanged one and remove one deleted in the
-- CRM. event_id has no foreign key for the same reason icloud_push's has none:
-- by the time a deletion is noticed the events row is already gone.
--
-- Events mirrored in from Google carry source = 'google'. The upcoming rows
-- mirrored from iCloud are cleared here; once Google is connected, the same
-- events come back from there. Past iCloud rows stay as history.

CREATE TABLE IF NOT EXISTS google_calendar_push (
  event_id        UUID PRIMARY KEY,
  google_event_id TEXT NOT NULL,
  calendar_id     TEXT NOT NULL,
  hash            TEXT NOT NULL,
  pushed_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE google_calendar_push ENABLE ROW LEVEL SECURITY;

DELETE FROM events WHERE source = 'icloud' AND date >= date_trunc('day', now());
