-- An integer stops at 2,147,483,647 bytes, so a video of 2 GiB or more could
-- not be saved. client_photos and tui_attachments already use bigint.
alter table delivery_files alter column size type bigint;
