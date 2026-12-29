-- Migration 002: Hierarchical Topic Taxonomy & Default Settings

CREATE TABLE IF NOT EXISTS topic_taxonomy (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id BIGINT REFERENCES topic_taxonomy(id) ON DELETE CASCADE,
  youtube_category_id TEXT DEFAULT '22',
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (name, parent_id)
);

-- Seed root categories
INSERT INTO topic_taxonomy (name, parent_id, youtube_category_id, description)
VALUES
  ('Science', NULL, '28', 'Science, space, astronomy, and physics'),
  ('Nature', NULL, '15', 'Animals, birds, wildlife, and nature'),
  ('Education', NULL, '27', 'General knowledge, learning, and facts'),
  ('Technology', NULL, '28', 'Artificial intelligence, software, and gadgets'),
  ('Motivation', NULL, '22', 'Mindset, personal growth, and inspiration')
ON CONFLICT (name, parent_id) DO NOTHING;

-- Seed default application settings
INSERT INTO application_settings (setting_key, setting_value)
VALUES
  ('publishing_schedule', '{"videos_per_day": 5, "timezone": "Asia/Kolkata", "slots": ["09:15", "12:30", "16:05", "19:45", "22:30"], "paused": false, "shorts_ratio": 0.8}'::jsonb),
  ('ai_config', '{"primary_provider": "gemini", "secondary_provider": "groq", "auto_fallback": true, "monthly_budget_usd": 5.0}'::jsonb),
  ('drive_config', '{"preserve_originals": true, "auto_delete_after_upload": false}'::jsonb),
  ('quality_thresholds', '{"min_quality_score": 50, "require_manual_review_below": 50}'::jsonb),
  ('languages', '["en", "ta", "hi", "ml", "te", "kn", "bn", "mr", "gu", "pa", "or", "as", "ur"]'::jsonb)
ON CONFLICT (setting_key) DO NOTHING;
