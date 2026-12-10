-- Older revision requests named only the deliverable. Where that deliverable
-- has only ever had one file, that file is the one the request was about, so
-- say so. Deliverables with several files are left alone rather than guessed.
update revisions r
set delivery_file_id = f.id
from delivery_files f
where r.delivery_file_id is null
  and r.deliverable_id is not null
  and f.deliverable_id = r.deliverable_id
  and (select count(*) from delivery_files f2 where f2.deliverable_id = r.deliverable_id) = 1;
