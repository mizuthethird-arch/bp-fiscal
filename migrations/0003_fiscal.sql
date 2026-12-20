CREATE TABLE fiscal_orders (
  order_id VARCHAR(64) NOT NULL PRIMARY KEY,
  total_cents INT NOT NULL,
  collected_at DATETIME(3) NOT NULL,
  business_date DATE NOT NULL
);

CREATE TABLE fiscal_payments (
  payment_id VARCHAR(64) NOT NULL PRIMARY KEY,
  order_id VARCHAR(64) NOT NULL,
  method VARCHAR(40) NOT NULL,
  amount_cents INT NOT NULL,
  paid_at DATETIME(3) NOT NULL,
  KEY idx_fiscal_payments_order (order_id),
  KEY idx_fiscal_payments_paid (paid_at)
);

CREATE TABLE fiscal_refunds (
  refund_id VARCHAR(64) NOT NULL PRIMARY KEY,
  payment_id VARCHAR(64) NOT NULL,
  order_id VARCHAR(64) NOT NULL,
  method VARCHAR(40) NOT NULL,
  amount_cents INT NOT NULL,
  refunded_at DATETIME(3) NOT NULL,
  KEY idx_fiscal_refunds_order (order_id),
  KEY idx_fiscal_refunds_at (refunded_at)
);

CREATE TABLE fiscal_shifts (
  shift_id VARCHAR(64) NOT NULL PRIMARY KEY,
  closed_at DATETIME(3) NOT NULL,
  expected_cash_cents INT NOT NULL,
  counted_cash_cents INT NOT NULL
);

CREATE TABLE fiscal_days (
  business_date DATE NOT NULL PRIMARY KEY,
  closed_at DATETIME(3) NOT NULL
);

CREATE TABLE invoice_counters (
  series VARCHAR(8) NOT NULL PRIMARY KEY,
  last_number INT UNSIGNED NOT NULL
);
INSERT INTO invoice_counters (series, last_number) VALUES ('S', 0), ('F', 0), ('R', 0);

CREATE TABLE record_chain (
  id TINYINT NOT NULL PRIMARY KEY,
  last_hash CHAR(64) NULL
);
INSERT INTO record_chain (id, last_hash) VALUES (1, NULL);

CREATE TABLE invoices (
  seq BIGINT NOT NULL AUTO_INCREMENT,
  id CHAR(36) NOT NULL PRIMARY KEY,
  order_id VARCHAR(64) NOT NULL,
  series VARCHAR(8) NOT NULL,
  number INT UNSIGNED NOT NULL,
  kind ENUM('simplified', 'full', 'rectifying') NOT NULL,
  rectifies_id CHAR(36) NULL,
  issued_at DATETIME(3) NOT NULL,
  business_date DATE NOT NULL,
  base_cents INT NOT NULL,
  vat_cents INT NOT NULL,
  total_cents INT NOT NULL,
  customer_name VARCHAR(120) NULL,
  customer_nif VARCHAR(20) NULL,
  reason VARCHAR(200) NULL,
  UNIQUE KEY uq_invoices_seq (seq),
  UNIQUE KEY uq_invoices_number (series, number),
  UNIQUE KEY uq_invoices_rectifies (rectifies_id),
  KEY idx_invoices_order (order_id),
  KEY idx_invoices_date (business_date),
  KEY idx_invoices_issued (issued_at)
);

CREATE TABLE verifactu_records (
  id CHAR(36) NOT NULL PRIMARY KEY,
  invoice_id CHAR(36) NOT NULL,
  kind ENUM('alta', 'anulacion') NOT NULL DEFAULT 'alta',
  hash CHAR(64) NOT NULL,
  previous_hash CHAR(64) NULL,
  qr_url VARCHAR(500) NOT NULL,
  aeat_status ENUM('pending', 'accepted', 'rejected') NOT NULL DEFAULT 'pending',
  submitted_at DATETIME(3) NULL,
  aeat_message VARCHAR(500) NULL,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL,
  UNIQUE KEY uq_records_invoice (invoice_id),
  KEY idx_records_pending (aeat_status, attempts)
);
