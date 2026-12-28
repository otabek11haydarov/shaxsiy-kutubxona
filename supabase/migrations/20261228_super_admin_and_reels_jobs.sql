-- =============================================================================
-- Shaxsiy Kutubxona — Super Admin RBAC Upgrade & Reels Studio Migration
-- Safe to run multiple times (idempotent) in Supabase SQL Editor.
-- =============================================================================

-- 1. Add 'super_admin' value to user_role_enum (must run outside explicit BEGIN/COMMIT)
ALTER TYPE public.user_role_enum ADD VALUE IF NOT EXISTS 'super_admin';

-- 2. Promote sole super admin account (idempotent)
UPDATE public.users
SET role = 'super_admin'
WHERE lower(email) = 'nlidernomerr1@gmail.com';

-- 3. Create reels_jobs table for Reels Studio background rendering & IG publishing
CREATE TABLE IF NOT EXISTS public.reels_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
    book_title varchar(255) NOT NULL,
    author varchar(255) NOT NULL,
    quote text NOT NULL,
    caption text NULL,
    status varchar(24) NOT NULL DEFAULT 'queued'
        CONSTRAINT ck_reels_jobs_status CHECK (
            status IN ('queued', 'rendering', 'ready', 'publishing', 'published', 'failed')
        ),
    video_url text NULL,
    ig_media_id varchar(100) NULL,
    error_message text NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reels_jobs_created_at
    ON public.reels_jobs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reels_jobs_user_id
    ON public.reels_jobs (user_id);

-- 4. Enable Row-Level Security (FastAPI connects via service/postgres role; blocks direct anon/client PostgREST access)
ALTER TABLE public.reels_jobs ENABLE ROW LEVEL SECURITY;

-- 5. Ensure public 'reels' Storage bucket exists for Instagram Graph API video_url access
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('reels', 'reels', true, 52428800, ARRAY['video/mp4'])
ON CONFLICT (id) DO UPDATE
SET public = true,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Public read policy so browser <video> and Instagram Graph API can fetch rendered .mp4 files
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_policies
        WHERE schemaname = 'storage'
          AND tablename = 'objects'
          AND policyname = 'Public read access for reels bucket'
    ) THEN
        CREATE POLICY "Public read access for reels bucket"
            ON storage.objects
            FOR SELECT
            TO public
            USING (bucket_id = 'reels');
    END IF;
END $$;
