import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { SEED_BOOKS } from '../data/seedBooks';
import {
  AUTH_UNAUTHORIZED_EVENT,
  AnalyticsSummary,
  ApiError,
  BulkImportShelfItemPayload,
  addBookToShelf,
  addShelfBookQuote,
  bulkImportShelves,
  createCatalogBook,
  deleteShelfBook,
  deleteShelfBookQuote,
  fetchAnalyticsSummary,
  fetchBootstrap,
  logShelfBookPages,
  loginWithGoogle,
  logoutUser,
  mapApiReadingLogToReadingLog,
  mapApiUserBookToBook,
  updateShelfBook,
  updateUserDailyGoal,
} from '../services/api';
import {
  AuthUser,
  Book,
  BookFormat,
  BookStatus,
  BookTrack,
  CompleteBookPayload,
  NewBookInput,
  QUARTER_LABELS,
  QUARTER_ORDER,
  Quarter,
  ReadingLog,
  ReserveCategory,
  ThemeMode,
  ToastItem,
  addDaysToDateString,
  getLocalDateString,
} from '../types/book';

const DEFAULT_DAILY_GOAL = 20;

interface LogPagesResult {
  added: number;
  reachedBookEnd: boolean;
  metDailyGoalNow: boolean;
}

interface ImportResult {
  ok: boolean;
  error?: string;
}

interface LibraryContextValue {
  user: AuthUser | null;
  authLoading: boolean;
  authError: string | null;
  shelfLoading: boolean;
  importingStarter: boolean;
  showOnboarding: boolean;
  books: Book[];
  readingLogs: ReadingLog[];
  analyticsSummary: AnalyticsSummary | null;
  theme: ThemeMode;
  dailyGoal: number;
  todayStr: string;
  todayPages: number;
  streakDays: number;
  toasts: ToastItem[];
  toggleTheme: () => void;
  clearAuthError: () => void;
  loginWithGoogleCredential: (credential: string) => Promise<void>;
  logout: () => Promise<void>;
  startEmptyShelf: () => void;
  importStarterPlan: () => Promise<void>;
  setDailyGoal: (goal: number) => Promise<void>;
  addBook: (input: NewBookInput) => Promise<Book | null>;
  updateBook: (bookId: string, updates: Partial<Book>) => Promise<void>;
  deleteBook: (bookId: string) => Promise<void>;
  logPages: (bookId: string, pages: number) => Promise<LogPagesResult>;
  completeBook: (bookId: string, payload: CompleteBookPayload) => Promise<void>;
  startReading: (
    bookId: string,
    track?: BookTrack,
    options?: { format?: BookFormat; rereadOnPaper?: boolean }
  ) => Promise<void>;
  moveToPlan: (bookId: string, quarter: Quarter) => Promise<void>;
  reorderPlanBook: (bookId: string, direction: 'up' | 'down') => Promise<void>;
  changeBookQuarter: (bookId: string, quarter: Quarter) => Promise<void>;
  addQuote: (bookId: string, quote: string) => Promise<void>;
  removeQuote: (bookId: string, quoteIndex: number) => Promise<void>;
  toggleRereadOnPaper: (bookId: string) => Promise<void>;
  exportBackupJson: () => void;
  importBackupJson: (rawJson: string) => Promise<ImportResult>;
  resetToSeedData: () => Promise<void>;
  refreshLibrary: () => Promise<void>;
  pushToast: (message: string, type?: ToastItem['type']) => void;
  dismissToast: (id: string) => void;
}

const LibraryContext = createContext<LibraryContextValue | null>(null);

export function calculateReadingStreak(
  logs: ReadingLog[],
  dailyGoal: number,
  todayStr: string
): number {
  const pagesByDate: Record<string, number> = {};
  for (const log of logs) {
    pagesByDate[log.date] = (pagesByDate[log.date] ?? 0) + log.pages;
  }

  const todayMet = (pagesByDate[todayStr] ?? 0) >= dailyGoal;
  let cursor = todayMet ? todayStr : addDaysToDateString(todayStr, -1);
  let streak = 0;

  for (let i = 0; i < 3650; i += 1) {
    if ((pagesByDate[cursor] ?? 0) >= dailyGoal) {
      streak += 1;
      cursor = addDaysToDateString(cursor, -1);
    } else {
      break;
    }
  }

  return streak;
}

/**
 * Pure 0ms optimistic KPI derivation for all book-derived metrics.
 * Preserves server-authoritative log/streak fields (today_pages, logged_pages_last_14_days,
 * avg_pages_per_day, current_streak, last_14_days) unless explicitly updated by log/goal mutations.
 */
