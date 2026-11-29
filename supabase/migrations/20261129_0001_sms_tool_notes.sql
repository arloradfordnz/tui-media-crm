-- ── What Tui's tools found, kept with its reply ─────────────────────────────
-- Only the words of a conversation went back to the model on the next turn,
-- so a follow-up ("when's the shoot?") arrived with no job id and no job, and
-- Tui searched for the same job again every time. The outbound row now keeps
-- a compact digest of that turn's tool calls and results (ids, names, statuses,
-- dates), and the chat route puts recent digests back into the context.

alter table sms_messages add column if not exists tool_notes text;
