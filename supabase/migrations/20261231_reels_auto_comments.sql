-- Reels Studio Auto-Comment & Pin Support (idempotent)
ALTER TABLE public.reels_jobs
    ADD COLUMN IF NOT EXISTS comment_text TEXT NULL,
    ADD COLUMN IF NOT EXISTS ig_comment_id TEXT NULL,
    ADD COLUMN IF NOT EXISTS tg_comment_message_id TEXT NULL;