function applyBooksMetricsToSummary(
  prev: AnalyticsSummary | null,
  nextBooks: Book[]
): AnalyticsSummary | null {
  if (!prev) return prev;

  const completedBooks = nextBooks.filter((b) => b.status === 'completed');
  const readingBooks = nextBooks.filter((b) => b.status === 'reading');

  const completedByFormat: Record<string, number> = {
    paper: completedBooks.filter((b) => b.format === 'paper').length,
    audio: completedBooks.filter((b) => b.format === 'audio').length,
    ebook: completedBooks.filter((b) => b.format === 'ebook').length,
  };

  const totalPagesRead =
    completedBooks.reduce((sum, b) => sum + b.totalPages, 0) +
    readingBooks.reduce((sum, b) => sum + b.currentPage, 0);

  const quarterlyProgress = QUARTER_ORDER.map((q) => {
    const qBooks = nextBooks.filter((b) => b.quarter === q);
    const qTotal = qBooks.reduce((sum, b) => sum + b.totalPages, 0);
    const qRead = qBooks.reduce(
      (sum, b) => sum + (b.status === 'completed' ? b.totalPages : b.currentPage),
      0
    );
    const qDone = qBooks.filter((b) => b.status === 'completed').length;
    return {
      quarter: q,
      book_count: qBooks.length,
      completed_books: qDone,
      read_pages: qRead,
      total_pages: qTotal,
      percent: qTotal > 0 ? Math.round((qRead / qTotal) * 100) : 0,
    };
  });

  const yearlyBooks = nextBooks.filter((b) => b.quarter !== null || b.status === 'reading');
  const yearlyBookCount = yearlyBooks.length;
  const yearlyTotalPages = yearlyBooks.reduce((sum, b) => sum + b.totalPages, 0);
  const yearlyReadPages = yearlyBooks.reduce(
    (sum, b) => sum + (b.status === 'completed' ? b.totalPages : b.currentPage),
    0
  );
  const yearlyPercent =
    yearlyTotalPages > 0 ? Math.round((yearlyReadPages / yearlyTotalPages) * 1000) / 10 : 0;

  const genreMap = new Map<
    string,
    { book_count: number; completed_count: number; total_pages: number }
  >();
  for (const b of nextBooks) {
    const g = b.genre || 'Boshqa';
    const cur = genreMap.get(g) ?? { book_count: 0, completed_count: 0, total_pages: 0 };
    cur.book_count += 1;
    if (b.status === 'completed') cur.completed_count += 1;
    cur.total_pages += b.totalPages;
    genreMap.set(g, cur);
  }
  const totalDenom = Math.max(1, nextBooks.length);
  const genreBreakdown = Array.from(genreMap.entries())
    .map(([genre, info]) => ({
      genre,
      book_count: info.book_count,
      completed_count: info.completed_count,
      total_pages: info.total_pages,
      share_percent: Math.round((info.book_count / totalDenom) * 100),
    }))
    .sort((a, b) => b.book_count - a.book_count || a.genre.localeCompare(b.genre));

  return {
    ...prev,
    completed_count: completedBooks.length,
    completed_by_format: completedByFormat,
    total_pages_read: totalPagesRead,
    yearly_plan_read_pages: yearlyReadPages,
    yearly_plan_total_pages: yearlyTotalPages,
    yearly_plan_book_count: yearlyBookCount,
    yearly_plan_percent: yearlyPercent,
    quarterly_progress: quarterlyProgress,
    genre_breakdown: genreBreakdown,
  };
}

function mapBookToBulkImportItem(book: Partial<Book>, fallbackIndex: number): BulkImportShelfItemPayload {
  const validStatuses: BookStatus[] = ['reading', 'want_to_read', 'completed', 'reserve'];
  const status: BookStatus = validStatuses.includes(book.status as BookStatus)
    ? (book.status as BookStatus)
    : 'want_to_read';

  const validFormats: BookFormat[] = ['paper', 'audio', 'ebook'];
  const format: BookFormat = validFormats.includes(book.format as BookFormat)
    ? (book.format as BookFormat)
    : 'paper';

  const validTracks: BookTrack[] = ['main', 'parallel'];
  const track: BookTrack | null = validTracks.includes(book.track as BookTrack)
    ? (book.track as BookTrack)
    : status === 'reading'
      ? 'main'
      : null;

  const validQuarters: Quarter[] = ['Q1', 'Q2', 'Q3', 'Q4'];
  const quarter: Quarter | null = validQuarters.includes(book.quarter as Quarter)
    ? (book.quarter as Quarter)
    : status === 'want_to_read' || status === 'reading'
      ? 'Q1'
      : null;

  const validReserve: ReserveCategory[] = ['year2', 'paper_reread', 'free_time', 'parallel'];
  const reserveCategory: ReserveCategory | null = validReserve.includes(
    book.reserveCategory as ReserveCategory
  )
    ? (book.reserveCategory as ReserveCategory)
    : status === 'reserve'
      ? 'free_time'
      : null;

  const totalPages = Math.max(1, Math.round(Number(book.totalPages) || 200));
  const rawCurrent = Math.max(0, Math.round(Number(book.currentPage) || 0));
  const currentPage = status === 'completed' ? totalPages : Math.min(totalPages, rawCurrent);

  const rating =
    book.rating !== null && book.rating !== undefined && !Number.isNaN(Number(book.rating))
      ? Math.min(5, Math.max(1, Math.round(Number(book.rating))))
      : null;

  return {
    title: typeof book.title === 'string' && book.title.trim() ? book.title.trim() : 'Nomsiz kitob',
    author: typeof book.author === 'string' && book.author.trim() ? book.author.trim() : null,
    genre: typeof book.genre === 'string' && book.genre.trim() ? book.genre.trim() : null,
    status,
    format,
    track,
    quarter,
    reserve_category: reserveCategory,
    priority_order:
      typeof book.priorityOrder === 'number' && book.priorityOrder >= 0
        ? book.priorityOrder
        : fallbackIndex + 1,
    total_pages: totalPages,
    current_page: currentPage,
    rating,
    notes: typeof book.notes === 'string' && book.notes.trim() ? book.notes.trim() : null,
    quotes: Array.isArray(book.quotes)
      ? book.quotes.filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
      : [],
    reread_on_paper: Boolean(book.rereadOnPaper),
    started_at: typeof book.startedAt === 'string' ? book.startedAt : null,
    completed_at: typeof book.completedAt === 'string' ? book.completedAt : null,
  };
}

