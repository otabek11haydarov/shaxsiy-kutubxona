import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookCheck,
  BookOpen,
  FileText,
  Gauge,
  Headphones,
  Tablet,
  Target,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ActiveView,
  Book,
  QUARTER_ORDER,
  getLastNDays,
} from '../types/book';
import { useLibraryStore } from '../hooks/useLibraryStore';
import {
  formatLocalizedDate,
  formatLocalizedShortDate,
  formatNumber,
  translateGenre,
  useI18n,
} from '../i18n/I18nContext';
import { BookCard } from './BookCard';

interface AnalyticsDashboardProps {
  onNavigate: (view: ActiveView) => void;
  onSelectBook: (book: Book) => void;
  onOpenCustomLog: (book: Book) => void;
  onOpenComplete: (book: Book) => void;
}

const DONUT_COLORS = [
  '#E5A93C',
  '#3B82F6',
  '#10B981',
  '#8B5CF6',
  '#F97316',
  '#EC4899',
  '#14B8A6',
  '#EAB308',
  '#6366F1',
  '#64748B',
];

const FlashValue: React.FC<{ value: string | number; children: React.ReactNode }> = ({
  value,
  children,
}) => {
  const prevRef = useRef(value);
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    if (prevRef.current === value) return undefined;
    prevRef.current = value;
    setFlash(true);
    const timer = window.setTimeout(() => setFlash(false), 800);
    return () => window.clearTimeout(timer);
  }, [value]);

  return (
    <span className={`inline-block tabular-nums ${flash ? 'kpi-flash' : ''}`}>{children}</span>
  );
};

