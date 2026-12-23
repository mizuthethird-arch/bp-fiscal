ALTER TABLE fiscal_orders ADD COLUMN vat_lines JSON NULL;

ALTER TABLE invoices ADD COLUMN vat_lines JSON NULL, ADD COLUMN issued_on DATE NULL;
UPDATE invoices SET issued_on = business_date,
  vat_lines = JSON_ARRAY(JSON_OBJECT('vat_rate_bp', 1000, 'base_cents', base_cents, 'vat_cents', vat_cents));
ALTER TABLE invoices MODIFY vat_lines JSON NOT NULL, MODIFY issued_on DATE NOT NULL,
  ADD KEY idx_invoices_issued_on (issued_on);

CREATE TABLE verifactu_submissions (
  record_id CHAR(36) NOT NULL PRIMARY KEY,
  aeat_status ENUM('pending', 'accepted', 'rejected') NOT NULL DEFAULT 'pending',
  submitted_at DATETIME(3) NULL,
  aeat_message VARCHAR(500) NULL,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  KEY idx_submissions_status (aeat_status)
);
INSERT INTO verifactu_submissions (record_id, aeat_status, submitted_at, aeat_message, attempts)
  SELECT id, aeat_status, submitted_at, aeat_message, attempts FROM verifactu_records;
ALTER TABLE verifactu_records DROP KEY idx_records_pending, DROP COLUMN aeat_status, DROP COLUMN submitted_at,
  DROP COLUMN aeat_message, DROP COLUMN attempts;

ALTER TABLE accounting_exports MODIFY target ENUM('holded', 'a3', 'quickbooks', 'csv') NOT NULL,
  ADD COLUMN file_key VARCHAR(200) NULL;
