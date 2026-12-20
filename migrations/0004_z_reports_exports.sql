ALTER TABLE fiscal_payments ADD COLUMN business_date DATE NULL;
UPDATE fiscal_payments SET business_date = DATE(paid_at);
ALTER TABLE fiscal_payments MODIFY business_date DATE NOT NULL, ADD KEY idx_fiscal_payments_date (business_date);

ALTER TABLE fiscal_refunds ADD COLUMN business_date DATE NULL;
UPDATE fiscal_refunds SET business_date = DATE(refunded_at);
ALTER TABLE fiscal_refunds MODIFY business_date DATE NOT NULL, ADD KEY idx_fiscal_refunds_date (business_date);

CREATE TABLE z_reports (
  id CHAR(36) NOT NULL PRIMARY KEY,
  scope ENUM('shift', 'day') NOT NULL,
  period_key VARCHAR(64) NOT NULL,
  shift_id VARCHAR(64) NULL,
  business_date DATE NOT NULL,
  generated_at DATETIME(3) NOT NULL,
  invoice_count INT UNSIGNED NOT NULL,
  first_number INT UNSIGNED NULL,
  last_number INT UNSIGNED NULL,
  base_cents INT NOT NULL,
  vat_cents INT NOT NULL,
  total_cents INT NOT NULL,
  cash_cents INT NOT NULL,
  card_cents INT NOT NULL,
  refunds_cents INT NOT NULL,
  vat_lines JSON NOT NULL,
  UNIQUE KEY uq_z_reports_period (scope, period_key)
);

CREATE TABLE accounting_exports (
  id CHAR(36) NOT NULL PRIMARY KEY,
  target ENUM('holded', 'a3', 'quickbooks') NOT NULL,
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  status ENUM('sent', 'failed') NOT NULL,
  invoice_count INT UNSIGNED NOT NULL,
  total_cents INT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  error VARCHAR(500) NULL,
  UNIQUE KEY uq_accounting_exports_period (target, from_date, to_date)
);
