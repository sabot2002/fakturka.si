CREATE TABLE IF NOT EXISTS help_gallery_categories (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  created_by VARCHAR(255) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_help_gallery_categories_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS help_gallery_images (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  category_id VARCHAR(64) NULL,
  legacy_article_id VARCHAR(64) NULL,
  title VARCHAR(255) NOT NULL,
  alt_text VARCHAR(500) NOT NULL DEFAULT '',
  image_data LONGBLOB NULL,
  image_mime_type VARCHAR(32) NULL,
  image_url VARCHAR(2048) NULL,
  created_by VARCHAR(255) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_help_gallery_legacy_article (legacy_article_id),
  KEY idx_help_gallery_category_created (category_id, created_at),
  CONSTRAINT fk_help_gallery_category
    FOREIGN KEY (category_id) REFERENCES help_gallery_categories(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO help_gallery_images (
  id, legacy_article_id, title, alt_text, image_data, image_mime_type, created_by
)
SELECT UUID(), id, title, title, image_data, image_mime_type, updated_by
FROM help_articles
WHERE image_data IS NOT NULL AND image_mime_type IS NOT NULL;

UPDATE help_articles AS ha
JOIN help_gallery_images AS gi ON gi.legacy_article_id = ha.id
SET ha.body = CASE
  WHEN LOCATE(CONCAT('/api/help/articles/', ha.id, '/image'), ha.body) > 0
    THEN REPLACE(
      ha.body,
      CONCAT('/api/help/articles/', ha.id, '/image'),
      CONCAT('/api/help/gallery/images/', gi.id, '/content')
    )
  ELSE CONCAT(
    ha.body,
    CHAR(10),
    '<img src="/api/help/gallery/images/',
    gi.id,
    '/content" alt="',
    REPLACE(
      REPLACE(
        REPLACE(
          REPLACE(ha.title, '&', '&amp;'),
          '"', '&quot;'
        ),
        '<', '&lt;'
      ),
      '>', '&gt;'
    ),
    '"/>'
  )
END,
ha.image_data = NULL,
ha.image_mime_type = NULL
WHERE ha.image_data IS NOT NULL AND ha.image_mime_type IS NOT NULL;
