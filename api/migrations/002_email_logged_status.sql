-- Emails written to the console in test mode (EMAIL_TRANSPORT=console) were labelled "sent" although nothing left the server.
-- Give them their own honest status.
ALTER TABLE email_logs MODIFY status ENUM('queued','sent','failed','logged') NOT NULL DEFAULT 'queued';

UPDATE email_logs
   SET status = 'logged', error = 'Test mode: not delivered (EMAIL_TRANSPORT=console)'
 WHERE provider_message_id LIKE 'console-%' AND status = 'sent';
