import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookPlus,
  CheckCircle2,
  Globe,
  ImagePlus,
  Loader2,
  Search,
  Star,
  X,
} from 'lucide-react';
import {
  Book,
  BookFormat,
  BookStatus,
  BookTrack,
  GENRE_OPTIONS,
  NewBookInput,
  QUARTER_ORDER,
  Quarter,
  ReserveCategory,
  getLocalDateString,
} from '../types/book';
import { translateGenre, useI18n } from '../i18n/I18nContext';
import {
  CatalogBookMatch,
  CatalogSearchResponse,
  ExternalBookCandidate,
  createCatalogBook,
  searchCatalogBooks,
  uploadCatalogBookCover,
} from '../services/api';

interface BookModalProps {
  isOpen: boolean;
  editingBook: Book | null;
  defaultStatus?: BookStatus;
  defaultReserveCategory?: ReserveCategory;
  onClose: () => void;
  onSaveNew: (input: NewBookInput) => Promise<Book | null> | void;
  onSaveEdit: (bookId: string, updates: Partial<Book>) => Promise<void> | void;
}

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5MB
const FORMAT_KEYS: BookFormat[] = ['paper', 'audio', 'ebook'];
const STATUS_KEYS: BookStatus[] = ['reading', 'want_to_read', 'completed', 'reserve'];
const TRACK_KEYS: BookTrack[] = ['main', 'parallel'];
const RESERVE_KEYS: ReserveCategory[] = ['year2', 'paper_reread', 'free_time', 'parallel'];

