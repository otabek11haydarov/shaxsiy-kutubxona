-- Stage 5: Context-Aware, Spoiler-Safe AI Book Chat ("AI Suhbat")
-- Safe to run idempotently in Supabase SQL Editor.

DO $$
BEGIN
    CREATE TYPE ai_chat_role_enum AS ENUM ('user', 'assistant');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.ai_chat_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    book_id UUID NULL REFERENCES public.books(id) ON DELETE SET NULL,
    title VARCHAR(200) NOT NULL,
    language VARCHAR(5) NOT NULL DEFAULT 'uz',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.ai_chat_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES public.ai_chat_sessions(id) ON DELETE CASCADE,
    role ai_chat_role_enum NOT NULL,
    content TEXT NOT NULL,
    model_used VARCHAR(64) NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_sessions_user_updated
    ON public.ai_chat_sessions (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_chat_messages_session_created
    ON public.ai_chat_messages (session_id, created_at ASC);

ALTER TABLE public.ai_chat_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_chat_messages ENABLE ROW LEVEL SECURITY;
