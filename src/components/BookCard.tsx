import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Headphones,
  MessageSquareQuote,
  Plus,
  RotateCcw,
  Star,
  StickyNote,
  Tablet,
} from 'lucide-react';
import {
  Book,
  BookFormat,
  BookTrack,
  addDaysToDateString,
  getLocalDateString,
} from '../types/book';
import {
  formatLocalizedShortDate,
  translateGenre,
  useI18n,
} from '../i18n/I18nContext';

interface CoverPalette {
  gradient: string;
  accentBorder: string;
  eyebrowColor: string;
  ornamentColor: string;
}

const GENRE_PALETTES: Record<string, CoverPalette> = {
  'Ilmiy-fantastika': {
    gradient: 'linear-gradient(145deg, #1E1B4B 0%, #312E81 52%, #4338CA 100%)',
    accentBorder: 'rgba(229, 169, 60, 0.45)',
    eyebrowColor: '#FCD34D',
    ornamentColor: 'rgba(229, 169, 60, 0.25)',
  },
  'Diniy-tarixiy': {
    gradient: 'linear-gradient(145deg, #064E3B 0%, #065F46 50%, #115E59 100%)',
    accentBorder: 'rgba(229, 169, 60, 0.5)',
    eyebrowColor: '#FDE68A',
    ornamentColor: 'rgba(253, 230, 138, 0.22)',
  },
  'Tarixiy-diniy': {
    gradient: 'linear-gradient(145deg, #064E3B 0%, #065F46 50%, #115E59 100%)',
    accentBorder: 'rgba(229, 169, 60, 0.5)',
    eyebrowColor: '#FDE68A',
    ornamentColor: 'rgba(253, 230, 138, 0.22)',
  },
  "Diniy-ma'rifiy": {
    gradient: 'linear-gradient(145deg, #134E4A 0%, #0F766E 55%, #115E59 100%)',
    accentBorder: 'rgba(245, 196, 105, 0.45)',
    eyebrowColor: '#FEF08A',
    ornamentColor: 'rgba(254, 240, 138, 0.22)',
  },
  Tarix: {
    gradient: 'linear-gradient(145deg, #451A03 0%, #78350F 52%, #92400E 100%)',
    accentBorder: 'rgba(253, 224, 71, 0.4)',
    eyebrowColor: '#FDE68A',
    ornamentColor: 'rgba(253, 230, 138, 0.2)',
  },
  'Tarix va siyosat': {
    gradient: 'linear-gradient(145deg, #422006 0%, #713F12 52%, #854D0E 100%)',
    accentBorder: 'rgba(253, 224, 71, 0.42)',
    eyebrowColor: '#FEF08A',
    ornamentColor: 'rgba(254, 240, 138, 0.2)',
  },
  "O'zbek adabiyoti": {
    gradient: 'linear-gradient(145deg, #0C4A6E 0%, #155E75 50%, #1E3A8A 100%)',
    accentBorder: 'rgba(229, 169, 60, 0.5)',
    eyebrowColor: '#FCD34D',
    ornamentColor: 'rgba(252, 211, 77, 0.24)',
  },
  'Jahon adabiyoti': {
    gradient: 'linear-gradient(145deg, #4C0519 0%, #7F1D1D 52%, #881337 100%)',
    accentBorder: 'rgba(245, 208, 132, 0.42)',
    eyebrowColor: '#FDE68A',
    ornamentColor: 'rgba(253, 230, 138, 0.2)',
  },
  Geopolitika: {
    gradient: 'linear-gradient(145deg, #0F172A 0%, #1E293B 55%, #334155 100%)',
    accentBorder: 'rgba(96, 165, 250, 0.45)',
    eyebrowColor: '#93C5FD',
    ornamentColor: 'rgba(147, 197, 253, 0.22)',
  },
  'Siyosat va media': {
    gradient: 'linear-gradient(145deg, #1E1B4B 0%, #3B0764 55%, #4C1D95 100%)',
    accentBorder: 'rgba(216, 180, 254, 0.45)',
    eyebrowColor: '#E9D5FF',
    ornamentColor: 'rgba(233, 213, 255, 0.22)',
  },
  'Siyosat va geosiyosat': {
    gradient: 'linear-gradient(145deg, #0F172A 0%, #1E293B 55%, #334155 100%)',
    accentBorder: 'rgba(96, 165, 250, 0.45)',
    eyebrowColor: '#93C5FD',
    ornamentColor: 'rgba(147, 197, 253, 0.22)',
  },
  'Psixologik triller': {
    gradient: 'linear-gradient(145deg, #18181B 0%, #3F0F1C 52%, #7F1D1D 100%)',
    accentBorder: 'rgba(248, 113, 113, 0.45)',
    eyebrowColor: '#FCA5A5',
    ornamentColor: 'rgba(252, 165, 165, 0.2)',
  },
  'Psixologiya va sotsiologiya': {
    gradient: 'linear-gradient(145deg, #3B0764 0%, #581C87 55%, #6B21A8 100%)',
    accentBorder: 'rgba(216, 180, 254, 0.42)',
    eyebrowColor: '#E9D5FF',
    ornamentColor: 'rgba(233, 213, 255, 0.2)',
  },
  'Siyosiy falsafa': {
    gradient: 'linear-gradient(145deg, #292524 0%, #44403C 52%, #57534E 100%)',
    accentBorder: 'rgba(229, 169, 60, 0.48)',
    eyebrowColor: '#FCD34D',
    ornamentColor: 'rgba(252, 211, 77, 0.2)',
  },
  Falsafa: {
    gradient: 'linear-gradient(145deg, #292524 0%, #44403C 52%, #57534E 100%)',
    accentBorder: 'rgba(229, 169, 60, 0.48)',
    eyebrowColor: '#FCD34D',
    ornamentColor: 'rgba(252, 211, 77, 0.2)',
  },
  'Biznes va iqtisod': {
    gradient: 'linear-gradient(145deg, #172554 0%, #1E3A8A 55%, #1D4ED8 100%)',
    accentBorder: 'rgba(147, 197, 253, 0.45)',
    eyebrowColor: '#BFDBFE',
    ornamentColor: 'rgba(191, 219, 254, 0.2)',
  },
  'Data va sport': {
    gradient: 'linear-gradient(145deg, #064E3B 0%, #047857 52%, #0D9488 100%)',
    accentBorder: 'rgba(110, 231, 183, 0.45)',
    eyebrowColor: '#A7F3D0',
    ornamentColor: 'rgba(167, 243, 208, 0.22)',
  },
  'Shaxsiy rivojlanish': {
    gradient: 'linear-gradient(145deg, #7C2D12 0%, #9A3412 52%, #B45309 100%)',
    accentBorder: 'rgba(254, 240, 138, 0.45)',
    eyebrowColor: '#FEF08A',
    ornamentColor: 'rgba(254, 240, 138, 0.22)',
  },
};

