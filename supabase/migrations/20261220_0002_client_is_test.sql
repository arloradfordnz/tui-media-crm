-- Test and junk clients.
--
-- The enquiry form on the site creates a client for every submission, so test
-- runs ("asdf", "TEST - new email design") and spam applications land in the
-- same table as real clients. In December 2026 the daily follow-up cron
-- (/api/portal-reminders) sent "Let's plan your December shoot" to several of
-- them, one using a real company's address. Ticking this on a client record
-- ("Mark as test or junk") keeps every automated email away from it. A status
-- value would have meant touching every status list and filter in the app;
-- this sits beside status instead, so a junk lead can still be archived.

alter table clients add column if not exists is_test boolean not null default false;
