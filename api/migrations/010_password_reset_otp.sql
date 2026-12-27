-- Password reset now uses a 6-digit code (OTP) sent by email.
-- token_hash stores a keyed hash of the code; attempts counts wrong guesses.
ALTER TABLE password_resets ADD COLUMN attempts TINYINT UNSIGNED NOT NULL DEFAULT 0;