const FALLBACK_PALETTES: CoverPalette[] = Object.values(GENRE_PALETTES);

export function getGenreCoverPalette(genre: string, title = ''): CoverPalette {
  if (GENRE_PALETTES[genre]) {
    return GENRE_PALETTES[genre];
  }
  const seed = `${genre}:${title}`;
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_PALETTES[hash % FALLBACK_PALETTES.length];
}

interface BookCoverArtProps {
  book: Pick<Book, 'title' | 'author' | 'genre' | 'genreEn' | 'coverUrl'>;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'grid';
  showBottomScrim?: boolean;
  className?: string;
}

export const BookCoverArt: React.FC<BookCoverArtProps> = ({
  book,
  size = 'md',
  showBottomScrim = false,
  className = '',
}) => {
  const { lang } = useI18n();
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [book.coverUrl]);

  const palette = getGenreCoverPalette(book.genre, book.title);

  const sizeClasses: Record<NonNullable<BookCoverArtProps['size']>, string> = {
    xs: 'w-11 aspect-[2/3] rounded-md p-1.5',
    sm: 'w-16 aspect-[2/3] rounded-lg p-2',
    md: 'w-24 sm:w-28 aspect-[2/3] rounded-lg p-3',
    lg: 'w-32 aspect-[2/3] rounded-xl p-3.5',
    grid: 'w-full aspect-[2/3] rounded-xl p-4',
  };

  if (book.coverUrl && !imgFailed) {
    return (
      <div
        className={`relative overflow-hidden shadow-book shrink-0 book-spine-effect bg-elevated ${sizeClasses[size]} !p-0 ${className}`}
      >
        <img
          src={book.coverUrl}
          alt={book.title}
          loading="lazy"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
        />
        {showBottomScrim && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/75 via-black/30 to-transparent"
          />
        )}
      </div>
    );
  }

  return (
    <div
      style={{ background: palette.gradient }}
      className={`relative overflow-hidden shadow-book shrink-0 flex flex-col justify-between select-none book-spine-effect ${sizeClasses[size]} ${
        showBottomScrim ? 'pb-9' : ''
      } ${className}`}
    >
      {/* Subtle decorative corner frame */}
      <div
        style={{ borderColor: palette.accentBorder }}
        className="pointer-events-none absolute inset-1.5 rounded-[inherit] border opacity-75"
      />
      {/* Subtle radial glow */}
      <div
        style={{
          background: `radial-gradient(circle at 85% 15%, ${palette.ornamentColor}, transparent 60%)`,
        }}
        className="pointer-events-none absolute inset-0"
      />

      {size === 'xs' ? (
        <div className="relative z-10 flex h-full items-center justify-center pl-1 text-center">
          <span className="font-serif text-[10px] font-bold leading-tight text-amber-50 line-clamp-3">
            {book.title}
          </span>
        </div>
      ) : (
        <>
          <div className="relative z-10 pl-1.5">
            <span
              style={{ color: palette.eyebrowColor }}
              className={`block uppercase tracking-wider font-semibold truncate ${
                size === 'sm' ? 'text-[7px]' : size === 'grid' ? 'text-[10px]' : 'text-[8px]'
              }`}
            >
              {translateGenre(book.genre, lang, book.genreEn)}
            </span>
          </div>

          <div className="relative z-10 my-auto pl-1.5 pr-0.5">
            <h4
              className={`font-serif font-bold text-white leading-snug drop-shadow-sm ${
                size === 'sm'
                  ? 'text-[10px] line-clamp-3'
                  : size === 'md'
                    ? 'text-xs sm:text-sm line-clamp-3'
                    : size === 'lg'
                      ? 'text-base line-clamp-4'
                      : 'text-lg leading-tight line-clamp-4'
              }`}
            >
              {book.title}
            </h4>
          </div>

          <div className="relative z-10 pl-1.5 pt-1 border-t border-white/15">
            <p
              className={`text-white/85 truncate font-medium ${
                size === 'sm' ? 'text-[8px]' : size === 'grid' ? 'text-xs' : 'text-[10px]'
              }`}
            >
              {book.author}
            </p>
          </div>
        </>
      )}

      {showBottomScrim && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/55 via-black/15 to-transparent"
        />
      )}
    </div>
  );
};

