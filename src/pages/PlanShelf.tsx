import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  CalendarRange,
  Clock,
  Play,
  Plus,
} from 'lucide-react';
import {
  Book,
  QUARTER_LABELS,
  QUARTER_ORDER,
  Quarter,
} from '../types/book';
import { useLibraryStore } from '../hooks/useLibraryStore';
import { BookCoverArt, FormatBadge, TrackBadge } from '../components/BookCard';

interface PlanShelfProps {
  onSelectBook: (book: Book) => void;
  onOpenAddBook: () => void;
}

const QUARTER_DESCRIPTIONS: Record<Quarter, string> = {
  Q1: 'Yil boshi — kuchli sur’at va asosiy poydevor kitoblari',
  Q2: 'Bahorgi mutolaa — jahon adabiyoti va geosiyosat muvozanati',
  Q3: 'Yozgi reja — tarix, falsafa va ilmiy-fantastika',
  Q4: 'Yil yakuni — yirik mumtoz va fundamental asarlar',
};

export const PlanShelf: React.FC<PlanShelfProps> = ({
  onSelectBook,
  onOpenAddBook,
}) => {
  const {
    books,
    dailyGoal,
    startReading,
    reorderPlanBook,
    changeBookQuarter,
  } = useLibraryStore();

  const [selectedQuarter, setSelectedQuarter] = useState<'ALL' | Quarter>('ALL');

  const plannedBooks = useMemo(
    () => books.filter((b) => b.status === 'want_to_read'),
    [books]
  );

  const totalPlanSummary = useMemo(() => {
    const totalPages = plannedBooks.reduce((sum, b) => sum + b.totalPages, 0);
    const totalDays = Math.ceil(totalPages / Math.max(1, dailyGoal));
    return {
      count: plannedBooks.length,
      totalPages,
      totalDays,
    };
  }, [plannedBooks, dailyGoal]);

  const visibleQuarters: Quarter[] =
    selectedQuarter === 'ALL' ? QUARTER_ORDER : [selectedQuarter];

  return (
    <div className="space-y-6">
      {/* Header & Plan Overview */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-accent">
            1 yillik mutolaa xaritasi (B varianti)
          </p>
          <h2 className="mt-1 font-serif text-2xl sm:text-3xl font-bold text-primary">
            O&apos;qimoqchi bo&apos;lganlarim
          </h2>
          <p className="mt-1 text-sm text-muted">
            Choraklar kesimida tartiblangan yillik reja — ustuvorlikni o&apos;zgartiring yoki bir
            bosishda mutolaani boshlang.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="rounded-xl border border-line bg-surface px-4 py-2 text-xs tabular-nums">
            <span className="text-muted">Rejada: </span>
            <strong className="text-primary">{totalPlanSummary.count} ta kitob</strong>
            <span className="mx-2 text-line">|</span>
            <strong className="text-accent">
              {totalPlanSummary.totalPages.toLocaleString('ru-RU')} bet
            </strong>
            <span className="mx-2 text-line">|</span>
            <span className="text-muted">~{totalPlanSummary.totalDays} kun</span>
          </div>
        </div>
      </div>

      {/* Quarter Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setSelectedQuarter('ALL')}
          className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition tabular-nums ${
            selectedQuarter === 'ALL'
              ? 'border-accent bg-accent/15 text-accent'
              : 'border-line bg-surface text-muted hover:text-primary'
          }`}
        >
          Barcha choraklar ({plannedBooks.length})
        </button>
        {QUARTER_ORDER.map((q) => {
          const count = plannedBooks.filter((b) => b.quarter === q).length;
          return (
            <button
              key={q}
              type="button"
              onClick={() => setSelectedQuarter(q)}
              className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition tabular-nums ${
                selectedQuarter === q
                  ? 'border-accent bg-accent/15 text-accent'
                  : 'border-line bg-surface text-muted hover:text-primary'
              }`}
            >
              {QUARTER_LABELS[q]} ({count})
            </button>
          );
        })}
      </div>

      {/* Quarter Groups */}
      <div className="space-y-8">
        {visibleQuarters.map((quarter) => {
          const qPlanned = plannedBooks
            .filter((b) => b.quarter === quarter)
            .sort((a, b) => (a.priorityOrder ?? 999) - (b.priorityOrder ?? 999));

          const qAllTagged = books.filter((b) => b.quarter === quarter);
          const qActiveOrDoneCount = qAllTagged.filter(
            (b) => b.status === 'reading' || b.status === 'completed'
          ).length;

          const qPlannedPages = qPlanned.reduce((sum, b) => sum + b.totalPages, 0);
          const qEstimatedDays =
            qPlannedPages > 0 ? Math.ceil(qPlannedPages / Math.max(1, dailyGoal)) : 0;

          const qTotalTaggedPages = qAllTagged.reduce((sum, b) => sum + b.totalPages, 0);
          const qReadTaggedPages = qAllTagged.reduce(
            (sum, b) => sum + (b.status === 'completed' ? b.totalPages : b.currentPage),
            0
          );
          const qProgressPct =
            qTotalTaggedPages > 0 ? Math.round((qReadTaggedPages / qTotalTaggedPages) * 100) : 0;

          return (
            <section
              key={quarter}
              className="rounded-2xl border border-line bg-surface overflow-hidden"
            >
              {/* Quarter Header */}
              <div className="border-b border-line bg-elevated/50 px-5 py-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2.5">
                      <span className="inline-flex items-center gap-1 rounded-lg bg-accent/15 px-2.5 py-1 text-xs font-bold text-accent">
                        <CalendarRange className="h-3.5 w-3.5" />
                        {QUARTER_LABELS[quarter]}
                      </span>
                      <span className="text-xs font-medium text-muted tabular-nums">
                        {qPlanned.length} ta navbatda
                        {qActiveOrDoneCount > 0 && ` · ${qActiveOrDoneCount} tasi jarayonda/tugatilgan`}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-muted">{QUARTER_DESCRIPTIONS[quarter]}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums">
                    <div className="flex items-center gap-1.5 text-primary font-semibold">
                      <BookOpen className="h-3.5 w-3.5 text-accent" />
                      <span>{qPlannedPages.toLocaleString('ru-RU')} bet</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-muted">
                      <Clock className="h-3.5 w-3.5 text-secondary" />
                      <span>~{qEstimatedDays} kun ({dailyGoal} bet/kun)</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="h-2 w-20 overflow-hidden rounded-full bg-surface border border-line">
                        <div
                          style={{ width: `${qProgressPct}%` }}
                          className="h-full rounded-full bg-accent transition-all duration-300"
                        />
                      </div>
                      <span className="font-bold text-accent">{qProgressPct}%</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Quarter Books List */}
              {qPlanned.length > 0 ? (
                <ul className="divide-y divide-line">
                  {qPlanned.map((book, idx) => {
                    const estDays = Math.ceil(book.totalPages / Math.max(1, dailyGoal));
                    return (
                      <li
                        key={book.id}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-5 py-4 transition hover:bg-elevated/40"
                      >
                        <div className="flex items-center gap-3.5 min-w-0 flex-1">
                          {/* Priority Index & Reorder Controls */}
                          <div className="flex flex-col items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => reorderPlanBook(book.id, 'up')}
                              disabled={idx === 0}
                              aria-label={`${book.title} ustuvorligini yuqoriga ko'tarish`}
                              title="Yuqoriga ko'tarish"
                              className="rounded-md p-1 text-muted transition hover:bg-elevated hover:text-accent disabled:opacity-25 disabled:cursor-not-allowed"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <span className="text-[11px] font-bold text-muted tabular-nums">
                              #{idx + 1}
                            </span>
                            <button
                              type="button"
                              onClick={() => reorderPlanBook(book.id, 'down')}
                              disabled={idx === qPlanned.length - 1}
                              aria-label={`${book.title} ustuvorligini pastga tushirish`}
                              title="Pastga tushirish"
                              className="rounded-md p-1 text-muted transition hover:bg-elevated hover:text-accent disabled:opacity-25 disabled:cursor-not-allowed"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          <button
                            type="button"
                            onClick={() => onSelectBook(book)}
                            className="shrink-0 focus:outline-none focus:ring-2 focus:ring-accent rounded-lg"
                          >
                            <BookCoverArt book={book} size="sm" />
                          </button>

                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() => onSelectBook(book)}
                              className="text-left block max-w-full focus:outline-none group"
                            >
                              <h3 className="font-serif text-base font-bold text-primary truncate group-hover:text-accent transition-colors">
                                {book.title}
                              </h3>
                              <p className="text-xs text-muted truncate mt-0.5">
                                {book.author} · {book.genre}
                              </p>
                            </button>
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                              <FormatBadge format={book.format} compact />
                              {book.track && <TrackBadge track={book.track} />}
                              <span className="text-xs font-medium text-muted tabular-nums ml-1">
                                {book.totalPages} bet (~{estDays} kun)
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Actions: Move Quarter & Start Reading */}
                        <div className="flex flex-wrap items-center gap-2 shrink-0 pl-10 sm:pl-0">
                          <select
                            aria-label={`${book.title} uchun chorakni o'zgartirish`}
                            value={book.quarter ?? 'Q1'}
                            onChange={(e) =>
                              changeBookQuarter(book.id, e.target.value as Quarter)
                            }
                            className="rounded-xl border border-line bg-elevated px-2.5 py-2 text-xs font-medium text-primary focus:border-accent focus:outline-none"
                          >
                            {QUARTER_ORDER.map((qOption) => (
                              <option key={qOption} value={qOption}>
                                {QUARTER_LABELS[qOption]}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            onClick={() => startReading(book.id)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-stone-950 shadow-sm transition hover:bg-accentHover"
                          >
                            <Play className="h-3.5 w-3.5 fill-current" />
                            O&apos;qishni boshlash
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="px-5 py-8 text-center">
                  <p className="text-sm text-muted">
                    {QUARTER_LABELS[quarter]} uchun navbatda turgan kitob qolmadi.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenAddBook}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-line bg-elevated px-3.5 py-2 text-xs font-semibold text-primary hover:border-accent hover:text-accent"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Kitob qo&apos;shish
                  </button>
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
};
