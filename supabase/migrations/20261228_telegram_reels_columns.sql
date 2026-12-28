-- =============================================================================
-- Shaxsiy Kutubxona — Telegram Channel Publishing Columns on reels_jobs
-- Safe to run multiple times (idempotent) in Supabase SQL Editor.
-- =============================================================================

ALTER TABLE public.reels_jobs
    ADD COLUMN IF NOT EXISTS tg_message_id text NULL;

ALTER TABLE public.reels_jobs
    ADD COLUMN IF NOT EXISTS tg_published_at timestamptz NULL;
