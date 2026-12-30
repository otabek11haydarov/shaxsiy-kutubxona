export type BookStatus = 'reading' | 'want_to_read' | 'completed' | 'reserve';

export type BookFormat = 'paper' | 'audio' | 'ebook';

export type BookTrack = 'main' | 'parallel';

export type Quarter = 'Q1' | 'Q2' | 'Q3' | 'Q4';

export type ReserveCategory = 'year2' | 'paper_reread' | 'free_time' | 'parallel';

export type ActiveView =
  | 'dashboard'
  | 'reading'
  | 'want_to_read'
  | 'completed'
  | 'reserve'
  | 'ai_planner'
  | 'ai_chat'
  | 'admin'
  | 'reels';

export type ThemeMode = 'dark' | 'light';

export type UserRole = 'user' | 'admin' | 'super_admin';

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  avatar_url: string | null;
  role: UserRole;
  is_active?: boolean;
  daily_page_goal: number;
}

export function isAdminRole(role?: string | null): boolean {
  return role === 'admin' || role === 'super_admin';
}

export function isSuperAdminRole(role?: string | null): boolean {
  return role === 'super_admin';
}

export interface QuoteItem {
  id: string;
  content: string;
  pageNumber?: number | null;
}

export interface Book {
  id: string; // user_books.id
  bookId?: string; // global books.id
  title: string;
  author: string;
  genre: string;
  genreEn?: string | null;
  status: BookStatus;
  format: BookFormat;
  track: BookTrack | null;
  quarter: Quarter | null;
  reserveCategory: ReserveCategory | null;
  totalPages: number;
  currentPage: number;
  rating: number | null;
  notes: string;
  quotes: string[];
  quoteItems?: QuoteItem[];
  startedAt: string | null;
  completedAt: string | null;
  rereadOnPaper: boolean;
  priorityOrder?: number;
  coverUrl?: string;
}

export interface ReadingLog {
  id: string;
  date: string; // YYYY-MM-DD in local timezone
  pages: number;
  bookId: string;
  bookTitle?: string;
}

export interface ToastItem {
  id: string;
  message: string;
  type: 'success' | 'info' | 'error';
}

export interface LibraryPersistedState {
  version: 1 | 2;
  patchRev?: number;
  theme: ThemeMode;
  dailyGoal: number;
  books: Book[];
  readingLogs: ReadingLog[];
}

export interface CompleteBookPayload {
  rating: number;
  notes?: string;
  rereadOnPaper: boolean;
  logRemainingPages: boolean;
}

export type NewBookInput = Omit<Book, 'id' | 'quotes'> & {
  quotes?: string[];
  catalogBookId?: string;
};

export const STATUS_LABELS: Record<BookStatus, string> = {
  reading: "Hozir o'qiyotganlarim",
  want_to_read: "O'qimoqchi bo'lganlarim",
  completed: "O'qiganlarim",
  reserve: 'Zaxira javoni',
};

export const STATUS_SHORT_LABELS: Record<BookStatus, string> = {
  reading: "O'qilmoqda",
  want_to_read: 'Rejada',
  completed: "O'qilgan",
  reserve: 'Zaxirada',
};

export const FORMAT_LABELS: Record<BookFormat, string> = {
  paper: "Qog'oz",
  audio: 'Audio',
  ebook: 'Elektron',
};

export const TRACK_LABELS: Record<BookTrack, string> = {
  main: 'Asosiy',
  parallel: 'Parallel',
};

export const QUARTER_LABELS: Record<Quarter, string> = {
  Q1: '1-chorak',
  Q2: '2-chorak',
  Q3: '3-chorak',
  Q4: '4-chorak',
};

export const QUARTER_ORDER: Quarter[] = ['Q1', 'Q2', 'Q3', 'Q4'];

export const RESERVE_LABELS: Record<ReserveCategory, string> = {
  year2: '2-yil asosiy',
  paper_reread: "Qog'ozda qayta o'qish",
  free_time: "Bo'sh vaqt",
  parallel: 'Parallel',
};

export const GENRE_OPTIONS: string[] = [
  'Diniy-tarixiy',
  "Diniy-ma'rifiy",
  'Tarix',
  'Tarix va siyosat',
  "O'zbek adabiyoti",
  'Jahon adabiyoti',
  'Ilmiy-fantastika',
  'Geopolitika',
  'Siyosat va media',
  'Siyosiy falsafa',
  'Psixologik triller',
  'Biznes va iqtisod',
  'Data va sport',
  'Shaxsiy rivojlanish',
  'Falsafa',
  'Boshqa',
];

const UZBEK_MONTHS_FULL = [
  'yanvar',
  'fevral',
  'mart',
  'aprel',
  'may',
  'iyun',
  'iyul',
  'avgust',
  'sentabr',
  'oktabr',
  'noyabr',
  'dekabr',
];

const UZBEK_MONTHS_SHORT = [
  'yan',
  'fev',
  'mar',
  'apr',
  'may',
  'iyn',
  'iyl',
  'avg',
  'sen',
  'okt',
  'noy',
  'dek',
];

export function getLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseLocalDate(dateStr: string): Date {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    return new Date();
  }
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

export function addDaysToDateString(dateStr: string, days: number): string {
  const d = parseLocalDate(dateStr);
  d.setDate(d.getDate() + days);
  return getLocalDateString(d);
}

export function formatUzbekDate(dateStr: string): string {
  const d = parseLocalDate(dateStr);
  return `${d.getDate()}-${UZBEK_MONTHS_FULL[d.getMonth()]}, ${d.getFullYear()}`;
}

export function formatUzbekShortDate(dateStr: string): string {
  const d = parseLocalDate(dateStr);
  return `${d.getDate()}-${UZBEK_MONTHS_SHORT[d.getMonth()]}`;
}

export function getLastNDays(n: number, endDateStr: string = getLocalDateString()): string[] {
  const dates: string[] = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    dates.push(addDaysToDateString(endDateStr, -i));
  }
  return dates;
}

export function normalizeUzbekSearch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’ʼ`´ʻ]/g, "'")
    .trim();
}

export function isPaperRereadBook(book: Book): boolean {
  return (
    (book.status === 'reserve' && (book.reserveCategory ?? 'free_time') === 'paper_reread') ||
    (book.status === 'completed' && book.rereadOnPaper === true)
  );
}

export function isParallelShelfBook(book: Book): boolean {
  return (
    (book.status === 'reserve' && book.reserveCategory === 'parallel') ||
    ((book.status === 'reading' || book.status === 'want_to_read') && book.track === 'parallel')
  );
}

export function matchesReserveTab(book: Book, tab: ReserveCategory): boolean {
  if (tab === 'paper_reread') {
    return isPaperRereadBook(book);
  }
  if (tab === 'parallel') {
    return isParallelShelfBook(book);
  }
  return book.status === 'reserve' && (book.reserveCategory ?? 'free_time') === tab;
}

export function isReserveShelfBook(book: Book): boolean {
  return (
    book.status === 'reserve' ||
    (book.status === 'completed' && book.rereadOnPaper === true) ||
    ((book.status === 'reading' || book.status === 'want_to_read') && book.track === 'parallel')
  );
}
