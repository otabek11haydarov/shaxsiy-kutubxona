import React, { useMemo, useState } from 'react';
import {
  Archive,
  CalendarPlus,
  Layers,
  Play,
  Plus,
  RotateCcw,
} from 'lucide-react';
import {
  Book,
  QUARTER_LABELS,
  QUARTER_ORDER,
  Quarter,
  RESERVE_LABELS,
  ReserveCategory,
  isReserveShelfBook,
  matchesReserveTab,
} from '../types/book';
import { useLibraryStore } from '../hooks/useLibraryStore';
import { BookCoverArt, FormatBadge, TrackBadge } from '../components/BookCard';

interface ReserveShelfProps {
  onSelectBook: (book: Book) => void;
  onOpenAddBook: (defaultCategory?: ReserveCategory) => void;
}

const RESERVE_TABS: Array<{
  id: ReserveCategory;
  title: string;
  description: string;
}> = [
  {
    id: 'year2',
    title: RESERVE_LABELS.year2,
    description: "Kelgusi yilgi asosiy mutolaa dasturi uchun saralangan fundamental va klassik asarlar.",
  },
  {
    id: 'paper_reread',
    title: RESERVE_LABELS.paper_reread,
    description: "Avval audio yoki boshqa formatda tanishilgan, 1-2 yildan keyin qog'oz kitobda qayta o'qiladigan asarlar.",
  },
  {
    id: 'free_time',
    title: RESERVE_LABELS.free_time,
    description: "Ta'til, dam olish kunlari va erkin bo'sh vaqtlarda shoshilmasdan o'qish uchun zaxira javoni.",
  },
  {
    id: 'parallel',
    title: RESERVE_LABELS.parallel,
    description: "Asosiy mutolaa bilan bir vaqtda (parallel yo'nalishda) o'qiladigan va zaxiradagi parallel kitoblar.",
  },
];

