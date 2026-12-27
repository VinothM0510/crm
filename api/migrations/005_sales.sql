-- Sales for real estate: site visits (a follow-up type) and unit bookings.
ALTER TABLE follow_ups MODIFY type ENUM('call','email','meeting','whatsapp','site_visit') NOT NULL DEFAULT 'call';

CREATE TABLE bookings (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  uuid CHAR(36) NOT NULL,
  lead_id BIGINT UNSIGNED NOT NULL,
  contact_id BIGINT UNSIGNED NOT NULL,
  service_id BIGINT UNSIGNED NULL,
  unit_no VARCHAR(60) NOT NULL,
  total_price DECIMAL(14,2) NOT NULL DEFAULT 0,
  booking_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  booking_date DATE NOT NULL,
  notes VARCHAR(1000) NULL,
  status ENUM('booked','cancelled') NOT NULL DEFAULT 'booked',
  cancel_reason VARCHAR(500) NULL,
  cancelled_at TIMESTAMP NULL,
  sold_by BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_bookings_uuid (uuid),
  KEY idx_bookings_lead (lead_id),
  KEY idx_bookings_unit (service_id, unit_no, status),
  KEY idx_bookings_date (booking_date),
  CONSTRAINT fk_bookings_lead FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bookings_contact FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bookings_service FOREIGN KEY (service_id) REFERENCES services(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bookings_user FOREIGN KEY (sold_by) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
