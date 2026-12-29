import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BookCheck,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Edit3,
  FileWarning,
  Globe,
  ImagePlus,
  Laptop,
  ListFilter,
  Loader2,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  User,
  UserCheck,
  UserX,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { GENRE_OPTIONS } from '../types/book';
import {
  AdminAuditLogItem,
  AdminBookItem,
  AdminErrorLogItem,
  AdminOverview,
  AdminRequestLogItem,
  AdminSessionItem,
  AdminUserItem,
  ApiError,
  deleteAdminBook,
  downloadAdminErrorsCsv,
  downloadAdminRequestsCsv,
  fetchAdminAuditLogs,
  fetchAdminBooks,
  fetchAdminErrors,
  fetchAdminOverview,
  fetchAdminRequests,
  fetchAdminSessions,
  fetchAdminUsers,
  fetchCatalogGenres,
  resolveAdminError,
  revokeAdminSession,
  updateAdminBook,
  updateAdminUser,
  uploadAdminBookCover,
} from '../services/api';
import { useLibraryStore } from '../hooks/useLibraryStore';
import { translateGenre, useI18n } from '../i18n/I18nContext';

type AdminTab = 'overview' | 'books' | 'users' | 'sessions' | 'requests' | 'errors';

const UserIdentityBadge: React.FC<{
  userName: string | null;
  userEmail: string | null;
  ipAddress: string | null;
}> = ({ userName, userEmail, ipAddress }) => {
  const { t } = useI18n();
  if (userEmail) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-2.5 py-0.5 text-[11px] font-semibold text-accent">
        <User className="h-3 w-3 shrink-0" />
        <span>{userName ? `${userName} (${userEmail})` : userEmail}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[11px] font-medium text-muted">
      <Globe className="h-3 w-3 shrink-0" />
      <span>
        {t('admin.anonymousSystem')}
        {ipAddress ? ` · ${ipAddress}` : ''}
      </span>
    </span>
  );
};

