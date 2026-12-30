import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Calendar,
  CheckCircle2,
  Edit3,
  MessageSquare,
  MessageSquareQuote,
  Play,
  Plus,
  RotateCcw,
  Save,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  Book,
  ReadingLog,
} from '../types/book';
import {
  formatLocalizedDate,
  translateGenre,
  useI18n,
} from '../i18n/I18nContext';
import { BookCoverArt, FormatBadge, TrackBadge } from './BookCard';

interface BookDetailDrawerProps {
  book: Book | null;
  readingLogs: ReadingLog[];
  onClose: () => void;
  onEdit: (book: Book) => void;
  onDelete: (bookId: string) => void;
  onUpdateBook: (bookId: string, updates: Partial<Book>) => void;
  onAddQuote: (bookId: string, quote: string) => void;
  onRemoveQuote: (bookId: string, index: number) => void;
  onToggleReread: (bookId: string) => void;
  onStartReading: (bookId: string) => void;
  onOpenComplete: (book: Book) => void;
  onDiscussWithAi?: (book: Book) => void;
}

export const BookDetailDrawer: React.FC<BookDetailDrawerProps> = ({
  book,
  readingLogs,
  onClose,
  onEdit,
  onDelete,
  onUpdateBook,
  onAddQuote,
  onRemoveQuote,
  onToggleReread,
  onStartReading,
  onOpenComplete,
  onDiscussWithAi,
}) => {
  const { lang, t } = useI18n();
  const [notesDraft, setNotesDraft] = useState('');
  const [newQuote, setNewQuote] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    if (!book) return;
    setNotesDraft(book.notes);
    setNewQuote('');
    setConfirmingDelete(false);
  }, [book]);

  useEffect(() => {
    if (!book) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [book, onClose]);

  if (!book) return null;

  const bookLogs = readingLogs
    .filter((l) => l.bookId === book.id)
    .slice()
    .reverse()
    .slice(0, 8);

  const progressPct = Math.min(100, Math.round((book.currentPage / Math.max(1, book.totalPages)) * 100));
  const notesChanged = notesDraft.trim() !== book.notes.trim();

  const handleSaveNotes = () => {
    onUpdateBook(book.id, { notes: notesDraft.trim() });
  };

  const handleAddQuoteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newQuote.trim()) return;
    onAddQuote(book.id, newQuote);
    setNewQuote('');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="drawer-book-title"
      onClick={onClose}
    >
      <aside
        className="flex h-full w-full max-w-lg flex-col border-l border-line bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-6 py-4">
          <span className="text-xs font-semibold uppercase tracking-wider text-accent">
            {t(`status.${book.status}`)}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onEdit(book)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-elevated px-3 py-1.5 text-xs font-semibold text-primary transition hover:border-accent hover:text-accent"
            >
              <Edit3 className="h-3.5 w-3.5" />
              {t('drawer.editBtn')}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('drawer.closeAria')}
              className="rounded-lg p-1.5 text-muted transition hover:bg-elevated hover:text-primary"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {/* Book Hero */}
          <div className="flex gap-4">
            <BookCoverArt book={book} size="lg" />
            <div className="flex-1 min-w-0">
              <h2 id="drawer-book-title" className="font-serif text-2xl font-bold text-primary leading-tight">
                {book.title}
              </h2>
              <p className="mt-1 text-sm text-muted">{book.author}</p>

              <div className="mt-3 flex flex-wrap gap-1.5">
                <FormatBadge format={book.format} compact />
                {book.track && <TrackBadge track={book.track} />}
                <span className="rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[11px] font-medium text-muted">
                  {translateGenre(book.genre, lang, book.genreEn)}
                </span>
                {book.quarter && (
                  <span className="rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[11px] font-medium text-muted">
                    {t(`quarter.${book.quarter}`)}
                  </span>
                )}
                {book.reserveCategory && (
                  <span className="rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[11px] font-medium text-muted">
                    {t(`reserve.cat.${book.reserveCategory}`)}
                  </span>
                )}
              </div>

              <div className="mt-3.5 space-y-1 text-xs text-muted tabular-nums">
                <div className="flex items-center gap-1.5">
                  <BookOpen className="h-3.5 w-3.5 text-accent" />
                  <span>
                    {t('card.pageFraction', { current: book.currentPage, total: book.totalPages })} · {progressPct}%
                  </span>
                </div>
                {book.startedAt && (
                  <div className="flex items-center gap-1.5">
                    <Calendar className="h-3.5 w-3.5 text-muted" />
                    <span>{t('drawer.startedAt', { date: formatLocalizedDate(book.startedAt, lang) })}</span>
                  </div>
                )}
                {book.completedAt && (
                  <div className="flex items-center gap-1.5 text-emerald-500">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>{t('drawer.completedAt', { date: formatLocalizedDate(book.completedAt, lang) })}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Quick Shelf Actions */}
          <div className="flex flex-wrap gap-2">
            {book.status !== 'reading' && (
              <button
                type="button"
                onClick={() => onStartReading(book.id)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-stone-950 transition hover:bg-accentHover"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                {book.status === 'completed' ? t('drawer.startOnPaperBtn') : t('drawer.startReadingBtn')}
              </button>
            )}
            {book.status === 'reading' && (
              <button
                type="button"
                onClick={() => onOpenComplete(book)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-stone-950 transition hover:bg-emerald-400"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {t('drawer.completeBtn')}
              </button>
            )}
            <button
              type="button"
              onClick={() => onToggleReread(book.id)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                book.rereadOnPaper
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-500 dark:text-amber-300'
                  : 'border-line bg-elevated text-muted hover:text-primary'
              }`}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {book.rereadOnPaper ? t('drawer.rereadCheckboxTitle') : t('reserve.cat.paper_reread')}
            </button>
            {book.bookId && onDiscussWithAi && (
              <button
                type="button"
                onClick={() => onDiscussWithAi(book)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-accent/40 bg-accent/15 px-3.5 py-2 text-xs font-semibold text-accent transition hover:border-accent hover:bg-accent/25"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                {t('drawer.discussWithAiBtn')}
              </button>
            )}
          </div>

          {/* Interactive Rating */}
          <div className="rounded-xl border border-line bg-elevated/60 p-4 flex items-center justify-between">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                {t('drawer.ratingLabel')}
              </h3>
              <p className="text-xs text-muted mt-0.5">
                {book.rating ? `${book.rating} / 5` : '—'}
              </p>
            </div>
            <div className="flex items-center gap-1">
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  onClick={() => onUpdateBook(book.id, { rating: star })}
                  aria-label={t('modal.starAria', { star })}
                  className="p-1 transition-transform hover:scale-110"
                >
                  <Star
                    className={`h-5 w-5 ${
                      (book.rating ?? 0) >= star
                        ? 'fill-amber-400 text-amber-400'
                        : 'text-muted/35 hover:text-amber-400'
                    }`}
                  />
                </button>
              ))}
            </div>
          </div>

          {/* Personal Notes */}
          <section>
            <div className="flex items-center justify-between mb-2">
              <h3 className="font-serif text-base font-bold text-primary">
                {t('drawer.notesLabel')}
              </h3>
              {notesChanged && (
                <button
                  type="button"
                  onClick={handleSaveNotes}
                  className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1 text-xs font-semibold text-stone-950 hover:bg-accentHover"
                >
                  <Save className="h-3 w-3" />
                  {t('drawer.notesSaveBtn')}
                </button>
              )}
            </div>
            <textarea
              rows={4}
              value={notesDraft}
              onChange={(e) => setNotesDraft(e.target.value)}
              placeholder={t('drawer.notesPlaceholder')}
              className="w-full rounded-xl border border-line bg-elevated px-3.5 py-3 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none resize-y"
            />
          </section>

          {/* Favorite Quotes */}
          <section>
            <div className="flex items-center gap-2 mb-3">
              <MessageSquareQuote className="h-4 w-4 text-accent" />
              <h3 className="font-serif text-base font-bold text-primary">
                {t('drawer.quotesLabel', { count: book.quotes.length })}
              </h3>
            </div>

            {book.quotes.length > 0 ? (
              <ul className="space-y-2.5 mb-3">
                {book.quotes.map((quote, idx) => (
                  <li
                    key={`${book.id}-quote-${idx}`}
                    className="group relative rounded-xl border border-line bg-elevated/70 p-3.5 pr-9"
                  >
                    <p className="font-serif italic text-sm text-primary leading-relaxed">
                      &ldquo;{quote}&rdquo;
                    </p>
                    <button
                      type="button"
                      onClick={() => onRemoveQuote(book.id, idx)}
                      aria-label={t('drawer.quoteDeleteAria')}
                      className="absolute right-2.5 top-2.5 rounded-md p-1 text-muted opacity-70 transition hover:bg-red-500/15 hover:text-red-400 hover:opacity-100"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted mb-3">
                {t('drawer.quotesEmpty')}
              </p>
            )}

            <form onSubmit={handleAddQuoteSubmit} className="flex gap-2">
              <input
                type="text"
                value={newQuote}
                onChange={(e) => setNewQuote(e.target.value)}
                placeholder={t('drawer.quoteInputPlaceholder')}
                className="flex-1 rounded-xl border border-line bg-elevated px-3.5 py-2 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                disabled={!newQuote.trim()}
                className="inline-flex items-center gap-1 rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-stone-950 transition hover:bg-accentHover disabled:opacity-40"
              >
                <Plus className="h-4 w-4" />
                {t('drawer.quoteAddBtn')}
              </button>
            </form>
          </section>

          {/* Reading Log History for this book */}
          {bookLogs.length > 0 && (
            <section>
              <h3 className="font-serif text-base font-bold text-primary mb-2.5">
                {t('drawer.historyLabel', { count: bookLogs.length })}
              </h3>
              <div className="space-y-1.5">
                {bookLogs.map((log) => (
                  <div
                    key={log.id}
                    className="flex items-center justify-between rounded-lg border border-line bg-elevated/50 px-3 py-2 text-xs tabular-nums"
                  >
                    <span className="text-muted">{formatLocalizedDate(log.date, lang)}</span>
                    <span className="font-semibold text-accent">
                      {t('drawer.historyPlusPages', { pages: log.pages })}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* Footer with Safe 2-step Delete */}
        <div className="border-t border-line px-6 py-3.5 bg-elevated/40">
          {!confirmingDelete ? (
            <button
              type="button"
              onClick={() => setConfirmingDelete(true)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-red-500/80 transition hover:text-red-500"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t('drawer.deleteBookBtn')}
            </button>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-red-400">
                {t('drawer.deleteConfirmPrompt')}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmingDelete(false)}
                  className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-primary"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDelete(book.id);
                    onClose();
                  }}
                  className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500"
                >
                  {t('drawer.deleteConfirmYes')}
                </button>
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
