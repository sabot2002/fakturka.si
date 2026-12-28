CREATE TABLE IF NOT EXISTS expense_remote_deletions (
  company_id VARCHAR(64) NOT NULL,
  remote_id VARCHAR(128) NOT NULL,
  deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, remote_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
