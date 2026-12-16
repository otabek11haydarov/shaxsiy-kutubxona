import { GoogleOAuthProvider } from '@react-oauth/google';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { getLocalDateString } from '../types/book';

const MOCK_USER = {
  id: 'u-11111111-1111-1111-1111-111111111111',
  email: 'otabek@gmail.com',
  full_name: 'Otabek Haydarov',
  avatar_url: 'https://lh3.googleusercontent.com/avatar.png',
  role: 'user' as const,
  daily_page_goal: 20,
};

function makeApiUserBook(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'ub-1',
    user_id: MOCK_USER.id,
    book_id: 'book-1',
    status: 'reading',
    format: 'paper',
    track: 'main',
    quarter: 'Q1',
    reserve_category: null,
    priority_order: 1,
    total_pages: 254,
    current_page: 40,
    rating: null,
    notes: 'Muhim asar',
    reread_on_paper: false,
    started_at: getLocalDateString(),
    completed_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    book: {
      id: 'book-1',
      title: "Qissasi Rabg'uziy (1-qism)",
      authors: [{ id: 'a-1', name: "Nosiriddin Rabg'uziy", role: 'author' }],
      genres: [{ slug: 'diniy-tarixiy', name_uz: 'Diniy-tarixiy', name_en: 'Religious History', is_primary: true }],
      default_pages: 254,
      difficulty: 'medium',
      cover_url: 'https://smufmwprlmypvzgbeqvx.supabase.co/storage/v1/object/public/book-covers/book-1.jpg',
      verification_status: 'verified',
    },
    quotes: [
      {
        id: 'q-1',
        user_book_id: 'ub-1',
        content: 'Ilm eng oliy boylikdir.',
        page_number: 10,
        created_at: new Date().toISOString(),
      },
    ],
    ...overrides,
  };
}

function makeAnalyticsSummary(overrides: Partial<Record<string, unknown>> = {}) {
  const today = getLocalDateString();
  return {
    completed_count: 1,
    completed_by_format: { paper: 1, audio: 0, ebook: 0 },
    total_pages_read: 240,
    logged_pages_last_14_days: 60,
    today_pages: 20,
    daily_goal: 20,
    current_streak: 4,
    avg_pages_per_day: 4.3,
    yearly_plan_read_pages: 40,
    yearly_plan_total_pages: 254,
    yearly_plan_book_count: 1,
    yearly_plan_percent: 16,
    last_14_days: [{ date: today, pages: 20, goal_reached: true }],
    genre_breakdown: [
      { genre: 'Diniy-tarixiy', book_count: 1, completed_count: 0, total_pages: 254, share_percent: 100 },
    ],
    quarterly_progress: [
      { quarter: 'Q1', book_count: 1, completed_books: 0, read_pages: 40, total_pages: 254, percent: 16 },
      { quarter: 'Q2', book_count: 0, completed_books: 0, read_pages: 0, total_pages: 0, percent: 0 },
      { quarter: 'Q3', book_count: 0, completed_books: 0, read_pages: 0, total_pages: 0, percent: 0 },
      { quarter: 'Q4', book_count: 0, completed_books: 0, read_pages: 0, total_pages: 0, percent: 0 },
    ],
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: status === 204 ? {} : { 'Content-Type': 'application/json' },
  });
}

function renderWithOAuth() {
  return render(
    <GoogleOAuthProvider clientId="test-client-id">
      <App />
    </GoogleOAuthProvider>
  );
}

