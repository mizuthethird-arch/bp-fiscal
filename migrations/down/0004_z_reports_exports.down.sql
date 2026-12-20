DROP TABLE accounting_exports;
DROP TABLE z_reports;
ALTER TABLE fiscal_refunds DROP COLUMN business_date;
ALTER TABLE fiscal_payments DROP COLUMN business_date;