export const AnalyticsDashboard: React.FC<AnalyticsDashboardProps> = ({
  onNavigate,
  onSelectBook,
  onOpenCustomLog,
  onOpenComplete,
}) => {
  const {
    books,
    readingLogs,
    analyticsSummary,
    theme,
    dailyGoal,
    todayStr,
    todayPages,
    streakDays,
    logPages,
  } = useLibraryStore();

  const { lang, t } = useI18n();
  const [genreScope, setGenreScope] = useState<'all' | 'completed'>('all');

  const isDark = theme === 'dark';
  const gridStroke = isDark ? '#2A303C' : '#E7E5E4';
  const axisTickColor = isDark ? '#9CA3AF' : '#78716C';
  const accentFill = isDark ? '#E5A93C' : '#B45309';
  const secondaryFill = isDark ? '#3B82F6' : '#2563EB';
  const mutedBarFill = isDark ? '#334155' : '#D6D3D1';

  const readingBooks = useMemo(
    () => books.filter((b) => b.status === 'reading'),
    [books]
  );

  const completedBooks = useMemo(
    () => books.filter((b) => b.status === 'completed'),
    [books]
  );

  // KPI 1, 2, 3, 4 computations (live from /api/v1/analytics/summary with seamless local fallback)
  const kpis = useMemo(() => {
    if (analyticsSummary) {
      return {
        completedCount: analyticsSummary.completed_count,
        completedPaper: analyticsSummary.completed_by_format.paper ?? 0,
        completedAudio: analyticsSummary.completed_by_format.audio ?? 0,
        completedEbook: analyticsSummary.completed_by_format.ebook ?? 0,
        totalReadPages: analyticsSummary.total_pages_read,
        pagesLast14: analyticsSummary.logged_pages_last_14_days,
        dailyAverage: analyticsSummary.avg_pages_per_day,
        yearlyTotalPages: analyticsSummary.yearly_plan_total_pages,
        yearlyReadPages: analyticsSummary.yearly_plan_read_pages,
        yearlyPercent: Math.round(analyticsSummary.yearly_plan_percent * 10) / 10,
        yearlyBookCount: analyticsSummary.yearly_plan_book_count,
      };
    }

    const completedCount = completedBooks.length;
    const completedPaper = completedBooks.filter((b) => b.format === 'paper').length;
    const completedAudio = completedBooks.filter((b) => b.format === 'audio').length;
    const completedEbook = completedBooks.filter((b) => b.format === 'ebook').length;

    const totalReadPages =
      completedBooks.reduce((sum, b) => sum + b.totalPages, 0) +
      readingBooks.reduce((sum, b) => sum + b.currentPage, 0);

    const last14Dates = new Set(getLastNDays(14, todayStr));
    const pagesLast14 = readingLogs
      .filter((log) => last14Dates.has(log.date))
      .reduce((sum, log) => sum + log.pages, 0);
    const dailyAverage = Math.round((pagesLast14 / 14) * 10) / 10;

    // 1-Year Plan books: every book linked to Q1-Q4 plus active reading books
    const yearlyBooks = books.filter((b) => b.quarter !== null || b.status === 'reading');
    const yearlyTotalPages = yearlyBooks.reduce((sum, b) => sum + b.totalPages, 0);
    const yearlyReadPages = yearlyBooks.reduce(
      (sum, b) => sum + (b.status === 'completed' ? b.totalPages : b.currentPage),
      0
    );
    const yearlyPercent =
      yearlyTotalPages > 0 ? Math.round((yearlyReadPages / yearlyTotalPages) * 1000) / 10 : 0;

    return {
      completedCount,
      completedPaper,
      completedAudio,
      completedEbook,
      totalReadPages,
      pagesLast14,
      dailyAverage,
      yearlyTotalPages,
      yearlyReadPages,
      yearlyPercent,
      yearlyBookCount: yearlyBooks.length,
    };
  }, [analyticsSummary, books, completedBooks, readingBooks, readingLogs, todayStr]);

  // Chart (a): Last 14 days daily pages read
  const dailyChartData = useMemo(() => {
    if (analyticsSummary && analyticsSummary.last_14_days.length > 0) {
      return analyticsSummary.last_14_days.map((pt) => ({
        date: pt.date,
        label: formatLocalizedShortDate(pt.date, lang),
        fullDate: formatLocalizedDate(pt.date, lang),
        pages: pt.pages,
        metGoal: pt.goal_reached,
      }));
    }
    const dates = getLastNDays(14, todayStr);
    const pagesByDate: Record<string, number> = {};
    for (const log of readingLogs) {
      pagesByDate[log.date] = (pagesByDate[log.date] ?? 0) + log.pages;
    }
    return dates.map((dateStr) => {
      const pages = pagesByDate[dateStr] ?? 0;
      return {
        date: dateStr,
        label: formatLocalizedShortDate(dateStr, lang),
        fullDate: formatLocalizedDate(dateStr, lang),
        pages,
        metGoal: pages >= dailyGoal,
      };
    });
  }, [analyticsSummary, readingLogs, todayStr, dailyGoal, lang]);

  // Chart (b): Genre distribution donut (synced with backend analyticsSummary for 'all' scope)
  const genreData = useMemo(() => {
    const genreEnLookup = new Map<string, string>();
    for (const book of books) {
      if (book.genre && book.genreEn && !genreEnLookup.has(book.genre)) {
        genreEnLookup.set(book.genre, book.genreEn);
      }
    }

    if (
      genreScope === 'all' &&
      analyticsSummary &&
      analyticsSummary.genre_breakdown.length > 0
    ) {
      return analyticsSummary.genre_breakdown.map((item) => ({
        name: translateGenre(item.genre, lang, genreEnLookup.get(item.genre) ?? null),
        value: item.book_count,
        pages: item.total_pages,
        share: item.share_percent,
      }));
    }

    const source = genreScope === 'completed' ? completedBooks : books;
    const map = new Map<string, { count: number; pages: number; genreEn?: string | null }>();
    for (const book of source) {
      const existing = map.get(book.genre) ?? { count: 0, pages: 0, genreEn: book.genreEn };
      map.set(book.genre, {
        count: existing.count + 1,
        pages: existing.pages + book.totalPages,
        genreEn: existing.genreEn || book.genreEn,
      });
    }
    const totalCount = Math.max(1, source.length);
    return Array.from(map.entries())
      .map(([rawGenre, info]) => ({
        name: translateGenre(rawGenre, lang, info.genreEn),
        value: info.count,
        pages: info.pages,
        share: Math.round((info.count / totalCount) * 100),
      }))
      .sort((a, b) => b.value - a.value);
  }, [analyticsSummary, books, completedBooks, genreScope, lang]);

  // Chart (c): Q1-Q4 progress horizontal bars (synced with backend analyticsSummary)
  const quarterData = useMemo(() => {
    if (analyticsSummary && analyticsSummary.quarterly_progress.length > 0) {
      const byQuarter = new Map(
        analyticsSummary.quarterly_progress.map((item) => [item.quarter, item])
      );
      return QUARTER_ORDER.map((q) => {
        const item = byQuarter.get(q);
        const totalPages = item?.total_pages ?? 0;
        const readPages = item?.read_pages ?? 0;
        return {
          quarter: q,
          label: t(`quarter.${q}`),
          percent: item?.percent ?? 0,
          readPages,
          totalPages,
          remainingPages: Math.max(0, totalPages - readPages),
          bookCount: item?.book_count ?? 0,
          doneBooks: item?.completed_books ?? 0,
        };
      });
    }

    return QUARTER_ORDER.map((q) => {
      const qBooks = books.filter((b) => b.quarter === q);
      const totalPages = qBooks.reduce((sum, b) => sum + b.totalPages, 0);
      const readPages = qBooks.reduce(
        (sum, b) => sum + (b.status === 'completed' ? b.totalPages : b.currentPage),
        0
      );
      const pct = totalPages > 0 ? Math.round((readPages / totalPages) * 100) : 0;
      const doneBooks = qBooks.filter((b) => b.status === 'completed').length;
      return {
        quarter: q,
        label: t(`quarter.${q}`),
        percent: pct,
        readPages,
        totalPages,
        remainingPages: Math.max(0, totalPages - readPages),
        bookCount: qBooks.length,
        doneBooks,
      };
    });
  }, [analyticsSummary, books, t]);

  // Format distribution summary for completed books (matches KPI 1 & backend completed_by_format)
  const formatSummary = useMemo(() => {
    const total = Math.max(1, kpis.completedCount);
    const paper = kpis.completedPaper;
    const audio = kpis.completedAudio;
    const ebook = kpis.completedEbook;
    return [
      {
        key: 'paper',
        label: t('format.paper'),
        count: paper,
        pct: Math.round((paper / total) * 100),
        icon: BookOpen,
        barClass: 'bg-accent',
      },
      {
        key: 'audio',
        label: t('format.audio'),
        count: audio,
        pct: Math.round((audio / total) * 100),
        icon: Headphones,
        barClass: 'bg-secondary',
      },
      {
        key: 'ebook',
        label: t('format.ebook'),
        count: ebook,
        pct: Math.round((ebook / total) * 100),
        icon: Tablet,
        barClass: 'bg-violet-500',
      },
    ];
  }, [kpis.completedCount, kpis.completedPaper, kpis.completedAudio, kpis.completedEbook, t]);

  return (
    <div className="space-y-8">
      {/* Editorial Hero Header */}
      <section className="relative overflow-hidden rounded-2xl border border-line bg-surface p-6 sm:p-7">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-accent/10 blur-3xl"
        />
        <div className="relative flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-accent">
              {formatLocalizedDate(todayStr, lang)}
            </p>
            <h2 className="mt-1 font-serif text-2xl sm:text-3xl font-bold text-primary">
              {t('dashboard.heroTitle')}
            </h2>
            <p className="mt-1.5 text-sm text-muted max-w-2xl">
              {todayPages >= dailyGoal
                ? t('dashboard.heroGoalMet', {
                    goal: dailyGoal,
                    today: todayPages,
                    streak: streakDays,
                  })
                : t('dashboard.heroGoalRemaining', {
                    goal: dailyGoal,
                    remaining: Math.max(0, dailyGoal - todayPages),
                  })}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('reading')}
            className="inline-flex items-center gap-2 self-start lg:self-auto rounded-xl border border-line bg-elevated px-4 py-2.5 text-sm font-semibold text-primary transition hover:border-accent hover:text-accent"
          >
            {t('dashboard.goToActiveBooks')}
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </section>

      {/* 4 KPI Cards */}
      <section aria-label={t('dashboard.kpiSectionAria')} className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-line bg-surface p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted">
              {t('dashboard.kpiCompletedTitle')}
            </span>
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/15 text-accent">
              <BookCheck className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-3 font-serif text-3xl font-bold text-primary tabular-nums">
            <FlashValue value={kpis.completedCount}>{kpis.completedCount}</FlashValue>{' '}
            <span className="text-base font-sans font-medium text-muted">
              {t('dashboard.kpiCompletedUnit')}
            </span>
          </p>
          <p className="mt-1.5 text-xs text-muted tabular-nums">
            {t('dashboard.kpiCompletedSub', {
              paper: kpis.completedPaper,
              audio: kpis.completedAudio,
              ebook: kpis.completedEbook,
            })}
          </p>
        </div>

        <div className="rounded-2xl border border-line bg-surface p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted">
              {t('dashboard.kpiPagesTitle')}
            </span>
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-secondary/15 text-secondary">
              <FileText className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-3 font-serif text-3xl font-bold text-primary tabular-nums">
            <FlashValue value={kpis.totalReadPages}>
              {formatNumber(kpis.totalReadPages, lang)}
            </FlashValue>
          </p>
          <p className="mt-1.5 text-xs text-muted tabular-nums">
            {t('dashboard.kpiPagesSubPrefix')}{' '}
            <FlashValue value={kpis.pagesLast14}>+{kpis.pagesLast14}</FlashValue>{' '}
            {t('dashboard.kpiPagesSubSuffix')}
          </p>
        </div>

        <div className="rounded-2xl border border-line bg-surface p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted">
              {t('dashboard.kpiPaceTitle')}
            </span>
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-500">
              <Gauge className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-3 font-serif text-3xl font-bold text-primary tabular-nums">
            <FlashValue value={kpis.dailyAverage}>{kpis.dailyAverage}</FlashValue>{' '}
            <span className="text-base font-sans font-medium text-muted">
              {t('dashboard.kpiPaceUnit')}
            </span>
          </p>
          <p className="mt-1.5 text-xs text-muted tabular-nums">
            {t('dashboard.kpiPaceGoalPrefix', { goal: dailyGoal })}{' '}
            <FlashValue value={streakDays}>{streakDays}</FlashValue> {t('dashboard.kpiPaceStreakUnit')}
          </p>
        </div>

        <div className="rounded-2xl border border-line bg-surface p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted">
              {t('dashboard.kpiYearlyTitle')}
            </span>
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-500/15 text-violet-500">
              <Target className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-3 font-serif text-3xl font-bold text-primary tabular-nums">
            <FlashValue value={kpis.yearlyPercent}>{kpis.yearlyPercent}%</FlashValue>
          </p>
          <p className="mt-1.5 text-xs text-muted tabular-nums">
            <FlashValue value={kpis.yearlyReadPages}>
              {formatNumber(kpis.yearlyReadPages, lang)}
            </FlashValue>{' '}
            {t('dashboard.kpiYearlySubSuffix', {
              total: formatNumber(kpis.yearlyTotalPages, lang),
              books: kpis.yearlyBookCount,
            })}
          </p>
        </div>
      </section>

      {/* Active Reading Quick-Resume Section */}
      {readingBooks.length > 0 && (
        <section>
          <div className="flex items-center justify-between mb-3.5">
            <div>
              <h3 className="font-serif text-xl font-bold text-primary">
                {t('dashboard.activeSectionTitle')}
              </h3>
              <p className="text-xs text-muted">
                {t('dashboard.activeSectionSub')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reading')}
              className="text-xs font-semibold text-accent hover:underline inline-flex items-center gap-1"
            >
              {t('dashboard.viewAll')}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {readingBooks.slice(0, 2).map((book) => (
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
        </section>
      )}

      {/* Charts Row 1: 14-day Reading Bar Chart + Genre Donut Chart */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* (a) 14-Day Daily Pages Bar Chart */}
        <div className="lg:col-span-7 min-w-0 rounded-2xl border border-line bg-surface p-5 sm:p-6">
          <div className="mb-5">
            <h3 className="font-serif text-lg font-bold text-primary">
              {t('dashboard.chart14Title')}
            </h3>
            <p className="text-xs text-muted mt-0.5">
              {t('dashboard.chart14Sub', { goal: dailyGoal })}
            </p>
          </div>

          <div className="w-full min-w-0">
            <ResponsiveContainer width="100%" height={280}>
              <BarChart data={dailyChartData} margin={{ top: 14, right: 12, left: -16, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fill: axisTickColor, fontSize: 11 }}
                  axisLine={{ stroke: gridStroke }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: axisTickColor, fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  allowDecimals={false}
                />
                <Tooltip
                  cursor={{ fill: isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)' }}
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const item = payload[0].payload as (typeof dailyChartData)[number];
                    return (
                      <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5 shadow-xl text-xs">
                        <p className="font-semibold text-primary">{item.fullDate}</p>
                        <p className="mt-1 text-accent font-bold tabular-nums">
                          {t('dashboard.chartTooltipPages')}: {t('common.pages', { count: item.pages })}
                        </p>
                        <p className="mt-0.5 text-[11px] text-muted">
                          {item.metGoal
                            ? t('dashboard.chartLegendGoalMet')
                            : t('common.pages', { count: Math.max(0, dailyGoal - item.pages) })}
                        </p>
                      </div>
                    );
                  }}
                />
                <Bar dataKey="pages" radius={[6, 6, 0, 0]} maxBarSize={32}>
                  {dailyChartData.map((entry) => (
                    <Cell
                      key={entry.date}
                      fill={
                        entry.pages === 0
                          ? mutedBarFill
                          : entry.metGoal
                            ? accentFill
                            : secondaryFill
                      }
                    />
                  ))}
                </Bar>
                <ReferenceLine
                  y={dailyGoal}
                  stroke={isDark ? '#151821' : '#FFFFFF'}
                  strokeWidth={3.5}
                  ifOverflow="extendDomain"
                />
                <ReferenceLine
                  y={dailyGoal}
                  stroke={accentFill}
                  strokeDasharray="6 4"
                  strokeWidth={2}
                  ifOverflow="extendDomain"
                />
              </BarChart>
            </ResponsiveContainer>
          </div>

          {/* Bottom Legend explaining limit line, bars, and grid scale */}
          <div
            aria-label="Chart legend"
            className="mt-4 pt-3.5 border-t border-line flex flex-wrap items-center justify-center sm:justify-start gap-x-5 gap-y-2 text-xs text-muted"
          >
            <span className="inline-flex items-center gap-2 font-medium text-primary">
              <span
                aria-hidden="true"
                className="inline-block w-6 border-t-2 border-dashed border-accent shrink-0"
              />
              {t('dashboard.chartLegendGoalLimit', { goal: dailyGoal })}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm bg-accent shrink-0" />
              {t('dashboard.chartLegendGoalMetRange', { goal: dailyGoal })}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm bg-secondary shrink-0" />
              {t('dashboard.chartLegendBelowGoal', { goal: dailyGoal })}
            </span>
            <span className="inline-flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-block w-5 border-t border-dashed border-muted/60 shrink-0"
              />
              {t('dashboard.chartLegendGridLine')}
            </span>
          </div>
        </div>

        {/* (b) Genre Distribution Donut Chart */}
        <div className="lg:col-span-5 min-w-0 rounded-2xl border border-line bg-surface p-5 sm:p-6 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h3 className="font-serif text-lg font-bold text-primary">
                {t('dashboard.genreChartTitle')}
              </h3>
              <p className="text-xs text-muted mt-0.5">
                {t('dashboard.genreChartSub')}
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-line bg-elevated p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setGenreScope('all')}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  genreScope === 'all' ? 'bg-surface text-accent shadow-sm' : 'text-muted'
                }`}
              >
                {t('common.all')}
              </button>
              <button
                type="button"
                onClick={() => setGenreScope('completed')}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  genreScope === 'completed' ? 'bg-surface text-accent shadow-sm' : 'text-muted'
                }`}
              >
                {t('status.short.completed')}
              </button>
            </div>
          </div>

          <div className="w-full min-w-0">
            <ResponsiveContainer width="100%" height={220}>
              <PieChart>
                <Pie
                  data={genreData}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={58}
                  outerRadius={90}
                  paddingAngle={2}
                  stroke="none"
                >
                  {genreData.map((entry, idx) => (
                    <Cell
                      key={entry.name}
                      fill={DONUT_COLORS[idx % DONUT_COLORS.length]}
                    />
                  ))}
                </Pie>
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const item = payload[0].payload as (typeof genreData)[number];
                    return (
                      <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5 shadow-xl text-xs">
                        <p className="font-semibold text-primary">{item.name}</p>
                        <p className="mt-1 text-accent font-bold tabular-nums">
                          {t('common.booksCount', { count: item.value })} ({item.share}%)
                        </p>
                        <p className="text-[11px] text-muted tabular-nums">
                          {t('common.pages', { count: formatNumber(item.pages, lang) })}
                        </p>
                      </div>
                    );
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>

          {/* Custom Uzbek Legend */}
          <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
            {genreData.slice(0, 6).map((item, idx) => (
              <div key={item.name} className="flex items-center justify-between gap-2 min-w-0">
                <span className="flex items-center gap-1.5 min-w-0">
                  <span
                    style={{ backgroundColor: DONUT_COLORS[idx % DONUT_COLORS.length] }}
                    className="h-2.5 w-2.5 rounded-full shrink-0"
                  />
                  <span className="truncate text-muted">{item.name}</span>
                </span>
                <span className="font-semibold text-primary tabular-nums shrink-0">
                  {item.value}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Charts Row 2: Q1-Q4 Horizontal Progress Bars + Format Distribution */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* (c) Q1-Q4 Progress Horizontal Bars */}
        <div className="lg:col-span-8 min-w-0 rounded-2xl border border-line bg-surface p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h3 className="font-serif text-lg font-bold text-primary">
                {t('dashboard.quarterlyTitle')}
              </h3>
              <p className="text-xs text-muted mt-0.5">
                {t('dashboard.quarterlySub')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('want_to_read')}
              className="text-xs font-semibold text-accent hover:underline inline-flex items-center gap-1"
            >
              {t('nav.plan')}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="w-full min-w-0">
            <ResponsiveContainer width="100%" height={230}>
              <BarChart
                data={quarterData}
                layout="vertical"
                margin={{ top: 6, right: 28, left: 10, bottom: 6 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} horizontal={false} />
                <XAxis
                  type="number"
                  domain={[0, 100]}
                  tickFormatter={(val) => `${val}%`}
                  tick={{ fill: axisTickColor, fontSize: 11 }}
                  axisLine={{ stroke: gridStroke }}
                  tickLine={false}
                />
                <YAxis
                  type="category"
                  dataKey="label"
                  width={76}
                  tick={{ fill: isDark ? '#F3F4F6' : '#1C1917', fontSize: 12, fontWeight: 600 }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  cursor={{ fill: isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)' }}
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const item = payload[0].payload as (typeof quarterData)[number];
                    return (
                      <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5 shadow-xl text-xs">
                        <p className="font-semibold text-primary">{item.label}</p>
                        <p className="mt-1 text-accent font-bold tabular-nums">
                          {item.percent}% ({t('dashboard.quarterlyPagesMeta', { read: item.readPages, total: item.totalPages })})
                        </p>
                        <p className="text-[11px] text-muted tabular-nums">
                          {t('dashboard.quarterlyBooksBadge', { done: item.doneBooks, total: item.bookCount })}
                        </p>
                      </div>
                    );
                  }}
                />
                <Bar
                  dataKey="percent"
                  radius={[0, 8, 8, 0]}
                  barSize={24}
                  background={{ fill: isDark ? '#1F242E' : '#F3EFEA', radius: 8 }}
                >
                  {quarterData.map((entry) => (
                    <Cell
                      key={entry.quarter}
                      fill={entry.percent >= 100 ? '#10B981' : accentFill}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {quarterData.map((q) => (
              <div
                key={q.quarter}
                className="rounded-xl border border-line bg-elevated/60 px-3 py-2.5 text-xs tabular-nums"
              >
                <div className="flex items-center justify-between font-semibold text-primary">
                  <span>{q.label}</span>
                  <span className="text-accent">{q.percent}%</span>
                </div>
                <p className="mt-1 text-[11px] text-muted">
                  {t('dashboard.quarterlyPagesMeta', { read: q.readPages, total: q.totalPages })}
                </p>
              </div>
            ))}
          </div>
        </div>

        {/* Format Comparison */}
        <div className="lg:col-span-4 rounded-2xl border border-line bg-surface p-5 sm:p-6 flex flex-col justify-between">
          <div>
            <h3 className="font-serif text-lg font-bold text-primary">
              {t('dashboard.formatChartTitle')}
            </h3>
            <p className="text-xs text-muted mt-0.5">
              {t('dashboard.formatChartSub')}
            </p>

            <div className="mt-6 space-y-5">
              {formatSummary.map((item) => {
                const Icon = item.icon;
                return (
                  <div key={item.key}>
                    <div className="flex items-center justify-between text-sm mb-1.5">
                      <span className="inline-flex items-center gap-2 font-medium text-primary">
                        <Icon className="h-4 w-4 text-muted" />
                        {item.label}
                      </span>
                      <span className="font-bold text-primary tabular-nums">
                        {t('dashboard.genreBooksUnit', { count: item.count })}{' '}
                        <span className="text-xs font-normal text-muted">({item.pct}%)</span>
                      </span>
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-elevated">
                      <div
                        style={{ width: `${item.pct}%` }}
                        className={`h-full rounded-full transition-all duration-300 ${item.barClass}`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="mt-6 rounded-xl border border-line bg-elevated/70 p-3.5 text-xs text-muted leading-relaxed">
            <strong className="text-primary">{t('dashboard.formatNoteLabel')}</strong>{' '}
            {t('dashboard.formatNoteText')}
          </div>
        </div>
      </section>
    </div>
  );
};
