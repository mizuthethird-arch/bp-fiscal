DELETE FROM accounting_exports WHERE target = 'csv';
ALTER TABLE accounting_exports DROP COLUMN file_key, MODIFY target ENUM('holded', 'a3', 'quickbooks') NOT NULL;

ALTER TABLE verifactu_records
  ADD COLUMN aeat_status ENUM('pending', 'accepted', 'rejected') NOT NULL DEFAULT 'pending' AFTER qr_url,
  ADD COLUMN submitted_at DATETIME(3) NULL AFTER aeat_status,
  ADD COLUMN aeat_message VARCHAR(500) NULL AFTER submitted_at,
  ADD COLUMN attempts INT UNSIGNED NOT NULL DEFAULT 0 AFTER aeat_message,
  ADD KEY idx_records_pending (aeat_status, attempts);
UPDATE verifactu_records r JOIN verifactu_submissions s ON s.record_id = r.id
  SET r.aeat_status = s.aeat_status, r.submitted_at = s.submitted_at, r.aeat_message = s.aeat_message, r.attempts = s.attempts;
DROP TABLE verifactu_submissions;

ALTER TABLE invoices DROP KEY idx_invoices_issued_on, DROP COLUMN issued_on, DROP COLUMN vat_lines;
ALTER TABLE fiscal_orders DROP COLUMN vat_lines;
