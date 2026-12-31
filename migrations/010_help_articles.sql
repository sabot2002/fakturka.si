CREATE TABLE IF NOT EXISTS help_articles (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  builtin_slug VARCHAR(64) NULL,
  title VARCHAR(180) NOT NULL,
  body TEXT NOT NULL,
  link_label VARCHAR(120) NOT NULL DEFAULT '',
  link_url VARCHAR(2048) NOT NULL DEFAULT '',
  is_builtin TINYINT(1) NOT NULL DEFAULT 0,
  created_by VARCHAR(255) NOT NULL DEFAULT '',
  updated_by VARCHAR(255) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_help_articles_builtin_slug (builtin_slug),
  KEY idx_help_articles_builtin_updated (is_builtin, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
