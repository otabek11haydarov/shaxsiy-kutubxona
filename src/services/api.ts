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
export const API_ROOT_URL = API_BASE_URL.replace(/\/v1$/, '');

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
  already_exists?: boolean;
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
  summary?: AnalyticsSummary;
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
  const primaryGenreObj =
    item.book.genres.find((g) => g.is_primary) || item.book.genres[0] || null;
  const primaryGenre = primaryGenreObj?.name_uz || 'Boshqa';
  const primaryGenreEn = primaryGenreObj?.name_en ?? null;
  const authorNames =
    item.book.authors.map((a) => a.name).join(', ') || "Noma'lum muallif";

  return {
    id: item.id,
    bookId: item.book_id,
    title: item.book.title,
    author: authorNames,
    genre: primaryGenre,
    genreEn: primaryGenreEn,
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
  items: BulkImportShelfItemPayload[],
  options?: { preferCatalogPages?: boolean }
): Promise<{ importedCount: number; skippedCount: number; books: Book[] }> {
  const res = await apiFetch('/shelves/bulk-import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items,
      ...(options?.preferCatalogPages ? { prefer_catalog_pages: true } : {}),
    }),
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

// =========================================================================
// Stage 3 Bootstrap & Protected Admin Panel APIs
// =========================================================================

export interface ApiBootstrapResponse {
  user: AuthUser;
  shelves: ApiUserBook[];
  logs: ApiReadingLog[];
  summary: AnalyticsSummary;
}

export interface BootstrapData {
  user: AuthUser;
  books: Book[];
  logs: ReadingLog[];
  summary: AnalyticsSummary;
}

export async function fetchBootstrap(
  todayStr: string,
  options?: { notifyUnauthorized?: boolean }
): Promise<BootstrapData | null> {
  try {
    const params = new URLSearchParams({ today: todayStr });
    const res = await apiFetch(`/bootstrap?${params.toString()}`, {
      method: 'GET',
      skipUnauthorizedEvent: !options?.notifyUnauthorized,
    });
    if (res.status === 401) return null;
    if (!res.ok) {
      throw new ApiError(
        res.status,
        await extractErrorDetail(res, "Kutubxona ma'lumotlarini yuklab bo'lmadi.")
      );
    }
    const data = (await res.json()) as ApiBootstrapResponse;
    return {
      user: data.user,
      books: data.shelves.map(mapApiUserBookToBook),
      logs: data.logs.map(mapApiReadingLogToReadingLog),
      summary: data.summary,
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    return null;
  }
}

export interface AdminOverview {
  total_users: number;
  active_sessions: number;
  books_by_status: {
    verified: number;
    pending: number;
    rejected: number;
  };
  unresolved_errors_24h: number;
  total_errors_24h: number;
}

export interface AdminBookItem {
  id: string;
  title: string;
  authors: CatalogAuthorBrief[];
  genres: CatalogGenreBrief[];
  isbn_13: string | null;
  google_books_id: string | null;
  default_pages: number | null;
  language: string;
  published_year: number | null;
  difficulty: 'easy' | 'medium' | 'heavy';
  description: string | null;
  cover_url: string | null;
  cover_source: string;
  verification_status: 'verified' | 'pending' | 'rejected';
  readers_count: number;
  created_at: string;
  updated_at: string;
}

export interface AdminPaginatedBooks {
  items: AdminBookItem[];
  total: number;
  page: number;
  page_size: number;
}

export interface AdminUserItem {
  id: string;
  email: string;
  full_name: string;
  avatar_url: string | null;
  role: 'user' | 'admin' | 'super_admin';
  is_active: boolean;
  daily_page_goal: number;
  books_count: number;
  active_sessions_count: number;
  created_at: string;
  last_login_at: string;
}

export interface AdminSessionItem {
  id: string;
  user_id: string;
  user_email: string;
  user_full_name: string;
  ip_address: string | null;
  user_agent: string | null;
  device_label: string | null;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  revoked_at: string | null;
  is_current: boolean;
}

export interface AdminErrorLogItem {
  id: string;
  request_id: string;
  user_id: string | null;
  user_email: string | null;
  user_name: string | null;
  method: string;
  path: string;
  query_params: string | null;
  request_summary: Record<string, unknown> | unknown[] | null;
  status_code: number;
  error_type: string;
  message: string;
  stack_trace: string | null;
  ip_address: string | null;
  user_agent: string | null;
  duration_ms: number | null;
  resolved: boolean;
  created_at: string;
}

export interface AdminRequestLogItem {
  id: string;
  request_id: string;
  user_id: string | null;
  user_email: string | null;
  user_name: string | null;
  method: string;
  path: string;
  query_params: string | null;
  request_summary: Record<string, unknown> | unknown[] | null;
  status_code: number;
  duration_ms: number;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
}

export interface AdminAuditLogItem {
  id: string;
  admin_user_id: string | null;
  admin_email: string | null;
  admin_name: string | null;
  action: string;
  target_type: string;
  target_id: string;
  details: Record<string, unknown> | null;
  created_at: string;
}

export async function fetchAdminOverview(): Promise<AdminOverview> {
  const res = await apiFetch('/admin/overview', { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "Umumiy holatni yuklab bo'lmadi."));
  }
  return (await res.json()) as AdminOverview;
}

