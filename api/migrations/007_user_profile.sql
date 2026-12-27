-- Profile details for every user: job title and a profile photo (the photo file itself lives in the uploads folder).
ALTER TABLE users
  ADD COLUMN designation VARCHAR(80) NULL AFTER phone,
  ADD COLUMN photo_key VARCHAR(80) NULL AFTER designation,
  ADD COLUMN photo_mime VARCHAR(40) NULL AFTER photo_key;
