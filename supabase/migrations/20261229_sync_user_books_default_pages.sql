-- =============================================================================
-- Shaxsiy Kutubxona — Backfill user_books.total_pages from books.default_pages
-- Safe to run multiple times (idempotent) in Supabase SQL Editor.
-- =============================================================================

UPDATE public.user_books ub
SET
    total_pages = b.default_pages,
    current_page = CASE
        WHEN ub.status = 'completed' THEN b.default_pages
        ELSE LEAST(ub.current_page, b.default_pages)
    END,
    updated_at = NOW()
FROM public.books b
WHERE ub.book_id = b.id
  AND b.default_pages IS NOT NULL
  AND b.default_pages > 0
  AND ub.total_pages <> b.default_pages;