export async function fetchAdminBooks(params: {
  status?: '' | 'verified' | 'pending' | 'rejected';
  q?: string;
  page?: number;
  page_size?: number;
}): Promise<AdminPaginatedBooks> {
  const qs = new URLSearchParams();
  if (params.status) qs.set('status', params.status);
  if (params.q?.trim()) qs.set('q', params.q.trim());
  if (params.page) qs.set('page', String(params.page));
  if (params.page_size) qs.set('page_size', String(params.page_size));
  const res = await apiFetch(`/admin/books?${qs.toString()}`, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "Katalog kitoblarini yuklab bo'lmadi."));
  }
  return (await res.json()) as AdminPaginatedBooks;
}

export async function updateAdminBook(
  bookId: string,
  payload: {
    verification_status?: 'verified' | 'pending' | 'rejected';
    title?: string;
    author_names?: string[];
    genre_names?: string[];
    difficulty?: 'easy' | 'medium' | 'heavy';
    default_pages?: number | null;
    published_year?: number | null;
    language?: string;
    isbn_13?: string | null;
    description?: string | null;
    cover_url?: string | null;
  }
): Promise<AdminBookItem> {
  const res = await apiFetch(`/admin/books/${bookId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "Kitobni yangilab bo'lmadi."));
  }
  return (await res.json()) as AdminBookItem;
}

export async function uploadAdminBookCover(
  bookId: string,
  file: File
): Promise<AdminBookItem> {
  const formData = new FormData();
  formData.append('file', file);
  const res = await apiFetch(`/admin/books/${bookId}/cover`, {
    method: 'POST',
    body: formData,
  });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "Muqova rasmini yuklab bo'lmadi."));
  }
  return (await res.json()) as AdminBookItem;
}

export async function fetchCatalogGenres(): Promise<Array<{ slug: string; name_uz: string }>> {
  try {
    const res = await apiFetch('/genres', { method: 'GET', skipUnauthorizedEvent: true });
    if (!res.ok) return [];
    const data = (await res.json()) as Array<{ slug: string; name_uz: string }>;
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function deleteAdminBook(bookId: string): Promise<void> {
  const res = await apiFetch(`/admin/books/${bookId}`, { method: 'DELETE' });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "Kitobni o'chirib bo'lmadi."));
  }
}

export async function fetchAdminUsers(q = ''): Promise<AdminUserItem[]> {
  const qs = new URLSearchParams();
  if (q.trim()) qs.set('q', q.trim());
  const res = await apiFetch(`/admin/users${qs.toString() ? `?${qs.toString()}` : ''}`, {
    method: 'GET',
  });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "Foydalanuvchilarni yuklab bo'lmadi."));
  }
  return (await res.json()) as AdminUserItem[];
}

export async function updateAdminUser(
  userId: string,
  payload: { role?: 'user' | 'admin'; is_active?: boolean }
): Promise<AdminUserItem> {
  const res = await apiFetch(`/admin/users/${userId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "Foydalanuvchini yangilab bo'lmadi."));
  }
  return (await res.json()) as AdminUserItem;
}

export async function fetchAdminSessions(activeOnly = true): Promise<AdminSessionItem[]> {
  const res = await apiFetch(`/admin/sessions?active_only=${activeOnly ? 'true' : 'false'}`, {
    method: 'GET',
  });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "Sessiyalarni yuklab bo'lmadi."));
  }
  return (await res.json()) as AdminSessionItem[];
}