export const ReserveShelf: React.FC<ReserveShelfProps> = ({
  onSelectBook,
  onOpenAddBook,
}) => {
  const { books, dailyGoal, moveToPlan, startReading, logPages } = useLibraryStore();
  const [activeTab, setActiveTab] = useState<ReserveCategory>('year2');
  const [targetQuarters, setTargetQuarters] = useState<Record<string, Quarter>>({});

  const totalReserveCount = useMemo(
    () => books.filter(isReserveShelfBook).length,
    [books]
  );

  const tabCounts = useMemo(
    () => ({
      year2: books.filter((b) => matchesReserveTab(b, 'year2')).length,
      paper_reread: books.filter((b) => matchesReserveTab(b, 'paper_reread')).length,
      free_time: books.filter((b) => matchesReserveTab(b, 'free_time')).length,
      parallel: books.filter((b) => matchesReserveTab(b, 'parallel')).length,
    }),
    [books]
  );

  const tabBooks = useMemo(
    () => books.filter((b) => matchesReserveTab(b, activeTab)),
    [books, activeTab]
  );

  const activeTabInfo = RESERVE_TABS.find((t) => t.id === activeTab) ?? RESERVE_TABS[0];

  const getQuarterForBook = (bookId: string): Quarter => targetQuarters[bookId] ?? 'Q1';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-accent">
            Kelajakdagi mutolaa fondi
          </p>
          <h2 className="mt-1 font-serif text-2xl sm:text-3xl font-bold text-primary">
            Zaxira javoni
            <span className="ml-2.5 align-middle rounded-full border border-line bg-elevated px-2.5 py-0.5 font-sans text-xs font-semibold text-muted tabular-nums">
              {totalReserveCount} ta kitob
            </span>
          </h2>
          <p className="mt-1 text-sm text-muted">
            Joriy 1 yillik rejadan tashqari va parallel o&apos;qiladigan kitoblarni to&apos;rt toifada tartibli saqlang.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onOpenAddBook(activeTab)}
          className="inline-flex items-center gap-1.5 self-start sm:self-auto rounded-xl border border-line bg-surface px-4 py-2 text-xs font-semibold text-primary transition hover:border-accent hover:text-accent"
        >
          <Plus className="h-4 w-4" />
          Zaxiraga kitob qo&apos;shish
        </button>
      </div>

      {/* 4-Tab Segmented Control */}
      <div
        role="tablist"
        aria-label="Zaxira javoni toifalari"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2 rounded-2xl border border-line bg-surface p-1.5"
      >
        {RESERVE_TABS.map((tab) => {
          const count = tabCounts[tab.id];
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center justify-between gap-2 rounded-xl px-4 py-3 text-left transition ${
                isActive
                  ? 'bg-accent/15 text-accent border border-accent/30 shadow-sm'
                  : 'text-muted border border-transparent hover:bg-elevated hover:text-primary'
              }`}
            >
              <span className="text-sm font-semibold truncate">{tab.title}</span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-bold tabular-nums shrink-0 ${
                  isActive ? 'bg-accent text-stone-950' : 'bg-elevated text-muted'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Active Tab Info */}
      <div className="rounded-xl border border-line bg-elevated/50 px-4 py-3 text-xs sm:text-sm text-muted flex items-center gap-2.5">
        {activeTab === 'paper_reread' ? (
          <RotateCcw className="h-4 w-4 text-accent shrink-0" />
        ) : activeTab === 'parallel' ? (
          <Layers className="h-4 w-4 text-secondary shrink-0" />
        ) : (
          <Archive className="h-4 w-4 text-accent shrink-0" />
        )}
        <span>{activeTabInfo.description}</span>
      </div>

      {/* Reserve Cards Grid */}
      {tabBooks.length > 0 ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {tabBooks.map((book) => {
            const estDays = Math.ceil(book.totalPages / Math.max(1, dailyGoal));
            const chosenQuarter = getQuarterForBook(book.id);

            return (
              <article
                key={book.id}
                className="rounded-2xl border border-line bg-surface p-4 sm:p-5 flex flex-col sm:flex-row gap-4 transition hover:border-accent/40 hover:shadow-editorial"
              >
                <button
                  type="button"
                  onClick={() => onSelectBook(book)}
                  className="self-start shrink-0 focus:outline-none focus:ring-2 focus:ring-accent rounded-lg"
                >
                  <BookCoverArt book={book} size="md" />
                </button>

                <div className="flex-1 min-w-0 flex flex-col justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5 mb-2">
                      <FormatBadge format={book.format} compact />
                      {book.track === 'parallel' && <TrackBadge track="parallel" />}
                      {book.status === 'reading' && (
                        <span className="inline-flex items-center rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-500">
                          O&apos;qilmoqda
                        </span>
                      )}
                      {book.status === 'completed' && book.rereadOnPaper && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-accent/35 bg-accent/15 px-2 py-0.5 text-[11px] font-semibold text-accent">
                          <RotateCcw className="h-3 w-3 shrink-0" />
                          Qog&apos;ozda qayta o&apos;qish
                        </span>
                      )}
                      <span className="rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[11px] font-medium text-muted">
                        {book.genre}
                      </span>
                      <span className="text-[11px] font-medium text-muted tabular-nums ml-auto">
                        {book.status === 'reading'
                          ? `${book.currentPage} / ${book.totalPages} bet (${Math.min(100, Math.round((book.currentPage / Math.max(1, book.totalPages)) * 100))}%)`
                          : `${book.totalPages} bet (~${estDays} kun)`}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => onSelectBook(book)}
                      className="text-left block w-full group focus:outline-none"
                    >
                      <h3 className="font-serif text-lg font-bold text-primary group-hover:text-accent transition-colors leading-snug">
                        {book.title}
                      </h3>
                      <p className="text-xs sm:text-sm text-muted mt-0.5">{book.author}</p>
                    </button>

                    {book.notes && (
                      <p className="mt-2.5 text-xs text-muted line-clamp-2 leading-relaxed">
                        {book.notes}
                      </p>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="mt-4 pt-3 border-t border-line flex flex-wrap items-center gap-2">
                    {book.status === 'reading' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void logPages(book.id, 10)}
                          className="inline-flex items-center gap-1 rounded-xl border border-line bg-elevated px-3 py-2 text-xs font-semibold text-primary transition hover:border-accent hover:text-accent tabular-nums"
                        >
                          + 10 bet
                        </button>
                        <button
                          type="button"
                          onClick={() => void logPages(book.id, 20)}
                          className="inline-flex items-center gap-1 rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-stone-950 shadow-sm transition hover:bg-accentHover tabular-nums"
                        >
                          + 20 bet
                        </button>
                      </>
                    ) : (
                      <>
                        <select
                          aria-label={`${book.title} uchun maqsad chorak`}
                          value={chosenQuarter}
                          onChange={(e) =>
                            setTargetQuarters((prev) => ({
                              ...prev,
                              [book.id]: e.target.value as Quarter,
                            }))
                          }
                          className="rounded-xl border border-line bg-elevated px-2.5 py-2 text-xs font-medium text-primary focus:border-accent focus:outline-none"
                        >
                          {QUARTER_ORDER.map((q) => (
                            <option key={q} value={q}>
                              {QUARTER_LABELS[q]}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          onClick={() => moveToPlan(book.id, chosenQuarter)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-stone-950 shadow-sm transition hover:bg-accentHover"
                        >
                          <CalendarPlus className="h-3.5 w-3.5" />
                          Rejaga ko&apos;chirish
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            activeTab === 'paper_reread' || book.status === 'completed'
                              ? startReading(book.id, undefined, {
                                  format: 'paper',
                                  rereadOnPaper: true,
                                })
                              : activeTab === 'parallel'
                                ? startReading(book.id, 'parallel')
                                : startReading(book.id)
                          }
                          className="inline-flex items-center gap-1 rounded-xl border border-line bg-elevated px-3 py-2 text-xs font-medium text-primary transition hover:border-accent hover:text-accent"
                        >
                          <Play className="h-3 w-3 fill-current" />
                          {activeTab === 'paper_reread' || book.status === 'completed'
                            ? "Qog'ozda boshlash"
                            : activeTab === 'parallel'
                              ? 'Parallel boshlash'
                              : "Hozir o'qish"}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-line bg-surface/60 px-6 py-14 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/15 text-accent mb-3">
            <Archive className="h-6 w-6" />
          </div>
          <h3 className="font-serif text-xl font-bold text-primary">
            &ldquo;{activeTabInfo.title}&rdquo; bo&apos;limida kitob yo&apos;q
          </h3>
          <p className="mt-1.5 text-sm text-muted">
            Ushbu zaxira toifasiga yangi kitob qo&apos;shishingiz mumkin.
          </p>
          <button
            type="button"
            onClick={() => onOpenAddBook(activeTab)}
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-stone-950 hover:bg-accentHover"
          >
            <Plus className="h-4 w-4" />
            Kitob qo&apos;shish
          </button>
        </div>
      )}
    </div>
  );
};
