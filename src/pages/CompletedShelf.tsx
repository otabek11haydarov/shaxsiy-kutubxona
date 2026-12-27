import React, { useMemo, useState } from 'react';
import { BookMarked, RotateCcw, Search, Star } from 'lucide-react';
import {
  Book,
  BookFormat,
  normalizeUzbekSearch,
} from '../types/book';
import { useLibraryStore } from '../hooks/useLibraryStore';
import { formatNumber, translateGenre, useI18n } from '../i18n/I18nContext';
import { BookCard } from '../components/BookCard';

interface CompletedShelfProps {
  onSelectBook: (book: Book) => void;
}

type SortKey = 'recent' | 'rating' | 'pages' | 'title';
const FORMAT_KEYS: BookFormat[] = ['paper', 'audio', 'ebook'];

export const CompletedShelf: React.FC<CompletedShelfProps> = ({ onSelectBook }) => {
  const { books } = useLibraryStore();
  const { lang, t } = useI18n();

  const [query, setQuery] = useState('');
  const [formatFilter, setFormatFilter] = useState<'all' | BookFormat>('all');
  const [minRating, setMinRating] = useState<0 | 4 | 5>(0);
  const [onlyReread, setOnlyReread] = useState(false);
  const [sortBy, setSortBy] = useState<SortKey>('recent');

  const completedBooks = useMemo(
    () => books.filter((b) => b.status === 'completed'),
    [books]
  );

  const filteredBooks = useMemo(() => {
    const q = normalizeUzbekSearch(query);
    return completedBooks
      .filter((book) => {
        if (formatFilter !== 'all' && book.format !== formatFilter) return false;
        if (minRating > 0 && (book.rating ?? 0) < minRating) return false;
        if (onlyReread && !book.rereadOnPaper) return false;
        if (q) {
          const genreEn = translateGenre(book.genre, 'en', book.genreEn);
          const hay = normalizeUzbekSearch(`${book.title} ${book.author} ${book.genre} ${genreEn}`);
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'rating') return (b.rating ?? 0) - (a.rating ?? 0);
        if (sortBy === 'pages') return b.totalPages - a.totalPages;
        if (sortBy === 'title') return a.title.localeCompare(b.title);
        return (b.completedAt ?? '').localeCompare(a.completedAt ?? '');
      });
  }, [completedBooks, query, formatFilter, minRating, onlyReread, sortBy]);

  const stats = useMemo(() => {
    const totalPages = completedBooks.reduce((sum, b) => sum + b.totalPages, 0);
    const rated = completedBooks.filter((b) => b.rating !== null);
    const avgRating =
      rated.length > 0
        ? (rated.reduce((sum, b) => sum + (b.rating ?? 0), 0) / rated.length).toFixed(1)
        : '—';
    const rereadCount = completedBooks.filter((b) => b.rereadOnPaper).length;
    return { totalPages, avgRating, rereadCount };
  }, [completedBooks]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-accent">
            {t('completed.kicker')}
          </p>
          <h2 className="mt-1 font-serif text-2xl sm:text-3xl font-bold text-primary">
            {t('completed.title')}
          </h2>
          <p className="mt-1 text-sm text-muted">
            {t('completed.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
          <div className="rounded-xl border border-line bg-surface px-3.5 py-2">
            <strong className="text-primary">
              {t('common.booksCount', { count: completedBooks.length })}
            </strong>
          </div>
          <div className="rounded-xl border border-line bg-surface px-3.5 py-2">
            <strong className="text-accent">
              {t('completed.totalPagesBadge', { pages: formatNumber(stats.totalPages, lang) })}
            </strong>
          </div>
          <div className="inline-flex items-center gap-1 rounded-xl border border-line bg-surface px-3.5 py-2">
            <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
            <strong className="text-primary">{stats.avgRating}</strong>
          </div>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="rounded-2xl border border-line bg-surface p-4 flex flex-col lg:flex-row items-stretch lg:items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('completed.searchPlaceholder')}
            className="w-full rounded-xl border border-line bg-elevated pl-9 pr-3.5 py-2 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Format Filter */}
          <select
            aria-label={t('plan.filterFormatAria')}
            value={formatFilter}
            onChange={(e) => setFormatFilter(e.target.value as 'all' | BookFormat)}
            className="rounded-xl border border-line bg-elevated px-3 py-2 text-xs font-medium text-primary focus:border-accent focus:outline-none"
          >
            <option value="all">{t('completed.allFormats')}</option>
            {FORMAT_KEYS.map((key) => (
              <option key={key} value={key}>
                {t(`format.${key}`)}
              </option>
            ))}
          </select>

          {/* Rating Filter */}
          <select
            aria-label={t('drawer.ratingLabel')}
            value={minRating}
            onChange={(e) => setMinRating(Number(e.target.value) as 0 | 4 | 5)}
            className="rounded-xl border border-line bg-elevated px-3 py-2 text-xs font-medium text-primary focus:border-accent focus:outline-none"
          >
            <option value={0}>{t('common.all')}</option>
            <option value={5}>5 ★</option>
            <option value={4}>4+ ★</option>
          </select>

          {/* Reread on Paper Toggle */}
          <button
            type="button"
            onClick={() => setOnlyReread((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition tabular-nums ${
              onlyReread
                ? 'border-amber-500/45 bg-amber-500/15 text-amber-500 dark:text-amber-300'
                : 'border-line bg-elevated text-muted hover:text-primary'
            }`}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t('completed.rereadFilterBtn', { count: stats.rereadCount })}
          </button>

          {/* Sort */}
          <select
            aria-label={t('completed.sortAria')}
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            className="rounded-xl border border-line bg-elevated px-3 py-2 text-xs font-medium text-primary focus:border-accent focus:outline-none"
          >
            <option value="recent">{t('completed.sortRecent')}</option>
            <option value="rating">{t('completed.sortRating')}</option>
            <option value="pages">{t('completed.sortPages')}</option>
            <option value="title">{t('completed.sortTitle')}</option>
          </select>
        </div>
      </div>

      {/* Visual Book-Cover Grid */}
      {filteredBooks.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 sm:gap-5">
          {filteredBooks.map((book) => (
            <BookCard
              key={book.id}
              book={book}
              variant="completed"
              onSelectBook={onSelectBook}
            />
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-line bg-surface/60 px-6 py-14 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/15 text-accent mb-3">
            <BookMarked className="h-6 w-6" />
          </div>
          <h3 className="font-serif text-xl font-bold text-primary">
            {completedBooks.length > 0
              ? t('completed.emptyFilteredTitle')
              : t('completed.emptyDefaultTitle')}
          </h3>
          <p className="mt-1.5 text-sm text-muted">
            {completedBooks.length > 0
              ? t('completed.emptyFilteredBody')
              : t('completed.emptyDefaultBody')}
          </p>
          {completedBooks.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setFormatFilter('all');
                setMinRating(0);
                setOnlyReread(false);
              }}
              className="mt-4 rounded-xl border border-line bg-elevated px-4 py-2 text-xs font-semibold text-primary hover:border-accent hover:text-accent"
            >
              {t('common.all')}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