export async function revokeAdminSession(sessionId: string): Promise<AdminSessionItem> {
  const res = await apiFetch(`/admin/sessions/${sessionId}/revoke`, { method: 'POST' });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "Sessiyani bekor qilib bo'lmadi."));
  }
  return (await res.json()) as AdminSessionItem;
}

export async function fetchAdminErrors(params: {
  status_code?: number;
  resolved?: boolean;
  limit?: number;
} = {}): Promise<AdminErrorLogItem[]> {
  const qs = new URLSearchParams();
  if (params.status_code !== undefined) qs.set('status_code', String(params.status_code));
  if (params.resolved !== undefined) qs.set('resolved', params.resolved ? 'true' : 'false');
  qs.set('limit', String(params.limit ?? 50));
  const res = await apiFetch(`/admin/errors?${qs.toString()}`, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "Xatolik loglarini yuklab bo'lmadi."));
  }
  return (await res.json()) as AdminErrorLogItem[];
}

export async function resolveAdminError(
  errorId: string,
  resolved: boolean
): Promise<AdminErrorLogItem> {
  const res = await apiFetch(`/admin/errors/${errorId}/resolve`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resolved }),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "Xatolik holatini yangilab bo'lmadi."));
  }
  return (await res.json()) as AdminErrorLogItem;
}

export async function downloadAdminErrorsCsv(): Promise<void> {
  const res = await apiFetch('/admin/errors/export', {
    method: 'GET',
    headers: { Accept: 'text/csv' },
  });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "CSV faylni yuklab bo'lmadi."));
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'error_logs.csv';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function fetchAdminAuditLogs(limit = 50): Promise<AdminAuditLogItem[]> {
  const res = await apiFetch(`/admin/audit-logs?limit=${limit}`, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "Audit tarixini yuklab bo'lmadi."));
  }
  return (await res.json()) as AdminAuditLogItem[];
}

export interface AdminRequestLogFilters {
  user_email?: string;
  method?: string;
  status_group?: '' | '2xx' | '4xx' | '5xx';
  path?: string;
  limit?: number;
}

export async function fetchAdminRequests(
  params: AdminRequestLogFilters = {}
): Promise<AdminRequestLogItem[]> {
  const qs = new URLSearchParams();
  if (params.user_email?.trim()) qs.set('user_email', params.user_email.trim());
  if (params.method?.trim()) qs.set('method', params.method.trim().toUpperCase());
  if (params.status_group) qs.set('status_group', params.status_group);
  if (params.path?.trim()) qs.set('path', params.path.trim());
  qs.set('limit', String(params.limit ?? 100));
  const res = await apiFetch(`/admin/requests?${qs.toString()}`, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, "Foydalanuvchi so'rovlarini yuklab bo'lmadi.")
    );
  }
  return (await res.json()) as AdminRequestLogItem[];
}