export const FormatBadge: React.FC<{ format: BookFormat; compact?: boolean }> = ({
  format,
  compact = false,
}) => {
  const { t } = useI18n();
  const styles: Record<BookFormat, string> = {
    paper: 'bg-amber-500/12 text-amber-600 dark:text-amber-300 border-amber-500/25',
    audio: 'bg-sky-500/12 text-sky-600 dark:text-sky-300 border-sky-500/25',
    ebook: 'bg-violet-500/12 text-violet-600 dark:text-violet-300 border-violet-500/25',
  };

  const Icon = format === 'paper' ? BookOpen : format === 'audio' ? Headphones : Tablet;

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border font-medium ${styles[format]} ${
        compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-0.5 text-xs'
      }`}
    >
      <Icon className="h-3 w-3 shrink-0" />
      <span>{t(`format.${format}`)}</span>
    </span>
  );
};

export const TrackBadge: React.FC<{ track: BookTrack }> = ({ track }) => {
  const { t } = useI18n();
  const isMain = track === 'main';
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${
        isMain
          ? 'bg-accent/15 text-accent border-accent/30'
          : 'bg-secondary/15 text-secondary border-secondary/30'
      }`}
    >
      {t(`track.${track}`)}
    </span>
  );
};

interface BookCardProps {
  book: Book;
  variant?: 'reading' | 'completed';
  dailyGoal?: number;
  onLogPages?: (bookId: string, pages: number) => void;
  onOpenCustomLog?: (book: Book) => void;
  onOpenComplete?: (book: Book) => void;
  onSelectBook: (book: Book) => void;
}