function formatDateTime(iso: string | null | undefined, lang: 'uz' | 'en'): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString(lang === 'en' ? 'en-US' : 'uz-UZ', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const AdminPage: React.FC = () => {
  const { user, pushToast, refreshLibrary } = useLibraryStore();
  const { lang, t } = useI18n();

  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [loading, setLoading] = useState(false);

  // Tab 1: Overview
  const [overview, setOverview] = useState<AdminOverview | null>(null);

  // Tab 2: Catalog Moderation + Full Book Details Editor Modal
  const [bookStatusFilter, setBookStatusFilter] = useState<'' | 'pending' | 'verified' | 'rejected'>('');
  const [bookQuery, setBookQuery] = useState('');
  const [bookPage, setBookPage] = useState(1);
  const [booksData, setBooksData] = useState<{ items: AdminBookItem[]; total: number }>({
    items: [],
    total: 0,
  });
  const [catalogGenreNames, setCatalogGenreNames] = useState<string[]>([]);
  const [editingBook, setEditingBook] = useState<AdminBookItem | null>(null);
  const [editDraft, setEditDraft] = useState<{
    title: string;
    authorsInput: string;
    primaryGenre: string;
    customGenre: string;
    extraGenresInput: string;
    difficulty: 'easy' | 'medium' | 'heavy';
    verification_status: 'verified' | 'pending' | 'rejected';
    default_pages: string;
    published_year: string;
    language: string;
    isbn_13: string;
    description: string;
    cover_url: string;
  }>({
    title: '',
    authorsInput: '',
    primaryGenre: GENRE_OPTIONS[0],
    customGenre: '',
    extraGenresInput: '',
    difficulty: 'medium',
    verification_status: 'verified',
    default_pages: '200',
    published_year: '',
    language: 'uz',
    isbn_13: '',
    description: '',
    cover_url: '',
  });
  const [editCoverFile, setEditCoverFile] = useState<File | null>(null);
  const [editCoverPreview, setEditCoverPreview] = useState<string | null>(null);
  const [savingBook, setSavingBook] = useState(false);
  const editCoverInputRef = useRef<HTMLInputElement | null>(null);

  const genreDropdownOptions = useMemo(() => {
    const set = new Set<string>(GENRE_OPTIONS.filter((g) => g !== 'Boshqa'));
    for (const g of catalogGenreNames) {
      if (g && g !== 'Boshqa') set.add(g);
    }
    return [...Array.from(set), 'Boshqa'];
  }, [catalogGenreNames]);

  useEffect(() => {
    let active = true;
    void fetchCatalogGenres().then((rows) => {
      if (active && rows.length > 0) {
        setCatalogGenreNames(rows.map((r) => r.name_uz));
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!editingBook) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingBook) {
        setEditingBook(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingBook, savingBook]);

  const openBookEditor = (book: AdminBookItem) => {
    const primary = book.genres.find((g) => g.is_primary) ?? book.genres[0];
    const extras = book.genres
      .filter((g) => g !== primary)
      .map((g) => g.name_uz)
      .join(', ');
    const primaryName = primary?.name_uz ?? '';
    const inOptions = Boolean(primaryName && genreDropdownOptions.includes(primaryName));

    setEditingBook(book);
    setEditDraft({
      title: book.title,
      authorsInput: book.authors.map((a) => a.name).join(', '),
      primaryGenre: inOptions ? primaryName : primaryName ? 'Boshqa' : genreDropdownOptions[0],
      customGenre: inOptions ? '' : primaryName,
      extraGenresInput: extras,
      difficulty: book.difficulty,
      verification_status: book.verification_status,
      default_pages: book.default_pages ? String(book.default_pages) : '',
      published_year: book.published_year ? String(book.published_year) : '',
      language: book.language || 'uz',
      isbn_13: book.isbn_13 ?? '',
      description: book.description ?? '',
      cover_url: book.cover_url ?? '',
    });
    setEditCoverFile(null);
    setEditCoverPreview(null);
  };

  const handleEditCoverFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      pushToast(t('admin.errCoverType'), 'error');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      pushToast(t('admin.errCoverSize'), 'error');
      return;
    }
    setEditCoverFile(file);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setEditCoverPreview(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  // Tab 3: Users
  const [userQuery, setUserQuery] = useState('');
  const [usersList, setUsersList] = useState<AdminUserItem[]>([]);

  // Tab 4: Sessions
  const [activeSessionsOnly, setActiveSessionsOnly] = useState(true);
  const [sessionsList, setSessionsList] = useState<AdminSessionItem[]>([]);

  // Tab 5: User Requests (request_logs)
  const [reqUserFilter, setReqUserFilter] = useState('');
  const [reqMethodFilter, setReqMethodFilter] = useState('');
  const [reqStatusGroupFilter, setReqStatusGroupFilter] = useState<'' | '2xx' | '4xx' | '5xx'>('');
  const [reqPathFilter, setReqPathFilter] = useState('');
  const [requestsList, setRequestsList] = useState<AdminRequestLogItem[]>([]);
  const [expandedRequestId, setExpandedRequestId] = useState<string | null>(null);
  const [exportingReqCsv, setExportingReqCsv] = useState(false);

  // Tab 6: Errors & Audit Logs
  const [errorStatusFilter, setErrorStatusFilter] = useState<'' | '500' | '400'>('');
  const [errorResolvedFilter, setErrorResolvedFilter] = useState<'all' | 'unresolved' | 'resolved'>('all');
  const [errorsList, setErrorsList] = useState<AdminErrorLogItem[]>([]);
  const [expandedErrorId, setExpandedErrorId] = useState<string | null>(null);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [exportingCsv, setExportingCsv] = useState(false);

  const loadOverview = useCallback(async () => {
    const data = await fetchAdminOverview();
    setOverview(data);
  }, []);

  const loadBooks = useCallback(async () => {
    const data = await fetchAdminBooks({
      status: bookStatusFilter,
      q: bookQuery,
      page: bookPage,
      page_size: 25,
    });
    setBooksData({ items: data.items, total: data.total });
  }, [bookStatusFilter, bookQuery, bookPage]);

  const loadUsers = useCallback(async () => {
    const data = await fetchAdminUsers(userQuery);
    setUsersList(data);
  }, [userQuery]);

  const loadSessions = useCallback(async () => {
    const data = await fetchAdminSessions(activeSessionsOnly);
    setSessionsList(data);
  }, [activeSessionsOnly]);

  const loadRequests = useCallback(async () => {
    const data = await fetchAdminRequests({
      user_email: reqUserFilter,
      method: reqMethodFilter,
      status_group: reqStatusGroupFilter,
      path: reqPathFilter,
      limit: 100,
    });
    setRequestsList(data);
  }, [reqUserFilter, reqMethodFilter, reqStatusGroupFilter, reqPathFilter]);

  const loadErrorsAndAudit = useCallback(async () => {
    const [errs, audits] = await Promise.all([
      fetchAdminErrors({
        status_code: errorStatusFilter === '500' ? 500 : undefined,
        resolved:
          errorResolvedFilter === 'all'
            ? undefined
            : errorResolvedFilter === 'resolved',
        limit: 50,
      }),
      fetchAdminAuditLogs(50),
    ]);
    const filteredErrs =
      errorStatusFilter === '400'
        ? errs.filter((e) => e.status_code >= 400 && e.status_code < 500)
        : errs;
    setErrorsList(filteredErrs);
    setAuditLogs(audits);
  }, [errorStatusFilter, errorResolvedFilter]);

  const refreshActiveTab = useCallback(async () => {
    setLoading(true);
    try {
      if (activeTab === 'overview') {
        await loadOverview();
      } else if (activeTab === 'books') {
        await loadBooks();
      } else if (activeTab === 'users') {
        await loadUsers();
      } else if (activeTab === 'sessions') {
        await loadSessions();
      } else if (activeTab === 'requests') {
        await loadRequests();
      } else if (activeTab === 'errors') {
        await loadErrorsAndAudit();
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : t('admin.errLoadFailed');
      pushToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [
    activeTab,
    loadOverview,
    loadBooks,
    loadUsers,
    loadSessions,
    loadRequests,
    loadErrorsAndAudit,
    pushToast,
    t,
  ]);

  useEffect(() => {
    void refreshActiveTab();
  }, [refreshActiveTab]);

  // Actions
  const handleQuickVerify = async (
    bookId: string,
    nextStatus: 'verified' | 'rejected'
  ) => {
    try {
      const updated = await updateAdminBook(bookId, { verification_status: nextStatus });
      setBooksData((prev) => ({
        ...prev,
        items: prev.items.map((b) => (b.id === bookId ? updated : b)),
      }));
      void loadOverview();
      pushToast(
        nextStatus === 'verified'
          ? t('admin.toastBookApproved', { title: updated.title })
          : t('admin.toastBookRejected', { title: updated.title }),
        'success'
      );
    } catch (err) {
      pushToast(err instanceof ApiError ? err.detail : t('admin.errGeneric'), 'error');
    }
  };

  const handleSaveBookEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBook) return;

    const cleanedTitle = editDraft.title.trim();
    if (!cleanedTitle) {
      pushToast(t('admin.errTitleRequired'), 'error');
      return;
    }

    const authorNames = editDraft.authorsInput
      .split(',')
      .map((a) => a.trim())
      .filter(Boolean);

    const resolvedPrimaryGenre =
      editDraft.primaryGenre === 'Boshqa'
        ? editDraft.customGenre.trim() || 'Boshqa'
        : editDraft.primaryGenre.trim();
    const extraGenres = editDraft.extraGenresInput
      .split(',')
      .map((g) => g.trim())
      .filter((g) => g && g.toLowerCase() !== resolvedPrimaryGenre.toLowerCase());
    const genreNames = resolvedPrimaryGenre
      ? [resolvedPrimaryGenre, ...extraGenres]
      : extraGenres;

    const parsedPages = editDraft.default_pages.trim()
      ? Math.max(1, Math.round(Number(editDraft.default_pages)))
      : null;
    if (parsedPages !== null && Number.isNaN(parsedPages)) {
      pushToast(t('modal.errPagesRange'), 'error');
      return;
    }

    const parsedYear = editDraft.published_year.trim()
      ? Math.round(Number(editDraft.published_year))
      : null;
    if (parsedYear !== null && (Number.isNaN(parsedYear) || parsedYear < 500 || parsedYear > 2100)) {
      pushToast(t('admin.errGeneric'), 'error');
      return;
    }

    setSavingBook(true);
    try {
      let updated = await updateAdminBook(editingBook.id, {
        title: cleanedTitle,
        author_names: authorNames,
        genre_names: genreNames,
        difficulty: editDraft.difficulty,
        verification_status: editDraft.verification_status,
        default_pages: parsedPages,
        published_year: parsedYear,
        language: editDraft.language.trim() || 'uz',
        isbn_13: editDraft.isbn_13.trim() || null,
        description: editDraft.description.trim() || null,
        ...(!editCoverFile ? { cover_url: editDraft.cover_url.trim() || null } : {}),
      });

      if (editCoverFile) {
        updated = await uploadAdminBookCover(editingBook.id, editCoverFile);
      }

      setBooksData((prev) => ({
        ...prev,
        items: prev.items.map((b) => (b.id === updated.id ? updated : b)),
      }));
      setEditingBook(null);
      setEditCoverFile(null);
      setEditCoverPreview(null);
      void loadOverview();
      await refreshLibrary();
      pushToast(t('admin.toastBookSaved', { title: updated.title }), 'success');
    } catch (err) {
      pushToast(err instanceof ApiError ? err.detail : t('admin.errGeneric'), 'error');
    } finally {
      setSavingBook(false);
    }
  };

  const handleSoftDeleteBook = async (book: AdminBookItem) => {
    try {
      await deleteAdminBook(book.id);
      setBooksData((prev) => ({
        items: prev.items.filter((b) => b.id !== book.id),
        total: Math.max(0, prev.total - 1),
      }));
      void loadOverview();
      void refreshLibrary();
      pushToast(t('admin.toastBookDeleted', { title: book.title }), 'info');
    } catch (err) {
      pushToast(err instanceof ApiError ? err.detail : t('admin.errGeneric'), 'error');
    }
  };

  const handleToggleUserRole = async (target: AdminUserItem) => {
    const nextRole = target.role === 'admin' ? 'user' : 'admin';
    try {
      const updated = await updateAdminUser(target.id, { role: nextRole });
      setUsersList((prev) => prev.map((u) => (u.id === target.id ? updated : u)));
      pushToast(t('admin.toastUserUpdated'), 'success');
    } catch (err) {
      pushToast(err instanceof ApiError ? err.detail : t('admin.errGeneric'), 'error');
    }
  };

  const handleToggleUserActive = async (target: AdminUserItem) => {
    const nextActive = !target.is_active;
    try {
      const updated = await updateAdminUser(target.id, { is_active: nextActive });
      setUsersList((prev) => prev.map((u) => (u.id === target.id ? updated : u)));
      pushToast(t('admin.toastUserUpdated'), 'info');
    } catch (err) {
      pushToast(err instanceof ApiError ? err.detail : t('admin.errGeneric'), 'error');
    }
  };

  const handleRevokeSession = async (session: AdminSessionItem) => {
    try {
      const updated = await revokeAdminSession(session.id);
      setSessionsList((prev) =>
        activeSessionsOnly
          ? prev.filter((s) => s.id !== session.id)
          : prev.map((s) => (s.id === session.id ? updated : s))
      );
      void loadOverview();
      pushToast(t('admin.toastSessionRevoked'), 'info');
    } catch (err) {
      pushToast(err instanceof ApiError ? err.detail : t('admin.errGeneric'), 'error');
    }
  };

  const handleToggleResolveError = async (errItem: AdminErrorLogItem) => {
    try {
      const updated = await resolveAdminError(errItem.id, !errItem.resolved);
      setErrorsList((prev) => prev.map((e) => (e.id === errItem.id ? updated : e)));
      void loadOverview();
      pushToast(t('admin.toastErrorUpdated'), 'success');
    } catch (err) {
      pushToast(err instanceof ApiError ? err.detail : t('admin.errGeneric'), 'error');
    }
  };

  const handleExportCsv = async () => {
    setExportingCsv(true);
    try {
      await downloadAdminErrorsCsv();
      pushToast(t('admin.toastErrorsCsvDownloaded'), 'success');
    } catch (err) {
      pushToast(err instanceof ApiError ? err.detail : t('admin.errGeneric'), 'error');
    } finally {
      setExportingCsv(false);
    }
  };

  const handleExportRequestsCsv = async () => {
    setExportingReqCsv(true);
    try {
      await downloadAdminRequestsCsv({
        user_email: reqUserFilter,
        method: reqMethodFilter,
        status_group: reqStatusGroupFilter,
        path: reqPathFilter,
      });
      pushToast(t('admin.toastRequestsCsvDownloaded'), 'success');
    } catch (err) {
      pushToast(err instanceof ApiError ? err.detail : t('admin.errGeneric'), 'error');
    } finally {
      setExportingReqCsv(false);
    }
  };

  const difficultyLabel = (d: 'easy' | 'medium' | 'heavy') =>
    d === 'heavy' ? t('difficulty.hard') : t(`difficulty.${d}`);

  const tabs: Array<{
    id: AdminTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'overview', label: t('admin.tabOverview'), icon: Activity },
    { id: 'books', label: t('admin.tabBooks'), icon: BookCheck },
    { id: 'users', label: t('admin.tabUsers'), icon: Users },
    { id: 'sessions', label: t('admin.tabSessions'), icon: Laptop },
    { id: 'requests', label: t('admin.tabRequests'), icon: ListFilter },
    { id: 'errors', label: t('admin.tabErrors'), icon: FileWarning },
  ];

  const totalBookPages = Math.max(1, Math.ceil(booksData.total / 25));

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="rounded-2xl border border-line bg-surface p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent/15 border border-accent/30 text-accent">
            <Shield className="h-5 w-5" />
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-accent">
              {t('admin.badge')}
            </p>
            <h2 className="mt-0.5 font-serif text-2xl sm:text-3xl font-bold text-primary">
              {t('admin.title')}
            </h2>
            <p className="mt-1 text-xs sm:text-sm text-muted">
              {t('admin.subtitle')}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void refreshActiveTab()}
          disabled={loading}
          className="inline-flex items-center gap-2 self-start sm:self-auto rounded-xl border border-line bg-elevated px-3.5 py-2 text-xs font-semibold text-primary transition hover:border-accent hover:text-accent disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          {t('admin.refreshBtn')}
        </button>
      </section>

      {/* 6 Tabs */}
      <div
        role="tablist"
        aria-label={t('admin.title')}
        className="flex flex-wrap gap-2 rounded-2xl border border-line bg-surface p-1.5"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs sm:text-sm font-semibold transition ${
                isActive
                  ? 'bg-accent/15 text-accent border border-accent/30 shadow-sm'
                  : 'text-muted border border-transparent hover:bg-elevated hover:text-primary'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: Overview */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          {!overview ? (
            <div className="flex items-center justify-center py-16 text-muted gap-2 text-sm">
              <Loader2 className="h-5 w-5 animate-spin text-accent" />
              {t('onboarding.importing')}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="rounded-2xl border border-line bg-surface p-5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted">
                      {t('admin.kpiUsersTitle')}
                    </span>
                    <Users className="h-4 w-4 text-accent" />
                  </div>
                  <p className="mt-3 font-serif text-3xl font-bold text-primary tabular-nums">
                    {overview.total_users}
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('users')}
                    className="mt-2 text-xs font-semibold text-accent hover:underline"
                  >
                    {t('admin.tabUsers')} →
                  </button>
                </div>

                <div className="rounded-2xl border border-line bg-surface p-5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted">
                      {t('admin.tabSessions')}
                    </span>
                    <Laptop className="h-4 w-4 text-secondary" />
                  </div>
                  <p className="mt-3 font-serif text-3xl font-bold text-primary tabular-nums">
                    {overview.active_sessions}
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('sessions')}
                    className="mt-2 text-xs font-semibold text-secondary hover:underline"
                  >
                    {t('admin.tabSessions')} →
                  </button>
                </div>

                <div className="rounded-2xl border border-line bg-surface p-5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted">
                      {t('admin.kpiPendingTitle')}
                    </span>
                    <Clock className="h-4 w-4 text-amber-500" />
                  </div>
                  <p className="mt-3 font-serif text-3xl font-bold text-primary tabular-nums">
                    {overview.books_by_status.pending}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setBookStatusFilter('pending');
                      setBookPage(1);
                      setActiveTab('books');
                    }}
                    className="mt-2 text-xs font-semibold text-amber-500 hover:underline"
                  >
                    {t('admin.kpiPendingAction')}
                  </button>
                </div>

                <div className="rounded-2xl border border-line bg-surface p-5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted">
                      {t('admin.kpiErrorsTitle')}
                    </span>
                    <AlertTriangle
                      className={`h-4 w-4 ${
                        overview.unresolved_errors_24h > 0 ? 'text-red-500' : 'text-emerald-500'
                      }`}
                    />
                  </div>
                  <p className="mt-3 font-serif text-3xl font-bold text-primary tabular-nums">
                    {overview.unresolved_errors_24h}{' '}
                    <span className="text-sm font-sans font-normal text-muted">
                      / {overview.total_errors_24h}
                    </span>
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('errors')}
                    className="mt-2 text-xs font-semibold text-accent hover:underline"
                  >
                    {t('admin.tabErrors')} →
                  </button>
                </div>
              </div>

              <div className="rounded-2xl border border-line bg-surface p-5 sm:p-6">
                <h3 className="font-serif text-lg font-bold text-primary mb-4">
                  {t('admin.catalogModerationStatus')}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 tabular-nums">
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                    <span className="text-xs font-semibold text-emerald-500">
                      {t('verify.verified')}
                    </span>
                    <p className="mt-1 font-serif text-2xl font-bold text-primary">
                      {overview.books_by_status.verified}
                    </p>
                  </div>
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
                    <span className="text-xs font-semibold text-amber-500">
                      {t('verify.pending')}
                    </span>
                    <p className="mt-1 font-serif text-2xl font-bold text-primary">
                      {overview.books_by_status.pending}
                    </p>
                  </div>
                  <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4">
                    <span className="text-xs font-semibold text-red-400">
                      {t('verify.rejected')}
                    </span>
                    <p className="mt-1 font-serif text-2xl font-bold text-primary">
                      {overview.books_by_status.rejected}
                    </p>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 2: Books Moderation */}
      {activeTab === 'books' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-line bg-surface p-4 flex flex-col lg:flex-row gap-3 lg:items-center justify-between">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: '', label: t('common.all') },
                  { id: 'pending', label: t('verify.pending') },
                  { id: 'verified', label: t('verify.verified') },
                  { id: 'rejected', label: t('verify.rejected') },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id || 'all'}
                  type="button"
                  onClick={() => {
                    setBookStatusFilter(pill.id);
                    setBookPage(1);
                  }}
                  className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                    bookStatusFilter === pill.id
                      ? 'border-accent bg-accent/15 text-accent'
                      : 'border-line bg-elevated text-muted hover:text-primary'
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>

            <div className="relative w-full lg:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
              <input
                type="text"
                value={bookQuery}
                onChange={(e) => {
                  setBookQuery(e.target.value);
                  setBookPage(1);
                }}
                placeholder={t('admin.searchBookPlaceholder')}
                className="w-full rounded-xl border border-line bg-elevated pl-9 pr-3 py-2 text-xs sm:text-sm text-primary focus:border-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="rounded-2xl border border-line bg-surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead className="border-b border-line bg-elevated/60 text-[11px] uppercase tracking-wider text-muted">
                  <tr>
                    <th className="px-4 py-3">{t('admin.thBookAuthors')}</th>
                    <th className="px-4 py-3">{t('admin.thGenresDetails')}</th>
                    <th className="px-4 py-3">{t('admin.thStatus')}</th>
                    <th className="px-4 py-3 text-right">{t('admin.thActions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {booksData.items.map((book) => (
                    <tr key={book.id} className="hover:bg-elevated/30">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          {book.cover_url ? (
                            <img
                              src={book.cover_url}
                              alt={book.title}
                              className="h-12 w-8 shrink-0 rounded-md border border-line object-cover bg-elevated"
                            />
                          ) : (
                            <div className="flex h-12 w-8 shrink-0 items-center justify-center rounded-md border border-dashed border-line bg-elevated text-muted">
                              <BookOpen className="h-3.5 w-3.5" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="font-serif font-bold text-primary">{book.title}</p>
                            <p className="text-xs text-muted">
                              {book.authors.map((a) => a.name).join(', ') || t('common.unknownAuthor')} ·{' '}
                              {book.readers_count} {t('admin.thReaders').toLowerCase()}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 tabular-nums">
                        <div className="flex flex-wrap items-center gap-1 mb-1">
                          {book.genres.length > 0 ? (
                            book.genres.map((g) => (
                              <span
                                key={g.slug}
                                className="rounded-full border border-line bg-elevated px-2 py-0.5 text-[11px] font-medium text-primary"
                              >
                                {translateGenre(g.name_uz, lang, g.name_en)}
                              </span>
                            ))
                          ) : (
                            <span className="text-[11px] text-muted">{t('admin.noGenre')}</span>
                          )}
                        </div>
                        <span className="text-xs text-muted">
                          {difficultyLabel(book.difficulty)} ·{' '}
                          {book.default_pages ? t('common.pages', { count: book.default_pages }) : '—'}
                          {book.published_year ? ` · ${book.published_year}` : ''}
                          {book.language ? ` · ${book.language.toUpperCase()}` : ''}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            book.verification_status === 'verified'
                              ? 'bg-emerald-500/15 text-emerald-500'
                              : book.verification_status === 'pending'
                                ? 'bg-amber-500/15 text-amber-500'
                                : 'bg-red-500/15 text-red-400'
                          }`}
                        >
                          {t(`verify.${book.verification_status}`)}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {book.verification_status !== 'verified' && (
                            <button
                              type="button"
                              onClick={() => void handleQuickVerify(book.id, 'verified')}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 px-2.5 py-1 text-xs font-semibold text-emerald-500 hover:bg-emerald-500/25"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              {t('admin.approveBtn')}
                            </button>
                          )}
                          {book.verification_status !== 'rejected' && (
                            <button
                              type="button"
                              onClick={() => void handleQuickVerify(book.id, 'rejected')}
                              className="inline-flex items-center gap-1 rounded-lg bg-amber-500/15 border border-amber-500/35 px-2.5 py-1 text-xs font-semibold text-amber-500 hover:bg-amber-500/25"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              {t('admin.rejectBtn')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openBookEditor(book)}
                            aria-label={t('common.edit')}
                            className="inline-flex items-center gap-1 rounded-lg border border-line bg-elevated px-2.5 py-1.5 text-xs font-medium text-primary hover:border-accent hover:text-accent"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            {t('common.edit')}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSoftDeleteBook(book)}
                            aria-label={t('common.delete')}
                            className="rounded-lg border border-line bg-elevated p-1.5 text-muted hover:border-red-500/40 hover:text-red-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {booksData.items.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-4 py-10 text-center text-muted">
                        {t('admin.booksEmpty')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {booksData.total > 25 && (
              <div className="flex items-center justify-between border-t border-line px-4 py-3 text-xs text-muted">
                <span className="tabular-nums">
                  {t('admin.booksTotalCount', { count: booksData.total })} · {bookPage} / {totalBookPages}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={bookPage <= 1}
                    onClick={() => setBookPage((p) => Math.max(1, p - 1))}
                    className="rounded-lg border border-line bg-elevated px-3 py-1.5 font-semibold text-primary disabled:opacity-40"
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    disabled={bookPage >= totalBookPages}
                    onClick={() => setBookPage((p) => p + 1)}
                    className="rounded-lg border border-line bg-elevated px-3 py-1.5 font-semibold text-primary disabled:opacity-40"
                  >
                    →
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Users */}
      {activeTab === 'users' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-line bg-surface p-4 flex items-center justify-between gap-3">
            <div className="relative w-full max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
              <input
                type="text"
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
                placeholder={t('admin.searchUserPlaceholder')}
                className="w-full rounded-xl border border-line bg-elevated pl-9 pr-3 py-2 text-xs sm:text-sm text-primary focus:border-accent focus:outline-none"
              />
            </div>
            <span className="text-xs text-muted tabular-nums shrink-0">
              {usersList.length}
            </span>
          </div>

          <div className="rounded-2xl border border-line bg-surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead className="border-b border-line bg-elevated/60 text-[11px] uppercase tracking-wider text-muted">
                  <tr>
                    <th className="px-4 py-3">{t('admin.thUser')}</th>
                    <th className="px-4 py-3">{t('admin.thShelfSessions')}</th>
                    <th className="px-4 py-3">{t('admin.thLastLogin')}</th>
                    <th className="px-4 py-3">{t('admin.thRole')}</th>
                    <th className="px-4 py-3 text-right">{t('admin.thActions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {usersList.map((item) => {
                    const isSelf = user?.id === item.id;
                    const isTargetSuperAdmin = item.role === 'super_admin';
                    const canModifyTarget = !isSelf && (!isTargetSuperAdmin || user?.role === 'super_admin');
                    return (
                      <tr key={item.id} className="hover:bg-elevated/30">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            {item.avatar_url ? (
                              <img
                                src={item.avatar_url}
                                alt={item.full_name}
                                referrerPolicy="no-referrer"
                                className="h-8 w-8 rounded-full border border-line object-cover"
                              />
                            ) : (
                              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-accent/15 text-accent text-xs font-bold">
                                {item.full_name.slice(0, 2).toUpperCase()}
                              </div>
                            )}
                            <div>
                              <p className="font-semibold text-primary">
                                {item.full_name}{' '}
                                {isSelf && (
                                  <span className="ml-1 rounded-full bg-accent/15 px-2 py-0.5 text-[10px] text-accent">
                                    {t('admin.youLabel')}
                                  </span>
                                )}
                              </p>
                              <p className="text-xs text-muted">{item.email}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 tabular-nums text-xs text-muted">
                          {t('admin.userShelfMeta', {
                            books: item.books_count,
                            sessions: item.active_sessions_count,
                          })}
                        </td>
                        <td className="px-4 py-3 text-xs text-muted tabular-nums">
                          {formatDateTime(item.last_login_at, lang)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1.5">
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                item.role === 'super_admin'
                                  ? 'bg-amber-500/20 text-amber-400 border border-amber-500/35'
                                  : item.role === 'admin'
                                    ? 'bg-accent/15 text-accent'
                                    : 'bg-elevated text-muted'
                              }`}
                            >
                              {item.role === 'super_admin'
                                ? t('admin.roleSuperAdmin')
                                : item.role === 'admin'
                                  ? t('admin.roleAdmin')
                                  : t('admin.roleUser')}
                            </span>
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                item.is_active
                                  ? 'bg-emerald-500/15 text-emerald-500'
                                  : 'bg-red-500/15 text-red-400'
                              }`}
                            >
                              {item.is_active ? t('admin.statusActive') : t('admin.statusBlocked')}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={!canModifyTarget || isTargetSuperAdmin}
                              onClick={() => void handleToggleUserRole(item)}
                              className="inline-flex items-center gap-1 rounded-lg border border-line bg-elevated px-2.5 py-1.5 text-xs font-semibold text-primary transition hover:border-accent hover:text-accent disabled:opacity-35 disabled:cursor-not-allowed"
                            >
                              {item.role === 'admin' ? (
                                <>
                                  <ShieldAlert className="h-3.5 w-3.5" />
                                  {t('admin.revokeAdminBtn')}
                                </>
                              ) : (
                                <>
                                  <ShieldCheck className="h-3.5 w-3.5" />
                                  {t('admin.makeAdminBtn')}
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={!canModifyTarget}
                              onClick={() => void handleToggleUserActive(item)}
                              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition disabled:opacity-35 disabled:cursor-not-allowed ${
                                item.is_active
                                  ? 'border-red-500/35 bg-red-500/10 text-red-400 hover:bg-red-500/20'
                                  : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/20'
                              }`}
                            >
                              {item.is_active ? (
                                <>
                                  <UserX className="h-3.5 w-3.5" />
                                  {t('admin.blockBtn')}
                                </>
                              ) : (
                                <>
                                  <UserCheck className="h-3.5 w-3.5" />
                                  {t('admin.activateBtn')}
                                </>
                              )}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Sessions */}
      {activeTab === 'sessions' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-line bg-surface p-4 flex items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 text-xs sm:text-sm font-medium text-primary cursor-pointer">
              <input
                type="checkbox"
                checked={activeSessionsOnly}
                onChange={(e) => setActiveSessionsOnly(e.target.checked)}
                className="h-4 w-4 rounded accent-amber-500"
              />
              {t('admin.onlyActiveCheckbox')}
            </label>
            <span className="text-xs text-muted tabular-nums">
              {t('admin.activeSessionsCount', { count: sessionsList.length })}
            </span>
          </div>

          <div className="rounded-2xl border border-line bg-surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead className="border-b border-line bg-elevated/60 text-[11px] uppercase tracking-wider text-muted">
                  <tr>
                    <th className="px-4 py-3">{t('admin.thUser')}</th>
                    <th className="px-4 py-3">{t('admin.thDeviceIp')}</th>
                    <th className="px-4 py-3">{t('admin.thCreatedLastSeen')}</th>
                    <th className="px-4 py-3">{t('admin.thStatusCol')}</th>
                    <th className="px-4 py-3 text-right">{t('admin.thActionCol')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {sessionsList.map((sess) => {
                    const isRevoked = Boolean(sess.revoked_at);
                    return (
                      <tr key={sess.id} className="hover:bg-elevated/30">
                        <td className="px-4 py-3">
                          <p className="font-semibold text-primary">
                            {sess.user_full_name}{' '}
                            {sess.is_current && (
                              <span className="ml-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-500">
                                {t('admin.youLabel')}
                              </span>
                            )}
                          </p>
                          <p className="text-xs text-muted">{sess.user_email}</p>
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-medium text-primary">
                            {sess.device_label || '—'}
                          </p>
                          <p className="text-xs font-mono text-muted">
                            IP: {sess.ip_address || '—'}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-xs text-muted tabular-nums">
                          {formatDateTime(sess.last_seen_at, lang)}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                              isRevoked
                                ? 'bg-red-500/15 text-red-400'
                                : 'bg-emerald-500/15 text-emerald-500'
                            }`}
                          >
                            {isRevoked ? t('admin.sessionRevokedBadge') : t('admin.statusActive')}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          {!isRevoked && (
                            <button
                              type="button"
                              onClick={() => void handleRevokeSession(sess)}
                              className="inline-flex items-center gap-1 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-400 transition hover:bg-red-500/20"
                            >
                              {t('admin.revokeSessionBtn')}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {sessionsList.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-10 text-center text-muted">
                        {t('admin.sessionsEmpty')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: User Requests */}
      {activeTab === 'requests' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-line bg-surface p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 flex-1">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted" />
                <input
                  type="text"
                  aria-label={t('admin.filterEmailPlaceholder')}
                  value={reqUserFilter}
                  onChange={(e) => setReqUserFilter(e.target.value)}
                  placeholder={t('admin.filterEmailPlaceholder')}
                  className="w-full rounded-xl border border-line bg-elevated pl-8 pr-3 py-2 text-xs text-primary focus:border-accent focus:outline-none"
                />
              </div>

              <select
                aria-label={t('admin.allMethods')}
                value={reqMethodFilter}
                onChange={(e) => setReqMethodFilter(e.target.value)}
                className="rounded-xl border border-line bg-elevated px-3 py-2 text-xs font-medium text-primary focus:border-accent focus:outline-none"
              >
                <option value="">{t('admin.allMethods')}</option>
                <option value="GET">GET</option>
                <option value="POST">POST</option>
                <option value="PATCH">PATCH</option>
                <option value="PUT">PUT</option>
                <option value="DELETE">DELETE</option>
              </select>

              <select
                aria-label={t('admin.allStatuses2xx')}
                value={reqStatusGroupFilter}
                onChange={(e) =>
                  setReqStatusGroupFilter(e.target.value as '' | '2xx' | '4xx' | '5xx')
                }
                className="rounded-xl border border-line bg-elevated px-3 py-2 text-xs font-medium text-primary focus:border-accent focus:outline-none"
              >
                <option value="">{t('admin.allStatuses2xx')}</option>
                <option value="2xx">{t('admin.status2xx')}</option>
                <option value="4xx">{t('admin.status4xx')}</option>
                <option value="5xx">{t('admin.status5xx')}</option>
              </select>

              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted" />
                <input
                  type="text"
                  aria-label={t('admin.filterPathPlaceholder')}
                  value={reqPathFilter}
                  onChange={(e) => setReqPathFilter(e.target.value)}
                  placeholder={t('admin.filterPathPlaceholder')}
                  className="w-full rounded-xl border border-line bg-elevated pl-8 pr-3 py-2 text-xs text-primary focus:border-accent focus:outline-none"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleExportRequestsCsv()}
              disabled={exportingReqCsv}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-stone-950 transition hover:bg-accentHover disabled:opacity-50 shrink-0"
            >
              {exportingReqCsv ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {t('admin.exportCsvBtn')}
            </button>
          </div>

          <div className="rounded-2xl border border-line bg-surface overflow-hidden">
            <div className="divide-y divide-line">
              {requestsList.map((req) => {
                const isExpanded = expandedRequestId === req.id;
                const hasDetails = Boolean(req.query_params || req.request_summary || req.user_agent);
                const statusClass =
                  req.status_code >= 500
                    ? 'bg-red-500/15 text-red-400 border border-red-500/30'
                    : req.status_code >= 400
                      ? 'bg-amber-500/15 text-amber-500 border border-amber-500/30'
                      : 'bg-emerald-500/15 text-emerald-500 border border-emerald-500/30';

                return (
                  <div key={req.id} className="p-4 space-y-2.5 hover:bg-elevated/20">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`rounded-md px-2 py-0.5 font-mono text-xs font-bold ${statusClass}`}>
                            {req.status_code}
                          </span>
                          <span className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[11px] font-bold text-primary">
                            {req.method}
                          </span>
                          <span className="font-mono text-xs font-semibold text-primary break-all">
                            {req.path}
                          </span>
                          <span className="text-[11px] text-muted tabular-nums">
                            {req.duration_ms} ms
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <UserIdentityBadge
                            userName={req.user_name}
                            userEmail={req.user_email}
                            ipAddress={req.ip_address}
                          />
                          <span className="text-[11px] text-muted tabular-nums">
                            {formatDateTime(req.created_at, lang)} · Req:{' '}
                            <span className="font-mono">{req.request_id.slice(0, 8)}</span>
                            {req.user_email && req.ip_address ? ` · IP: ${req.ip_address}` : ''}
                          </span>
                        </div>
                      </div>

                      {hasDetails && (
                        <button
                          type="button"
                          onClick={() => setExpandedRequestId(isExpanded ? null : req.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-line bg-elevated px-2.5 py-1.5 text-xs font-medium text-muted hover:text-primary shrink-0"
                        >
                          {isExpanded ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                    </div>

                    {isExpanded && (
                      <div className="rounded-xl border border-line bg-app p-3.5 space-y-2 text-[11px] font-mono text-muted">
                        {req.query_params && (
                          <div>
                            <span className="text-accent font-semibold">{t('admin.queryParamsLabel')}</span>{' '}
                            <span className="break-all text-primary">{req.query_params}</span>
                          </div>
                        )}
                        {req.request_summary && (
                          <div>
                            <span className="text-accent font-semibold block mb-1">
                              {t('admin.requestPayloadLabel')}
                            </span>
                            <pre className="overflow-x-auto text-primary leading-relaxed">
                              {JSON.stringify(req.request_summary, null, 2)}
                            </pre>
                          </div>
                        )}
                        {req.user_agent && (
                          <div className="truncate">
                            <span className="text-accent font-semibold">User-Agent:</span>{' '}
                            <span>{req.user_agent}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {requestsList.length === 0 && (
                <div className="px-4 py-12 text-center text-sm text-muted">
                  {t('admin.requestsEmpty')}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 6: Errors & Audit Logs */}
      {activeTab === 'errors' && (
        <div className="space-y-6">
          <div className="rounded-2xl border border-line bg-surface p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={t('admin.errorsFilterLabel')}
                value={errorStatusFilter}
                onChange={(e) => setErrorStatusFilter(e.target.value as '' | '500' | '400')}
                className="rounded-xl border border-line bg-elevated px-3 py-2 text-xs font-medium text-primary focus:border-accent focus:outline-none"
              >
                <option value="">{t('admin.allStatuses2xx')}</option>
                <option value="500">{t('admin.status5xx')}</option>
                <option value="400">{t('admin.status4xx')}</option>
              </select>

              <select
                aria-label={t('admin.errorsFilterLabel')}
                value={errorResolvedFilter}
                onChange={(e) =>
                  setErrorResolvedFilter(e.target.value as 'all' | 'unresolved' | 'resolved')
                }
                className="rounded-xl border border-line bg-elevated px-3 py-2 text-xs font-medium text-primary focus:border-accent focus:outline-none"
              >
                <option value="all">{t('admin.allErrors')}</option>
                <option value="unresolved">{t('admin.unresolvedOnly')}</option>
                <option value="resolved">{t('admin.resolvedOnly')}</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() => void handleExportCsv()}
              disabled={exportingCsv}
              className="inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-stone-950 transition hover:bg-accentHover disabled:opacity-50"
            >
              {exportingCsv ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {t('admin.exportCsvBtn')}
            </button>
          </div>

          <div className="rounded-2xl border border-line bg-surface overflow-hidden">
            <div className="divide-y divide-line">
              {errorsList.map((err) => {
                const isExpanded = expandedErrorId === err.id;
                const hasExpandable = Boolean(
                  err.stack_trace || err.query_params || err.request_summary
                );
                return (
                  <div key={err.id} className="p-4 space-y-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded-md px-2 py-0.5 font-mono text-xs font-bold ${
                              err.status_code >= 500
                                ? 'bg-red-500/15 text-red-400 border border-red-500/30'
                                : 'bg-amber-500/15 text-amber-500 border border-amber-500/30'
                            }`}
                          >
                            {err.status_code}
                          </span>
                          <span className="font-mono text-xs font-semibold text-primary">
                            {err.method} {err.path}
                          </span>
                          <span className="text-xs font-medium text-accent">{err.error_type}</span>
                          {err.duration_ms !== null && (
                            <span className="text-[11px] text-muted tabular-nums">
                              {err.duration_ms} ms
                            </span>
                          )}
                        </div>
                        <p className="text-xs sm:text-sm text-primary break-words">{err.message}</p>
                        <div className="flex flex-wrap items-center gap-2">
                          <UserIdentityBadge
                            userName={err.user_name}
                            userEmail={err.user_email}
                            ipAddress={err.ip_address}
                          />
                          <span className="text-[11px] text-muted tabular-nums">
                            {formatDateTime(err.created_at, lang)} · Req:{' '}
                            <span className="font-mono">{err.request_id.slice(0, 8)}</span>
                            {err.user_email && err.ip_address ? ` · IP: ${err.ip_address}` : ''}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {hasExpandable && (
                          <button
                            type="button"
                            onClick={() => setExpandedErrorId(isExpanded ? null : err.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-line bg-elevated px-2.5 py-1.5 text-xs font-medium text-muted hover:text-primary"
                          >
                            {err.stack_trace ? 'Trace' : '...'}
                            {isExpanded ? (
                              <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleToggleResolveError(err)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                            err.resolved
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-500'
                              : 'border-line bg-elevated text-primary hover:border-accent hover:text-accent'
                          }`}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {err.resolved ? t('admin.resolvedBadge') : t('admin.markResolvedBtn')}
                        </button>
                      </div>
                    </div>

                    {isExpanded && hasExpandable && (
                      <div className="rounded-xl border border-line bg-app p-3.5 space-y-2.5 text-[11px] font-mono text-muted">
                        {err.query_params && (
                          <div>
                            <span className="text-accent font-semibold">{t('admin.queryParamsLabel')}</span>{' '}
                            <span className="break-all text-primary">{err.query_params}</span>
                          </div>
                        )}
                        {err.request_summary && (
                          <div>
                            <span className="text-accent font-semibold block mb-1">
                              {t('admin.requestPayloadLabel')}
                            </span>
                            <pre className="overflow-x-auto text-primary leading-relaxed">
                              {JSON.stringify(err.request_summary, null, 2)}
                            </pre>
                          </div>
                        )}
                        {err.stack_trace && (
                          <div>
                            <span className="text-accent font-semibold block mb-1">Stack trace:</span>
                            <pre className="overflow-x-auto leading-relaxed">
                              {err.stack_trace}
                            </pre>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {errorsList.length === 0 && (
                <div className="px-4 py-12 text-center text-sm text-muted">
                  {t('admin.errorsEmpty')}
                </div>
              )}
            </div>
          </div>

          {/* Audit History */}
          <div className="rounded-2xl border border-line bg-surface p-5">
            <h3 className="font-serif text-lg font-bold text-primary mb-3">
              {t('admin.auditHeading')}
            </h3>
            {auditLogs.length > 0 ? (
              <div className="divide-y divide-line text-xs">
                {auditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="space-y-0.5">
                      <span className="font-semibold text-accent">{log.action}</span>{' '}
                      <span className="text-muted">
                        ({log.target_type}: <span className="font-mono">{log.target_id.slice(0, 8)}</span>)
                      </span>
                      {log.admin_email && (
                        <span className="text-muted"> · {log.admin_email}</span>
                      )}
                    </div>
                    <span className="text-[11px] text-muted tabular-nums shrink-0">
                      {formatDateTime(log.created_at, lang)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted">{t('admin.auditEmpty')}</p>
            )}
          </div>
        </div>
      )}

      {/* Full Catalog Book Details Editor Modal */}
      {editingBook && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-book-edit-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onClick={() => {
            if (!savingBook) setEditingBook(null);
          }}
        >
          <div
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-line bg-surface shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-surface/95 backdrop-blur px-6 py-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-widest text-accent">
                  {t('admin.editModalKicker')}
                </p>
                <h3
                  id="admin-book-edit-title"
                  className="font-serif text-xl font-bold text-primary"
                >
                  {t('admin.editModalTitle')}
                </h3>
              </div>
              <button
                type="button"
                disabled={savingBook}
                onClick={() => setEditingBook(null)}
                aria-label={t('modal.closeAria')}
                className="rounded-lg p-2 text-muted transition hover:bg-elevated hover:text-primary disabled:opacity-40"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveBookEdit(e)} className="p-6 space-y-5">
              {/* Cover Upload + URL */}
              <div className="rounded-xl border border-line bg-elevated/50 p-4 flex flex-col sm:flex-row gap-4 items-start">
                <div className="shrink-0">
                  {editCoverPreview || editDraft.cover_url.trim() ? (
                    <img
                      src={editCoverPreview || editDraft.cover_url.trim()}
                      alt={editDraft.title || t('admin.coverSectionLabel')}
                      className="h-32 w-22 aspect-[2/3] rounded-lg border border-line object-cover shadow-md bg-surface"
                    />
                  ) : (
                    <div className="flex h-32 w-22 aspect-[2/3] flex-col items-center justify-center rounded-lg border border-dashed border-line bg-surface text-muted text-[11px] gap-1">
                      <BookOpen className="h-5 w-5" />
                      <span>{t('admin.noCover')}</span>
                    </div>
                  )}
                </div>

                <div className="flex-1 min-w-0 w-full space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="admin-edit-cover-url"
                      className="text-xs font-semibold uppercase tracking-wide text-muted"
                    >
                      {t('admin.coverSectionLabel')}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        ref={editCoverInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={handleEditCoverFileChange}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => editCoverInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-semibold text-primary transition hover:border-accent hover:text-accent"
                      >
                        <ImagePlus className="h-3.5 w-3.5" />
                        {t('admin.uploadFileBtn')}
                      </button>
                      {(editCoverPreview || editDraft.cover_url.trim()) && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditCoverFile(null);
                            setEditCoverPreview(null);
                            setEditDraft((prev) => ({ ...prev, cover_url: '' }));
                          }}
                          className="rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1.5 text-xs font-semibold text-red-400 hover:bg-red-500/20"
                        >
                          {t('common.delete')}
                        </button>
                      )}
                    </div>
                  </div>

                  <input
                    id="admin-edit-cover-url"
                    type="url"
                    value={editDraft.cover_url}
                    onChange={(e) => {
                      setEditCoverFile(null);
                      setEditCoverPreview(null);
                      setEditDraft((prev) => ({ ...prev, cover_url: e.target.value }));
                    }}
                    placeholder={t('admin.coverUrlInputPlaceholder')}
                    className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-xs sm:text-sm text-primary focus:border-accent focus:outline-none"
                  />
                  {editCoverFile && (
                    <p className="text-[11px] text-emerald-500">
                      {t('modal.selectedFile', {
                        name: editCoverFile.name,
                        kb: Math.round(editCoverFile.size / 1024),
                      })}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="admin-edit-title"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                  >
                    {t('admin.fieldBookTitle')}
                  </label>
                  <input
                    id="admin-edit-title"
                    type="text"
                    required
                    value={editDraft.title}
                    onChange={(e) =>
                      setEditDraft((prev) => ({ ...prev, title: e.target.value }))
                    }
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="admin-edit-authors"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                  >
                    {t('admin.fieldAuthors')}
                  </label>
                  <input
                    id="admin-edit-authors"
                    type="text"
                    value={editDraft.authorsInput}
                    onChange={(e) =>
                      setEditDraft((prev) => ({ ...prev, authorsInput: e.target.value }))
                    }
                    placeholder={t('admin.fieldAuthorsPlaceholder')}
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="admin-edit-genre"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                  >
                    {t('admin.fieldPrimaryGenre')}
                  </label>
                  <select
                    id="admin-edit-genre"
                    value={editDraft.primaryGenre}
                    onChange={(e) =>
                      setEditDraft((prev) => ({ ...prev, primaryGenre: e.target.value }))
                    }
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                  >
                    {genreDropdownOptions.map((g) => (
                      <option key={g} value={g}>
                        {translateGenre(g, lang)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="admin-edit-extra-genres"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                  >
                    {t('admin.fieldGenresLabel')}
                  </label>
                  <input
                    id="admin-edit-extra-genres"
                    type="text"
                    value={editDraft.extraGenresInput}
                    onChange={(e) =>
                      setEditDraft((prev) => ({ ...prev, extraGenresInput: e.target.value }))
                    }
                    placeholder={t('admin.customGenrePlaceholder')}
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                  />
                </div>

                {editDraft.primaryGenre === 'Boshqa' && (
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="admin-edit-custom-genre"
                      className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                    >
                      {t('modal.fieldCustomGenre')}
                    </label>
                    <input
                      id="admin-edit-custom-genre"
                      type="text"
                      value={editDraft.customGenre}
                      onChange={(e) =>
                        setEditDraft((prev) => ({ ...prev, customGenre: e.target.value }))
                      }
                      placeholder={t('modal.fieldCustomGenrePlaceholder')}
                      className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                    />
                  </div>
                )}

                <div>
                  <label
                    htmlFor="admin-edit-status"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                  >
                    {t('admin.fieldVerifyStatus')}
                  </label>
                  <select
                    id="admin-edit-status"
                    value={editDraft.verification_status}
                    onChange={(e) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        verification_status: e.target.value as 'verified' | 'pending' | 'rejected',
                      }))
                    }
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                  >
                    <option value="verified">{t('verify.verified')}</option>
                    <option value="pending">{t('verify.pending')}</option>
                    <option value="rejected">{t('verify.rejected')}</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="admin-edit-difficulty"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                  >
                    {t('admin.fieldDifficulty')}
                  </label>
                  <select
                    id="admin-edit-difficulty"
                    value={editDraft.difficulty}
                    onChange={(e) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        difficulty: e.target.value as 'easy' | 'medium' | 'heavy',
                      }))
                    }
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                  >
                    <option value="easy">{t('difficulty.easy')}</option>
                    <option value="medium">{t('difficulty.medium')}</option>
                    <option value="heavy">{t('difficulty.hard')}</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="admin-edit-pages"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                  >
                    {t('admin.fieldPages')}
                  </label>
                  <input
                    id="admin-edit-pages"
                    type="number"
                    min={1}
                    max={20000}
                    value={editDraft.default_pages}
                    onChange={(e) =>
                      setEditDraft((prev) => ({ ...prev, default_pages: e.target.value }))
                    }
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary tabular-nums focus:border-accent focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="admin-edit-year"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                  >
                    {t('admin.fieldYear')}
                  </label>
                  <input
                    id="admin-edit-year"
                    type="number"
                    min={500}
                    max={2100}
                    value={editDraft.published_year}
                    onChange={(e) =>
                      setEditDraft((prev) => ({ ...prev, published_year: e.target.value }))
                    }
                    placeholder="2024"
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary tabular-nums focus:border-accent focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="admin-edit-language"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                  >
                    {t('admin.fieldLang')}
                  </label>
                  <select
                    id="admin-edit-language"
                    value={editDraft.language}
                    onChange={(e) =>
                      setEditDraft((prev) => ({ ...prev, language: e.target.value }))
                    }
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                  >
                    <option value="uz">{t('admin.langUz')}</option>
                    <option value="ru">{t('admin.langRu')}</option>
                    <option value="en">{t('admin.langEn')}</option>
                    <option value="ar">{t('admin.langAr')}</option>
                    <option value="tr">{t('admin.langTr')}</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="admin-edit-isbn"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                  >
                    {t('admin.fieldIsbn')}
                  </label>
                  <input
                    id="admin-edit-isbn"
                    type="text"
                    maxLength={17}
                    value={editDraft.isbn_13}
                    onChange={(e) =>
                      setEditDraft((prev) => ({ ...prev, isbn_13: e.target.value }))
                    }
                    placeholder="978..."
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm font-mono text-primary focus:border-accent focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="admin-edit-description"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                  >
                    {t('admin.fieldDescription')}
                  </label>
                  <textarea
                    id="admin-edit-description"
                    rows={3}
                    value={editDraft.description}
                    onChange={(e) =>
                      setEditDraft((prev) => ({ ...prev, description: e.target.value }))
                    }
                    placeholder={t('admin.descriptionPlaceholder')}
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-line">
                <button
                  type="button"
                  disabled={savingBook}
                  onClick={() => setEditingBook(null)}
                  className="rounded-xl border border-line bg-elevated px-4 py-2 text-xs sm:text-sm font-semibold text-primary hover:bg-surface disabled:opacity-50"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={savingBook}
                  className="inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-2 text-xs sm:text-sm font-semibold text-stone-950 shadow-sm transition hover:bg-accentHover disabled:opacity-50"
                >
                  {savingBook ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Check className="h-4 w-4" />
                  )}
                  {t('common.save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