export async function downloadAdminRequestsCsv(
  params: AdminRequestLogFilters = {}
): Promise<void> {
  const qs = new URLSearchParams();
  if (params.user_email?.trim()) qs.set('user_email', params.user_email.trim());
  if (params.method?.trim()) qs.set('method', params.method.trim().toUpperCase());
  if (params.status_group) qs.set('status_group', params.status_group);
  if (params.path?.trim()) qs.set('path', params.path.trim());
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const res = await apiFetch(`/admin/requests/export${suffix}`, {
    method: 'GET',
    headers: { Accept: 'text/csv' },
  });
  if (!res.ok) {
    throw new ApiError(res.status, await extractErrorDetail(res, "CSV faylni yuklab bo'lmadi."));
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'request_logs.csv';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

// =========================================================================
// Reels Studio API (Super Admin Only — /api/reels/*)
// =========================================================================

export type ReelJobStatus =
  | 'queued'
  | 'rendering'
  | 'ready'
  | 'publishing'
  | 'published'
  | 'failed';

export interface ReelJobItem {
  id: string;
  job_id: string;
  user_id: string | null;
  book_title: string;
  author: string;
  quote: string;
  caption: string | null;
  status: ReelJobStatus;
  video_url: string | null;
  ig_media_id: string | null;
  tg_message_id?: string | null;
  tg_published_at?: string | null;
  comment_text?: string | null;
  ig_comment_id?: string | null;
  tg_comment_message_id?: string | null;
  hook_text?: string | null;
  hook_duration_ms?: number;
  thumb_offset_ms?: number;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReelGenerateResponse {
  job_id: string;
  status: ReelJobStatus;
}

export interface ReelUploadResponse {
  job_id: string;
  status: ReelJobStatus;
  video_url: string;
}

export interface ReelPublishResponse {
  status: ReelJobStatus;
  ig_media_id: string;
  ig_comment_id?: string | null;
  comment_pinned?: boolean | null;
  pin_note?: string | null;
  comment_error?: string | null;
}

export interface ReelTelegramPublishResponse {
  status: string;
  tg_message_id: string;
  tg_comment_message_id?: string | null;
  comment_pinned?: boolean | null;
  pin_note?: string | null;
  comment_error?: string | null;
}

export interface ReelPublishPayload {
  caption?: string;
  comment_text?: string;
  thumb_offset_ms?: number;
}

export interface ReelTelegramPublishPayload {
  caption?: string;
  quote?: string;
  book_title?: string;
  author?: string;
  comment_text?: string;
  pin_telegram_comment?: boolean;
}

export interface ReelManualCommentPayload {
  platform: 'instagram' | 'telegram';
  comment_text: string;
  pin?: boolean;
}

export interface ReelManualCommentResponse {
  platform: 'instagram' | 'telegram';
  ig_comment_id?: string | null;
  tg_comment_message_id?: string | null;
  pinned: boolean;
  pin_note?: string | null;
}

async function reelsApiFetch(path: string, options: ApiFetchOptions = {}): Promise<Response> {
  const { skipUnauthorizedEvent = false, headers, ...rest } = options;
  const mergedHeaders = new Headers(headers);
  if (!mergedHeaders.has('Accept')) {
    mergedHeaders.set('Accept', 'application/json');
  }

  const res = await fetch(`${API_ROOT_URL}${path}`, {
    ...rest,
    headers: mergedHeaders,
    credentials: 'include',
  });

  if (res.status === 401 && !skipUnauthorizedEvent && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_UNAUTHORIZED_EVENT));
  }

  return res;
}

export async function uploadReadyReelVideo(formData: FormData): Promise<ReelUploadResponse> {
  const res = await reelsApiFetch('/reels/upload', {
    method: 'POST',
    body: formData,
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'Tayyor videoni yuklab bo‘lmadi.')
    );
  }
  return (await res.json()) as ReelUploadResponse;
}

export async function generateReelJob(formData: FormData): Promise<ReelGenerateResponse> {
  const res = await reelsApiFetch('/reels/generate', {
    method: 'POST',
    body: formData,
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'Reel yaratishni boshlab bo‘lmadi.')
    );
  }
  return (await res.json()) as ReelGenerateResponse;
}

export async function fetchReelJobs(limit = 25): Promise<ReelJobItem[]> {
  const res = await reelsApiFetch(`/reels/jobs?limit=${limit}`, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'Reels tarixini yuklab bo‘lmadi.')
    );
  }
  return (await res.json()) as ReelJobItem[];
}

export async function fetchReelJob(jobId: string): Promise<ReelJobItem> {
  const res = await reelsApiFetch(`/reels/jobs/${jobId}`, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'Reel holatini yuklab bo‘lmadi.')
    );
  }
  return (await res.json()) as ReelJobItem;
}

export async function publishReelJob(
  jobId: string,
  payload?: string | ReelPublishPayload
): Promise<ReelPublishResponse> {
  const bodyObj: ReelPublishPayload =
    typeof payload === 'string'
      ? { caption: payload }
      : payload
        ? payload
        : {};
  const res = await reelsApiFetch(`/reels/jobs/${jobId}/publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bodyObj),
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'Instagram’ga nashr qilib bo‘lmadi.')
    );
  }
  return (await res.json()) as ReelPublishResponse;
}

export async function publishReelTelegramJob(
  jobId: string,
  payload?: string | ReelTelegramPublishPayload
): Promise<ReelTelegramPublishResponse> {
  const bodyObj: ReelTelegramPublishPayload =
    typeof payload === 'string'
      ? { caption: payload }
      : payload
        ? payload
        : {};
  const res = await reelsApiFetch(`/reels/jobs/${jobId}/publish-telegram`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bodyObj),
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'Telegram kanalga nashr qilib bo‘lmadi.')
    );
  }
  return (await res.json()) as ReelTelegramPublishResponse;
}

export async function postReelComment(
  jobId: string,
  payload: ReelManualCommentPayload
): Promise<ReelManualCommentResponse> {
  const res = await reelsApiFetch(`/reels/jobs/${jobId}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'Izoh yuborib bo‘lmadi.')
    );
  }
  return (await res.json()) as ReelManualCommentResponse;
}