export const BookCard: React.FC<BookCardProps> = ({
  book,
  variant = 'reading',
  dailyGoal = 20,
  onLogPages,
  onOpenCustomLog,
  onOpenComplete,
  onSelectBook,
}) => {
  const { lang, t } = useI18n();
  const displayGenre = translateGenre(book.genre, lang, book.genreEn);

  if (variant === 'completed') {
    return (
      <article
        onClick={() => onSelectBook(book)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectBook(book);
          }
        }}
        className="group flex flex-col rounded-2xl border border-line bg-surface p-3.5 transition-all duration-200 hover:-translate-y-1 hover:border-accent/50 hover:shadow-editorial cursor-pointer focus:outline-none focus:ring-2 focus:ring-accent/60"
      >
        <div className="relative overflow-hidden rounded-xl">
          <BookCoverArt
            book={book}
            size="grid"
            showBottomScrim={book.rereadOnPaper}
            className="transition-transform duration-300 group-hover:scale-[1.015]"
          />
          {book.rereadOnPaper && (
            <span
              title={t('reserve.rereadHint')}
              className="absolute bottom-2.5 right-2.5 z-20 inline-flex items-center gap-1 rounded-full bg-amber-500/95 px-2.5 py-0.5 text-[10px] font-semibold text-stone-950 shadow-md"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              {t('common.rereadBadge')}
            </span>
          )}
        </div>

        <div className="mt-3.5 flex flex-1 flex-col">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-accent/90 truncate">
            {displayGenre}
          </span>
          <h3 className="mt-0.5 font-serif text-base font-bold text-primary line-clamp-1 group-hover:text-accent transition-colors">
            {book.title}
          </h3>
          <p className="mt-0.5 text-xs text-muted truncate">{book.author}</p>

          <div className="mt-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-0.5" aria-label={`${t('drawer.ratingLabel')}: ${book.rating ?? 0}/5`}>
              {[1, 2, 3, 4, 5].map((star) => (
                <Star
                  key={star}
                  className={`h-3.5 w-3.5 ${
                    (book.rating ?? 0) >= star
                      ? 'fill-amber-400 text-amber-400'
                      : 'text-muted/35'
                  }`}
                />
              ))}
            </div>
            <FormatBadge format={book.format} compact />
          </div>

          <div className="mt-3 pt-2.5 border-t border-line flex items-center justify-between text-[11px] text-muted tabular-nums">
            <span>{t('common.pages', { count: book.totalPages })}</span>
            <div className="flex items-center gap-2.5">
              {book.notes.trim().length > 0 && (
                <span className="inline-flex items-center gap-1" title={t('drawer.notesLabel')}>
                  <StickyNote className="h-3 w-3 text-accent" />
                </span>
              )}
              {book.quotes.length > 0 && (
                <span className="inline-flex items-center gap-1" title={t('card.quotesCount', { count: book.quotes.length })}>
                  <MessageSquareQuote className="h-3 w-3 text-secondary" />
                  {book.quotes.length}
                </span>
              )}
            </div>
          </div>
        </div>
      </article>
    );
  }

  // Active Reading Card Variant
  const percentage = Math.min(100, Math.round((book.currentPage / Math.max(1, book.totalPages)) * 100));
  const remainingPages = Math.max(0, book.totalPages - book.currentPage);
  const daysLeft = remainingPages > 0 ? Math.ceil(remainingPages / Math.max(1, dailyGoal)) : 0;
  const estimatedFinishDate =
    daysLeft > 0 ? formatLocalizedShortDate(addDaysToDateString(getLocalDateString(), daysLeft), lang) : null;

  return (
    <article className="group rounded-2xl border border-line bg-surface p-4 sm:p-5 transition-all duration-200 hover:border-accent/40 hover:shadow-editorial">
      <div className="flex flex-col sm:flex-row gap-4 sm:gap-5">
        <button
          type="button"
          onClick={() => onSelectBook(book)}
          className="text-left self-start focus:outline-none focus:ring-2 focus:ring-accent rounded-lg"
          aria-label={book.title}
        >
          <BookCoverArt
            book={book}
            size="md"
            className="transition-transform duration-200 group-hover:scale-[1.02]"
          />
        </button>

        <div className="flex-1 min-w-0 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-1.5 mb-2">
              <FormatBadge format={book.format} compact />
              {book.track && <TrackBadge track={book.track} />}
              <span className="inline-flex items-center rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[11px] font-medium text-muted">
                {displayGenre}
              </span>
              {book.quarter && (
                <span className="inline-flex items-center rounded-full border border-line bg-elevated px-2 py-0.5 text-[11px] font-medium text-muted">
                  {t(`quarter.${book.quarter}`)}
                </span>
              )}
              {book.rereadOnPaper && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-500 dark:text-amber-300">
                  <RotateCcw className="h-2.5 w-2.5" />
                  {t('common.rereadBadge')}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => onSelectBook(book)}
              className="text-left block w-full group/title focus:outline-none"
            >
              <h3 className="font-serif text-lg sm:text-xl font-bold text-primary group-hover/title:text-accent transition-colors leading-snug">
                {book.title}
              </h3>
              <p className="text-sm text-muted mt-0.5">{book.author}</p>
            </button>
          </div>

          {/* Progress section */}
          <div className="mt-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs sm:text-sm mb-1.5">
              <div className="flex items-baseline gap-2 tabular-nums">
                <span className="font-bold text-accent text-base">{percentage}%</span>
                <span className="text-muted">
                  {t('card.pageFraction', { current: book.currentPage, total: book.totalPages })}
                </span>
              </div>
              <div className="inline-flex items-center gap-1.5 text-xs text-muted tabular-nums">
                <Clock className="h-3.5 w-3.5 text-accent/80" />
                {daysLeft > 0 ? (
                  <span>
                    {t('card.etaLeft', { days: daysLeft, date: estimatedFinishDate ?? '' })}
                  </span>
                ) : (
                  <span className="text-emerald-500 font-medium">{t('card.readyToFinish')}</span>
                )}
              </div>
            </div>

            <div className="h-2.5 w-full overflow-hidden rounded-full bg-elevated border border-line/60">
              <div
                style={{ width: `${percentage}%` }}
                className="h-full rounded-full bg-gradient-to-r from-amber-600 via-accent to-amber-300 transition-all duration-300"
              />
            </div>
          </div>

          {/* Quick Action Buttons */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {onLogPages && (
              <>
                <button
                  type="button"
                  onClick={() => onLogPages(book.id, 10)}
                  disabled={remainingPages === 0}
                  className="inline-flex items-center gap-1 rounded-xl border border-line bg-elevated px-3 py-2 text-xs sm:text-sm font-semibold text-primary transition hover:border-accent/60 hover:text-accent disabled:opacity-40 disabled:cursor-not-allowed tabular-nums"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('card.plusPages', { count: 10 })}
                </button>
                <button
                  type="button"
                  onClick={() => onLogPages(book.id, 20)}
                  disabled={remainingPages === 0}
                  className="inline-flex items-center gap-1 rounded-xl bg-accent px-3.5 py-2 text-xs sm:text-sm font-semibold text-stone-950 dark:text-stone-950 shadow-sm transition hover:bg-accentHover disabled:opacity-40 disabled:cursor-not-allowed tabular-nums"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('card.plusPages', { count: 20 })}
                </button>
              </>
            )}

            {onOpenCustomLog && (
              <button
                type="button"
                onClick={() => onOpenCustomLog(book)}
                className="inline-flex items-center rounded-xl border border-line bg-elevated px-3 py-2 text-xs sm:text-sm font-medium text-primary transition hover:border-accent/50 hover:text-accent"
              >
                {t('card.customPagesBtn')}
              </button>
            )}

            {onOpenComplete && (
              <button
                type="button"
                onClick={() => onOpenComplete(book)}
                className="ml-auto inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2 text-xs sm:text-sm font-semibold text-emerald-600 dark:text-emerald-400 transition hover:bg-emerald-500/20"
              >
                <CheckCircle2 className="h-4 w-4" />
                {t('card.completeBtn')}
              </button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
};