export const LibraryProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [shelfLoading, setShelfLoading] = useState<boolean>(false);
  const [importingStarter, setImportingStarter] = useState<boolean>(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(false);

  const [books, setBooks] = useState<Book[]>([]);
  const [readingLogs, setReadingLogs] = useState<ReadingLog[]>([]);
  const [analyticsSummary, setAnalyticsSummary] = useState<AnalyticsSummary | null>(null);
  const [theme, setTheme] = useState<ThemeMode>('dark');
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const todayStr = getLocalDateString();
  const dailyGoal = user?.daily_page_goal ?? DEFAULT_DAILY_GOAL;

  // Apply theme class to root HTML element
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((message: string, type: ToastItem['type'] = 'success') => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, message, type }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const channelRef = useRef<BroadcastChannel | null>(null);
  const lastSyncRef = useRef<number>(0);
  const signedInRef = useRef<boolean>(false);

  useEffect(() => {
    signedInRef.current = Boolean(user);
  }, [user]);

  const broadcastChange = useCallback(() => {
    try {
      channelRef.current?.postMessage({ type: 'changed', at: Date.now() });
    } catch {
      // BroadcastChannel unavailable/closed: other tabs will catch up via focus/poll sync
    }
  }, []);

  const refreshAnalytics = useCallback(async () => {
    try {
      const summary = await fetchAnalyticsSummary(getLocalDateString());
      setAnalyticsSummary(summary);
    } catch {
      // Non-fatal: dashboard keeps the optimistic summary
    }
    broadcastChange();
  }, [broadcastChange]);

  // Silent background re-sync (no spinners): one /bootstrap call refreshes shelves, logs and summary
  const silentSync = useCallback(async (force = false) => {
    if (!signedInRef.current) return;
    const now = Date.now();
    if (!force && now - lastSyncRef.current < 5000) return;
    lastSyncRef.current = now;
    try {
      const data = await fetchBootstrap(getLocalDateString(), { notifyUnauthorized: true });
      if (!data) return;
      setUser(data.user);
      setBooks(data.books);
      setReadingLogs(data.logs);
      setAnalyticsSummary(data.summary);
    } catch {
      // Silent: never surface background refresh failures
    }
  }, []);

  const loadUserLibrary = useCallback(async () => {
    setShelfLoading(true);
    try {
      const data = await fetchBootstrap(getLocalDateString());
      if (!data) {
        setUser(null);
        return;
      }
      setUser(data.user);
      setBooks(data.books);
      setReadingLogs(data.logs);
      setAnalyticsSummary(data.summary);
      if (data.books.length > 0) {
        setOnboardingDismissed(true);
      }
      broadcastChange();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        return;
      }
      const msg = err instanceof Error ? err.message : "Kutubxonani yuklashda xatolik yuz berdi.";
      pushToast(msg, 'error');
    } finally {
      setShelfLoading(false);
    }
  }, [pushToast, broadcastChange]);

  // Single-request bootstrap on startup (replaces 4-request /me -> /shelves, /logs, /summary waterfall)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setAuthLoading(true);
      try {
        const data = await fetchBootstrap(getLocalDateString());
        if (cancelled) return;
        if (data) {
          setUser(data.user);
          setBooks(data.books);
          setReadingLogs(data.logs);
          setAnalyticsSummary(data.summary);
          if (data.books.length > 0) {
            setOnboardingDismissed(true);
          }
        } else {
          setUser(null);
        }
      } catch (err) {
        if (!cancelled) {
          setUser(null);
          if (err instanceof ApiError && err.status === 403) {
            setAuthError(err.detail);
          }
        }
      } finally {
        if (!cancelled) {
          setAuthLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Cross-tab / cross-device live sync
  useEffect(() => {
    if (!user) return undefined;

    // 1. Same-browser tabs: BroadcastChannel
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel('shaxsiy_kutubxona_sync');
      channelRef.current = channel;
      channel.onmessage = () => {
        void silentSync(true);
      };
    }

    // 2. Tab regains focus / becomes visible (debounced 5s inside silentSync)
    const onFocus = () => {
      void silentSync(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void silentSync(false);
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);

    // 3. 30s poller, paused while the tab is hidden (picks up changes made on another device)
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void silentSync(true);
      }
    }, 30000);

    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(intervalId);
      if (channel) {
        channel.onmessage = null;
        channel.close();
      }
      channelRef.current = null;
    };
  }, [user, silentSync]);

  // Global 401 handler -> redirect to LoginPage cleanly
  useEffect(() => {
    const handleUnauthorized = () => {
      setUser(null);
      setBooks([]);
      setReadingLogs([]);
      setAnalyticsSummary(null);
      setOnboardingDismissed(false);
      setAuthError("Sessiya muddati tugadi. Iltimos, Google orqali qayta kiring.");
    };
    window.addEventListener(AUTH_UNAUTHORIZED_EVENT, handleUnauthorized);
    return () => window.removeEventListener(AUTH_UNAUTHORIZED_EVENT, handleUnauthorized);
  }, []);

  const clearAuthError = useCallback(() => {
    setAuthError(null);
  }, []);

  const loginWithGoogleCredential = useCallback(
    async (credential: string) => {
      setAuthError(null);
      try {
        const loggedInUser = await loginWithGoogle(credential);
        setUser(loggedInUser);
        setOnboardingDismissed(false);
        await loadUserLibrary();
        pushToast(`Xush kelibsiz, ${loggedInUser.full_name}!`, 'success');
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? err.detail
            : "Google orqali kirishda kutilmagan xatolik yuz berdi.";
        setAuthError(msg);
      }
    },
    [loadUserLibrary, pushToast]
  );

  const logout = useCallback(async () => {
    try {
      await logoutUser();
    } catch {
      // Clear local session regardless of network failure
    }
    setUser(null);
    setBooks([]);
    setReadingLogs([]);
    setAnalyticsSummary(null);
    setOnboardingDismissed(false);
    setAuthError(null);
    pushToast("Tizimdan muvaffaqiyatli chiqdingiz.", 'info');
  }, [pushToast]);

  const startEmptyShelf = useCallback(() => {
    setOnboardingDismissed(true);
    pushToast("Bo'sh shaxsiy javoningiz tayyor! Istalgan kitobni qo'shishingiz mumkin.", 'info');
  }, [pushToast]);

  const importStarterPlan = useCallback(async () => {
    setImportingStarter(true);
    try {
      const payloadItems = SEED_BOOKS.map((book, idx) => mapBookToBulkImportItem(book, idx));
      const result = await bulkImportShelves(payloadItems);
      const existingIds = new Set(result.books.map((b) => b.id));
      const merged = [...result.books, ...books.filter((b) => !existingIds.has(b.id))];
      setBooks(merged);
      setAnalyticsSummary((prev) => applyBooksMetricsToSummary(prev, merged));
      setOnboardingDismissed(true);
      broadcastChange();
      void silentSync(true);
      pushToast(
        `${result.importedCount} ta boshlang'ich reja kitobi javoningizga yuklandi!`,
        'success'
      );
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : "Boshlang'ich reja kitoblarini yuklashda xatolik yuz berdi.";
      pushToast(msg, 'error');
    } finally {
      setImportingStarter(false);
    }
  }, [books, broadcastChange, silentSync, pushToast]);

  const todayPages = useMemo(() => {
    if (analyticsSummary) {
      return analyticsSummary.today_pages;
    }
    return readingLogs
      .filter((log) => log.date === todayStr)
      .reduce((sum, log) => sum + log.pages, 0);
  }, [analyticsSummary, readingLogs, todayStr]);

  const streakDays = useMemo(() => {
    if (analyticsSummary) {
      return analyticsSummary.current_streak;
    }
    return calculateReadingStreak(readingLogs, dailyGoal, todayStr);
  }, [analyticsSummary, readingLogs, dailyGoal, todayStr]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const setDailyGoal = useCallback(
    async (goal: number) => {
      const clamped = Math.max(5, Math.min(500, Math.round(goal)));
      const prevUser = user;
      const prevSummary = analyticsSummary;

      // 0ms optimistic update
      setUser((prev) => (prev ? { ...prev, daily_page_goal: clamped } : prev));
      setAnalyticsSummary((prev) =>
        prev
          ? {
              ...prev,
              daily_goal: clamped,
              last_14_days: prev.last_14_days.map((pt) => ({
                ...pt,
                goal_reached: pt.pages >= clamped,
              })),
            }
          : prev
      );

      try {
        const updatedUser = await updateUserDailyGoal(clamped);
        setUser(updatedUser);
        void refreshAnalytics();
        pushToast(`Kunlik maqsad ${clamped} bet qilib belgilandi.`, 'info');
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) {
          setUser(prevUser);
          setAnalyticsSummary(prevSummary);
          const msg = err instanceof ApiError ? err.detail : "Kunlik maqsadni saqlab bo'lmadi.";
          pushToast(msg, 'error');
        }
      }
    },
    [user, analyticsSummary, pushToast, refreshAnalytics]
  );

  const addBook = useCallback(
    async (input: NewBookInput): Promise<Book | null> => {
      const today = getLocalDateString();
      let catalogBookId = input.catalogBookId;

      if (!catalogBookId) {
        const catalogRes = await createCatalogBook({
          title: input.title,
          author_names: input.author
            .split(',')
            .map((a) => a.trim())
            .filter(Boolean),
          genre_slugs: [input.genre],
          default_pages: Math.max(1, Math.round(input.totalPages)),
          language: 'uz',
          description: input.notes.trim() || null,
          external_cover_url:
            input.coverUrl && input.coverUrl.startsWith('http') ? input.coverUrl : null,
          force_create: true,
        });
        if (catalogRes.kind === 'created') {
          catalogBookId = catalogRes.book.id;
        } else if (catalogRes.kind === 'duplicate' && catalogRes.duplicates.length > 0) {
          catalogBookId = catalogRes.duplicates[0].id;
        } else {
          pushToast("Kitobni global katalogga saqlab bo'lmadi.", 'error');
          return null;
        }
      }

      const quarterBooks = books.filter(
        (b) => b.status === 'want_to_read' && b.quarter === input.quarter
      );
      const maxOrder = quarterBooks.reduce((max, b) => Math.max(max, b.priorityOrder ?? 0), 0);
      const totalPages = Math.max(1, Math.round(input.totalPages));
      const currentPage =
        input.status === 'completed'
          ? totalPages
          : Math.min(totalPages, Math.max(0, Math.round(input.currentPage)));

      try {
        const created = await addBookToShelf({
          book_id: catalogBookId,
          status: input.status,
          format: input.format,
          track: input.track,
          quarter: input.quarter,
          reserve_category: input.reserveCategory,
          priority_order:
            input.status === 'want_to_read' ? maxOrder + 1 : (input.priorityOrder ?? 0),
          total_pages: totalPages,
          current_page: currentPage,
          rating: input.rating,
          notes: input.notes.trim() || null,
          reread_on_paper: input.rereadOnPaper,
          started_at: input.status === 'reading' ? (input.startedAt ?? today) : input.startedAt,
          completed_at:
            input.status === 'completed' ? (input.completedAt ?? today) : input.completedAt,
          quotes: input.quotes ?? [],
        });

        const nextBooks = [created, ...books];
        setBooks(nextBooks);
        setAnalyticsSummary((prev) => applyBooksMetricsToSummary(prev, nextBooks));
        setOnboardingDismissed(true);
        void refreshAnalytics();
        pushToast(`"${created.title}" kutubxonaga qo'shildi!`, 'success');
        return created;
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) {
          const msg =
            err instanceof ApiError ? err.detail : "Kitobni javonga qo'shishda xatolik yuz berdi.";
          pushToast(msg, 'error');
        }
        return null;
      }
    },
    [books, pushToast, refreshAnalytics]
  );

  const updateBook = useCallback(
    async (bookId: string, updates: Partial<Book>) => {
      const prevBooks = books;
      const prevSummary = analyticsSummary;

      // 0ms optimistic update
      const optimisticBooks = prevBooks.map((b) => {
        if (b.id !== bookId) return b;
        const merged = { ...b, ...updates };
        const total = Math.max(1, Math.round(merged.totalPages));
        const current =
          merged.status === 'completed'
            ? total
            : Math.min(total, Math.max(0, Math.round(merged.currentPage)));
        return { ...merged, totalPages: total, currentPage: current };
      });
      setBooks(optimisticBooks);
      setAnalyticsSummary((prev) => applyBooksMetricsToSummary(prev, optimisticBooks));

      try {
        const payload: Parameters<typeof updateShelfBook>[1] = {};
        if (updates.status !== undefined) payload.status = updates.status;
        if (updates.format !== undefined) payload.format = updates.format;
        if (updates.track !== undefined) payload.track = updates.track;
        if (updates.quarter !== undefined) payload.quarter = updates.quarter;
        if (updates.reserveCategory !== undefined) {
          payload.reserve_category = updates.reserveCategory;
        }
        if (updates.priorityOrder !== undefined) payload.priority_order = updates.priorityOrder;
        if (updates.totalPages !== undefined) {
          payload.total_pages = Math.max(1, Math.round(updates.totalPages));
        }
        if (updates.currentPage !== undefined) {
          payload.current_page = Math.max(0, Math.round(updates.currentPage));
        }
        if (updates.rating !== undefined) payload.rating = updates.rating;
        if (updates.notes !== undefined) payload.notes = updates.notes;
        if (updates.rereadOnPaper !== undefined) {
          payload.reread_on_paper = updates.rereadOnPaper;
        }
        if (updates.startedAt !== undefined) payload.started_at = updates.startedAt;
        if (updates.completedAt !== undefined) payload.completed_at = updates.completedAt;

        const updated = await updateShelfBook(bookId, payload);
        const reconciledBooks = prevBooks.map((b) => (b.id === bookId ? updated : b));
        setBooks(reconciledBooks);
        setAnalyticsSummary((prev) => applyBooksMetricsToSummary(prev, reconciledBooks));
        void refreshAnalytics();
        pushToast("Kitob ma'lumotlari saqlandi.", 'success');
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) {
          setBooks(prevBooks);
          setAnalyticsSummary(prevSummary);
          const msg =
            err instanceof ApiError ? err.detail : "Kitob ma'lumotlarini saqlab bo'lmadi.";
          pushToast(msg, 'error');
        }
      }
    },
    [books, analyticsSummary, pushToast, refreshAnalytics]
  );

  const deleteBook = useCallback(
    async (bookId: string) => {
      const target = books.find((b) => b.id === bookId);
      const prevBooks = books;
      const prevLogs = readingLogs;
      const prevSummary = analyticsSummary;

      // 0ms optimistic removal
      const optimisticBooks = prevBooks.filter((b) => b.id !== bookId);
      setBooks(optimisticBooks);
      setReadingLogs((prev) => prev.filter((l) => l.bookId !== bookId));
      setAnalyticsSummary((prev) => applyBooksMetricsToSummary(prev, optimisticBooks));

      try {
        await deleteShelfBook(bookId);
        void refreshAnalytics();
        pushToast(target ? `"${target.title}" javondan o'chirildi.` : "Kitob o'chirildi.", 'info');
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) {
          setBooks(prevBooks);
          setReadingLogs(prevLogs);
          setAnalyticsSummary(prevSummary);
          const msg = err instanceof ApiError ? err.detail : "Kitobni o'chirib bo'lmadi.";
          pushToast(msg, 'error');
        }
      }
    },
    [books, readingLogs, analyticsSummary, pushToast, refreshAnalytics]
  );

  const logPages = useCallback(
    async (bookId: string, pages: number): Promise<LogPagesResult> => {
      const book = books.find((b) => b.id === bookId);
      if (!book || pages <= 0) {
        return { added: 0, reachedBookEnd: false, metDailyGoalNow: false };
      }

      const remaining = Math.max(0, book.totalPages - book.currentPage);
      if (remaining === 0) {
        pushToast(
          "Kitobning barcha betlari o'qib bo'lingan! 'Tugatdim' tugmasini bosing.",
          'info'
        );
        return { added: 0, reachedBookEnd: true, metDailyGoalNow: false };
      }

      const actualAdded = Math.min(remaining, Math.round(pages));
      const today = getLocalDateString();
      const prevTodayTotal = todayPages;
      const prevBooks = books;
      const prevLogs = readingLogs;
      const prevSummary = analyticsSummary;

      // 0ms optimistic update for book progress + all KPI cards
      const optimisticBook: Book = {
        ...book,
        currentPage: Math.min(book.totalPages, book.currentPage + actualAdded),
      };
      const optimisticBooks = prevBooks.map((b) => (b.id === bookId ? optimisticBook : b));
      const optimisticLogId = `opt-${Date.now()}`;
      const optimisticLog: ReadingLog = {
        id: optimisticLogId,
        date: today,
        pages: actualAdded,
        bookId: book.id,
        bookTitle: book.title,
      };
      setBooks(optimisticBooks);
      setReadingLogs([...prevLogs, optimisticLog]);
      setAnalyticsSummary((prev) => {
        if (!prev) return prev;
        const delta = Math.max(0, optimisticBook.currentPage - book.currentPage);
        const nextToday = prev.today_pages + actualAdded;
        const nextStreak =
          prev.today_pages < prev.daily_goal && nextToday >= prev.daily_goal
            ? prev.current_streak + 1
            : prev.current_streak;
        const loggedLast14 = prev.logged_pages_last_14_days + actualAdded;
        const inYearlyPlan = Boolean(book.quarter) || book.status === 'reading';
        const yearlyRead = inYearlyPlan
          ? prev.yearly_plan_read_pages + delta
          : prev.yearly_plan_read_pages;
        return {
          ...prev,
          today_pages: nextToday,
          current_streak: nextStreak,
          total_pages_read: prev.total_pages_read + (book.status === 'reading' ? delta : 0),
          logged_pages_last_14_days: loggedLast14,
          avg_pages_per_day: Math.round((loggedLast14 / 14) * 10) / 10,
          yearly_plan_read_pages: yearlyRead,
          yearly_plan_percent:
            prev.yearly_plan_total_pages > 0
              ? Math.round((yearlyRead / prev.yearly_plan_total_pages) * 1000) / 10
              : 0,
          last_14_days: prev.last_14_days.map((pt, idx, arr) =>
            idx === arr.length - 1
              ? { ...pt, pages: nextToday, goal_reached: nextToday >= prev.daily_goal }
              : pt
          ),
          quarterly_progress: prev.quarterly_progress.map((qp) => {
            if (!book.quarter || qp.quarter !== book.quarter) return qp;
            const read = qp.read_pages + delta;
            return {
              ...qp,
              read_pages: read,
              percent: qp.total_pages > 0 ? Math.round((read / qp.total_pages) * 100) : 0,
            };
          }),
        };
      });

      try {
        const res = await logShelfBookPages(bookId, {
          pages_read: actualAdded,
          format: book.format,
          log_date: today,
        });

        const updatedBook = mapApiUserBookToBook(res.user_book);
        const newLog = mapApiReadingLogToReadingLog(res.log);

        setBooks((prev) => prev.map((b) => (b.id === bookId ? updatedBook : b)));
        setReadingLogs((prev) =>
          prev.map((l) => (l.id === optimisticLogId ? newLog : l))
        );
        if (res.summary) {
          setAnalyticsSummary(res.summary);
          broadcastChange();
        } else {
          setAnalyticsSummary((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              today_pages: res.today_pages,
              current_streak: res.current_streak,
              daily_goal: res.daily_goal,
              last_14_days: prev.last_14_days.map((pt, idx, arr) =>
                idx === arr.length - 1
                  ? { ...pt, pages: res.today_pages, goal_reached: res.goal_reached }
                  : pt
              ),
            };
          });
          void refreshAnalytics();
        }

        const metDailyGoalNow = prevTodayTotal < res.daily_goal && res.goal_reached;
        if (metDailyGoalNow) {
          pushToast(`${actualAdded} bet qo'shildi! Kunlik maqsad bajarildi.`, 'success');
        } else {
          pushToast(
            `${actualAdded} bet qo'shildi! (Bugun: ${res.today_pages} / ${res.daily_goal} bet)`,
            'success'
          );
        }

        return {
          added: actualAdded,
          reachedBookEnd: res.current_page >= res.total_pages,
          metDailyGoalNow,
        };
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) {
          setBooks(prevBooks);
          setReadingLogs(prevLogs);
          setAnalyticsSummary(prevSummary);
          const msg = err instanceof ApiError ? err.detail : "Betlarni saqlashda xatolik yuz berdi.";
          pushToast(msg, 'error');
        }
        return { added: 0, reachedBookEnd: false, metDailyGoalNow: false };
      }
    },
    [books, readingLogs, analyticsSummary, todayPages, pushToast, refreshAnalytics, broadcastChange]
  );

  const completeBook = useCallback(
    async (bookId: string, payload: CompleteBookPayload) => {
      const book = books.find((b) => b.id === bookId);
      if (!book) return;

      const today = getLocalDateString();
      const remaining = Math.max(0, book.totalPages - book.currentPage);
      const prevBooks = books;
      const prevLogs = readingLogs;
      const prevSummary = analyticsSummary;

      // 0ms optimistic completion
      const optimisticBooks = prevBooks.map((b) =>
        b.id === bookId
          ? {
              ...b,
              status: 'completed' as const,
              currentPage: b.totalPages,
              rating: payload.rating,
              notes: payload.notes !== undefined ? payload.notes : b.notes,
              rereadOnPaper: payload.rereadOnPaper,
              completedAt: today,
              startedAt: b.startedAt ?? today,
              reserveCategory: null,
            }
          : b
      );
      setBooks(optimisticBooks);
      setAnalyticsSummary((prev) => {
        const next = applyBooksMetricsToSummary(prev, optimisticBooks);
        if (!next || !payload.logRemainingPages || remaining <= 0) return next;
        const nextToday = next.today_pages + remaining;
        const nextStreak =
          next.today_pages < next.daily_goal && nextToday >= next.daily_goal
            ? next.current_streak + 1
            : next.current_streak;
        const loggedLast14 = next.logged_pages_last_14_days + remaining;
        return {
          ...next,
          today_pages: nextToday,
          current_streak: nextStreak,
          logged_pages_last_14_days: loggedLast14,
          avg_pages_per_day: Math.round((loggedLast14 / 14) * 10) / 10,
          last_14_days: next.last_14_days.map((pt, idx, arr) =>
            idx === arr.length - 1
              ? { ...pt, pages: nextToday, goal_reached: nextToday >= next.daily_goal }
              : pt
          ),
        };
      });

      try {
        if (payload.logRemainingPages && remaining > 0) {
          const logRes = await logShelfBookPages(bookId, {
            pages_read: remaining,
            format: book.format,
            log_date: today,
          });
          setReadingLogs((prev) => [...prev, mapApiReadingLogToReadingLog(logRes.log)]);
        }

        const updated = await updateShelfBook(bookId, {
          status: 'completed',
          current_page: book.totalPages,
          rating: payload.rating,
          notes: payload.notes !== undefined ? payload.notes : book.notes,
          reread_on_paper: payload.rereadOnPaper,
          completed_at: today,
          started_at: book.startedAt ?? today,
          reserve_category: null,
        });

        const reconciledBooks = prevBooks.map((b) => (b.id === bookId ? updated : b));
        setBooks(reconciledBooks);
        setAnalyticsSummary((prev) => applyBooksMetricsToSummary(prev, reconciledBooks));
        void refreshAnalytics();
        pushToast(
          `Tabriklaymiz! "${book.title}" o'qilgan kitoblar javoniga o'tkazildi.`,
          'success'
        );
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) {
          setBooks(prevBooks);
          setReadingLogs(prevLogs);
          setAnalyticsSummary(prevSummary);
          const msg =
            err instanceof ApiError ? err.detail : "Kitobni yakunlashda xatolik yuz berdi.";
          pushToast(msg, 'error');
        }
      }
    },
    [books, readingLogs, analyticsSummary, pushToast, refreshAnalytics]
  );

  const startReading = useCallback(
    async (
      bookId: string,
      track?: BookTrack,
      options?: { format?: BookFormat; rereadOnPaper?: boolean }
    ) => {
      const book = books.find((b) => b.id === bookId);
      if (!book) return;
      const today = getLocalDateString();
      const prevBooks = books;
      const prevSummary = analyticsSummary;

      const nextReread = options?.rereadOnPaper ?? book.rereadOnPaper;
      const isCompletedReread = book.status === 'completed' && nextReread;
      const nextFormat: BookFormat = options?.format ?? (isCompletedReread ? 'paper' : book.format);
      const nextCurrentPage = book.status === 'completed' ? 0 : book.currentPage;
      const nextStartedAt = book.status === 'completed' ? today : (book.startedAt ?? today);

      const optimisticBooks = prevBooks.map((b) =>
        b.id === bookId
          ? {
              ...b,
              status: 'reading' as const,
              format: nextFormat,
              rereadOnPaper: nextReread,
              track: track ?? b.track ?? 'main',
              quarter: b.quarter ?? 'Q1',
              startedAt: nextStartedAt,
              completedAt: null,
              reserveCategory: null,
              currentPage: nextCurrentPage,
            }
          : b
      );
      setBooks(optimisticBooks);
      setAnalyticsSummary((prev) => applyBooksMetricsToSummary(prev, optimisticBooks));

      try {
        const updated = await updateShelfBook(bookId, {
          status: 'reading',
          format: nextFormat,
          reread_on_paper: nextReread,
          track: track ?? book.track ?? 'main',
          quarter: book.quarter ?? 'Q1',
          started_at: nextStartedAt,
          completed_at: null,
          reserve_category: null,
          current_page: nextCurrentPage,
        });
        const reconciledBooks = prevBooks.map((b) => (b.id === bookId ? updated : b));
        setBooks(reconciledBooks);
        setAnalyticsSummary((prev) => applyBooksMetricsToSummary(prev, reconciledBooks));
        void refreshAnalytics();
        pushToast(`"${book.title}" mutolaasi boshlandi!`, 'success');
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) {
          setBooks(prevBooks);
          setAnalyticsSummary(prevSummary);
          const msg = err instanceof ApiError ? err.detail : "Holatni yangilab bo'lmadi.";
          pushToast(msg, 'error');
        }
      }
    },
    [books, analyticsSummary, pushToast, refreshAnalytics]
  );

  const moveToPlan = useCallback(
    async (bookId: string, quarter: Quarter) => {
      const book = books.find((b) => b.id === bookId);
      if (!book) return;

      const sameQuarter = books.filter(
        (b) => b.status === 'want_to_read' && b.quarter === quarter
      );
      const maxOrder = sameQuarter.reduce((max, b) => Math.max(max, b.priorityOrder ?? 0), 0);
      const prevBooks = books;
      const prevSummary = analyticsSummary;

      const isCompletedReread = book.status === 'completed' && book.rereadOnPaper;
      const nextFormat: BookFormat = isCompletedReread ? 'paper' : book.format;
      const nextCurrentPage = book.status === 'completed' ? 0 : book.currentPage;

      const optimisticBooks = prevBooks.map((b) =>
        b.id === bookId
          ? {
              ...b,
              status: 'want_to_read' as const,
              format: nextFormat,
              quarter,
              reserveCategory: null,
              track: b.track ?? 'main',
              priorityOrder: maxOrder + 1,
              currentPage: nextCurrentPage,
              completedAt: book.status === 'completed' ? null : b.completedAt,
            }
          : b
      );
      setBooks(optimisticBooks);
      setAnalyticsSummary((prev) => applyBooksMetricsToSummary(prev, optimisticBooks));

      try {
        const updated = await updateShelfBook(bookId, {
          status: 'want_to_read',
          format: nextFormat,
          quarter,
          reserve_category: null,
          track: book.track ?? 'main',
          priority_order: maxOrder + 1,
          current_page: nextCurrentPage,
          ...(book.status === 'completed' ? { completed_at: null } : {}),
          ...(isCompletedReread ? { reread_on_paper: true } : {}),
        });
        const reconciledBooks = prevBooks.map((b) => (b.id === bookId ? updated : b));
        setBooks(reconciledBooks);
        setAnalyticsSummary((prev) => applyBooksMetricsToSummary(prev, reconciledBooks));
        void refreshAnalytics();
        pushToast(`"${book.title}" ${QUARTER_LABELS[quarter]} rejasiga ko'chirildi.`, 'success');
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) {
          setBooks(prevBooks);
          setAnalyticsSummary(prevSummary);
          const msg = err instanceof ApiError ? err.detail : "Rejaga ko'chirib bo'lmadi.";
          pushToast(msg, 'error');
        }
      }
    },
    [books, analyticsSummary, pushToast, refreshAnalytics]
  );

  const reorderPlanBook = useCallback(
    async (bookId: string, direction: 'up' | 'down') => {
      const target = books.find((b) => b.id === bookId);
      if (!target || target.status !== 'want_to_read' || !target.quarter) return;

      const quarterBooks = books
        .filter((b) => b.status === 'want_to_read' && b.quarter === target.quarter)
        .sort((a, b) => (a.priorityOrder ?? 999) - (b.priorityOrder ?? 999));

      const idx = quarterBooks.findIndex((b) => b.id === bookId);
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (idx === -1 || swapIdx < 0 || swapIdx >= quarterBooks.length) return;

      const reordered = [...quarterBooks];
      const temp = reordered[idx];
      reordered[idx] = reordered[swapIdx];
      reordered[swapIdx] = temp;

      const orderMap = new Map<string, number>();
      reordered.forEach((b, i) => orderMap.set(b.id, i + 1));

      // Optimistic local update
      setBooks((prev) =>
        prev.map((b) => (orderMap.has(b.id) ? { ...b, priorityOrder: orderMap.get(b.id) } : b))
      );

      // Persist changed priority orders in parallel
      const changedBooks = reordered.filter(
        (b) => b.priorityOrder !== orderMap.get(b.id)
      );
      try {
        await Promise.all(
          changedBooks.map((b) =>
            updateShelfBook(b.id, { priority_order: orderMap.get(b.id) ?? 1 })
          )
        );
      } catch {
        await loadUserLibrary();
      }
    },
    [books, loadUserLibrary]
  );

  const changeBookQuarter = useCallback(
    async (bookId: string, quarter: Quarter) => {
      const sameQuarter = books.filter(
        (b) => b.status === 'want_to_read' && b.quarter === quarter && b.id !== bookId
      );
      const maxOrder = sameQuarter.reduce((max, b) => Math.max(max, b.priorityOrder ?? 0), 0);
      const prevBooks = books;
      const prevSummary = analyticsSummary;

      const optimisticBooks = prevBooks.map((b) =>
        b.id === bookId ? { ...b, quarter, priorityOrder: maxOrder + 1 } : b
      );
      setBooks(optimisticBooks);
      setAnalyticsSummary((prev) => applyBooksMetricsToSummary(prev, optimisticBooks));

      try {
        const updated = await updateShelfBook(bookId, {
          quarter,
          priority_order: maxOrder + 1,
        });
        const reconciledBooks = prevBooks.map((b) => (b.id === bookId ? updated : b));
        setBooks(reconciledBooks);
        setAnalyticsSummary((prev) => applyBooksMetricsToSummary(prev, reconciledBooks));
        void refreshAnalytics();
        pushToast(`Kitob ${QUARTER_LABELS[quarter]}ga ko'chirildi.`, 'info');
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) {
          setBooks(prevBooks);
          setAnalyticsSummary(prevSummary);
          const msg = err instanceof ApiError ? err.detail : "Chorakni o'zgartirib bo'lmadi.";
          pushToast(msg, 'error');
        }
      }
    },
    [books, analyticsSummary, pushToast, refreshAnalytics]
  );

  const addQuote = useCallback(
    async (bookId: string, quote: string) => {
      const cleaned = quote.trim();
      if (!cleaned) return;

      try {
        const created = await addShelfBookQuote(bookId, cleaned);
        setBooks((prev) =>
          prev.map((b) =>
            b.id === bookId
              ? {
                  ...b,
                  quotes: [...b.quotes, created.content],
                  quoteItems: [
                    ...(b.quoteItems ?? []),
                    { id: created.id, content: created.content, pageNumber: created.page_number },
                  ],
                }
              : b
          )
        );
        pushToast("Iqtibos saqlandi.", 'success');
      } catch (err) {
        const msg = err instanceof ApiError ? err.detail : "Iqtibosni saqlab bo'lmadi.";
        pushToast(msg, 'error');
      }
    },
    [pushToast]
  );

  const removeQuote = useCallback(
    async (bookId: string, quoteIndex: number) => {
      const book = books.find((b) => b.id === bookId);
      const quoteItem = book?.quoteItems?.[quoteIndex];
      if (!quoteItem) return;

      try {
        await deleteShelfBookQuote(quoteItem.id);
        setBooks((prev) =>
          prev.map((b) =>
            b.id === bookId
              ? {
                  ...b,
                  quotes: b.quotes.filter((_, idx) => idx !== quoteIndex),
                  quoteItems: (b.quoteItems ?? []).filter((_, idx) => idx !== quoteIndex),
                }
              : b
          )
        );
        pushToast("Iqtibos o'chirildi.", 'info');
      } catch (err) {
        const msg = err instanceof ApiError ? err.detail : "Iqtibosni o'chirib bo'lmadi.";
        pushToast(msg, 'error');
      }
    },
    [books, pushToast]
  );

  const toggleRereadOnPaper = useCallback(
    async (bookId: string) => {
      const target = books.find((b) => b.id === bookId);
      if (!target) return;
      const nextVal = !target.rereadOnPaper;
      const prevBooks = books;

      // 0ms optimistic toggle so Zaxira javoni -> Qog'ozda qayta o'qish updates immediately
      setBooks(prevBooks.map((b) => (b.id === bookId ? { ...b, rereadOnPaper: nextVal } : b)));

      try {
        const updated = await updateShelfBook(bookId, { reread_on_paper: nextVal });
        setBooks((prev) => prev.map((b) => (b.id === bookId ? updated : b)));
        broadcastChange();
        pushToast(
          nextVal
            ? "Qog'ozda qayta o'qish belgisi yoqildi."
            : "Qog'ozda qayta o'qish belgisi olib tashlandi.",
          'info'
        );
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) {
          setBooks(prevBooks);
          const msg = err instanceof ApiError ? err.detail : "Belgisini yangilab bo'lmadi.";
          pushToast(msg, 'error');
        }
      }
    },
    [books, broadcastChange, pushToast]
  );

  const exportBackupJson = useCallback(() => {
    const today = getLocalDateString();
    const payload = {
      version: 2,
      theme,
      dailyGoal,
      books,
      readingLogs,
      exportedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `shaxsiy-kutubxona-zaxira-${today}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    pushToast("Ma'lumotlar JSON zaxira fayli sifatida yuklab olindi.", 'success');
  }, [books, readingLogs, dailyGoal, theme, pushToast]);

  const importBackupJson = useCallback(
    async (rawJson: string): Promise<ImportResult> => {
      try {
        const parsed = JSON.parse(rawJson) as {
          books?: Array<Partial<Book>>;
          dailyGoal?: number;
        };
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.books)) {
          const error = "Noto'g'ri fayl tuzilmasi: kitoblar ro'yxati topilmadi.";
          pushToast(error, 'error');
          return { ok: false, error };
        }

        const items = parsed.books.map((b, i) => mapBookToBulkImportItem(b, i));
        if (items.length === 0) {
          pushToast("Import qilinadigan kitob topilmadi.", 'info');
          return { ok: true };
        }

        const res = await bulkImportShelves(items);
        if (typeof parsed.dailyGoal === 'number' && parsed.dailyGoal >= 5 && parsed.dailyGoal <= 500) {
          const updatedUser = await updateUserDailyGoal(Math.round(parsed.dailyGoal));
          setUser(updatedUser);
        }

        const existingIds = new Set(res.books.map((b) => b.id));
        const merged = [...res.books, ...books.filter((b) => !existingIds.has(b.id))];
        setBooks(merged);
        setAnalyticsSummary((prev) => applyBooksMetricsToSummary(prev, merged));
        setOnboardingDismissed(true);
        broadcastChange();
        void silentSync(true);
        pushToast(
          `Zaxira nusxa yuklandi: ${res.importedCount} ta yangi kitob qo'shildi (${res.skippedCount} tasi allaqachon mavjud edi).`,
          'success'
        );
        return { ok: true };
      } catch (err) {
        const error =
          err instanceof ApiError
            ? err.detail
            : "JSON faylni o'qishda xatolik yuz berdi. Fayl buzilmaganligini tekshiring.";
        pushToast(error, 'error');
        return { ok: false, error };
      }
    },
    [books, broadcastChange, silentSync, pushToast]
  );

  const resetToSeedData = useCallback(async () => {
    await importStarterPlan();
  }, [importStarterPlan]);

  const refreshLibrary = useCallback(async () => {
    await silentSync(true);
    broadcastChange();
  }, [silentSync, broadcastChange]);

  const showOnboarding = Boolean(user && !shelfLoading && books.length === 0 && !onboardingDismissed);

  const value: LibraryContextValue = {
    user,
    authLoading,
    authError,
    shelfLoading,
    importingStarter,
    showOnboarding,
    books,
    readingLogs,
    analyticsSummary,
    theme,
    dailyGoal,
    todayStr,
    todayPages,
    streakDays,
    toasts,
    toggleTheme,
    clearAuthError,
    loginWithGoogleCredential,
    logout,
    startEmptyShelf,
    importStarterPlan,
    setDailyGoal,
    addBook,
    updateBook,
    deleteBook,
    logPages,
    completeBook,
    startReading,
    moveToPlan,
    reorderPlanBook,
    changeBookQuarter,
    addQuote,
    removeQuote,
    toggleRereadOnPaper,
    exportBackupJson,
    importBackupJson,
    resetToSeedData,
    refreshLibrary,
    pushToast,
    dismissToast,
  };

  return React.createElement(LibraryContext.Provider, { value }, children);
};

export function useLibraryStore(): LibraryContextValue {
  const ctx = useContext(LibraryContext);
  if (!ctx) {
    throw new Error('useLibraryStore must be used within LibraryProvider');
  }
  return ctx;
}