// ============================================================================
// Stage 4: AI Reading Plan Generator (Google Gemini)
// ============================================================================

export type AiBookDifficulty = 'easy' | 'medium' | 'heavy';

export interface AiPlannedBook {
  title: string;
  author: string;
  genre_slug: string;
  estimated_pages: number;
  difficulty: AiBookDifficulty;
  is_ai_addition: boolean;
  reason: string;
}

export interface AiQuartersPlan {
  Q1: AiPlannedBook[];
  Q2: AiPlannedBook[];
  Q3: AiPlannedBook[];
  Q4: AiPlannedBook[];
}

export interface AiReservePlan {
  year2: AiPlannedBook[];
  paper_reread: AiPlannedBook[];
  free_time: AiPlannedBook[];
}

export interface AiGeneratedPlan {
  overview: string;
  yearly_page_budget: number;
  quarters: AiQuartersPlan;
  reserve: AiReservePlan;
  strategy_notes: string[];
}

export interface AiPlanGeneratePayload {
  occupation: string;
  interests: string[];
  daily_page_goal: number;
  book_languages: ('uz' | 'ru' | 'en')[];
  extra_completed_books: string[];
  wishlist_books: string[];
  allow_ai_additions: boolean;
  language: 'uz' | 'en';
}

export interface AiPlanQuota {
  daily_limit: number;
  used_today: number;
  remaining_today: number;
  is_unlimited: boolean;
}

export interface AiPlanGenerateResult {
  plan_id: string;
  plan: AiGeneratedPlan;
  model_used: string;
  remaining_today: number;
  is_unlimited: boolean;
  created_at: string;
}

export interface AiPlanHistoryEntry {
  id: string;
  language: string;
  profile_input: Record<string, unknown>;
  plan: AiGeneratedPlan;
  model_used: string;
  applied_at: string | null;
  created_at: string;
}

export interface AiPlanApplyPayload {
  mode: 'merge' | 'replace_plan';
  excluded_titles: string[];
}

export interface AiPlanApplyResult {
  applied_count: number;
  skipped_count: number;
  created_catalog_books: number;
}

export async function fetchAiPlanQuota(): Promise<AiPlanQuota> {
  const res = await apiFetch('/ai/reading-plan/quota', { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'AI kvota ma’lumotini yuklab bo‘lmadi.')
    );
  }
  return (await res.json()) as AiPlanQuota;
}

export async function generateAiReadingPlan(
  payload: AiPlanGeneratePayload
): Promise<AiPlanGenerateResult> {
  const res = await apiFetch('/ai/reading-plan/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'AI mutolaa rejasini yaratib bo‘lmadi.')
    );
  }
  return (await res.json()) as AiPlanGenerateResult;
}

export async function fetchAiPlanHistory(limit = 10): Promise<AiPlanHistoryEntry[]> {
  const res = await apiFetch(`/ai/reading-plan/history?limit=${limit}`, {
    method: 'GET',
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'Oldingi AI rejalar tarixini yuklab bo‘lmadi.')
    );
  }
  return (await res.json()) as AiPlanHistoryEntry[];
}