export const BookModal: React.FC<BookModalProps> = ({
  isOpen,
  editingBook,
  defaultStatus = 'want_to_read',
  defaultReserveCategory = 'year2',
  onClose,
  onSaveNew,
  onSaveEdit,
}) => {
  const { lang, t } = useI18n();
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [genre, setGenre] = useState(GENRE_OPTIONS[0]);
  const [customGenre, setCustomGenre] = useState('');
  const [status, setStatus] = useState<BookStatus>(defaultStatus);
  const [format, setFormat] = useState<BookFormat>('paper');
  const [track, setTrack] = useState<BookTrack>('main');
  const [quarter, setQuarter] = useState<Quarter>('Q1');
  const [reserveCategory, setReserveCategory] = useState<ReserveCategory>('year2');
  const [totalPages, setTotalPages] = useState('250');
  const [currentPage, setCurrentPage] = useState('0');
  const [rating, setRating] = useState<number>(5);
  const [rereadOnPaper, setRereadOnPaper] = useState(false);
  const [coverUrl, setCoverUrl] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Stage 1 Global Catalog live search, external candidate, cover upload & 409 duplicate states
  const [catalogQuery, setCatalogQuery] = useState('');
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchResults, setSearchResults] = useState<CatalogSearchResponse | null>(null);
  const [selectedCatalogBook, setSelectedCatalogBook] = useState<CatalogBookMatch | null>(null);
  const [selectedExternal, setSelectedExternal] = useState<ExternalBookCandidate | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | null>(null);
  const [duplicateConflict, setDuplicateConflict] = useState<{
    message: string;
    duplicates: CatalogBookMatch[];
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const coverInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setCatalogQuery('');
    setSearchResults(null);
    setSelectedCatalogBook(null);
    setSelectedExternal(null);
    setCoverFile(null);
    setCoverPreviewUrl(null);
    setDuplicateConflict(null);
    setSubmitting(false);

    if (editingBook) {
      setTitle(editingBook.title);
      setAuthor(editingBook.author);
      if (GENRE_OPTIONS.includes(editingBook.genre)) {
        setGenre(editingBook.genre);
        setCustomGenre('');
      } else {
        setGenre('Boshqa');
        setCustomGenre(editingBook.genre);
      }
      setStatus(editingBook.status);
      setFormat(editingBook.format);
      setTrack(editingBook.track ?? 'main');
      setQuarter(editingBook.quarter ?? 'Q1');
      setReserveCategory(editingBook.reserveCategory ?? 'year2');
      setTotalPages(String(editingBook.totalPages));
      setCurrentPage(String(editingBook.currentPage));
      setRating(editingBook.rating ?? 5);
      setRereadOnPaper(editingBook.rereadOnPaper);
      setCoverUrl(editingBook.coverUrl ?? '');
      setNotes(editingBook.notes);
    } else {
      setTitle('');
      setAuthor('');
      setGenre(GENRE_OPTIONS[4]);
      setCustomGenre('');
      setStatus(defaultStatus);
      setFormat('paper');
      setTrack(defaultReserveCategory === 'parallel' ? 'parallel' : 'main');
      setQuarter('Q1');
      setReserveCategory(defaultReserveCategory);
      setTotalPages('280');
      setCurrentPage('0');
      setRating(5);
      setRereadOnPaper(false);
      setCoverUrl('');
      setNotes('');
    }
  }, [isOpen, editingBook, defaultStatus, defaultReserveCategory]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  // Debounced live catalog search (GET /api/v1/books/search)
  useEffect(() => {
    if (!isOpen || editingBook) return;
    const q = catalogQuery.trim();
    if (q.length < 2) {
      setSearchResults(null);
      setSearchLoading(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearchLoading(true);
      const data = await searchCatalogBooks(q, controller.signal, 6);
      if (!controller.signal.aborted) {
        setSearchResults(data);
        setSearchLoading(false);
      }
    }, 300);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [catalogQuery, isOpen, editingBook]);

  if (!isOpen) return null;

  const applyCatalogMatch = (match: CatalogBookMatch) => {
    setSelectedCatalogBook(match);
    setSelectedExternal(null);
    setDuplicateConflict(null);
    setTitle(match.title);
    if (match.authors.length > 0) {
      setAuthor(match.authors.map((a) => a.name).join(', '));
    }
    if (match.default_pages && match.default_pages > 0) {
      setTotalPages(String(match.default_pages));
    }
    const primaryGenre = match.genres.find((g) => g.is_primary) || match.genres[0];
    if (primaryGenre) {
      if (GENRE_OPTIONS.includes(primaryGenre.name_uz)) {
        setGenre(primaryGenre.name_uz);
        setCustomGenre('');
      } else {
        setGenre('Boshqa');
        setCustomGenre(primaryGenre.name_uz);
      }
    }
    if (match.cover_url) {
      setCoverUrl(match.cover_url);
    }
    setCatalogQuery('');
    setSearchResults(null);
  };

  const applyExternalCandidate = (cand: ExternalBookCandidate) => {
    setSelectedExternal(cand);
    setSelectedCatalogBook(null);
    setDuplicateConflict(null);
    setTitle(cand.title);
    if (cand.authors.length > 0) {
      setAuthor(cand.authors.join(', '));
    }
    if (cand.pages && cand.pages > 0) {
      setTotalPages(String(cand.pages));
    }
    if (cand.cover_url) {
      setCoverUrl(cand.cover_url);
    }
    setCatalogQuery('');
    setSearchResults(null);
  };

  const handleCoverFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError(t('modal.errImageType'));
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(t('modal.errImageSize'));
      return;
    }

    setError(null);
    setCoverFile(file);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCoverPreviewUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const finalizeAndSave = async (forceCreate = false) => {
    const cleanedTitle = title.trim();
    const cleanedAuthor = author.trim();
    const parsedTotal = Math.round(Number(totalPages));
    const parsedCurrent = Math.round(Number(currentPage) || 0);

    if (!cleanedTitle) {
      setError(t('modal.errTitleRequired'));
      return;
    }
    if (!cleanedAuthor) {
      setError(t('modal.errAuthorRequired'));
      return;
    }
    if (Number.isNaN(parsedTotal) || parsedTotal < 1 || parsedTotal > 10000) {
      setError(t('modal.errPagesRange'));
      return;
    }
    if (status === 'reading' && (parsedCurrent < 0 || parsedCurrent > parsedTotal)) {
      setError(t('modal.errCurrentPageRange', { total: parsedTotal }));
      return;
    }

    const resolvedGenre = genre === 'Boshqa' && customGenre.trim() ? customGenre.trim() : genre;
    const today = getLocalDateString();
    let finalCoverUrl = coverUrl.trim() || coverPreviewUrl || undefined;
    let resolvedCatalogBookId: string | undefined = selectedCatalogBook?.id;

    // Resolve or create global catalog book before attaching to user's personal shelf
    if (!editingBook && !resolvedCatalogBookId) {
      setSubmitting(true);
      const apiRes = await createCatalogBook({
        title: cleanedTitle,
        author_names: cleanedAuthor
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean),
        genre_slugs: [resolvedGenre],
        default_pages: parsedTotal,
        language: 'uz',
        published_year: selectedExternal?.published_year ?? null,
        description: notes.trim() || null,
        isbn_13: selectedExternal?.isbn_13 ?? null,
        google_books_id: selectedExternal?.google_books_id ?? null,
        external_source: selectedExternal?.source ?? null,
        external_cover_url:
          selectedExternal?.cover_url ||
          (coverUrl.trim().startsWith('http') ? coverUrl.trim() : null),
        force_create: forceCreate,
      });

      if (apiRes.kind === 'duplicate') {
        setSubmitting(false);
        setDuplicateConflict({
          message: apiRes.message,
          duplicates: apiRes.duplicates,
        });
        return;
      }

      if (apiRes.kind === 'created') {
        let createdBook = apiRes.book;
        resolvedCatalogBookId = createdBook.id;
        if (coverFile) {
          const uploaded = await uploadCatalogBookCover(createdBook.id, coverFile);
          if (uploaded) createdBook = uploaded;
        }
        if (createdBook.cover_url) {
          finalCoverUrl = createdBook.cover_url;
        }
      } else {
        setSubmitting(false);
        setError(
          apiRes.kind === 'error'
            ? apiRes.message
            : t('modal.errBackendUnreachable')
        );
        return;
      }
      setSubmitting(false);
    } else if (!editingBook && resolvedCatalogBookId && coverFile) {
      setSubmitting(true);
      const uploaded = await uploadCatalogBookCover(resolvedCatalogBookId, coverFile);
      setSubmitting(false);
      if (uploaded?.cover_url) {
        finalCoverUrl = uploaded.cover_url;
      }
    } else if (editingBook && editingBook.bookId && coverFile) {
      setSubmitting(true);
      const uploaded = await uploadCatalogBookCover(editingBook.bookId, coverFile);
      setSubmitting(false);
      if (uploaded?.cover_url) {
        finalCoverUrl = uploaded.cover_url;
      }
    }

    const payload: NewBookInput = {
      catalogBookId: resolvedCatalogBookId,
      title: cleanedTitle,
      author: cleanedAuthor,
      genre: resolvedGenre,
      status,
      format,
      track:
        status === 'reading' || status === 'want_to_read'
          ? track
          : status === 'reserve' && reserveCategory === 'parallel'
            ? 'parallel'
            : editingBook?.track ?? null,
      quarter:
        status === 'want_to_read' || status === 'reading'
          ? quarter
          : editingBook?.quarter ?? null,
      reserveCategory: status === 'reserve' ? reserveCategory : null,
      totalPages: parsedTotal,
      currentPage: status === 'completed' ? parsedTotal : status === 'reading' ? parsedCurrent : 0,
      rating: status === 'completed' ? rating : editingBook?.rating ?? null,
      notes: notes.trim(),
      startedAt:
        status === 'reading' ? editingBook?.startedAt ?? today : editingBook?.startedAt ?? null,
      completedAt:
        status === 'completed' ? editingBook?.completedAt ?? today : null,
      rereadOnPaper,
      coverUrl: finalCoverUrl,
    };

    setSubmitting(true);
    try {
      if (editingBook) {
        await onSaveEdit(editingBook.id, payload);
        onClose();
      } else {
        const saved = await onSaveNew(payload);
        if (saved !== null) {
          onClose();
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void finalizeAndSave(false);
  };

  const hasAnyCatalogResults =
    searchResults &&
    (searchResults.local_matches.length > 0 || searchResults.external_candidates.length > 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="book-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-line bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-surface/95 backdrop-blur px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/15 text-accent">
              <BookPlus className="h-5 w-5" />
            </div>
            <div>
              <h2 id="book-modal-title" className="font-serif text-xl font-bold text-primary">
                {editingBook ? t('modal.editTitle') : t('modal.addTitle')}
              </h2>
              <p className="text-xs text-muted">
                {t('modal.subtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('modal.closeAria')}
            className="rounded-lg p-2 text-muted transition hover:bg-elevated hover:text-primary"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-2.5 text-sm text-red-500 dark:text-red-300"
            >
              {error}
            </div>
          )}

          {/* Stage 1 Global Catalog & Google Books / Open Library Autocomplete */}
          {!editingBook && (
            <div className="rounded-xl border border-line bg-elevated/60 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="catalog-autocomplete"
                  className="text-xs font-semibold uppercase tracking-wide text-accent flex items-center gap-1.5"
                >
                  <Globe className="h-3.5 w-3.5" />
                  {t('modal.catalogLabel')}
                </label>
                {selectedCatalogBook && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-500">
                    <CheckCircle2 className="h-3 w-3" />
                    {t('modal.catalogSelected')}
                  </span>
                )}
                {selectedExternal && !selectedCatalogBook && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-secondary/15 px-2 py-0.5 text-[10px] font-semibold text-secondary">
                    <CheckCircle2 className="h-3 w-3" />
                    {selectedExternal.source === 'google_books' ? 'Google Books' : 'Open Library'}
                  </span>
                )}
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
                <input
                  id="catalog-autocomplete"
                  type="text"
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                  placeholder={t('modal.catalogPlaceholder')}
                  className="w-full rounded-xl border border-line bg-surface pl-9 pr-9 py-2 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none"
                />
                {searchLoading && (
                  <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-accent" />
                )}
              </div>

              {hasAnyCatalogResults && (
                <div className="max-h-56 overflow-y-auto rounded-xl border border-line bg-surface divide-y divide-line">
                  {searchResults.local_matches.length > 0 && (
                    <div className="p-2">
                      <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
                        {t('modal.catalogLocalHeading')}
                      </p>
                      {searchResults.local_matches.map((match) => (
                        <button
                          key={match.id}
                          type="button"
                          onClick={() => applyCatalogMatch(match)}
                          className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition hover:bg-elevated"
                        >
                          {match.cover_url ? (
                            <img
                              src={match.cover_url}
                              alt={match.title}
                              className="h-12 w-8 rounded object-cover shrink-0 border border-line"
                            />
                          ) : (
                            <div className="h-12 w-8 rounded bg-elevated border border-line shrink-0" />
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-primary truncate">
                              {match.title}
                            </p>
                            <p className="text-xs text-muted truncate">
                              {match.authors.map((a) => a.name).join(', ') || t('common.unknownAuthor')}
                              {match.default_pages
                                ? ` · ${t('common.pages', { count: match.default_pages })}`
                                : ''}
                            </p>
                          </div>
                          {match.verification_status === 'verified' && (
                            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-500 shrink-0">
                              {t('verify.verified')}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}

                  {searchResults.external_candidates.length > 0 && (
                    <div className="p-2">
                      <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
                        {t('modal.catalogExternalHeading')}
                      </p>
                      {searchResults.external_candidates.map((cand, idx) => (
                        <button
                          key={`${cand.source}-${cand.title}-${idx}`}
                          type="button"
                          onClick={() => applyExternalCandidate(cand)}
                          className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition hover:bg-elevated"
                        >
                          {cand.cover_url ? (
                            <img
                              src={cand.cover_url}
                              alt={cand.title}
                              className="h-12 w-8 rounded object-cover shrink-0 border border-line"
                            />
                          ) : (
                            <div className="h-12 w-8 rounded bg-elevated border border-line shrink-0" />
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-primary truncate">
                              {cand.title}
                            </p>
                            <p className="text-xs text-muted truncate">
                              {cand.authors.join(', ') || t('common.unknownAuthor')}
                              {cand.pages ? ` · ${t('common.pages', { count: cand.pages })}` : ''}
                            </p>
                          </div>
                          <span className="rounded-full bg-secondary/15 px-2 py-0.5 text-[10px] font-semibold text-secondary shrink-0">
                            {cand.source === 'google_books' ? 'Google' : 'OpenLib'}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 409 Conflict Duplicate Prompt */}
          {duplicateConflict && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="h-5 w-5 text-amber-500 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-primary">
                    {duplicateConflict.message}
                  </p>
                  <p className="text-xs text-muted mt-0.5">
                    {t('modal.duplicateHint')}
                  </p>
                </div>
              </div>
              <div className="space-y-2">
                {duplicateConflict.duplicates.map((dup) => (
                  <div
                    key={dup.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface p-2.5"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-primary truncate">{dup.title}</p>
                      <p className="text-xs text-muted truncate">
                        {dup.authors.map((a) => a.name).join(', ')}
                        {dup.default_pages
                          ? ` · ${t('common.pages', { count: dup.default_pages })}`
                          : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => applyCatalogMatch(dup)}
                      className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-stone-950 shrink-0 hover:bg-accentHover"
                    >
                      {t('modal.pickThisBook')}
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void finalizeAndSave(true)}
                  className="text-xs font-semibold text-accent hover:underline"
                >
                  {t('modal.addAnyway')}
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label htmlFor="book-title" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                {t('modal.fieldTitle')}
              </label>
              <input
                id="book-title"
                type="text"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setDuplicateConflict(null);
                }}
                placeholder={t('modal.fieldTitlePlaceholder')}
                className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
                autoFocus
              />
            </div>

            <div>
              <label htmlFor="book-author" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                {t('modal.fieldAuthor')}
              </label>
              <input
                id="book-author"
                type="text"
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder={t('modal.fieldAuthorPlaceholder')}
                className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
              />
            </div>

            <div>
              <label htmlFor="book-pages" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                {t('modal.fieldPages')}
              </label>
              <input
                id="book-pages"
                type="number"
                min={1}
                max={10000}
                value={totalPages}
                onChange={(e) => setTotalPages(e.target.value)}
                className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary tabular-nums focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
              />
            </div>

            <div>
              <label htmlFor="book-genre" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                {t('modal.fieldGenre')}
              </label>
              <select
                id="book-genre"
                value={genre}
                onChange={(e) => setGenre(e.target.value)}
                className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
              >
                {GENRE_OPTIONS.map((g) => (
                  <option key={g} value={g}>
                    {translateGenre(g, lang)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="book-format" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                {t('modal.fieldFormat')}
              </label>
              <select
                id="book-format"
                value={format}
                onChange={(e) => setFormat(e.target.value as BookFormat)}
                className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
              >
                {FORMAT_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {t(`format.${key}`)}
                  </option>
                ))}
              </select>
            </div>

            {genre === 'Boshqa' && (
              <div className="sm:col-span-2">
                <label htmlFor="book-custom-genre" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                  {t('modal.fieldCustomGenre')}
                </label>
                <input
                  id="book-custom-genre"
                  type="text"
                  value={customGenre}
                  onChange={(e) => setCustomGenre(e.target.value)}
                  placeholder={t('modal.fieldCustomGenrePlaceholder')}
                  className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none"
                />
              </div>
            )}

            <div className="sm:col-span-2">
              <label htmlFor="book-status" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                {t('modal.fieldShelfStatus')}
              </label>
              <select
                id="book-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as BookStatus)}
                className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
              >
                {STATUS_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {t(`status.${key}`)}
                  </option>
                ))}
              </select>
            </div>

            {status === 'reading' && (
              <>
                <div>
                  <label htmlFor="book-track" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                    {t('modal.fieldReadingTrack')}
                  </label>
                  <select
                    id="book-track"
                    value={track}
                    onChange={(e) => setTrack(e.target.value as BookTrack)}
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                  >
                    {TRACK_KEYS.map((key) => (
                      <option key={key} value={key}>
                        {t(`track.${key}`)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="book-current-page" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                    {t('modal.fieldCurrentPage')}
                  </label>
                  <input
                    id="book-current-page"
                    type="number"
                    min={0}
                    max={Number(totalPages) || 10000}
                    value={currentPage}
                    onChange={(e) => setCurrentPage(e.target.value)}
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary tabular-nums focus:border-accent focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="book-reading-quarter" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                    {t('modal.fieldQuarter')}
                  </label>
                  <select
                    id="book-reading-quarter"
                    value={quarter}
                    onChange={(e) => setQuarter(e.target.value as Quarter)}
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                  >
                    {QUARTER_ORDER.map((q) => (
                      <option key={q} value={q}>
                        {t(`quarter.${q}`)}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}

            {status === 'want_to_read' && (
              <>
                <div>
                  <label htmlFor="book-quarter" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                    {t('modal.fieldQuarter')}
                  </label>
                  <select
                    id="book-quarter"
                    value={quarter}
                    onChange={(e) => setQuarter(e.target.value as Quarter)}
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                  >
                    {QUARTER_ORDER.map((q) => (
                      <option key={q} value={q}>
                        {t(`quarter.${q}`)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="book-plan-track" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                    {t('modal.fieldTrackShort')}
                  </label>
                  <select
                    id="book-plan-track"
                    value={track}
                    onChange={(e) => setTrack(e.target.value as BookTrack)}
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                  >
                    {TRACK_KEYS.map((key) => (
                      <option key={key} value={key}>
                        {t(`track.${key}`)}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}

            {status === 'completed' && (
              <div className="sm:col-span-2 space-y-3 rounded-xl border border-line bg-elevated/60 p-4">
                <div>
                  <span className="block text-xs font-semibold uppercase tracking-wide text-muted mb-2">
                    {t('modal.fieldRating')}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        onClick={() => setRating(star)}
                        aria-label={t('modal.starAria', { star })}
                        className="p-1 transition-transform hover:scale-110"
                      >
                        <Star
                          className={`h-6 w-6 ${
                            rating >= star ? 'fill-amber-400 text-amber-400' : 'text-muted/40'
                          }`}
                        />
                      </button>
                    ))}
                    <span className="ml-2 text-sm font-medium text-primary tabular-nums">
                      {rating} / 5
                    </span>
                  </div>
                </div>
                <label className="flex items-center gap-2.5 text-sm text-primary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rereadOnPaper}
                    onChange={(e) => setRereadOnPaper(e.target.checked)}
                    className="h-4 w-4 rounded border-line accent-amber-500"
                  />
                  <span>{t('modal.rereadCheckbox')}</span>
                </label>
              </div>
            )}

            {status === 'reserve' && (
              <div className="sm:col-span-2">
                <label htmlFor="book-reserve-cat" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                  {t('modal.fieldReserveCat')}
                </label>
                <select
                  id="book-reserve-cat"
                  value={reserveCategory}
                  onChange={(e) => setReserveCategory(e.target.value as ReserveCategory)}
                  className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-accent focus:outline-none"
                >
                  {RESERVE_KEYS.map((key) => (
                    <option key={key} value={key}>
                      {t(`reserve.cat.${key}`)}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="sm:col-span-2 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="book-cover-url" className="block text-xs font-semibold uppercase tracking-wide text-muted">
                  {t('modal.fieldCoverUrl')}
                </label>
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleCoverFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => coverInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-elevated px-2.5 py-1 text-[11px] font-semibold text-primary transition hover:border-accent hover:text-accent"
                >
                  <ImagePlus className="h-3.5 w-3.5" />
                  {t('modal.uploadFromComputer')}
                </button>
              </div>

              <div className="flex items-center gap-3">
                {(coverPreviewUrl || coverUrl.trim()) && (
                  <img
                    src={coverPreviewUrl || coverUrl.trim()}
                    alt={t('modal.coverPreviewAlt')}
                    className="h-14 w-10 rounded-md object-cover border border-line shrink-0"
                  />
                )}
                <input
                  id="book-cover-url"
                  type="url"
                  value={coverUrl}
                  onChange={(e) => {
                    setCoverUrl(e.target.value);
                    setCoverFile(null);
                    setCoverPreviewUrl(null);
                  }}
                  placeholder={t('modal.coverPlaceholder')}
                  className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none"
                />
              </div>
              {coverFile && (
                <p className="text-[11px] text-emerald-500">
                  {t('modal.selectedFile', {
                    name: coverFile.name,
                    kb: Math.round(coverFile.size / 1024),
                  })}
                </p>
              )}
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="book-notes" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                {t('modal.fieldNotes')}
              </label>
              <textarea
                id="book-notes"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={t('modal.notesPlaceholder')}
                className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none resize-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-line">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-line bg-elevated px-4 py-2.5 text-sm font-medium text-primary transition hover:border-muted"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-stone-950 shadow-sm transition hover:bg-accentHover disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              {editingBook ? t('modal.saveChanges') : t('modal.addBookSubmit')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