describe('Shaxsiy Kutubxona Stage 2 — Google OAuth, HttpOnly Cookie va Live FastAPI integratsiyasi', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('1. Tizimga kirmagan foydalanuvchi uchun LoginPage va tasdiqlangan Gmail eslatmasini ko‘rsatadi', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/auth/me')) {
        return jsonResponse({ detail: 'Tizimga kirish talab qilinadi.' }, 401);
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();

    expect(await screen.findByRole('heading', { name: /Google orqali kirish/i })).toBeInTheDocument();
    expect(
      screen.getByText(/Faqat tasdiqlangan Gmail hisobi orqali kiriladi/i)
    ).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/auth/me'),
      expect.objectContaining({ credentials: 'include' })
    );
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('2. 0 ta kitobli yangi foydalanuvchiga onboarding tanlovlarini ko‘rsatadi va 81 ta kitobni bulk-import qiladi', async () => {
    const user = userEvent.setup({ delay: null });
    let shelfItems: unknown[] = [];

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();

      if (url.endsWith('/auth/me')) return jsonResponse(MOCK_USER);
      if (url.endsWith('/shelves') && method === 'GET') return jsonResponse(shelfItems);
      if (url.endsWith('/shelves/logs')) return jsonResponse([]);
      if (url.includes('/analytics/summary')) return jsonResponse(makeAnalyticsSummary({ today_pages: 0, current_streak: 0 }));
      if (url.endsWith('/shelves/bulk-import') && method === 'POST') {
        shelfItems = [makeApiUserBook()];
        return jsonResponse({ imported_count: 80, skipped_count: 1, items: shelfItems }, 201);
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();

    expect(
      await screen.findByRole('button', { name: /O'z javonimni noldan boshlash/i })
    ).toBeInTheDocument();
    const importBtn = screen.getByRole('button', {
      name: /81 ta boshlang'ich reja kitoblarini yuklash/i,
    });
    expect(importBtn).toBeInTheDocument();

    await user.click(importBtn);

    await waitFor(() => {
      expect(
        fetchSpy.mock.calls.some(
          ([u, opts]) =>
            String(u).endsWith('/shelves/bulk-import') &&
            (opts?.method || 'GET').toUpperCase() === 'POST'
        )
      ).toBe(true);
    });

    expect(await screen.findByText(/Bosh sahifa va mutolaa statistikasi/i)).toBeInTheDocument();
  });

  it('3. Autentifikatsiya qilingan foydalanuvchi profili, +20 bet yozish, kunlik maqsad va Chiqish ishlaydi', async () => {
    const user = userEvent.setup({ delay: null });
    let currentBook = makeApiUserBook({ current_page: 40 });
    let currentUser = { ...MOCK_USER };
    let todayPages = 20;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();

      if (url.endsWith('/auth/me') && method === 'GET') return jsonResponse(currentUser);
      if (url.endsWith('/auth/me') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as { daily_page_goal: number };
        currentUser = { ...currentUser, daily_page_goal: body.daily_page_goal };
        return jsonResponse(currentUser);
      }
      if (url.endsWith('/auth/logout') && method === 'POST') {
        return jsonResponse({ status: 'ok' });
      }
      if (url.endsWith('/shelves') && method === 'GET') return jsonResponse([currentBook]);
      if (url.endsWith('/shelves/logs')) return jsonResponse([]);
      if (url.includes('/analytics/summary')) {
        return jsonResponse(
          makeAnalyticsSummary({
            today_pages: todayPages,
            daily_goal: currentUser.daily_page_goal,
            current_streak: 5,
          })
        );
      }
      if (url.includes('/log-pages') && method === 'POST') {
        currentBook = { ...currentBook, current_page: 60 };
        todayPages = 40;
        return jsonResponse({
          user_book_id: currentBook.id,
          current_page: 60,
          total_pages: 254,
          today_pages: 40,
          daily_goal: currentUser.daily_page_goal,
          goal_reached: true,
          current_streak: 5,
          user_book: currentBook,
          log: {
            id: 'log-new',
            user_book_id: currentBook.id,
            book_id: currentBook.book_id,
            book_title: currentBook.book.title,
            log_date: getLocalDateString(),
            pages_read: 20,
            format: 'paper',
            duration_minutes: null,
            created_at: new Date().toISOString(),
          },
        });
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();

    // User profile and stats visible in TopBar
    expect(await screen.findByText('Otabek Haydarov')).toBeInTheDocument();
    expect(screen.getByText('Bugun: 20 / 20 bet')).toBeInTheDocument();
    expect(screen.getByText('🔥 5 kun')).toBeInTheDocument();

    // Click +20 bet on active reading card
    const card = screen
      .getByRole('heading', { level: 3, name: /Qissasi Rabg'uziy \(1-qism\)/i })
      .closest('article')!;
    await user.click(within(card).getByRole('button', { name: /20 bet/i }));
    expect(await within(card).findByText('(60 / 254 bet)')).toBeInTheDocument();

    // Update daily page goal via PATCH /auth/me
    await user.click(screen.getByTitle(/Kunlik mutolaa maqsadini o'zgartirish/i));
    const goalDialog = screen.getByRole('dialog');
    await user.click(within(goalDialog).getByRole('button', { name: '30 bet/kun' }));
    await user.click(within(goalDialog).getByRole('button', { name: 'Saqlash' }));
    expect(await screen.findByText('Bugun: 40 / 30 bet')).toBeInTheDocument();

    // Logout button returns user to LoginPage
    await user.click(screen.getByRole('button', { name: /Chiqish/i }));
    expect(await screen.findByRole('heading', { name: /Google orqali kirish/i })).toBeInTheDocument();

    // Ensure zero JWTs or library data were stored in browser storage
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('4. Himoyalangan endpoint 401 qaytarganda avtomatik LoginPage sahifasiga qaytaradi', async () => {
    const user = userEvent.setup({ delay: null });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();

      if (url.endsWith('/auth/me') && method === 'GET') return jsonResponse(MOCK_USER);
      if (url.endsWith('/shelves') && method === 'GET') return jsonResponse([makeApiUserBook()]);
      if (url.endsWith('/shelves/logs')) return jsonResponse([]);
      if (url.includes('/analytics/summary')) return jsonResponse(makeAnalyticsSummary());
      if (url.includes('/log-pages') && method === 'POST') {
        return jsonResponse({ detail: 'Sessiya muddati tugagan.' }, 401);
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();

    const card = (
      await screen.findByRole('heading', { level: 3, name: /Qissasi Rabg'uziy \(1-qism\)/i })
    ).closest('article')!;
    await user.click(within(card).getByRole('button', { name: /20 bet/i }));

    expect(await screen.findByRole('heading', { name: /Google orqali kirish/i })).toBeInTheDocument();
  });
});
