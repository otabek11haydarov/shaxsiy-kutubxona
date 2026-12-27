import React, { useMemo, useState } from 'react';
import { BookOpen, CalendarRange, Clock, Plus } from 'lucide-react';
import { ActiveView, Book, BookTrack } from '../types/book';
import { useLibraryStore } from '../hooks/useLibraryStore';
import { formatNumber, useI18n } from '../i18n/I18nContext';
import { BookCard } from '../components/BookCard';

interface ReadingShelfProps {
  onSelectBook: (book: Book) => void;
  onOpenCustomLog: (book: Book) => void;
  onOpenComplete: (book: Book) => void;
  onOpenAddBook: () => void;
  onNavigate: (view: ActiveView) => void;
}

export const ReadingShelf: React.FC<ReadingShelfProps> = ({
  onSelectBook,
  onOpenCustomLog,
  onOpenComplete,
  onOpenAddBook,
  onNavigate,
}) => {
  const { books, dailyGoal, todayPages, logPages } = useLibraryStore();
  const { lang, t } = useI18n();
  const [trackFilter, setTrackFilter] = useState<'all' | BookTrack>('all');

  const readingBooks = useMemo(
    () => books.filter((b) => b.status === 'reading'),
    [books]
  );

  const filteredBooks = useMemo(() => {
    if (trackFilter === 'all') return readingBooks;
    return readingBooks.filter((b) => b.track === trackFilter);
  }, [readingBooks, trackFilter]);

  const summary = useMemo(() => {
    const remainingPages = readingBooks.reduce(
      (sum, b) => sum + Math.max(0, b.totalPages - b.currentPage),
      0
    );
    const totalPages = readingBooks.reduce((sum, b) => sum + b.totalPages, 0);
    const readPages = readingBooks.reduce((sum, b) => sum + b.currentPage, 0);
    const estimatedDays = remainingPages > 0 ? Math.ceil(remainingPages / Math.max(1, dailyGoal)) : 0;
    return { remainingPages, totalPages, readPages, estimatedDays };
  }, [readingBooks, dailyGoal]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-accent">
            {t('reading.kicker')}
          </p>
          <h2 className="mt-1 font-serif text-2xl sm:text-3xl font-bold text-primary">
            {t('reading.title')}
          </h2>
          <p className="mt-1 text-sm text-muted">
            {t('reading.subtitle', { goal: dailyGoal, today: todayPages })}
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-line bg-surface p-1 text-xs self-start sm:self-auto">
          {(
            [
              { id: 'all', label: `${t('common.all')} (${readingBooks.length})` },
              {
                id: 'main',
                label: `${t('track.main')} (${readingBooks.filter((b) => b.track === 'main').length})`,
              },
              {
                id: 'parallel',
                label: `${t('track.parallel')} (${readingBooks.filter((b) => b.track === 'parallel').length})`,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setTrackFilter(tab.id)}
              className={`rounded-lg px-3 py-1.5 font-semibold transition tabular-nums ${
                trackFilter === tab.id
                  ? 'bg-accent/15 text-accent'
                  : 'text-muted hover:text-primary'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-2xl border border-line bg-surface p-4 flex items-center gap-3.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/15 text-accent">
            <BookOpen className="h-5 w-5" />
          </div>
          <div>
            <p className="text-xs text-muted">{t('reading.title')}</p>
            <p className="font-serif text-xl font-bold text-primary tabular-nums">
              {t('common.booksCount', { count: readingBooks.length })}
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-line bg-surface p-4 flex items-center gap-3.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-secondary/15 text-secondary">
            <CalendarRange className="h-5 w-5" />
          </div>
          <div>
            <p className="text-xs text-muted">{t('logModal.remainingPages', { pages: '' }).replace(/[:\s]+$/, '')}</p>
            <p className="font-serif text-xl font-bold text-primary tabular-nums">
              {t('common.pages', { count: formatNumber(summary.remainingPages, lang) })}
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-line bg-surface p-4 flex items-center gap-3.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-500">
            <Clock className="h-5 w-5" />
          </div>
          <div>
            <p className="text-xs text-muted">{t('plan.quarterEstDays', { goal: dailyGoal }).replace(/:$/, '')}</p>
            <p className="font-serif text-xl font-bold text-primary tabular-nums">
              {t('card.estDays', { days: summary.estimatedDays })}
            </p>
          </div>
        </div>
      </div>

      {/* Book Cards */}
      {filteredBooks.length > 0 ? (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {filteredBooks.map((book) => (
            <BookCard
              key={book.id}
              book={book}
              variant="reading"
              dailyGoal={dailyGoal}
              onLogPages={logPages}
              onOpenCustomLog={onOpenCustomLog}
              onOpenComplete={onOpenComplete}
              onSelectBook={onSelectBook}
            />
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-line bg-surface/60 px-6 py-14 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/15 text-accent mb-3">
            <BookOpen className="h-6 w-6" />
          </div>
          <h3 className="font-serif text-xl font-bold text-primary">
            {t('reading.emptyTitle')}
          </h3>
          <p className="mt-1.5 text-sm text-muted max-w-md mx-auto">
            {t('reading.emptyBody')}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('want_to_read')}
              className="rounded-xl border border-line bg-elevated px-4 py-2.5 text-sm font-semibold text-primary transition hover:border-accent hover:text-accent"
            >
              {t('reading.emptyPickPlan')}
            </button>
            <button
              type="button"
              onClick={onOpenAddBook}
              className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-stone-950 transition hover:bg-accentHover"
            >
              <Plus className="h-4 w-4" />
              {t('reading.emptyAddNew')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
