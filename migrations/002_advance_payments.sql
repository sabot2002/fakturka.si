CREATE TABLE IF NOT EXISTS advance_payment_accounts (
  company_id VARCHAR(64) NOT NULL,
  advance_invoice_number VARCHAR(80) NOT NULL,
  invoice_total DECIMAL(15, 2) NOT NULL,
  paid_total DECIMAL(15, 2) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, advance_invoice_number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS advance_payments (
  id CHAR(36) NOT NULL PRIMARY KEY,
  request_id CHAR(36) NOT NULL,
  company_id VARCHAR(64) NOT NULL,
  advance_invoice_number VARCHAR(80) NOT NULL,
  payment_date DATE NOT NULL,
  amount DECIMAL(15, 2) NOT NULL,
  tax_document_number VARCHAR(80) NULL,
  metadata JSON NOT NULL,
  recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_advance_payments_account
    FOREIGN KEY (company_id, advance_invoice_number)
    REFERENCES advance_payment_accounts (company_id, advance_invoice_number)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  UNIQUE KEY uq_advance_payments_request (request_id),
  UNIQUE KEY uq_advance_payments_tax_document (company_id, tax_document_number),
  KEY idx_advance_payments_account_date (company_id, advance_invoice_number, payment_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
