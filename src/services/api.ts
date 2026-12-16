import {
  AuthUser,
  Book,
  BookFormat,
  BookStatus,
  BookTrack,
  Quarter,
  ReadingLog,
  ReserveCategory,
} from '../types/book';

export const AUTH_UNAUTHORIZED_EVENT = 'auth:unauthorized';

function resolveApiBaseUrl(): string {
  const rawEnv = (
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_URL || ''
  ).trim();

  if (!rawEnv) {
    if (
      typeof window !== 'undefined' &&
      window.location.hostname !== 'localhost' &&
      window.location.hostname !== '127.0.0.1'
    ) {
      return '/api/v1';
    }
  }

  const configured = (rawEnv || 'http://localhost:8000/api/v1').replace(/\/+$/, '');

  // Keep localhost / 127.0.0.1 host aligned with current browser origin so SameSite=Lax cookies are sent
  if (typeof window !== 'undefined') {
    try {
      const parsed = new URL(configured);
      const currentHost = window.location.hostname;
      if (
        (parsed.hostname === 'localhost' && currentHost === '127.0.0.1') ||
        (parsed.hostname === '127.0.0.1' && currentHost === 'localhost')
      ) {
        parsed.hostname = currentHost;
        return parsed.toString().replace(/\/+$/, '');
      }
    } catch {
      return configured;
    }
  }
  return configured;
}

export const API_BASE_URL = resolveApiBaseUrl();

export class ApiError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

async function extractErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { detail?: unknown; message?: unknown };
    if (typeof data.detail === 'string' && data.detail.trim()) return data.detail;
    if (typeof data.message === 'string' && data.message.trim()) return data.message;
  } catch {
    // ignore non-JSON body
  }
  return fallback;
}

interface ApiFetchOptions extends RequestInit {
  skipUnauthorizedEvent?: boolean;
}

async function apiFetch(path: string, options: ApiFetchOptions = {}): Promise<Response> {
  const { skipUnauthorizedEvent = false, headers, ...rest } = options;
  const mergedHeaders = new Headers(headers);
  if (!mergedHeaders.has('Accept')) {
    mergedHeaders.set('Accept', 'application/json');
  }

  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...rest,
    headers: mergedHeaders,
    credentials: 'include',
  });

  if (res.status === 401 && !skipUnauthorizedEvent && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_UNAUTHORIZED_EVENT));
  }

  return res;
}

// =========================================================================
// Stage 1 Global Catalog Types & Endpoints
// =========================================================================

export interface CatalogAuthorBrief {
  id: string;
  name: string;
  role: 'author' | 'co_author' | 'translator';
}

export interface CatalogGenreBrief {
  slug: string;
  name_uz: string;
  name_en?: string | null;
  is_primary: boolean;
}

export interface CatalogBookMatch {
  id: string;
  title: string;
  authors: CatalogAuthorBrief[];
  genres: CatalogGenreBrief[];
  default_pages: number | null;
  difficulty: 'easy' | 'medium' | 'heavy';
  cover_url: string | null;
  verification_status: 'verified' | 'pending' | 'rejected';
  readers_count?: number;
  similarity?: number;
}

export interface ExternalBookCandidate {
  title: string;
  authors: string[];
  isbn_13: string | null;
  google_books_id: string | null;
  pages: number | null;
  published_year: number | null;
  cover_url: string | null;
  source: 'google_books' | 'open_library';
}

export interface CatalogSearchResponse {
  local_matches: CatalogBookMatch[];
  external_candidates: ExternalBookCandidate[];
}

export interface CreateCatalogBookPayload {
  title: string;
  author_names: string[];
  genre_slugs: string[];
  default_pages?: number | null;
  language?: string;
  published_year?: number | null;
  difficulty?: 'easy' | 'medium' | 'heavy';
  description?: string | null;
  isbn_13?: string | null;
  google_books_id?: string | null;
  external_source?: 'google_books' | 'open_library' | null;
  external_cover_url?: string | null;
  force_create?: boolean;
}

