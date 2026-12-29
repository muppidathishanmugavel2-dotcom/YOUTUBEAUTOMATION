-- Migration 001: Initial YouTube Organic Growth Platform Schema (Supabase / PostgreSQL)

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS integrations (
  id BIGSERIAL PRIMARY KEY,
  provider TEXT NOT NULL,
  account_name TEXT,
  channel_id TEXT,
  encrypted_credentials TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, channel_id)
);

CREATE TABLE IF NOT EXISTS drive_sources (
  id BIGSERIAL PRIMARY KEY,
  drive_folder_id TEXT NOT NULL UNIQUE,
  folder_name TEXT NOT NULL,
  recursive_scan BOOLEAN NOT NULL DEFAULT TRUE,
  page_token TEXT,
  last_sync_at TIMESTAMPTZ,
  sync_status TEXT NOT NULL DEFAULT 'idle',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS videos (
  id BIGSERIAL PRIMARY KEY,
  drive_file_id TEXT NOT NULL UNIQUE,
  drive_parent_id TEXT,
  file_name TEXT NOT NULL,
  relative_path TEXT,
  mime_type TEXT,
  file_size BIGINT,
  drive_modified_time TIMESTAMPTZ,
  duration_seconds NUMERIC(10, 2),
  width INTEGER,
  height INTEGER,
  aspect_ratio TEXT,
  sha256_hash TEXT,
  perceptual_hash TEXT,
  is_duplicate BOOLEAN NOT NULL DEFAULT FALSE,
  duplicate_of_video_id BIGINT REFERENCES videos(id) ON DELETE SET NULL,
  video_type TEXT NOT NULL DEFAULT 'pending_review',
  original_language TEXT DEFAULT 'en',
  topic TEXT,
  subtopic TEXT,
  category TEXT,
  target_audience TEXT,
  search_intent TEXT,
  evergreen_or_seasonal TEXT,
  location_data JSONB,
  processing_status TEXT NOT NULL DEFAULT 'discovered',
  quality_score INTEGER DEFAULT 0,
  policy_status TEXT NOT NULL DEFAULT 'pending',
  policy_flags JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_videos_sha256 ON videos(sha256_hash);
CREATE INDEX IF NOT EXISTS idx_videos_status ON videos(processing_status);
CREATE INDEX IF NOT EXISTS idx_videos_topic ON videos(topic, subtopic);
CREATE INDEX IF NOT EXISTS idx_videos_type ON videos(video_type);

CREATE TABLE IF NOT EXISTS video_metadata (
  id BIGSERIAL PRIMARY KEY,
  video_id BIGINT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  language TEXT NOT NULL DEFAULT 'en',
  title TEXT NOT NULL,
  alternative_titles JSONB DEFAULT '[]'::jsonb,
  description TEXT,
  primary_keyword TEXT,
  secondary_keywords JSONB DEFAULT '[]'::jsonb,
  long_tail_keywords JSONB DEFAULT '[]'::jsonb,
  search_intent TEXT,
  hashtags JSONB DEFAULT '[]'::jsonb,
  tags JSONB DEFAULT '[]'::jsonb,
  category_id TEXT DEFAULT '22',
  suggested_playlist TEXT,
  related_videos JSONB DEFAULT '[]'::jsonb,
  suggested_audience TEXT,
  location_suggestion JSONB,
  suggested_thumbnail_text TEXT,
  thumbnail_prompt TEXT,
  suggested_pinned_comment TEXT,
  quality_score INTEGER DEFAULT 0,
  provider TEXT,
  tokens_used INTEGER DEFAULT 0,
  estimated_cost_usd NUMERIC(10, 6) DEFAULT 0,
  generation_version INTEGER NOT NULL DEFAULT 1,
  approval_status TEXT NOT NULL DEFAULT 'draft',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (video_id, language, generation_version)
);

CREATE INDEX IF NOT EXISTS idx_video_metadata_video_lang ON video_metadata(video_id, language);

CREATE TABLE IF NOT EXISTS video_transcripts (
  id BIGSERIAL PRIMARY KEY,
  video_id BIGINT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  language TEXT NOT NULL DEFAULT 'en',
  transcript TEXT,
  srt_content TEXT,
  vtt_content TEXT,
  subtitle_file_url TEXT,
  youtube_caption_id TEXT,
  caption_status TEXT NOT NULL DEFAULT 'pending',
  accuracy_status TEXT NOT NULL DEFAULT 'unverified',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (video_id, language)
);

CREATE TABLE IF NOT EXISTS thumbnails (
  id BIGSERIAL PRIMARY KEY,
  video_id BIGINT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  storage_path TEXT,
  thumbnail_prompt TEXT,
  generation_provider TEXT,
  upload_status TEXT NOT NULL DEFAULT 'pending',
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS playlists (
  id BIGSERIAL PRIMARY KEY,
  youtube_playlist_id TEXT UNIQUE,
  title TEXT NOT NULL,
  description TEXT,
  category TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS video_playlist_assignments (
  id BIGSERIAL PRIMARY KEY,
  video_id BIGINT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  playlist_id BIGINT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  youtube_playlist_item_id TEXT,
  is_manual_override BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (video_id, playlist_id)
);

CREATE TABLE IF NOT EXISTS publishing_queue (
  id BIGSERIAL PRIMARY KEY,
  video_id BIGINT REFERENCES videos(id) ON DELETE CASCADE,
  scheduled_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  publishing_status TEXT NOT NULL DEFAULT 'pending',
  privacy_status TEXT NOT NULL DEFAULT 'private',
  retry_count INTEGER NOT NULL DEFAULT 0,
  youtube_video_id TEXT,
  youtube_url TEXT,
  upload_progress INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_publishing_queue_status ON publishing_queue(publishing_status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_publishing_queue_yt_id ON publishing_queue(youtube_video_id);

CREATE TABLE IF NOT EXISTS youtube_analytics_daily (
  id BIGSERIAL PRIMARY KEY,
  video_id BIGINT REFERENCES videos(id) ON DELETE SET NULL,
  youtube_video_id TEXT NOT NULL,
  report_date DATE NOT NULL,
  interval_type TEXT NOT NULL DEFAULT 'daily',
  views BIGINT DEFAULT 0,
  likes BIGINT DEFAULT 0,
  comments BIGINT DEFAULT 0,
  shares BIGINT DEFAULT 0,
  engaged_views BIGINT,
  estimated_minutes_watched NUMERIC(12, 2),
  average_view_duration NUMERIC(10, 2),
  average_view_percentage NUMERIC(6, 2),
  subscribers_gained INTEGER DEFAULT 0,
  subscribers_lost INTEGER DEFAULT 0,
  playlist_additions INTEGER DEFAULT 0,
  traffic_source_data JSONB DEFAULT '{}'::jsonb,
  country_data JSONB DEFAULT '{}'::jsonb,
  device_data JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (youtube_video_id, report_date, interval_type)
);

CREATE INDEX IF NOT EXISTS idx_yt_analytics_date ON youtube_analytics_daily(report_date);

CREATE TABLE IF NOT EXISTS ai_insights (
  id BIGSERIAL PRIMARY KEY,
  video_id BIGINT REFERENCES videos(id) ON DELETE CASCADE,
  insight_type TEXT NOT NULL,
  insight TEXT NOT NULL,
  confidence_score NUMERIC(4, 2) DEFAULT 0.5,
  source_metrics JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS topic_trends (
  id BIGSERIAL PRIMARY KEY,
  topic TEXT NOT NULL,
  keyword TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  region TEXT NOT NULL DEFAULT 'IN',
  interest_score INTEGER,
  trend_direction TEXT DEFAULT 'unknown',
  source TEXT DEFAULT 'unavailable',
  collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS processing_jobs (
  id BIGSERIAL PRIMARY KEY,
  video_id BIGINT REFERENCES videos(id) ON DELETE CASCADE,
  job_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  locked_by TEXT,
  locked_at TIMESTAMPTZ,
  last_error TEXT,
  payload JSONB DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_processing_jobs_status ON processing_jobs(status, job_type);

CREATE TABLE IF NOT EXISTS activity_logs (
  id BIGSERIAL PRIMARY KEY,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  details JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON activity_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS application_settings (
  id BIGSERIAL PRIMARY KEY,
  setting_key TEXT NOT NULL UNIQUE,
  setting_value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
