-- =============================================================================
-- Shaxsiy Kutubxona — Stage 4: AI Reading Plan Generator (`ai_reading_plans`)
-- Safe to run multiple times (idempotent) in Supabase SQL Editor.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.ai_reading_plans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    language varchar(5) NOT NULL DEFAULT 'uz',
    profile_input jsonb NOT NULL,
    generated_plan jsonb NOT NULL,
    model_used varchar(64) NOT NULL,
    applied_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_plans_user_created
    ON public.ai_reading_plans (user_id, created_at DESC);

ALTER TABLE public.ai_reading_plans ENABLE ROW LEVEL SECURITY;