export type CreateCatalogBookResult =
  | { kind: 'created'; book: CatalogBookMatch }
  | { kind: 'duplicate'; message: string; duplicates: CatalogBookMatch[] }
  | { kind: 'offline' }
  | { kind: 'error'; message: string };

export async function searchCatalogBooks(
  query: string,
  signal?: AbortSignal,
  limit = 8
): Promise<CatalogSearchResponse | null> {
  const trimmed = query.trim();
  if (!trimmed) return null;

  try {
    const params = new URLSearchParams({
      q: trimmed,
      limit: String(limit),
    });
    const res = await apiFetch(`/books/search?${params.toString()}`, {
      method: 'GET',
      signal,
      skipUnauthorizedEvent: true,
    });
    if (!res.ok) return null;
    return (await res.json()) as CatalogSearchResponse;
  } catch {
    return null;
  }
}

export async function createCatalogBook(
  payload: CreateCatalogBookPayload
): Promise<CreateCatalogBookResult> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 25000);
    const res = await apiFetch('/books', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    window.clearTimeout(timer);

    if (res.status === 201) {
      const book = (await res.json()) as CatalogBookMatch;
      return { kind: 'created', book };
    }

    if (res.status === 409) {
      const data = (await res.json()) as {
        message?: string;
        duplicates?: CatalogBookMatch[];
      };
      return {
        kind: 'duplicate',
        message: data.message || 'Balki mana bu kitobni nazarda tutgandirsiz?',
        duplicates: Array.isArray(data.duplicates) ? data.duplicates : [],
      };
    }

    const detail = await extractErrorDetail(res, `Server xatoligi (${res.status})`);
    return { kind: 'error', message: detail };
  } catch {
    return { kind: 'offline' };
  }
}

export async function uploadCatalogBookCover(
  bookId: string,
  file: File
): Promise<CatalogBookMatch | null> {
  try {
    const formData = new FormData();
    formData.append('file', file);
    const res = await apiFetch(`/books/${bookId}/cover`, {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) return null;
    return (await res.json()) as CatalogBookMatch;
  } catch {
    return null;
  }
}

// =========================================================================
// Stage 2 Auth Endpoints (Google OAuth 2.0 + HttpOnly Cookie)
// =========================================================================

export async function loginWithGoogle(credential: string): Promise<AuthUser> {
  const res = await apiFetch('/auth/google', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential }),
    skipUnauthorizedEvent: true,
  });
  if (!res.ok) {
    const detail = await extractErrorDetail(
      res,
      "Google orqali kirishda xatolik yuz berdi."
    );
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as AuthUser;
}

export async function fetchCurrentUser(): Promise<AuthUser | null> {
  try {
    const res = await apiFetch('/auth/me', {
      method: 'GET',
      skipUnauthorizedEvent: true,
    });
    if (res.status === 401) return null;
    if (!res.ok) return null;
    return (await res.json()) as AuthUser;
  } catch {
    return null;
  }
}

export async function updateUserDailyGoal(dailyPageGoal: number): Promise<AuthUser> {
  const res = await apiFetch('/auth/me', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ daily_page_goal: dailyPageGoal }),
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, "Kunlik maqsadni saqlashda xatolik yuz berdi.")
    );
  }
  return (await res.json()) as AuthUser;
}

export async function logoutUser(): Promise<void> {
  await apiFetch('/auth/logout', {
    method: 'POST',
    skipUnauthorizedEvent: true,
  });
}

// =========================================================================
// Stage 2 Personal Shelves, Logs, Quotes & Analytics
// =========================================================================

export interface ApiBookQuote {
  id: string;
  user_book_id: string;
  content: string;
  page_number: number | null;
  created_at: string;
}

export interface ApiUserBookCatalogBrief {
  id: string;
  title: string;
  authors: CatalogAuthorBrief[];
  genres: CatalogGenreBrief[];
  default_pages: number | null;
  difficulty: 'easy' | 'medium' | 'heavy';
  cover_url: string | null;
  verification_status: 'verified' | 'pending' | 'rejected';
}

