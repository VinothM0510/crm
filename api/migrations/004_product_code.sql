-- Every product gets its own Product ID that website forms send with each enquiry.
ALTER TABLE services
  ADD COLUMN product_code VARCHAR(30) NULL AFTER uuid,
  ADD UNIQUE KEY uq_services_product_code (product_code);

UPDATE services SET product_code = CONCAT('P', LPAD(id, 3, '0')) WHERE product_code IS NULL AND deleted_at IS NULL;
