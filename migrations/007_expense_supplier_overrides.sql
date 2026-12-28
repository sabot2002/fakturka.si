CREATE TABLE IF NOT EXISTS expense_supplier_overrides (
  company_id VARCHAR(64) NOT NULL,
  remote_id VARCHAR(128) NOT NULL,
  supplier_id VARCHAR(24) NOT NULL,
  supplier_name VARCHAR(255) NOT NULL,
  supplier_ico VARCHAR(32) NOT NULL DEFAULT '',
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, remote_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
