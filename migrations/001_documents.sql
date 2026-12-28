CREATE TABLE IF NOT EXISTS documents (
  id CHAR(36) NOT NULL PRIMARY KEY,
  doc_type VARCHAR(32) NOT NULL,
  company_id VARCHAR(64) NOT NULL,
  client_id VARCHAR(64) NOT NULL,
  document_number VARCHAR(80) NULL,
  remote_id VARCHAR(128) NULL,
  remote_number VARCHAR(80) NULL,
  remote_status VARCHAR(40) NOT NULL DEFAULT 'CREATED',
  issue_date DATE NOT NULL,
  accounting_year SMALLINT UNSIGNED NOT NULL,
  delivery_date DATE NULL,
  valid_until DATE NULL,
  currency CHAR(3) NOT NULL DEFAULT 'EUR',
  subtotal DECIMAL(15, 2) NOT NULL DEFAULT 0,
  discount_total DECIMAL(15, 2) NOT NULL DEFAULT 0,
  vat_total DECIMAL(15, 2) NOT NULL DEFAULT 0,
  grand_total DECIMAL(15, 2) NOT NULL DEFAULT 0,
  company_snapshot JSON NOT NULL,
  client_snapshot JSON NOT NULL,
  metadata JSON NOT NULL,
  is_locked BOOLEAN NOT NULL DEFAULT FALSE,
  is_paid BOOLEAN NOT NULL DEFAULT FALSE,
  created_by VARCHAR(191) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_documents_company_number (company_id, document_number),
  UNIQUE KEY uq_documents_company_remote (company_id, remote_id),
  KEY idx_documents_company_date (company_id, issue_date),
  KEY idx_documents_accounting_year (accounting_year),
  KEY idx_documents_client (client_id),
  KEY idx_documents_type_status (doc_type, remote_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS document_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  document_id CHAR(36) NOT NULL,
  position INT UNSIGNED NOT NULL,
  code VARCHAR(100) NULL,
  description TEXT NOT NULL,
  quantity DECIMAL(15, 4) NOT NULL,
  unit VARCHAR(32) NOT NULL DEFAULT 'ks',
  unit_price DECIMAL(15, 6) NOT NULL,
  discount_percent DECIMAL(7, 4) NOT NULL DEFAULT 0,
  vat_rate DECIMAL(7, 4) NOT NULL DEFAULT 0,
  line_total DECIMAL(15, 2) NOT NULL DEFAULT 0,
  metadata JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_document_items_document
    FOREIGN KEY (document_id) REFERENCES documents (id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  UNIQUE KEY uq_document_items_position (document_id, position)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS document_links (
  source_document_id CHAR(36) NOT NULL,
  target_document_id CHAR(36) NOT NULL,
  relation_type VARCHAR(32) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (source_document_id, target_document_id, relation_type),
  CONSTRAINT fk_document_links_source
    FOREIGN KEY (source_document_id) REFERENCES documents (id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_document_links_target
    FOREIGN KEY (target_document_id) REFERENCES documents (id)
    ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sync_outbox (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  document_id CHAR(36) NOT NULL,
  operation VARCHAR(40) NOT NULL,
  idempotency_key VARCHAR(200) NOT NULL,
  request_payload JSON NOT NULL,
  response_payload JSON NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  next_attempt_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_sync_outbox_document
    FOREIGN KEY (document_id) REFERENCES documents (id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  UNIQUE KEY uq_sync_outbox_idempotency (idempotency_key),
  KEY idx_sync_outbox_status_retry (status, next_attempt_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
