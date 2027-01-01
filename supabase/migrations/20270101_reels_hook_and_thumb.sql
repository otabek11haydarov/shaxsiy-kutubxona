-- Idempotent migration: add opening hook overlay and Instagram cover thumb_offset columns to reels_jobs
ALTER TABLE reels_jobs ADD COLUMN IF NOT EXISTS hook_text TEXT NULL;
ALTER TABLE reels_jobs ADD COLUMN IF NOT EXISTS hook_duration_ms INTEGER NOT NULL DEFAULT 2500;
ALTER TABLE reels_jobs ADD COLUMN IF NOT EXISTS thumb_offset_ms INTEGER NOT NULL DEFAULT 0;