export interface ApiUserBook {
  id: string;
  user_id: string;
  book_id: string;
  status: BookStatus;
  format: BookFormat;
  track: BookTrack | null;
  quarter: Quarter | null;
  reserve_category: ReserveCategory | null;
  priority_order: number;
  total_pages: number;
  current_page: number;
  rating: number | null;
  notes: string | null;
  reread_on_paper: boolean;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  book: ApiUserBookCatalogBrief;
  quotes: ApiBookQuote[];
}

export interface ApiReadingLog {
  id: string;
  user_book_id: string;
  book_id: string;
  book_title: string;
  log_date: string;
  pages_read: number;
  format: BookFormat;
  duration_minutes: number | null;
  created_at: string;
}

export interface ApiLogPagesResponse {
  user_book_id: string;
  current_page: number;
  total_pages: number;
  today_pages: number;
  daily_goal: number;
  goal_reached: boolean;
  current_streak: number;
  user_book: ApiUserBook;
  log: ApiReadingLog;
}

export interface ApiBulkImportResponse {
  imported_count: number;
  skipped_count: number;
  items: ApiUserBook[];
}

export interface AnalyticsSummary {
  completed_count: number;
  completed_by_format: Record<string, number>;
  total_pages_read: number;
  logged_pages_last_14_days: number;
  today_pages: number;
  daily_goal: number;
  current_streak: number;
  avg_pages_per_day: number;
  yearly_plan_read_pages: number;
  yearly_plan_total_pages: number;
  yearly_plan_book_count: number;
  yearly_plan_percent: number;
  last_14_days: Array<{
    date: string;
    pages: number;
    goal_reached: boolean;
  }>;
  genre_breakdown: Array<{
    genre: string;
    book_count: number;
    completed_count: number;
    total_pages: number;
    share_percent: number;
  }>;
  quarterly_progress: Array<{
    quarter: Quarter;
    book_count: number;
    completed_books: number;
    read_pages: number;
    total_pages: number;
    percent: number;
  }>;
}

export interface CreateShelfBookPayload {
  book_id: string;
  status: BookStatus;
  format: BookFormat;
  track?: BookTrack | null;
  quarter?: Quarter | null;
  reserve_category?: ReserveCategory | null;
  priority_order?: number;
  total_pages: number;
  current_page?: number;
  rating?: number | null;
  notes?: string | null;
  reread_on_paper?: boolean;
  started_at?: string | null;
  completed_at?: string | null;
  quotes?: string[];
}

export interface UpdateShelfBookPayload {
  status?: BookStatus;
  format?: BookFormat;
  track?: BookTrack | null;
  quarter?: Quarter | null;
  reserve_category?: ReserveCategory | null;
  priority_order?: number;
  total_pages?: number;
  current_page?: number;
  rating?: number | null;
  notes?: string | null;
  reread_on_paper?: boolean;
  started_at?: string | null;
  completed_at?: string | null;
}

export interface BulkImportShelfItemPayload {
  title: string;
  author?: string | null;
  genre?: string | null;
  status: BookStatus;
  format: BookFormat;
  track?: BookTrack | null;
  quarter?: Quarter | null;
  reserve_category?: ReserveCategory | null;
  priority_order?: number;
  total_pages: number;
  current_page?: number;
  rating?: number | null;
  notes?: string | null;
  quotes?: string[];
  reread_on_paper?: boolean;
  started_at?: string | null;
  completed_at?: string | null;
}

export function mapApiUserBookToBook(item: ApiUserBook): Book {
  const primaryGenre =
    item.book.genres.find((g) => g.is_primary)?.name_uz ||
    item.book.genres[0]?.name_uz ||
    'Boshqa';
  const authorNames =
    item.book.authors.map((a) => a.name).join(', ') || "Noma'lum muallif";

  return {
    id: item.id,
    bookId: item.book_id,
    title: item.book.title,
    author: authorNames,
    genre: primaryGenre,
    status: item.status,
    format: item.format,
    track: item.track,
    quarter: item.quarter,
    reserveCategory: item.reserve_category,
    totalPages: item.total_pages,
    currentPage: item.current_page,
    rating: item.rating,
    notes: item.notes ?? '',
    quotes: item.quotes.map((q) => q.content),
    quoteItems: item.quotes.map((q) => ({
      id: q.id,
      content: q.content,
      pageNumber: q.page_number,
    })),
    startedAt: item.started_at,
    completedAt: item.completed_at,
    rereadOnPaper: item.reread_on_paper,
    priorityOrder: item.priority_order,
    coverUrl: item.book.cover_url ?? undefined,
  };
}

