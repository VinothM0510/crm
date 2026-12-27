-- Which pages a person may open, chosen on the Users screen. NULL = everything their role allows.
ALTER TABLE users ADD COLUMN page_access TEXT NULL AFTER receives_leads;