export async function applyAiReadingPlan(
  planId: string,
  payload: AiPlanApplyPayload
): Promise<AiPlanApplyResult> {
  const res = await apiFetch(`/ai/reading-plan/${planId}/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'AI rejani javonga saqlab bo‘lmadi.')
    );
  }
  return (await res.json()) as AiPlanApplyResult;
}

// =========================================================================
// Stage 5: Context-Aware, Spoiler-Safe AI Book Chat ("AI Suhbat")
// =========================================================================

export interface AiChatQuota {
  daily_limit: number;
  used_today: number;
  remaining_today: number;
  is_unlimited: boolean;
}

export interface AiChatBookBrief {
  id: string;
  title: string;
  author: string;
  cover_url: string | null;
  shelf_status: string | null;
  current_page: number | null;
  total_pages: number | null;
}

export interface AiChatSessionItem {
  id: string;
  book_id: string | null;
  title: string;
  language: string;
  book: AiChatBookBrief | null;
  created_at: string;
  updated_at: string;
}

export interface AiChatMessageItem {
  id: string;
  session_id: string;
  role: 'user' | 'assistant';
  content: string;
  model_used: string | null;
  created_at: string;
}

export async function fetchAiChatQuota(): Promise<AiChatQuota> {
  const res = await apiFetch('/ai/chat/quota', { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'AI suhbat kvotasini yuklab bo‘lmadi.')
    );
  }
  return (await res.json()) as AiChatQuota;
}

export async function fetchAiChatSessions(bookId?: string | null): Promise<AiChatSessionItem[]> {
  const qs = bookId ? `?book_id=${encodeURIComponent(bookId)}` : '';
  const res = await apiFetch(`/ai/chat/sessions${qs}`, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'AI suhbatlar ro‘yxatini yuklab bo‘lmadi.')
    );
  }
  return (await res.json()) as AiChatSessionItem[];
}

export async function createAiChatSession(payload: {
  book_id?: string | null;
  title?: string;
  language: 'uz' | 'en';
}): Promise<AiChatSessionItem> {
  const res = await apiFetch('/ai/chat/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'Yangi AI suhbat yaratib bo‘lmadi.')
    );
  }
  return (await res.json()) as AiChatSessionItem;
}

export async function fetchAiChatMessages(sessionId: string): Promise<AiChatMessageItem[]> {
  const res = await apiFetch(`/ai/chat/sessions/${sessionId}/messages`, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'Suhbat xabarlarini yuklab bo‘lmadi.')
    );
  }
  return (await res.json()) as AiChatMessageItem[];
}

export async function deleteAiChatSession(sessionId: string): Promise<void> {
  const res = await apiFetch(`/ai/chat/sessions/${sessionId}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 204) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'Suhbatni o‘chirib bo‘lmadi.')
    );
  }
}

export interface AiChatStreamHandlers {
  onDelta: (text: string) => void;
  onReset?: () => void;
  onDone: (event: {
    message_id: string;
    model_used: string;
    remaining_today: number;
  }) => void;
  onError?: (detail: string) => void;
}

export async function streamAiChatMessage(
  sessionId: string,
  payload: { content: string; language: 'uz' | 'en' },
  handlers: AiChatStreamHandlers,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/ai/chat/sessions/${sessionId}/messages`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (res.status === 401 && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_UNAUTHORIZED_EVENT));
  }

  if (!res.ok) {
    throw new ApiError(
      res.status,
      await extractErrorDetail(res, 'AI javobini yuklab bo‘lmadi.')
    );
  }

  const processLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('data:')) return;
    const jsonPart = trimmed.slice(5).trim();
    if (!jsonPart) return;
    try {
      const parsed = JSON.parse(jsonPart) as
        | { type: 'delta'; text?: string }
        | { type: 'reset' }
        | { type: 'done'; message_id?: string; model_used?: string; remaining_today?: number }
        | { type: 'error'; detail?: string };
      if (parsed.type === 'reset') {
        handlers.onReset?.();
      } else if (parsed.type === 'delta' && typeof parsed.text === 'string') {
        handlers.onDelta(parsed.text);
      } else if (parsed.type === 'done') {
        handlers.onDone({
          message_id: parsed.message_id || '',
          model_used: parsed.model_used || '',
          remaining_today:
            typeof parsed.remaining_today === 'number' ? parsed.remaining_today : 0,
        });
      } else if (parsed.type === 'error') {
        handlers.onError?.(parsed.detail || 'AI xatoligi yuz berdi.');
      }
    } catch {
      // Ignore malformed SSE chunk
    }
  };

  if (!res.body) {
    const fullText = await res.text();
    for (const line of fullText.split('\n')) {
      processLine(line);
    }
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      processLine(line);
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const line of buffer.split('\n')) {
      processLine(line);
    }
  }
}