export function mapApiReadingLogToReadingLog(item: ApiReadingLog): ReadingLog {
  return {
    id: item.id,
    date: item.log_date,
    pages: item.pages_read,
    bookId: item.user_book_id,
    bookTitle: item.book_title,
  };
}

export async function fetchUserShelves(): Promise<Book[]> {
  const res = await apiFetch('/shelves', { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, "Javonlarni yuklab bo'lmadi.")
    );
  }
  const items = (await res.json()) as ApiUserBook[];
  return items.map(mapApiUserBookToBook);
}

export async function fetchUserReadingLogs(): Promise<ReadingLog[]> {
  const res = await apiFetch('/shelves/logs', { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, "Mutolaa qaydlarini yuklab bo'lmadi.")
    );
  }
  const items = (await res.json()) as ApiReadingLog[];
  return items.map(mapApiReadingLogToReadingLog);
}

export async function addBookToShelf(payload: CreateShelfBookPayload): Promise<Book> {
  const res = await apiFetch('/shelves', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, "Kitobni javonga qo'shib bo'lmadi.")
    );
  }
  return mapApiUserBookToBook((await res.json()) as ApiUserBook);
}

export async function bulkImportShelves(
  items: BulkImportShelfItemPayload[]
): Promise<{ importedCount: number; skippedCount: number; books: Book[] }> {
  const res = await apiFetch('/shelves/bulk-import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items }),
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, "Kitoblarni ommaviy yuklashda xatolik yuz berdi.")
    );
  }
  const data = (await res.json()) as ApiBulkImportResponse;
  return {
    importedCount: data.imported_count,
    skippedCount: data.skipped_count,
    books: data.items.map(mapApiUserBookToBook),
  };
}

export async function updateShelfBook(
  userBookId: string,
  payload: UpdateShelfBookPayload
): Promise<Book> {
  const res = await apiFetch(`/shelves/${userBookId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, "Kitob ma'lumotlarini yangilab bo'lmadi.")
    );
  }
  return mapApiUserBookToBook((await res.json()) as ApiUserBook);
}

export async function deleteShelfBook(userBookId: string): Promise<void> {
  const res = await apiFetch(`/shelves/${userBookId}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, "Kitobni o'chirib bo'lmadi.")
    );
  }
}

export async function logShelfBookPages(
  userBookId: string,
  payload: {
    pages_read: number;
    format: BookFormat;
    log_date: string;
    duration_minutes?: number | null;
  }
): Promise<ApiLogPagesResponse> {
  const res = await apiFetch(`/shelves/${userBookId}/log-pages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, "O'qilgan betlarni saqlab bo'lmadi.")
    );
  }
  return (await res.json()) as ApiLogPagesResponse;
}

export async function addShelfBookQuote(
  userBookId: string,
  content: string,
  pageNumber?: number | null
): Promise<ApiBookQuote> {
  const res = await apiFetch(`/shelves/${userBookId}/quotes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content, page_number: pageNumber ?? null }),
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, "Iqtibosni saqlab bo'lmadi.")
    );
  }
  return (await res.json()) as ApiBookQuote;
}

export async function deleteShelfBookQuote(quoteId: string): Promise<void> {
  const res = await apiFetch(`/quotes/${quoteId}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, "Iqtibosni o'chirib bo'lmadi.")
    );
  }
}

export async function fetchAnalyticsSummary(todayStr: string): Promise<AnalyticsSummary> {
  const params = new URLSearchParams({ today: todayStr });
  const res = await apiFetch(`/analytics/summary?${params.toString()}`, {
    method: 'GET',
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, "Statistikani yuklab bo'lmadi.")
    );
  }
  return (await res.json()) as AnalyticsSummary;
}
