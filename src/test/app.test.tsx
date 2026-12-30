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
      if (url.endsWith('/auth/me') || url.includes('/bootstrap')) {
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
      expect.stringContaining('/bootstrap'),
      expect.objectContaining({ credentials: 'include' })
    );
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('2. 0 ta kitobli yangi foydalanuvchiga onboarding tanlovlarini ko‘rsatadi va AI Mutolaa Rejasiga o‘tkazadi', async () => {
    const user = userEvent.setup({ delay: null });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);

      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: MOCK_USER,
          shelves: [],
          logs: [],
          summary: makeAnalyticsSummary({ today_pages: 0, current_streak: 0 }),
        });
      }
      if (url.includes('/ai/reading-plan/quota')) {
        return jsonResponse({
          daily_limit: 3,
          used_today: 0,
          remaining_today: 3,
          is_unlimited: false,
        });
      }
      if (url.includes('/ai/reading-plan/history')) {
        return jsonResponse([]);
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();

    expect(
      await screen.findByRole('button', { name: /O'z javonimni noldan boshlash/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /81 ta boshlang'ich reja/i })
    ).not.toBeInTheDocument();

    const aiPlanBtn = screen.getByRole('button', {
      name: /AI yordamida shaxsiy reja tuzish/i,
    });
    expect(aiPlanBtn).toBeInTheDocument();

    await user.click(aiPlanBtn);

    expect(await screen.findByRole('heading', { name: /AI Mutolaa Rejasi/i })).toBeInTheDocument();
  });

  it('3. Autentifikatsiya qilingan foydalanuvchi profili, +20 bet yozish, kunlik maqsad va Chiqish ishlaydi', async () => {
    const user = userEvent.setup({ delay: null });
    let currentBook = makeApiUserBook({ current_page: 40 });
    let currentUser = { ...MOCK_USER };
    let todayPages = 20;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();

      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: currentUser,
          shelves: [currentBook],
          logs: [],
          summary: makeAnalyticsSummary({
            today_pages: todayPages,
            daily_goal: currentUser.daily_page_goal,
            current_streak: 5,
          }),
        });
      }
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

      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: MOCK_USER,
          shelves: [makeApiUserBook()],
          logs: [],
          summary: makeAnalyticsSummary(),
        });
      }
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

  it('5. Admin Panel faqat admin foydalanuvchiga ko‘rinadi va barcha 5 ta o‘zbekcha bo‘lim ishlaydi', async () => {
    const user = userEvent.setup({ delay: null });

    // 5a. Regular user does NOT see Admin Panel navigation
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: MOCK_USER,
          shelves: [makeApiUserBook()],
          logs: [],
          summary: makeAnalyticsSummary(),
        });
      }
      return jsonResponse({}, 404);
    });

    const { unmount } = renderWithOAuth();
    expect(await screen.findByText('Otabek Haydarov')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Admin Panel/i })).not.toBeInTheDocument();
    unmount();
    vi.restoreAllMocks();

    // 5b. Admin user sees Admin Panel and can switch across all tabs + edit full book details
    const adminUser = { ...MOCK_USER, role: 'admin' as const, is_active: true };
    let adminBookPatchBody: Record<string, unknown> | null = null;
    let adminCatalogBook = {
      id: 'cat-pending-1',
      title: 'Yangi Kutilayotgan Kitob',
      authors: [{ id: 'a-9', name: 'Test Muallif', role: 'author' }],
      genres: [{ slug: 'tarix', name_uz: 'Tarix', is_primary: true }],
      isbn_13: null,
      google_books_id: null,
      default_pages: 310,
      language: 'uz',
      published_year: 2024 as number | null,
      difficulty: 'medium',
      description: null as string | null,
      cover_url: null as string | null,
      cover_source: 'none',
      verification_status: 'pending',
      readers_count: 1,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: adminUser,
          shelves: [makeApiUserBook()],
          logs: [],
          summary: makeAnalyticsSummary(),
        });
      }
      if (url.endsWith('/genres')) {
        return jsonResponse([
          { slug: 'tarix', name_uz: 'Tarix' },
          { slug: 'ozbek-adabiyoti', name_uz: "O'zbek adabiyoti" },
        ]);
      }
      if (url.endsWith('/admin/overview')) {
        return jsonResponse({
          total_users: 4,
          active_sessions: 2,
          books_by_status: { verified: 80, pending: 3, rejected: 1 },
          unresolved_errors_24h: 1,
          total_errors_24h: 2,
        });
      }
      if (url.includes('/admin/books/cat-pending-1') && method === 'PATCH') {
        adminBookPatchBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        adminCatalogBook = {
          ...adminCatalogBook,
          title: String(adminBookPatchBody.title ?? adminCatalogBook.title),
          authors: Array.isArray(adminBookPatchBody.author_names)
            ? (adminBookPatchBody.author_names as string[]).map((name, i) => ({
                id: `a-edit-${i}`,
                name,
                role: i === 0 ? 'author' : 'co_author',
              }))
            : adminCatalogBook.authors,
          genres: Array.isArray(adminBookPatchBody.genre_names)
            ? (adminBookPatchBody.genre_names as string[]).map((name_uz, i) => ({
                slug: `g-edit-${i}`,
                name_uz,
                is_primary: i === 0,
              }))
            : adminCatalogBook.genres,
          cover_url: (adminBookPatchBody.cover_url as string | null) ?? adminCatalogBook.cover_url,
          published_year:
            (adminBookPatchBody.published_year as number | null) ?? adminCatalogBook.published_year,
        };
        return jsonResponse(adminCatalogBook);
      }
      if (url.includes('/admin/books')) {
        return jsonResponse({
          items: [adminCatalogBook],
          total: 1,
          page: 1,
          page_size: 25,
        });
      }
      if (url.includes('/admin/users')) {
        return jsonResponse([
          {
            id: adminUser.id,
            email: adminUser.email,
            full_name: adminUser.full_name,
            avatar_url: adminUser.avatar_url,
            role: 'admin',
            is_active: true,
            daily_page_goal: 20,
            books_count: 80,
            active_sessions_count: 1,
            created_at: new Date().toISOString(),
            last_login_at: new Date().toISOString(),
          },
        ]);
      }
      if (url.includes('/admin/sessions')) {
        return jsonResponse([
          {
            id: 'sess-1',
            user_id: adminUser.id,
            user_email: adminUser.email,
            user_full_name: adminUser.full_name,
            ip_address: '127.0.0.1',
            user_agent: 'Chrome',
            device_label: 'Chrome · Windows',
            created_at: new Date().toISOString(),
            last_seen_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 86400000).toISOString(),
            revoked_at: null,
            is_current: true,
          },
        ]);
      }
      if (url.includes('/admin/requests')) {
        return jsonResponse([
          {
            id: 'req-log-1',
            request_id: 'req-aaa11111',
            user_id: adminUser.id,
            user_email: adminUser.email,
            user_name: adminUser.full_name,
            method: 'POST',
            path: '/api/v1/shelves/ub-1/log-pages',
            query_params: null,
            request_summary: { pages_read: 20, format: 'paper' },
            status_code: 200,
            duration_ms: 35,
            ip_address: '127.0.0.1',
            user_agent: 'Chrome',
            created_at: new Date().toISOString(),
          },
          {
            id: 'req-log-2',
            request_id: 'req-bbb22222',
            user_id: null,
            user_email: null,
            user_name: null,
            method: 'GET',
            path: '/api/v1/books/search',
            query_params: 'q=otkan',
            request_summary: null,
            status_code: 200,
            duration_ms: 18,
            ip_address: '10.0.0.5',
            user_agent: 'Safari',
            created_at: new Date().toISOString(),
          },
        ]);
      }
      if (url.includes('/admin/errors')) {
        return jsonResponse([
          {
            id: 'err-1',
            request_id: 'req-12345678',
            user_id: adminUser.id,
            user_email: adminUser.email,
            user_name: adminUser.full_name,
            method: 'POST',
            path: '/api/v1/shelves/123/log-pages',
            query_params: 'source=card',
            request_summary: { pages_read: 20 },
            status_code: 500,
            error_type: 'RuntimeError',
            message: 'Test xatoligi',
            stack_trace: 'Traceback...',
            ip_address: '127.0.0.1',
            user_agent: 'Chrome',
            duration_ms: 42,
            resolved: false,
            created_at: new Date().toISOString(),
          },
        ]);
      }
      if (url.includes('/admin/audit-logs')) {
        return jsonResponse([
          {
            id: 'aud-1',
            admin_user_id: adminUser.id,
            admin_email: adminUser.email,
            admin_name: adminUser.full_name,
            action: 'update_book',
            target_type: 'book',
            target_id: 'cat-pending-1',
            details: { verification_status: { from: 'pending', to: 'verified' } },
            created_at: new Date().toISOString(),
          },
        ]);
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();
    const adminNavBtns = await screen.findAllByRole('button', { name: /Admin Panel/i });
    await user.click(adminNavBtns[0]);

    expect(await screen.findByRole('heading', { name: /Admin Panel/i })).toBeInTheDocument();
    expect(await screen.findByText('Global katalog moderatsiya holati')).toBeInTheDocument();

    // Tab 2: Kitoblar moderatsiyasi + Full Book Details Editor Modal
    await user.click(screen.getByRole('tab', { name: /Kitoblar moderatsiyasi/i }));
    expect(await screen.findByText('Yangi Kutilayotgan Kitob')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Tasdiqlash/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Rad etish/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Tahrirlash/i }));
    const editDialog = await screen.findByRole('dialog');
    const authorsInput = within(editDialog).getByLabelText(/Muallif\(lar\)/i);
    await user.clear(authorsInput);
    await user.type(authorsInput, 'Abdulla Qodiriy');
    await user.selectOptions(within(editDialog).getByLabelText(/Asosiy janr/i), "O'zbek adabiyoti");
    const coverInput = within(editDialog).getByLabelText(/Muqova rasmi/i);
    await user.type(coverInput, 'https://example.com/new-cover.jpg');
    const yearInput = within(editDialog).getByLabelText(/Nashr yili/i);
    await user.clear(yearInput);
    await user.type(yearInput, '2025');
    await user.click(within(editDialog).getByRole('button', { name: /Saqlash/i }));

    await waitFor(() => {
      expect(adminBookPatchBody).toMatchObject({
        author_names: ['Abdulla Qodiriy'],
        genre_names: ["O'zbek adabiyoti"],
        cover_url: 'https://example.com/new-cover.jpg',
        published_year: 2025,
      });
    });
    expect(await screen.findByText(/Abdulla Qodiriy/i)).toBeInTheDocument();

    // Tab 3: Foydalanuvchilar
    await user.click(screen.getByRole('tab', { name: /Foydalanuvchilar/i }));
    expect(await screen.findByText(adminUser.email)).toBeInTheDocument();

    // Tab 4: Sessiyalar
    await user.click(screen.getByRole('tab', { name: /Sessiyalar/i }));
    expect(await screen.findByText('Chrome · Windows')).toBeInTheDocument();

    // Tab 5: Foydalanuvchi so'rovlari
    await user.click(screen.getByRole('tab', { name: /Foydalanuvchi so'rovlari/i }));
    expect(await screen.findByText('/api/v1/shelves/ub-1/log-pages')).toBeInTheDocument();
    expect(
      screen.getByText(`${adminUser.full_name} (${adminUser.email})`)
    ).toBeInTheDocument();
    expect(screen.getByText(/Anonim \/ Tizim · 10\.0\.0\.5/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /CSV yuklab olish/i })).toBeInTheDocument();

    // Tab 6: Xatoliklar & Loglar
    await user.click(screen.getByRole('tab', { name: /Xatoliklar & Loglar/i }));
    expect(await screen.findByRole('button', { name: /CSV yuklab olish/i })).toBeInTheDocument();
    expect(
      screen.getByText(`${adminUser.full_name} (${adminUser.email})`)
    ).toBeInTheDocument();
    expect(await screen.findByText(/Audit tarixi/i)).toBeInTheDocument();
  });

  it('6. Hozir o‘qiyotganlarimdan +20 bet bosib Bosh sahifaga o‘tganda barcha 4 KPI karta (0.1% aniqlikda) F5 siz darhol yangilanadi', async () => {
    const user = userEvent.setup({ delay: null });
    const q1Book = makeApiUserBook({ current_page: 144, total_pages: 254, quarter: 'Q1' });
    const initialSummary = makeAnalyticsSummary({
      completed_count: 0,
      completed_by_format: { paper: 0, audio: 0, ebook: 0 },
      total_pages_read: 194,
      logged_pages_last_14_days: 194,
      today_pages: 10,
      daily_goal: 20,
      current_streak: 4,
      avg_pages_per_day: 13.9,
      yearly_plan_read_pages: 194,
      yearly_plan_total_pages: 7469,
      yearly_plan_book_count: 24,
      yearly_plan_percent: 2.6,
    });
    const updatedSummary = makeAnalyticsSummary({
      completed_count: 0,
      completed_by_format: { paper: 0, audio: 0, ebook: 0 },
      total_pages_read: 214,
      logged_pages_last_14_days: 214,
      today_pages: 30,
      daily_goal: 20,
      current_streak: 5,
      avg_pages_per_day: 15.3,
      yearly_plan_read_pages: 214,
      yearly_plan_total_pages: 7469,
      yearly_plan_book_count: 24,
      yearly_plan_percent: 2.9,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();

      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: MOCK_USER,
          shelves: [q1Book],
          logs: [],
          summary: initialSummary,
        });
      }
      if (url.includes('/log-pages') && method === 'POST') {
        const updatedBook = { ...q1Book, current_page: 164 };
        return jsonResponse({
          user_book_id: updatedBook.id,
          current_page: 164,
          total_pages: 254,
          today_pages: 30,
          daily_goal: 20,
          goal_reached: true,
          current_streak: 5,
          user_book: updatedBook,
          log: {
            id: 'log-rt-1',
            user_book_id: updatedBook.id,
            book_id: updatedBook.book_id,
            book_title: updatedBook.book.title,
            log_date: getLocalDateString(),
            pages_read: 20,
            format: 'paper',
            duration_minutes: null,
            created_at: new Date().toISOString(),
          },
          summary: updatedSummary,
        });
      }
      if (url.includes('/analytics/summary')) {
        return jsonResponse(updatedSummary);
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();

    // Verify initial KPIs on Dashboard (2.6%)
    const initialKpis = await screen.findByRole('region', { name: /Asosiy ko'rsatkichlar/i });
    expect(within(initialKpis).getByText('2.6%')).toBeInTheDocument();
    expect(within(initialKpis).getByText('+194')).toBeInTheDocument();
    expect(within(initialKpis).getByText('13.9')).toBeInTheDocument();

    // Navigate to ReadingShelf ("Hozir o'qiyotganlarim") and click +20 bet
    const readingNavBtns = screen.getAllByRole('button', { name: /Hozir o'qiyotganlarim/i });
    await user.click(readingNavBtns[0]);

    const card = (
      await screen.findByRole('heading', { level: 3, name: /Qissasi Rabg'uziy \(1-qism\)/i })
    ).closest('article')!;
    await user.click(within(card).getByRole('button', { name: /20 bet/i }));
    expect(await within(card).findByText('(164 / 254 bet)')).toBeInTheDocument();

    // Switch back to Dashboard ("Bosh sahifa & Statistika") without page reload
    const dashboardNavBtns = screen.getAllByRole('button', { name: /Bosh sahifa & Statistika/i });
    await user.click(dashboardNavBtns[0]);

    const updatedKpis = await screen.findByRole('region', { name: /Asosiy ko'rsatkichlar/i });
    expect(within(updatedKpis).getByText('0')).toBeInTheDocument();
    expect(within(updatedKpis).getAllByText('214').length).toBeGreaterThanOrEqual(2);
    expect(within(updatedKpis).getByText('+214')).toBeInTheDocument();
    expect(within(updatedKpis).getByText('15.3')).toBeInTheDocument();
    expect(within(updatedKpis).getByText('5')).toBeInTheDocument();
    expect(within(updatedKpis).getByText('2.9%')).toBeInTheDocument();
  });

  it('7. O‘qilgan va rereadOnPaper=true bo‘lgan kitob Zaxira javoni -> Qog‘ozda qayta o‘qish bo‘limida ko‘rinadi va Qog‘ozda boshlash ishlaydi', async () => {
    const user = userEvent.setup({ delay: null });
    let otkanKunlar = makeApiUserBook({
      id: 'ub-otkan',
      book_id: 'book-otkan',
      status: 'completed',
      format: 'audio',
      track: null,
      quarter: null,
      reserve_category: null,
      total_pages: 416,
      current_page: 416,
      reread_on_paper: true,
      book: {
        id: 'book-otkan',
        title: "O'tkan kunlar",
        authors: [{ id: 'a-q', name: 'Abdulla Qodiriy', role: 'author' }],
        genres: [{ slug: 'ozbek-adabiyoti', name_uz: "O'zbek adabiyoti", is_primary: true }],
        default_pages: 416,
        difficulty: 'medium',
        cover_url: null,
        verification_status: 'verified',
      },
    });
    const muqaddima = makeApiUserBook({
      id: 'ub-muq',
      book_id: 'book-muq',
      status: 'reserve',
      format: 'paper',
      track: null,
      quarter: null,
      reserve_category: 'year2',
      total_pages: 500,
      current_page: 0,
      reread_on_paper: false,
      book: {
        id: 'book-muq',
        title: 'Muqaddima',
        authors: [{ id: 'a-i', name: 'Ibn Xaldun', role: 'author' }],
        genres: [{ slug: 'tarix', name_uz: 'Tarix', is_primary: true }],
        default_pages: 500,
        difficulty: 'heavy',
        cover_url: null,
        verification_status: 'verified',
      },
    });

    let lastPatchBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();

      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: MOCK_USER,
          shelves: [otkanKunlar, muqaddima],
          logs: [],
          summary: makeAnalyticsSummary(),
        });
      }
      if (url.endsWith('/shelves/ub-otkan') && method === 'PATCH') {
        lastPatchBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        otkanKunlar = {
          ...otkanKunlar,
          status: String(lastPatchBody.status ?? otkanKunlar.status),
          format: String(lastPatchBody.format ?? otkanKunlar.format),
          current_page: Number(lastPatchBody.current_page ?? otkanKunlar.current_page),
          reread_on_paper: Boolean(lastPatchBody.reread_on_paper ?? otkanKunlar.reread_on_paper),
          quarter: (lastPatchBody.quarter as string | null) ?? otkanKunlar.quarter,
        };
        return jsonResponse(otkanKunlar);
      }
      if (url.includes('/analytics/summary')) {
        return jsonResponse(makeAnalyticsSummary());
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();

    // Reserve nav item badge reflects 1 reserve + 1 completed rereadOnPaper = 2 (no double-counting)
    const reserveNavBtns = await screen.findAllByRole('button', { name: /Zaxira javoni/i });
    expect(within(reserveNavBtns[0]).getByText('2')).toBeInTheDocument();

    // Open ReserveShelf -> click "Qog'ozda qayta o'qish" tab (badge 1)
    await user.click(reserveNavBtns[0]);
    const rereadTab = await screen.findByRole('tab', { name: /Qog'ozda qayta o'qish/i });
    expect(within(rereadTab).getByText('1')).toBeInTheDocument();
    await user.click(rereadTab);

    // O'tkan kunlar appears immediately under Qog'ozda qayta o'qish
    const otkanCard = (
      await screen.findByRole('heading', { level: 3, name: /O'tkan kunlar/i })
    ).closest('article')!;
    const startPaperBtn = within(otkanCard).getByRole('button', { name: /Qog'ozda boshlash/i });
    await user.click(startPaperBtn);

    await waitFor(() => {
      expect(lastPatchBody).toMatchObject({
        status: 'reading',
        format: 'paper',
        current_page: 0,
        reread_on_paper: true,
      });
    });

    // Switch to Hozir o'qiyotganlarim -> O'tkan kunlar is now active in paper format at 0 / 416 bet
    const readingNavBtns = screen.getAllByRole('button', { name: /Hozir o'qiyotganlarim/i });
    await user.click(readingNavBtns[0]);
    expect(await screen.findByText('(0 / 416 bet)')).toBeInTheDocument();
  });

  it('8. Zaxira javonidagi 4-bo‘lim (Parallel) ham parallel toifali zaxira, ham parallel track kitoblarini ko‘rsatadi', async () => {
    const user = userEvent.setup({ delay: null });
    let parallelReserve = makeApiUserBook({
      id: 'ub-par-res',
      book_id: 'book-par-res',
      status: 'reserve',
      format: 'paper',
      track: 'parallel',
      quarter: null,
      reserve_category: 'parallel',
      total_pages: 320,
      current_page: 0,
      reread_on_paper: false,
      book: {
        id: 'book-par-res',
        title: 'Parallel Zaxira Kitobi',
        authors: [{ id: 'a-p1', name: 'Test Muallif', role: 'author' }],
        genres: [{ slug: 'tarix', name_uz: 'Tarix', is_primary: true }],
        default_pages: 320,
        difficulty: 'medium',
        cover_url: null,
        verification_status: 'verified',
      },
    });
    const parallelReading = makeApiUserBook({
      id: 'ub-par-read',
      book_id: 'book-par-read',
      status: 'reading',
      format: 'paper',
      track: 'parallel',
      quarter: 'Q1',
      reserve_category: null,
      total_pages: 600,
      current_page: 254,
      reread_on_paper: false,
      book: {
        id: 'book-par-read',
        title: 'Tarixi Muhammadiy',
        authors: [{ id: 'a-p2', name: "Alixonto'ra Sog'uniy", role: 'author' }],
        genres: [{ slug: 'diniy-tarixiy', name_uz: 'Diniy-tarixiy', is_primary: true }],
        default_pages: 600,
        difficulty: 'heavy',
        cover_url: null,
        verification_status: 'verified',
      },
    });
    const freeTimeBook = makeApiUserBook({
      id: 'ub-free',
      book_id: 'book-free',
      status: 'reserve',
      format: 'paper',
      track: 'parallel',
      quarter: null,
      reserve_category: 'free_time',
      total_pages: 450,
      current_page: 0,
      reread_on_paper: false,
      book: {
        id: 'book-free',
        title: 'Odamiylik mulki',
        authors: [{ id: 'a-p3', name: 'Tohir Malik', role: 'author' }],
        genres: [{ slug: 'diniy-marifiy', name_uz: "Diniy-ma'rifiy", is_primary: true }],
        default_pages: 450,
        difficulty: 'medium',
        cover_url: null,
        verification_status: 'verified',
      },
    });

    let lastPatchBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();

      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: MOCK_USER,
          shelves: [parallelReserve, parallelReading, freeTimeBook],
          logs: [],
          summary: makeAnalyticsSummary(),
        });
      }
      if (url.endsWith('/shelves/ub-par-res') && method === 'PATCH') {
        lastPatchBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        parallelReserve = {
          ...parallelReserve,
          status: String(lastPatchBody.status ?? parallelReserve.status),
          track: String(lastPatchBody.track ?? parallelReserve.track),
          reserve_category: null,
        };
        return jsonResponse(parallelReserve);
      }
      if (url.includes('/analytics/summary')) {
        return jsonResponse(makeAnalyticsSummary());
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();

    // Total reserve badge = 3 (1 free_time + 2 parallel, zero double-counting)
    const reserveNavBtns = await screen.findAllByRole('button', { name: /Zaxira javoni/i });
    expect(within(reserveNavBtns[0]).getByText('3')).toBeInTheDocument();

    await user.click(reserveNavBtns[0]);
    const freeTab = await screen.findByRole('tab', { name: /Bo'sh vaqt/i });
    expect(within(freeTab).getByText('1')).toBeInTheDocument();

    const parallelTab = screen.getByRole('tab', { name: /Parallel/i });
    expect(within(parallelTab).getByText('2')).toBeInTheDocument();
    await user.click(parallelTab);

    expect(await screen.findByRole('heading', { level: 3, name: 'Tarixi Muhammadiy' })).toBeInTheDocument();
    const parResCard = screen
      .getByRole('heading', { level: 3, name: 'Parallel Zaxira Kitobi' })
      .closest('article')!;
    await user.click(within(parResCard).getByRole('button', { name: /Parallel boshlash/i }));

    await waitFor(() => {
      expect(lastPatchBody).toMatchObject({
        status: 'reading',
        track: 'parallel',
      });
    });
  });

  it('9. UZ / EN til almashtirgichi Login, Dashboard, Javonlar, Modal va Admin Panel bo‘ylab bir zumda ishlaydi va foydalanuvchi ma‘lumotlarini o‘zgartirmaydi', async () => {
    const user = userEvent.setup({ delay: null });

    // 9a. Unauthenticated LoginPage: defaults to UZ, switches to EN and persists only lang key
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/bootstrap') || url.endsWith('/auth/me')) {
        return jsonResponse({ detail: 'Unauthorized' }, 401);
      }
      return jsonResponse({}, 404);
    });

    const { unmount } = renderWithOAuth();
    expect(await screen.findByRole('heading', { name: /Google orqali kirish/i })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('uz');
    expect(document.title).toBe('Shaxsiy Kutubxona');
    expect(localStorage.length).toBe(0);

    await user.click(screen.getByRole('button', { name: /^EN$/i }));
    expect(await screen.findByRole('heading', { name: /Sign in with Google/i })).toBeInTheDocument();
    expect(
      screen.getByText(/Sign-in is restricted to verified Gmail accounts/i)
    ).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('Personal Library');
    expect(localStorage.getItem('shaxsiy_kutubxona_lang')).toBe('en');
    expect(localStorage.length).toBe(1);

    unmount();
    vi.restoreAllMocks();

    // 9b. Authenticated Admin view loads with persisted EN, translates UI & dynamic genre.name_en,
    // keeps user-authored title/author/notes/quotes intact, and switches back to UZ without reload
    const adminUser = { ...MOCK_USER, role: 'admin' as const, is_active: true };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: adminUser,
          shelves: [makeApiUserBook()],
          logs: [],
          summary: makeAnalyticsSummary(),
        });
      }
      if (url.endsWith('/admin/overview')) {
        return jsonResponse({
          total_users: 2,
          active_sessions: 1,
          books_by_status: { verified: 80, pending: 1, rejected: 0 },
          unresolved_errors_24h: 0,
          total_errors_24h: 0,
        });
      }
      if (url.includes('/genres')) {
        return jsonResponse([]);
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();

    // Dashboard & TopBar in English
    expect(await screen.findByText(/Dashboard & Reading Analytics/i)).toBeInTheDocument();
    expect(screen.getByText('Today: 20 / 20 p.')).toBeInTheDocument();
    expect(screen.getByText('Completed Books')).toBeInTheDocument();
    expect(screen.getByText('Total Pages Read')).toBeInTheDocument();
    expect(screen.getByText('Daily Average Pace')).toBeInTheDocument();
    expect(screen.getByText('Yearly Plan Progress')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sign Out/i })).toBeInTheDocument();

    // Dynamic genre uses genre.name_en ("Religious History"), while title & author stay untouched
    expect(screen.getAllByText('Religious History').length).toBeGreaterThan(0);
    expect(
      screen.getByRole('heading', { level: 3, name: "Qissasi Rabg'uziy (1-qism)" })
    ).toBeInTheDocument();
    expect(screen.getByText("Nosiriddin Rabg'uziy")).toBeInTheDocument();

    // Open Book Detail Drawer -> personal notes & quote remain untouched
    await user.click(screen.getByRole('heading', { level: 3, name: "Qissasi Rabg'uziy (1-qism)" }));
    expect(await screen.findByDisplayValue('Muhim asar')).toBeInTheDocument();
    expect(screen.getByText(/Ilm eng oliy boylikdir\./i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Close drawer/i }));

    // Open Add Book modal in English
    await user.click(screen.getByRole('button', { name: /Add Book/i }));
    expect(await screen.findByRole('heading', { name: /Add New Book/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Close modal/i }));

    // Open Admin Panel in English
    const adminNavBtns = screen.getAllByRole('button', { name: /Admin Panel/i });
    await user.click(adminNavBtns[0]);
    expect(await screen.findByRole('tab', { name: /Catalog Moderation/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /User Requests/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Errors & Logs/i })).toBeInTheDocument();

    // Toggle back to UZ in TopBar -> instant switch without reload
    await user.click(screen.getByRole('button', { name: /^UZ$/i }));
    expect(await screen.findByRole('tab', { name: /Kitoblar moderatsiyasi/i })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('uz');
    expect(document.title).toBe('Shaxsiy Kutubxona');
    expect(localStorage.getItem('shaxsiy_kutubxona_lang')).toBe('uz');
  });

  it('10. Reels Studio faqat super_admin uchun ko‘rinadi va video yaratish + Instagram nashr oqimi ishlaydi', async () => {
    const user = userEvent.setup({ delay: null });

    // 10a. Regular admin sees Admin Panel but NOT Reels Studio
    const regularAdmin = { ...MOCK_USER, role: 'admin' as const, is_active: true };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: regularAdmin,
          shelves: [makeApiUserBook()],
          logs: [],
          summary: makeAnalyticsSummary(),
        });
      }
      return jsonResponse({}, 404);
    });

    const { unmount } = renderWithOAuth();
    expect(await screen.findByText('Otabek Haydarov')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Admin Panel/i }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Reels Studio/i })).not.toBeInTheDocument();
    unmount();
    vi.restoreAllMocks();

    // 10b. Super admin sees BOTH Admin Panel and Reels Studio and can generate & publish a Reel
    const superAdmin = {
      ...MOCK_USER,
      email: 'nlidernomerr1@gmail.com',
      role: 'super_admin' as const,
      is_active: true,
    };
    const readyJob = {
      id: 'reel-job-1',
      job_id: 'reel-job-1',
      user_id: superAdmin.id,
      book_title: "O'tkan kunlar",
      author: 'Abdulla Qodiriy',
      quote: 'Ilm eng oliy boylikdir.',
      caption: '“Ilm eng oliy boylikdir.”\n\n#kitob #mutolaa',
      status: 'ready',
      video_url: 'https://example.supabase.co/storage/v1/object/public/reels/reel-job-1.mp4',
      ig_media_id: null as string | null,
      error_message: null as string | null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: superAdmin,
          shelves: [makeApiUserBook()],
          logs: [],
          summary: makeAnalyticsSummary(),
        });
      }
      if (url.includes('/reels/jobs') && method === 'GET' && !url.includes('/reel-job-')) {
        return jsonResponse([readyJob]);
      }
      if (url.endsWith('/reels/upload') && method === 'POST') {
        return jsonResponse({
          job_id: 'reel-job-uploaded',
          status: 'ready',
          video_url:
            'https://example.supabase.co/storage/v1/object/public/reels/reel-job-uploaded.mp4',
        });
      }
      if (url.endsWith('/reels/jobs/reel-job-uploaded/publish') && method === 'POST') {
        return jsonResponse({ status: 'published', ig_media_id: '17999888777666' });
      }
      if (url.endsWith('/reels/jobs/reel-job-uploaded/publish-telegram') && method === 'POST') {
        return jsonResponse({ status: 'published_telegram', tg_message_id: '554433' });
      }
      return jsonResponse({}, 404);
    });

    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:mock-local-reel');
    URL.revokeObjectURL = vi.fn();

    try {
      renderWithOAuth();
      expect(await screen.findAllByRole('button', { name: /Admin Panel/i })).not.toHaveLength(0);
      const reelsBtns = screen.getAllByRole('button', { name: /Reels Studio/i });
      expect(reelsBtns.length).toBeGreaterThan(0);

      await user.click(reelsBtns[0]);
      expect(await screen.findByRole('heading', { name: /Reels Studio/i })).toBeInTheDocument();

      // Default tab is "Tayyor video yuklash (.mp4)" and second tab is "Sahifadan yaratish (FFmpeg)"
      const uploadTab = screen.getByRole('tab', { name: /Tayyor video yuklash/i });
      const generateTab = screen.getByRole('tab', { name: /Sahifadan yaratish/i });
      expect(uploadTab).toHaveAttribute('aria-selected', 'true');
      expect(generateTab).toHaveAttribute('aria-selected', 'false');

      // Optional Quote, Book Title, and Author fields exist in Upload Ready Video tab
      const uploadQuoteInput = screen.getByLabelText(/Iqtibos matni/i);
      await user.type(uploadQuoteInput, 'Ilm eng oliy boylik.');

      // Select an .mp4 file and upload via POST /api/reels/upload
      const videoInput = screen.getByLabelText(/Tayyor Reel videosi/i);
      const mp4File = new File(['\x00\x00\x00\x18ftypmp42'], 'ready-reel.mp4', {
        type: 'video/mp4',
      });
      await user.upload(videoInput, mp4File);
      expect(await screen.findByText(/ready-reel\.mp4/i)).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /^Yuklash$/i }));

      // Uploaded job becomes ready with Instagram, Telegram, and Both publish buttons
      expect(await screen.findByRole('button', { name: /Instagram'ga joylash/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Telegram'ga joylash/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Ikkalasiga ham joylash/i })).toBeInTheDocument();

      // Publish to Telegram first: verify compact Telegram HTML preview appears before confirming
      await user.click(screen.getByRole('button', { name: /Telegram'ga joylash/i }));
      expect(await screen.findByText(/Telegram ko'rinishi \(HTML format\)/i)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /Ha, joylash/i }));
      expect((await screen.findAllByText(/554433/)).length).toBeGreaterThanOrEqual(1);

      await user.click(screen.getByRole('button', { name: /Instagram'ga joylash/i }));
      await user.click(screen.getByRole('button', { name: /Ha, joylash/i }));
      expect((await screen.findAllByText(/17999888777666/)).length).toBeGreaterThanOrEqual(1);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it('11. AI Reja (Stage 4) 4-bosqichli ustasi ishlaydi, natijani ko‘rsatadi va javonga saqlaydi', async () => {
    const user = userEvent.setup();
    const mockPlan = {
      overview: 'Data Analytics va tarix bo‘yicha 1 yillik muvozanatli reja.',
      yearly_page_budget: 6600,
      quarters: {
        Q1: [
          {
            title: 'Designing Data-Intensive Applications',
            author: 'Martin Kleppmann',
            genre_slug: 'data-va-sport',
            estimated_pages: 420,
            difficulty: 'heavy',
            is_ai_addition: true,
            reason: 'Data Engineering poydevori uchun ideal kitob.',
          },
        ],
        Q2: [
          {
            title: 'Farengeyt 451',
            author: 'Ray Bradbury',
            genre_slug: 'ilmiy-fantastika',
            estimated_pages: 220,
            difficulty: 'easy',
            is_ai_addition: false,
            reason: 'Ilmiy-fantastika bilan muvozanat saqlash uchun.',
          },
        ],
        Q3: [],
        Q4: [],
      },
      reserve: { year2: [], paper_reread: [], free_time: [] },
      strategy_notes: ['Og‘ir kitobdan keyin yengil badiiy asarga o‘ting.'],
    };

    let appliedPayload: unknown = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: MOCK_USER,
          shelves: [makeApiUserBook()],
          logs: [],
          summary: makeAnalyticsSummary(),
        });
      }
      if (url.includes('/ai/reading-plan/quota') && method === 'GET') {
        return jsonResponse({
          daily_limit: 3,
          used_today: 0,
          remaining_today: 3,
          is_unlimited: false,
        });
      }
      if (url.includes('/ai/reading-plan/history') && method === 'GET') {
        return jsonResponse([]);
      }
      if (url.includes('/ai/reading-plan/generate') && method === 'POST') {
        return jsonResponse({
          plan_id: 'ai-plan-1',
          plan: mockPlan,
          model_used: 'gemini-2.5-flash',
          remaining_today: 2,
          is_unlimited: false,
          created_at: new Date().toISOString(),
        });
      }
      if (url.endsWith('/ai/reading-plan/ai-plan-1/apply') && method === 'POST') {
        appliedPayload = JSON.parse(String(init?.body || '{}'));
        return jsonResponse({
          applied_count: 1,
          skipped_count: 1,
          created_catalog_books: 1,
        });
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();
    expect(await screen.findByText('Otabek Haydarov')).toBeInTheDocument();

    const aiNavBtns = screen.getAllByRole('button', { name: /AI Reja/i });
    await user.click(aiNavBtns[0]);
    expect(await screen.findByRole('heading', { name: /AI Mutolaa Rejasi/i })).toBeInTheDocument();

    // Step 1 -> Step 2 -> Step 3 -> Step 4
    await user.type(screen.getByLabelText(/Kasbingiz/i), 'Data Analytics talabasi');
    await user.click(screen.getByRole('button', { name: /Keyingi qadam/i }));
    await user.click(screen.getByRole('button', { name: /Keyingi qadam/i }));
    await user.click(screen.getByRole('button', { name: /Keyingi qadam/i }));

    // Generate plan
    await user.click(screen.getByRole('button', { name: /AI Reja yaratish/i }));
    expect(
      await screen.findByText(/Designing Data-Intensive Applications/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/AI tavsiyasi/i)).toBeInTheDocument();

    // Uncheck "Farengeyt 451" and apply plan
    const farengeytCheckbox = screen.getByLabelText(/Farengeyt 451/i);
    await user.click(farengeytCheckbox);
    await user.click(screen.getByRole('button', { name: /Rejani javonimga saqlash/i }));

    expect(await screen.findByRole('button', { name: /O'qimoqchi bo'lganlarimga o'tish/i })).toBeInTheDocument();
    expect(appliedPayload).toEqual({
      mode: 'merge',
      excluded_titles: ['Farengeyt 451'],
    });
  });

  it('12. AI Suhbat (Stage 5): BookDetailDrawer -> AI bilan muhokama, spoyler himoyasi va SSE streaming ishlaydi', async () => {
    const user = userEvent.setup({ delay: null });
    const readingBook = makeApiUserBook({
      id: 'ub-chat-1',
      book_id: 'book-chat-1',
      status: 'reading',
      total_pages: 220,
      current_page: 80,
      book: {
        id: 'book-chat-1',
        title: "O'tkan kunlar",
        authors: [{ id: 'a-q', name: 'Abdulla Qodiriy', role: 'author' }],
        genres: [{ slug: 'ozbek-adabiyoti', name_uz: "O'zbek adabiyoti", name_en: 'Uzbek Literature', is_primary: true }],
        default_pages: 220,
        difficulty: 'medium',
        cover_url: null,
        verification_status: 'verified',
      },
    });

    const createdSession = {
      id: 'chat-sess-1',
      book_id: 'book-chat-1',
      title: "O'tkan kunlar",
      language: 'uz',
      book: {
        id: 'book-chat-1',
        title: "O'tkan kunlar",
        author: 'Abdulla Qodiriy',
        cover_url: null,
        shelf_status: 'reading',
        current_page: 80,
        total_pages: 220,
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    let createdForBookId: string | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: MOCK_USER,
          shelves: [readingBook],
          logs: [],
          summary: makeAnalyticsSummary(),
        });
      }
      if (url.includes('/ai/chat/quota') && method === 'GET') {
        return jsonResponse({
          daily_limit: 30,
          used_today: 0,
          remaining_today: 30,
          is_unlimited: false,
        });
      }
      if (url.includes('/ai/chat/sessions') && method === 'GET' && !url.includes('/messages')) {
        return jsonResponse(createdForBookId ? [createdSession] : []);
      }
      if (url.endsWith('/ai/chat/sessions') && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as { book_id?: string | null };
        createdForBookId = body.book_id ?? null;
        return jsonResponse(createdSession, 201);
      }
      if (url.endsWith('/ai/chat/sessions/chat-sess-1/messages') && method === 'GET') {
        return jsonResponse([]);
      }
      if (url.endsWith('/ai/chat/sessions/chat-sess-1/messages') && method === 'POST') {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode('data: {"type":"delta","text":"**80-betgacha** spoylersiz tahlil: "}\n\n')
            );
            controller.enqueue(
              encoder.encode('data: {"type":"delta","text":"Otabek obrazi chuqur ochiladi."}\n\n')
            );
            controller.enqueue(
              encoder.encode(
                'data: {"type":"done","message_id":"msg-ai-1","model_used":"gemini-3.5-flash-lite","remaining_today":29}\n\n'
              )
            );
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream',
            'X-Accel-Buffering': 'no',
          },
        });
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();
    expect(await screen.findByText('Otabek Haydarov')).toBeInTheDocument();

    // Open BookDetailDrawer by clicking book title on Dashboard
    await user.click(await screen.findByRole('heading', { level: 3, name: /O'tkan kunlar/i }));
    const discussBtn = await screen.findByRole('button', { name: /AI bilan muhokama/i });
    await user.click(discussBtn);

    // Verify AiChatPage opens pre-scoped to book-chat-1 with spoiler protection badge
    expect(await screen.findByText(/Spoyler himoyasi yoqilgan \(80\/220 bet\)/i)).toBeInTheDocument();
    expect(createdForBookId).toBe('book-chat-1');

    // Click quick-start prompt chip to stream SSE response
    await user.click(screen.getByRole('button', { name: /Hozirgi betimgacha qisqa xulosa/i }));
    expect(await screen.findByText(/Otabek obrazi chuqur ochiladi\./i)).toBeInTheDocument();
    expect(screen.getByText(/Bugun qolgan: 29\/30/i)).toBeInTheDocument();

    // Switch UZ -> EN and verify localized spoiler badge
    await user.click(screen.getByRole('button', { name: /^EN$/i }));
    expect(await screen.findByText(/Spoiler protection active \(80\/220 p\.\)/i)).toBeInTheDocument();
  });

  it('13. AI Suhbat: mid-stream reset eski chala matnni tozalaydi, xatolikda Qayta urinish tugmasi ishlaydi', async () => {
    const user = userEvent.setup({ delay: null });
    const generalSession = {
      id: 'chat-sess-retry',
      book_id: null,
      title: "Kutubxona bo'yicha suhbat",
      language: 'uz',
      book: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    let postAttempt = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: MOCK_USER,
          shelves: [makeApiUserBook()],
          logs: [],
          summary: makeAnalyticsSummary(),
        });
      }
      if (url.includes('/ai/chat/quota') && method === 'GET') {
        return jsonResponse({
          daily_limit: 30,
          used_today: 0,
          remaining_today: 30,
          is_unlimited: false,
        });
      }
      if (url.includes('/ai/chat/sessions') && method === 'GET' && !url.includes('/messages')) {
        return jsonResponse([generalSession]);
      }
      if (url.endsWith('/ai/chat/sessions/chat-sess-retry/messages') && method === 'GET') {
        return jsonResponse([]);
      }
      if (url.endsWith('/ai/chat/sessions/chat-sess-retry/messages') && method === 'POST') {
        postAttempt += 1;
        const encoder = new TextEncoder();
        if (postAttempt === 1) {
          // 1st attempt: partial chunk then error event -> partial text must disappear & Retry button appear
          const failStream = new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"type":"delta","text":"Chala uzilgan matn..."}\n\n'));
              controller.enqueue(
                encoder.encode(
                  'data: {"type":"error","detail":"AI serveri hozir biroz band. Iltimos, bir necha soniyadan so\'ng qayta urinib ko\'ring."}\n\n'
                )
              );
              controller.close();
            },
          });
          return new Response(failStream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }

        // 2nd attempt (Retry): partial chunk -> reset -> fresh fallback model response
        const resetStream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"type":"delta","text":"Eski chala qism"}\n\n'));
            controller.enqueue(encoder.encode('data: {"type":"reset"}\n\n'));
            controller.enqueue(encoder.encode('data: {"type":"delta","text":"Zaxira modeldan toza javob!"}\n\n'));
            controller.enqueue(
              encoder.encode(
                'data: {"type":"done","message_id":"msg-retry-ok","model_used":"gemini-3.1-flash-lite","remaining_today":29}\n\n'
              )
            );
            controller.close();
          },
        });
        return new Response(resetStream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();
    expect(await screen.findByText('Otabek Haydarov')).toBeInTheDocument();

    const chatNavBtns = screen.getAllByRole('button', { name: /AI Suhbat/i });
    await user.click(chatNavBtns[0]);

    // Trigger 1st attempt via quick chip
    await user.click(await screen.findByRole('button', { name: /Keyingi qaysi kitobni boshlay\?/i }));

    // Friendly error banner & Retry button appear; half-written bubble is NOT present
    expect(
      await screen.findByRole('button', { name: /Qayta urinish/i })
    ).toBeInTheDocument();
    expect(screen.queryByText(/Chala uzilgan matn/i)).not.toBeInTheDocument();

    // Click Retry -> reset clears "Eski chala qism" and shows only fallback response
    await user.click(screen.getByRole('button', { name: /Qayta urinish/i }));
    expect(await screen.findByText(/Zaxira modeldan toza javob!/i)).toBeInTheDocument();
    expect(screen.queryByText(/Eski chala qism/i)).not.toBeInTheDocument();
    expect(postAttempt).toBe(2);
  });

  it('14. Reels Studio: video uchun yozilgan iqtibos Iqtiboslarimga dublikatsiz avtomatik saqlanadi', async () => {
    const user = userEvent.setup({ delay: null });
    const superAdminUser = { ...MOCK_USER, role: 'super_admin' as const };
    const shelfBook = makeApiUserBook({
      id: 'ub-reel-quote-1',
      book_id: 'book-reel-quote-1',
      status: 'reading',
      total_pages: 380,
      current_page: 50,
      quotes: [],
      book: {
        id: 'book-reel-quote-1',
        title: "O'tkan kunlar",
        authors: [{ id: 'a-q', name: 'Abdulla Qodiriy', role: 'author' }],
        genres: [{ slug: 'ozbek-adabiyoti', name_uz: "O'zbek adabiyoti", is_primary: true }],
        default_pages: 380,
        difficulty: 'medium',
        cover_url: null,
        verification_status: 'verified',
      },
    });

    const savedQuotes: Array<{
      id: string;
      user_book_id: string;
      content: string;
      page_number: number | null;
      created_at: string;
    }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/bootstrap')) {
        return jsonResponse({
          user: superAdminUser,
          shelves: [{ ...shelfBook, quotes: savedQuotes }],
          logs: [],
          summary: makeAnalyticsSummary(),
        });
      }
      if (url.includes('/reels/jobs') && method === 'GET') {
        return jsonResponse([]);
      }
      if (url.endsWith('/shelves/ub-reel-quote-1/quotes') && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as { content: string };
        const norm = body.content.trim().replace(/\s+/g, ' ').toLowerCase();
        const existing = savedQuotes.find(
          (q) => q.content.trim().replace(/\s+/g, ' ').toLowerCase() === norm
        );
        if (existing) {
          return jsonResponse({ ...existing, already_exists: true }, 200);
        }
        const created = {
          id: `q-${savedQuotes.length + 1}`,
          user_book_id: 'ub-reel-quote-1',
          content: body.content.trim(),
          page_number: null,
          created_at: new Date().toISOString(),
        };
        savedQuotes.push(created);
        return jsonResponse({ ...created, already_exists: false }, 201);
      }
      return jsonResponse({}, 404);
    });

    renderWithOAuth();
    expect(await screen.findByText('Otabek Haydarov')).toBeInTheDocument();

    // Open Reels Studio
    const reelsNavBtns = screen.getAllByRole('button', { name: /Reels Studio/i });
    await user.click(reelsNavBtns[0]);
    expect(await screen.findByRole('heading', { name: /Reels Studio/i })).toBeInTheDocument();

    // Select book & verify checkbox is checked by default
    const bookSelect = screen.getByRole('combobox');
    await user.selectOptions(bookSelect, 'ub-reel-quote-1');

    const alsoSaveCheckbox = screen.getByLabelText(/"Iqtiboslarim"ga ham saqlash/i) as HTMLInputElement;
    expect(alsoSaveCheckbox.checked).toBe(true);

    // Type quote and click 1-click "Iqtibosga saqlash"
    const quoteInput = screen.getByLabelText(/Iqtibos matni/i);
    await user.type(quoteInput, "O'tmishini bilmagan xalq kelajagini qura olmaydi.");
    await user.click(screen.getByRole('button', { name: /Iqtibosga saqlash/i }));

    expect(
      await screen.findByText(/Iqtibos 'Iqtiboslarim' bo'limiga saqlandi/i)
    ).toBeInTheDocument();
    expect(savedQuotes.length).toBe(1);

    // Navigate back to Dashboard and open BookDetailDrawer -> verify quote appears once immediately
    const dashboardNavBtns = screen.getAllByRole('button', { name: /Bosh sahifa & Statistika/i });
    await user.click(dashboardNavBtns[0]);
    await user.click(await screen.findByRole('heading', { level: 3, name: /O'tkan kunlar/i }));

    expect(
      await screen.findByText(/O'tmishini bilmagan xalq kelajagini qura olmaydi\./i)
    ).toBeInTheDocument();
  });
});
