-- Every amount received against a booking. "Paid" = sum of these; "Balance" = total price - paid.
CREATE TABLE booking_payments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  booking_id BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(14,2) NOT NULL,
  paid_on DATE NOT NULL,
  mode ENUM('cash','cheque','bank','upi','other') NOT NULL DEFAULT 'bank',
  reference VARCHAR(120) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at TIMESTAMP NULL,
  deleted_by BIGINT UNSIGNED NULL,
  KEY idx_payments_booking (booking_id),
  KEY idx_payments_date (paid_on),
  CONSTRAINT fk_payments_booking FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- bookings made before this table existed: their first amount becomes the first payment
INSERT INTO booking_payments (booking_id, amount, paid_on, mode, created_by)
SELECT id, booking_amount, booking_date, 'other', created_by FROM bookings WHERE booking_amount > 0;
