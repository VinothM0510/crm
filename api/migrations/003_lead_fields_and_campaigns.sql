-- Real-estate lead fields (matching the team's existing CRM) + email campaigns.

-- ---------------------------------------------------------------- contact fields
ALTER TABLE contacts
  ADD COLUMN alternate_number VARCHAR(40) NULL AFTER phone_raw,
  ADD COLUMN second_contact_name VARCHAR(120) NULL AFTER alternate_number,
  ADD COLUMN second_contact_number VARCHAR(40) NULL AFTER second_contact_name,
  ADD COLUMN location VARCHAR(255) NULL AFTER city,
  ADD COLUMN email_opt_out TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN email_opt_out_at TIMESTAMP NULL;

-- ---------------------------------------------------------------- lead fields
ALTER TABLE leads
  ADD COLUMN ad_name VARCHAR(190) NULL AFTER utm_campaign,
  ADD COLUMN primary_requirements VARCHAR(2000) NULL AFTER timeline;

-- ---------------------------------------------------------------- enquiry fields captured from the website form
ALTER TABLE enquiries
  ADD COLUMN alternate_phone VARCHAR(40) NULL AFTER phone_e164,
  ADD COLUMN location VARCHAR(255) NULL AFTER city;

-- ---------------------------------------------------------------- "Main source" grouping (Digital Marketing / Offline / Referral)
ALTER TABLE lead_sources ADD COLUMN main_source VARCHAR(60) NOT NULL DEFAULT 'Digital Marketing' AFTER type;
UPDATE lead_sources SET main_source = 'Referral' WHERE type = 'referral';
UPDATE lead_sources SET main_source = 'Offline' WHERE type = 'manual';

-- ---------------------------------------------------------------- template categories
ALTER TABLE email_templates ADD COLUMN category VARCHAR(30) NOT NULL DEFAULT 'general' AFTER name;
UPDATE email_templates SET category = 'system' WHERE tpl_key = 'enquiry_ack';

-- ---------------------------------------------------------------- email campaigns
CREATE TABLE campaigns (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  uuid CHAR(36) NOT NULL,
  name VARCHAR(190) NOT NULL,
  template_id BIGINT UNSIGNED NULL,
  subject VARCHAR(255) NOT NULL,
  body_html MEDIUMTEXT NOT NULL,
  filters JSON NULL,
  status ENUM('draft','sending','sent','cancelled') NOT NULL DEFAULT 'draft',
  total_recipients INT NOT NULL DEFAULT 0,
  sent_count INT NOT NULL DEFAULT 0,
  failed_count INT NOT NULL DEFAULT 0,
  skipped_count INT NOT NULL DEFAULT 0,
  started_at TIMESTAMP NULL,
  finished_at TIMESTAMP NULL,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at TIMESTAMP NULL,
  UNIQUE KEY uq_campaigns_uuid (uuid),
  KEY idx_campaigns_status (status, created_at),
  CONSTRAINT fk_campaigns_template FOREIGN KEY (template_id) REFERENCES email_templates(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE campaign_recipients (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campaign_id BIGINT UNSIGNED NOT NULL,
  contact_id BIGINT UNSIGNED NOT NULL,
  lead_id BIGINT UNSIGNED NULL,
  email VARCHAR(190) NOT NULL,
  status ENUM('queued','sent','failed','skipped') NOT NULL DEFAULT 'queued',
  email_log_id BIGINT UNSIGNED NULL,
  error VARCHAR(500) NULL,
  sent_at TIMESTAMP NULL,
  UNIQUE KEY uq_campaign_contact (campaign_id, contact_id),
  KEY idx_recipients_status (campaign_id, status),
  CONSTRAINT fk_recipients_campaign FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE RESTRICT,
  CONSTRAINT fk_recipients_contact FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- the real project visible in the screenshots
INSERT INTO services (uuid, name, category)
SELECT UUID(), 'JR QUEENSTOWN', 'Real estate' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM services WHERE LOWER(name) = 'jr queenstown');
