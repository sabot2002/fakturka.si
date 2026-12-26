CREATE TABLE IF NOT EXISTS fakturuj_expenses (
  company_id VARCHAR(64) NOT NULL,
  remote_id VARCHAR(128) NOT NULL,
  source VARCHAR(64) NOT NULL DEFAULT '',
  state VARCHAR(40) NOT NULL DEFAULT '',
  name VARCHAR(512) NOT NULL DEFAULT '',
  expense_number VARCHAR(128) NOT NULL DEFAULT '',
  supplier_invoice_number VARCHAR(128) NOT NULL DEFAULT '',
  price DECIMAL(15, 2) NULL,
  vat_amount DECIMAL(15, 2) NULL,
  currency CHAR(3) NOT NULL DEFAULT 'EUR',
  issue_date BIGINT NULL,
  due_date BIGINT NULL,
  delivery_date BIGINT NULL,
  received_at BIGINT NULL,
  paid_at BIGINT NULL,
  approval_status VARCHAR(40) NOT NULL DEFAULT '',
  raw_data JSON NOT NULL,
  synced_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, remote_id),
  KEY idx_fakturuj_expenses_company_date (company_id, issue_date),
  KEY idx_fakturuj_expenses_company_state (company_id, state),
  KEY idx_fakturuj_expenses_supplier (company_id, supplier_invoice_number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS expense_attachments (
  id CHAR(36) NOT NULL PRIMARY KEY,
  company_id VARCHAR(64) NOT NULL,
  remote_id VARCHAR(128) NULL,
  linked_remote_id VARCHAR(128) NULL,
  source_type VARCHAR(32) NOT NULL,
  mailbox_uid_validity VARCHAR(64) NULL,
  mailbox_uid BIGINT UNSIGNED NULL,
  attachment_index INT UNSIGNED NULL,
  filename VARCHAR(255) NOT NULL,
  content_type VARCHAR(127) NOT NULL,
  relative_path VARCHAR(512) NOT NULL,
  sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  byte_length BIGINT UNSIGNED NOT NULL,
  email_message_id VARCHAR(500) NULL,
  email_from VARCHAR(320) NULL,
  email_subject VARCHAR(500) NULL,
  email_received_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_expense_email_attachment (
    company_id, source_type, mailbox_uid_validity, mailbox_uid, attachment_index
  ),
  UNIQUE KEY uq_expense_remote_attachment (
    company_id, source_type, remote_id, attachment_index
  ),
  KEY idx_expense_attachments_company_remote (company_id, linked_remote_id),
  KEY idx_expense_attachments_company_created (company_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS expense_sync_state (
  company_id VARCHAR(64) NOT NULL PRIMARY KEY,
  imap_uid_validity VARCHAR(64) NULL,
  imap_last_uid BIGINT UNSIGNED NOT NULL DEFAULT 0,
  last_api_sync_at DATETIME NULL,
  last_imap_sync_at DATETIME NULL,
  last_api_error TEXT NULL,
  last_imap_error TEXT NULL,
  last_auto_sync_at DATETIME NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
