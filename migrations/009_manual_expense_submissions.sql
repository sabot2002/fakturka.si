CREATE TABLE IF NOT EXISTS manual_expense_submissions (
  company_id VARCHAR(64) NOT NULL,
  draft_id CHAR(24) NOT NULL,
  remote_id CHAR(24) NULL,
  request_hash CHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL,
  last_error TEXT NULL,
  receipt_hash CHAR(64) NULL,
  receipt_uploaded TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, draft_id),
  KEY idx_manual_expense_submissions_remote (company_id, remote_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
