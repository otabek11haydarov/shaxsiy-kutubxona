import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  History,
  Layers,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { useLibraryStore } from '../hooks/useLibraryStore';
import { formatNumber, useI18n } from '../i18n/I18nContext';
import { TranslationKey } from '../i18n/uz';
import {
  AiGeneratedPlan,
  AiPlanHistoryEntry,
  AiPlanQuota,
  AiPlannedBook,
  ApiError,
  CatalogBookMatch,
  applyAiReadingPlan,
  fetchAiPlanHistory,
  fetchAiPlanQuota,
  generateAiReadingPlan,
  searchCatalogBooks,
} from '../services/api';
import { ActiveView, QUARTER_ORDER, Quarter, isAdminRole } from '../types/book';

interface AiPlannerPageProps {
  onNavigate: (view: ActiveView) => void;
}

const INTEREST_CHIPS: Array<{ id: string; labelKey: TranslationKey }> = [
  { id: 'Sport', labelKey: 'aiPlanner.interest.sport' },
  { id: 'Shaxmat', labelKey: 'aiPlanner.interest.chess' },
  { id: 'Tarix', labelKey: 'aiPlanner.interest.history' },
  { id: 'Siyosat', labelKey: 'aiPlanner.interest.politics' },
  { id: 'Ilmiy-fantastika', labelKey: 'aiPlanner.interest.scifi' },
  { id: 'Mafiya / Detektiv', labelKey: 'aiPlanner.interest.mafia' },
  { id: 'Psixologiya', labelKey: 'aiPlanner.interest.psychology' },
  { id: 'Texnologiya / Data', labelKey: 'aiPlanner.interest.tech' },
  { id: 'Biznes', labelKey: 'aiPlanner.interest.business' },
  { id: "Diniy-ma'rifiy", labelKey: 'aiPlanner.interest.spiritual' },
];

const RESERVE_KEYS: Array<'year2' | 'paper_reread' | 'free_time'> = [
  'year2',
  'paper_reread',
  'free_time',
];

function parseMultilineList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const cleaned = part.trim();
    if (cleaned && !seen.has(cleaned.toLowerCase())) {
      seen.add(cleaned.toLowerCase());
      out.push(cleaned);
    }
  }
  return out;
}

function formatHistoryDate(iso: string, lang: 'uz' | 'en'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(lang === 'en' ? 'en-US' : 'uz-UZ', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function collectPlanBooks(plan: AiGeneratedPlan): AiPlannedBook[] {
  return [
    ...plan.quarters.Q1,
    ...plan.quarters.Q2,
    ...plan.quarters.Q3,
    ...plan.quarters.Q4,
    ...plan.reserve.year2,
    ...plan.reserve.paper_reread,
    ...plan.reserve.free_time,
  ];
}

export const AiPlannerPage: React.FC<AiPlannerPageProps> = ({ onNavigate }) => {
  const { user, books, dailyGoal, refreshLibrary, pushToast } = useLibraryStore();
  const { lang, t } = useI18n();

  // Wizard state
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [occupation, setOccupation] = useState('');
  const [planDailyGoal, setPlanDailyGoal] = useState<number>(dailyGoal || 20);
  const [bookLanguages, setBookLanguages] = useState<('uz' | 'ru' | 'en')[]>(['uz', 'en']);
  const [selectedInterests, setSelectedInterests] = useState<string[]>([
    'Tarix',
    'Texnologiya / Data',
  ]);
  const [customInterestsText, setCustomInterestsText] = useState('');
  const [extraCompletedText, setExtraCompletedText] = useState('');
  const [wishlistText, setWishlistText] = useState('');
  const [allowAiAdditions, setAllowAiAdditions] = useState(true);
  const [catalogSearchQuery, setCatalogSearchQuery] = useState('');
  const [catalogSuggestions, setCatalogSuggestions] = useState<CatalogBookMatch[]>([]);
  const [catalogSearching, setCatalogSearching] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);

  // Quota & history
  const [quota, setQuota] = useState<AiPlanQuota | null>(null);
  const [history, setHistory] = useState<AiPlanHistoryEntry[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);

  // Active Result & Apply state
  const [activePlanId, setActivePlanId] = useState<string | null>(null);
  const [activePlan, setActivePlan] = useState<AiGeneratedPlan | null>(null);
  const [excludedTitles, setExcludedTitles] = useState<Set<string>>(new Set());
  const [applyMode, setApplyMode] = useState<'merge' | 'replace_plan'>('merge');
  const [applying, setApplying] = useState(false);
  const [appliedSuccess, setAppliedSuccess] = useState(false);

  useEffect(() => {
    setPlanDailyGoal(dailyGoal || 20);
  }, [dailyGoal]);

  const loadQuotaAndHistory = useCallback(async () => {
    try {
      const [qData, hist] = await Promise.all([
        fetchAiPlanQuota(),
        fetchAiPlanHistory(10),
      ]);
      setQuota(qData);
      setHistory(hist);
    } catch {
      // Non-fatal on initial load
    }
  }, []);

  useEffect(() => {
    void loadQuotaAndHistory();
  }, [loadQuotaAndHistory]);

  // Reset quick-search when switching wizard steps
  useEffect(() => {
    setCatalogSearchQuery('');
    setCatalogSuggestions([]);
  }, [step]);

  // Live debounced search against the permanent global catalog (Steps 3 & 4)
  useEffect(() => {
    const q = catalogSearchQuery.trim();
    if (!q || (step !== 3 && step !== 4)) {
      setCatalogSuggestions([]);
      return undefined;
    }
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setCatalogSearching(true);
      try {
        const res = await searchCatalogBooks(q, controller.signal);
        if (!cancelled) {
          setCatalogSuggestions(res?.local_matches.slice(0, 6) ?? []);
        }
      } catch {
        if (!cancelled) setCatalogSuggestions([]);
      } finally {
        if (!cancelled) setCatalogSearching(false);
      }
    }, 220);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [catalogSearchQuery, step]);

  const appendTitleToTextarea = (
    title: string,
    currentValue: string,
    setter: React.Dispatch<React.SetStateAction<string>>
  ) => {
    const existing = parseMultilineList(currentValue);
    if (!existing.some((tItem) => tItem.toLowerCase() === title.toLowerCase())) {
      setter(existing.length > 0 ? `${existing.join('\n')}\n${title}` : title);
    }
    setCatalogSearchQuery('');
    setCatalogSuggestions([]);
  };

  const completedBooks = useMemo(
    () => books.filter((b) => b.status === 'completed'),
    [books]
  );
  const readingBooks = useMemo(
    () => books.filter((b) => b.status === 'reading'),
    [books]
  );

  const toggleLanguage = (code: 'uz' | 'ru' | 'en') => {
    setBookLanguages((prev) => {
      if (prev.includes(code)) {
        return prev.length > 1 ? prev.filter((c) => c !== code) : prev;
      }
      return [...prev, code];
    });
  };

  const toggleInterest = (interest: string) => {
    setSelectedInterests((prev) =>
      prev.includes(interest) ? prev.filter((i) => i !== interest) : [...prev, interest]
    );
  };

  const handleNextStep = () => {
    setFormError(null);
    if (step === 1 && !occupation.trim()) {
      setFormError(t('aiPlanner.errOccupationRequired'));
      return;
    }
    setStep((prev) => (prev < 4 ? ((prev + 1) as 1 | 2 | 3 | 4) : prev));
  };

  const handlePrevStep = () => {
    setFormError(null);
    setStep((prev) => (prev > 1 ? ((prev - 1) as 1 | 2 | 3 | 4) : prev));
  };

  const handleGenerate = async () => {
    setFormError(null);
    if (!occupation.trim()) {
      setStep(1);
      setFormError(t('aiPlanner.errOccupationRequired'));
      return;
    }

    const combinedInterests = [
      ...selectedInterests,
      ...parseMultilineList(customInterestsText),
    ];

    setGenerating(true);
    try {
      const res = await generateAiReadingPlan({
        occupation: occupation.trim(),
        interests: combinedInterests,
        daily_page_goal: Math.max(5, Math.min(500, Math.round(planDailyGoal))),
        book_languages: bookLanguages.length > 0 ? bookLanguages : ['uz'],
        extra_completed_books: parseMultilineList(extraCompletedText),
        wishlist_books: parseMultilineList(wishlistText),
        allow_ai_additions: allowAiAdditions,
        language: lang,
      });

      setActivePlanId(res.plan_id);
      setActivePlan(res.plan);
      setExcludedTitles(new Set());
      setAppliedSuccess(false);
      setQuota((prev) => ({
        daily_limit: prev?.daily_limit ?? 3,
        used_today: (prev?.used_today ?? 0) + 1,
        remaining_today: res.remaining_today,
        is_unlimited: res.is_unlimited,
      }));
      pushToast(t('aiPlanner.toastGenerated'), 'success');
      void loadQuotaAndHistory();
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : t('admin.errGeneric');
      setFormError(msg);
      pushToast(msg, 'error');
    } finally {
      setGenerating(false);
    }
  };

  const toggleBookSelection = (title: string) => {
    setExcludedTitles((prev) => {
      const next = new Set(prev);
      if (next.has(title)) {
        next.delete(title);
      } else {
        next.add(title);
      }
      return next;
    });
  };

  const handleApplyPlan = async () => {
    if (!activePlanId || !activePlan) return;
    setApplying(true);
    try {
      const res = await applyAiReadingPlan(activePlanId, {
        mode: applyMode,
        excluded_titles: Array.from(excludedTitles),
      });
      await refreshLibrary();
      setAppliedSuccess(true);
      pushToast(
        t('aiPlanner.toastApplied', {
          applied: res.applied_count,
          skipped: res.skipped_count,
        }),
        'success'
      );
      void loadQuotaAndHistory();
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : t('admin.errGeneric');
      pushToast(msg, 'error');
    } finally {
      setApplying(false);
    }
  };

  const handleOpenHistoryPlan = (entry: AiPlanHistoryEntry) => {
    setActivePlanId(entry.id);
    setActivePlan(entry.plan);
    setExcludedTitles(new Set());
    setAppliedSuccess(Boolean(entry.applied_at));
    setFormError(null);
  };

  const allActiveBooks = useMemo(
    () => (activePlan ? collectPlanBooks(activePlan) : []),
    [activePlan]
  );
  const selectedBookCount = useMemo(
    () => allActiveBooks.filter((b) => !excludedTitles.has(b.title)).length,
    [allActiveBooks, excludedTitles]
  );

  const isUnlimited = quota?.is_unlimited ?? isAdminRole(user?.role);
  const quotaLabel = isUnlimited
    ? t('aiPlanner.quotaUnlimited')
    : t('aiPlanner.quotaRemaining', {
        remaining: quota?.remaining_today ?? 3,
        limit: quota?.daily_limit ?? 3,
      });

  const difficultyBadge = (diff: AiPlannedBook['difficulty']) => {
    if (diff === 'easy') {
      return (
        <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
          {t('difficulty.easy')}
        </span>
      );
    }
    if (diff === 'heavy') {
      return (
        <span className="rounded-full border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-400">
          {t('difficulty.hard')}
        </span>
      );
    }
    return (
      <span className="rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-400">
        {t('difficulty.medium')}
      </span>
    );
  };

  const wizardSteps: Array<{ num: 1 | 2 | 3 | 4; label: string }> = [
    { num: 1, label: t('aiPlanner.step1Title') },
    { num: 2, label: t('aiPlanner.step2Title') },
    { num: 3, label: t('aiPlanner.step3Title') },
    { num: 4, label: t('aiPlanner.step4Title') },
  ];

  const renderBookRow = (book: AiPlannedBook, keyPrefix: string) => {
    const isChecked = !excludedTitles.has(book.title);
    const estDays = Math.max(1, Math.ceil(book.estimated_pages / Math.max(1, planDailyGoal)));
    return (
      <label
        key={`${keyPrefix}-${book.title}`}
        className={`flex items-start gap-3 rounded-xl border p-3.5 cursor-pointer transition ${
          isChecked
            ? 'border-line bg-elevated/60 hover:border-accent/50'
            : 'border-line/60 bg-surface/40 opacity-55'
        }`}
      >
        <input
          type="checkbox"
          checked={isChecked}
          onChange={() => toggleBookSelection(book.title)}
          className="mt-1 h-4 w-4 shrink-0 accent-[#E5A93C] rounded"
        />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-serif text-sm font-bold text-primary">{book.title}</span>
            <span className="text-xs text-muted">— {book.author}</span>
            {book.is_ai_addition && (
              <span className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent/15 px-2 py-0.5 text-[10px] font-bold text-accent">
                <Sparkles className="h-2.5 w-2.5" />
                {t('aiPlanner.aiRecommendationBadge')}
              </span>
            )}
            {difficultyBadge(book.difficulty)}
          </div>
          <p className="text-xs text-muted leading-relaxed">{book.reason}</p>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted tabular-nums">
            <span>{t('common.pages', { count: book.estimated_pages })}</span>
            <span>·</span>
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3" />
              {t('aiPlanner.estDays', { days: estDays })}
            </span>
          </div>
        </div>
      </label>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="relative overflow-hidden rounded-2xl border border-accent/30 bg-surface p-5 sm:p-6">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-accent/10 blur-3xl"
        />
        <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-accent/40 bg-accent/15 text-accent">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-accent">
                {t('aiPlanner.badge')}
              </p>
              <h2 className="mt-0.5 font-serif text-2xl sm:text-3xl font-bold text-primary">
                {t('aiPlanner.title')}
              </h2>
              <p className="mt-1 text-xs sm:text-sm text-muted max-w-2xl">
                {t('aiPlanner.subtitle')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/35 bg-accent/10 px-3 py-1.5 text-xs font-semibold text-accent tabular-nums">
              <Wand2 className="h-3.5 w-3.5" />
              {quotaLabel}
            </span>
            {activePlan && (
              <button
                type="button"
                onClick={() => {
                  setActivePlan(null);
                  setActivePlanId(null);
                  setAppliedSuccess(false);
                }}
                className="rounded-xl border border-line bg-elevated px-3.5 py-1.5 text-xs font-semibold text-primary transition hover:border-accent hover:text-accent"
              >
                {t('aiPlanner.newPlanBtn')}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Main Content: Either 4-Step Intake Wizard OR Generated Result & Apply View */}
      {!activePlan ? (
        <section className="rounded-2xl border border-line bg-surface p-5 sm:p-7 space-y-6">
          {/* Stepper Indicator */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {wizardSteps.map((s) => {
              const isCurrent = step === s.num;
              const isDone = step > s.num;
              return (
                <button
                  key={s.num}
                  type="button"
                  onClick={() => {
                    if (s.num <= step || occupation.trim()) {
                      setFormError(null);
                      setStep(s.num);
                    }
                  }}
                  className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-xs font-semibold transition ${
                    isCurrent
                      ? 'border-accent bg-accent/15 text-accent'
                      : isDone
                        ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400'
                        : 'border-line bg-elevated/50 text-muted hover:text-primary'
                  }`}
                >
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                      isCurrent
                        ? 'bg-accent text-stone-950'
                        : isDone
                          ? 'bg-emerald-500 text-stone-950'
                          : 'bg-surface text-muted'
                    }`}
                  >
                    {isDone ? <Check className="h-3 w-3" /> : s.num}
                  </span>
                  <span className="truncate">{s.label}</span>
                </button>
              );
            })}
          </div>

          {formError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-3 text-xs sm:text-sm text-red-400"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          {/* STEP 1: Occupation & Pace */}
          {step === 1 && (
            <div className="space-y-5">
              <div>
                <label
                  htmlFor="ai-occupation"
                  className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                >
                  {t('aiPlanner.occupationLabel')}
                </label>
                <input
                  id="ai-occupation"
                  type="text"
                  maxLength={300}
                  value={occupation}
                  onChange={(e) => setOccupation(e.target.value)}
                  placeholder={t('aiPlanner.occupationPlaceholder')}
                  className="w-full rounded-xl border border-line bg-elevated px-4 py-3 text-sm sm:text-base text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none"
                />
              </div>

              <div className="rounded-xl border border-line bg-elevated/50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="ai-daily-goal"
                    className="text-xs font-semibold uppercase tracking-wide text-muted"
                  >
                    {t('aiPlanner.dailyGoalLabel')}
                  </label>
                  <span className="rounded-lg bg-accent/15 px-2.5 py-1 text-xs font-bold text-accent tabular-nums">
                    {t('aiPlanner.yearlyBudgetHint', {
                      pages: formatNumber(planDailyGoal * 330, lang),
                    })}
                  </span>
                </div>
                <div className="flex items-center gap-4">
                  <input
                    id="ai-daily-goal"
                    type="range"
                    min={5}
                    max={150}
                    step={5}
                    value={Math.min(150, planDailyGoal)}
                    onChange={(e) => setPlanDailyGoal(Number(e.target.value))}
                    className="flex-1 accent-[#E5A93C] cursor-pointer"
                  />
                  <input
                    type="number"
                    aria-label={t('aiPlanner.dailyGoalLabel')}
                    min={5}
                    max={500}
                    value={planDailyGoal}
                    onChange={(e) =>
                      setPlanDailyGoal(Math.max(5, Math.min(500, Number(e.target.value) || 20)))
                    }
                    className="w-20 rounded-xl border border-line bg-surface px-3 py-2 text-center text-sm font-bold text-primary tabular-nums focus:border-accent focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <span className="block text-xs font-semibold uppercase tracking-wide text-muted mb-2">
                  {t('aiPlanner.bookLanguagesLabel')}
                </span>
                <div className="flex flex-wrap gap-2.5">
                  {(
                    [
                      { code: 'uz', key: 'aiPlanner.langUz' },
                      { code: 'ru', key: 'aiPlanner.langRu' },
                      { code: 'en', key: 'aiPlanner.langEn' },
                    ] as const
                  ).map((item) => {
                    const active = bookLanguages.includes(item.code);
                    return (
                      <button
                        key={item.code}
                        type="button"
                        onClick={() => toggleLanguage(item.code)}
                        className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs sm:text-sm font-semibold transition ${
                          active
                            ? 'border-accent bg-accent/15 text-accent'
                            : 'border-line bg-elevated text-muted hover:text-primary'
                        }`}
                      >
                        <span
                          className={`flex h-4 w-4 items-center justify-center rounded border ${
                            active
                              ? 'border-accent bg-accent text-stone-950'
                              : 'border-line bg-surface'
                          }`}
                        >
                          {active && <Check className="h-3 w-3" />}
                        </span>
                        {t(item.key)}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: Interests */}
          {step === 2 && (
            <div className="space-y-5">
              <div>
                <span className="block text-xs font-semibold uppercase tracking-wide text-muted mb-2.5">
                  {t('aiPlanner.interestsLabel')}
                </span>
                <div className="flex flex-wrap gap-2">
                  {INTEREST_CHIPS.map((chip) => {
                    const active = selectedInterests.includes(chip.id);
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={() => toggleInterest(chip.id)}
                        className={`rounded-full border px-3.5 py-2 text-xs sm:text-sm font-semibold transition ${
                          active
                            ? 'border-accent bg-accent text-stone-950 shadow-sm'
                            : 'border-line bg-elevated text-primary hover:border-accent/60'
                        }`}
                      >
                        {t(chip.labelKey)}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label
                  htmlFor="ai-custom-interests"
                  className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                >
                  {t('aiPlanner.customInterestsLabel')}
                </label>
                <input
                  id="ai-custom-interests"
                  type="text"
                  value={customInterestsText}
                  onChange={(e) => setCustomInterestsText(e.target.value)}
                  placeholder={t('aiPlanner.customInterestsPlaceholder')}
                  className="w-full rounded-xl border border-line bg-elevated px-4 py-3 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none"
                />
              </div>
            </div>
          )}

          {/* STEP 3: Auto-Loaded Completed & Reading Books + Extra */}
          {step === 3 && (
            <div className="space-y-5">
              <div className="rounded-xl border border-accent/30 bg-accent/5 p-4 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-primary">
                  <BookOpen className="h-4 w-4 text-accent" />
                  <span>{t('aiPlanner.autoLoadedTitle')}</span>
                </div>
                <p className="text-xs text-muted leading-relaxed">
                  {completedBooks.length > 0 || readingBooks.length > 0
                    ? t('aiPlanner.autoLoadedSummary', {
                        completed: completedBooks.length,
                        reading: readingBooks.length,
                      })
                    : t('aiPlanner.autoLoadedEmpty')}
                </p>
                {(readingBooks.length > 0 || completedBooks.length > 0) && (
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pt-1">
                    {readingBooks.map((b) => (
                      <span
                        key={b.id}
                        className="rounded-full border border-accent/35 bg-accent/15 px-2.5 py-0.5 text-[11px] font-medium text-accent"
                      >
                        {b.title}
                      </span>
                    ))}
                    {completedBooks.slice(0, 18).map((b) => (
                      <span
                        key={b.id}
                        className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11px] text-muted"
                      >
                        {b.title}
                      </span>
                    ))}
                    {completedBooks.length > 18 && (
                      <span className="rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[11px] font-semibold text-primary">
                        +{completedBooks.length - 18}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-2.5">
                <label
                  htmlFor="ai-extra-completed"
                  className="block text-xs font-semibold uppercase tracking-wide text-muted"
                >
                  {t('aiPlanner.extraCompletedLabel')}
                </label>

                {/* Live Global Catalog Quick-Picker */}
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
                  <input
                    type="text"
                    value={catalogSearchQuery}
                    onChange={(e) => setCatalogSearchQuery(e.target.value)}
                    placeholder={t('aiPlanner.catalogSearchPlaceholder')}
                    className="w-full rounded-xl border border-line bg-surface pl-9 pr-9 py-2 text-xs sm:text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none"
                  />
                  {catalogSearching && (
                    <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 animate-spin text-accent" />
                  )}
                  {catalogSuggestions.length > 0 && (
                    <div className="absolute z-20 mt-1 w-full rounded-xl border border-line bg-surface shadow-xl divide-y divide-line overflow-hidden">
                      {catalogSuggestions.map((match) => (
                        <button
                          key={match.id}
                          type="button"
                          onClick={() =>
                            appendTitleToTextarea(
                              match.title,
                              extraCompletedText,
                              setExtraCompletedText
                            )
                          }
                          className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-xs hover:bg-elevated transition"
                        >
                          <span className="min-w-0 truncate">
                            <strong className="text-primary">{match.title}</strong>
                            {match.authors[0]?.name && (
                              <span className="text-muted"> — {match.authors[0].name}</span>
                            )}
                          </span>
                          <Plus className="h-3.5 w-3.5 shrink-0 text-accent" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <textarea
                  id="ai-extra-completed"
                  rows={4}
                  value={extraCompletedText}
                  onChange={(e) => setExtraCompletedText(e.target.value)}
                  placeholder={t('aiPlanner.extraCompletedPlaceholder')}
                  className="w-full rounded-xl border border-line bg-elevated px-4 py-3 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none resize-y"
                />
              </div>
            </div>
          )}

          {/* STEP 4: Wishlist + AI Additions Toggle + Generate */}
          {step === 4 && (
            <div className="space-y-5">
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="ai-wishlist"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted"
                  >
                    {t('aiPlanner.wishlistLabel')}
                  </label>
                  <span className="text-[11px] text-accent">{t('aiPlanner.catalogBadge')}</span>
                </div>

                {/* Live Global Catalog Quick-Picker */}
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
                  <input
                    type="text"
                    value={catalogSearchQuery}
                    onChange={(e) => setCatalogSearchQuery(e.target.value)}
                    placeholder={t('aiPlanner.catalogSearchPlaceholder')}
                    className="w-full rounded-xl border border-line bg-surface pl-9 pr-9 py-2 text-xs sm:text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none"
                  />
                  {catalogSearching && (
                    <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 animate-spin text-accent" />
                  )}
                  {catalogSuggestions.length > 0 && (
                    <div className="absolute z-20 mt-1 w-full rounded-xl border border-line bg-surface shadow-xl divide-y divide-line overflow-hidden">
                      {catalogSuggestions.map((match) => (
                        <button
                          key={match.id}
                          type="button"
                          onClick={() =>
                            appendTitleToTextarea(match.title, wishlistText, setWishlistText)
                          }
                          className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-xs hover:bg-elevated transition"
                        >
                          <span className="min-w-0 truncate">
                            <strong className="text-primary">{match.title}</strong>
                            {match.authors[0]?.name && (
                              <span className="text-muted"> — {match.authors[0].name}</span>
                            )}
                          </span>
                          <Plus className="h-3.5 w-3.5 shrink-0 text-accent" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <textarea
                  id="ai-wishlist"
                  rows={4}
                  value={wishlistText}
                  onChange={(e) => setWishlistText(e.target.value)}
                  placeholder={t('aiPlanner.wishlistPlaceholder')}
                  className="w-full rounded-xl border border-line bg-elevated px-4 py-3 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none resize-y"
                />
              </div>

              <label className="flex items-start gap-3 rounded-xl border border-line bg-elevated/60 p-4 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowAiAdditions}
                  onChange={(e) => setAllowAiAdditions(e.target.checked)}
                  className="mt-1 h-4 w-4 shrink-0 accent-[#E5A93C]"
                />
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold text-primary">
                    {t('aiPlanner.allowAiLabel')}
                  </p>
                  <p className="text-xs text-muted leading-relaxed">
                    {t('aiPlanner.allowAiDesc')}
                  </p>
                </div>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/25 bg-accent/5 px-4 py-3 text-xs">
                <span className="font-semibold text-accent">{quotaLabel}</span>
                <span className="text-muted tabular-nums">
                  {t('aiPlanner.yearlyBudgetHint', {
                    pages: formatNumber(planDailyGoal * 330, lang),
                  })}
                </span>
              </div>
            </div>
          )}

          {/* Wizard Navigation Footer */}
          <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
            <button
              type="button"
              disabled={step === 1 || generating}
              onClick={handlePrevStep}
              className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-elevated px-4 py-2.5 text-xs sm:text-sm font-semibold text-primary transition hover:border-accent disabled:opacity-40"
            >
              <ArrowLeft className="h-4 w-4" />
              {t('aiPlanner.backBtn')}
            </button>

            {step < 4 ? (
              <button
                type="button"
                onClick={handleNextStep}
                className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-5 py-2.5 text-xs sm:text-sm font-bold text-stone-950 transition hover:bg-accentHover"
              >
                {t('aiPlanner.nextBtn')}
                <ArrowRight className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                disabled={
                  generating || (!isUnlimited && (quota?.remaining_today ?? 1) <= 0)
                }
                onClick={() => void handleGenerate()}
                className="inline-flex items-center gap-2 rounded-xl bg-accent px-6 py-2.5 text-xs sm:text-sm font-bold text-stone-950 shadow-md transition hover:bg-accentHover disabled:opacity-50"
              >
                {generating ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('aiPlanner.generatingBtn')}
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" />
                    {t('aiPlanner.generateBtn')}
                  </>
                )}
              </button>
            )}
          </div>
        </section>
      ) : (
        /* GENERATED PLAN RESULT & APPLY VIEW */
        <div className="space-y-6">
          {/* Overview & Strategy Notes */}
          <section className="rounded-2xl border border-accent/30 bg-surface p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-serif text-xl font-bold text-primary">
                {t('aiPlanner.resultOverviewTitle')}
              </h3>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-full border border-accent/35 bg-accent/15 px-3 py-1 font-bold text-accent tabular-nums">
                  {t('aiPlanner.budgetBadge', {
                    pages: formatNumber(activePlan.yearly_page_budget, lang),
                  })}
                </span>
                <span className="rounded-full border border-line bg-elevated px-3 py-1 font-semibold text-primary tabular-nums">
                  {t('aiPlanner.selectedCountBadge', {
                    selected: selectedBookCount,
                    total: allActiveBooks.length,
                  })}
                </span>
              </div>
            </div>

            <p className="text-sm text-primary/90 leading-relaxed">{activePlan.overview}</p>

            {activePlan.strategy_notes.length > 0 && (
              <div className="rounded-xl border border-line bg-elevated/60 p-4 space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                  {t('aiPlanner.strategyNotesTitle')}
                </p>
                <ul className="space-y-1.5 text-xs sm:text-sm text-muted list-disc pl-4">
                  {activePlan.strategy_notes.map((note, idx) => (
                    <li key={idx}>{note}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          {/* Q1 - Q4 Quarterly Cards */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {QUARTER_ORDER.map((q: Quarter) => {
              const qBooks = activePlan.quarters[q] || [];
              const qPages = qBooks.reduce((s, b) => s + b.estimated_pages, 0);
              return (
                <div
                  key={q}
                  className="rounded-2xl border border-line bg-surface p-5 space-y-3.5"
                >
                  <div className="flex items-center justify-between border-b border-line pb-3">
                    <div className="flex items-center gap-2">
                      <span className="rounded-lg bg-accent/15 px-2.5 py-1 text-xs font-bold text-accent">
                        {q}
                      </span>
                      <h4 className="font-serif text-base font-bold text-primary">
                        {t(`quarter.${q}`)}
                      </h4>
                    </div>
                    <span className="text-xs text-muted tabular-nums">
                      {t('common.booksCount', { count: qBooks.length })} ·{' '}
                      {t('common.pages', { count: formatNumber(qPages, lang) })}
                    </span>
                  </div>
                  <div className="space-y-2.5">
                    {qBooks.map((book) => renderBookRow(book, q))}
                  </div>
                </div>
              );
            })}
          </section>

          {/* Reserve Recommendations */}
          {(activePlan.reserve.year2.length > 0 ||
            activePlan.reserve.paper_reread.length > 0 ||
            activePlan.reserve.free_time.length > 0) && (
            <section className="rounded-2xl border border-line bg-surface p-5 sm:p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-accent" />
                <h3 className="font-serif text-lg font-bold text-primary">
                  {t('aiPlanner.reserveSectionTitle')}
                </h3>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {RESERVE_KEYS.map((rKey) => {
                  const items = activePlan.reserve[rKey] || [];
                  if (items.length === 0) return null;
                  return (
                    <div key={rKey} className="space-y-2.5">
                      <p className="text-xs font-bold uppercase tracking-wider text-accent">
                        {t(`reserve.cat.${rKey}`)} ({items.length})
                      </p>
                      <div className="space-y-2">
                        {items.map((book) => renderBookRow(book, rKey))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Apply Plan Control Bar */}
          <section className="rounded-2xl border border-accent/35 bg-surface p-5 sm:p-6 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                  {t('aiPlanner.applyModeLabel')}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setApplyMode('merge')}
                    className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                      applyMode === 'merge'
                        ? 'border-accent bg-accent/15 text-accent'
                        : 'border-line bg-elevated text-muted hover:text-primary'
                    }`}
                  >
                    {t('aiPlanner.modeMerge')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setApplyMode('replace_plan')}
                    className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                      applyMode === 'replace_plan'
                        ? 'border-accent bg-accent/15 text-accent'
                        : 'border-line bg-elevated text-muted hover:text-primary'
                    }`}
                  >
                    {t('aiPlanner.modeReplace')}
                  </button>
                </div>
                <p className="text-[11px] text-muted">{t('aiPlanner.replaceHint')}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {appliedSuccess && (
                  <button
                    type="button"
                    onClick={() => onNavigate('want_to_read')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2.5 text-xs sm:text-sm font-bold text-emerald-400 transition hover:bg-emerald-500/20"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    {t('aiPlanner.goToPlanBtn')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={applying || selectedBookCount === 0}
                  onClick={() => void handleApplyPlan()}
                  className="inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-xs sm:text-sm font-bold text-stone-950 shadow-md transition hover:bg-accentHover disabled:opacity-50"
                >
                  {applying ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {t('aiPlanner.applyingBtn')}
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-4 w-4" />
                      {t('aiPlanner.applyBtn')}
                    </>
                  )}
                </button>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* Collapsible Previous AI Plans History */}
      <section className="rounded-2xl border border-line bg-surface overflow-hidden">
        <button
          type="button"
          onClick={() => setHistoryOpen((prev) => !prev)}
          className="flex w-full items-center justify-between px-5 py-4 text-left transition hover:bg-elevated/40"
        >
          <span className="inline-flex items-center gap-2 font-serif text-base font-bold text-primary">
            <History className="h-4 w-4 text-accent" />
            {t('aiPlanner.historyToggle', { count: history.length })}
          </span>
          {historyOpen ? (
            <ChevronUp className="h-4 w-4 text-muted" />
          ) : (
            <ChevronDown className="h-4 w-4 text-muted" />
          )}
        </button>

        {historyOpen && (
          <div className="border-t border-line px-5 py-4">
            {history.length === 0 ? (
              <p className="text-xs text-muted">{t('aiPlanner.historyEmpty')}</p>
            ) : (
              <div className="divide-y divide-line">
                {history.map((entry) => {
                  const totalBooks = collectPlanBooks(entry.plan).length;
                  return (
                    <div
                      key={entry.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3 text-xs"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-primary">
                            {formatHistoryDate(entry.created_at, lang)}
                          </span>
                          <span className="rounded-full border border-line bg-elevated px-2 py-0.5 text-[10px] font-bold uppercase text-muted">
                            {entry.language}
                          </span>
                          <span className="text-muted tabular-nums">
                            {t('common.booksCount', { count: totalBooks })}
                          </span>
                          {entry.applied_at && (
                            <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                              {t('aiPlanner.historyAppliedBadge')}
                            </span>
                          )}
                        </div>
                        <p className="text-muted line-clamp-1">{entry.plan.overview}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleOpenHistoryPlan(entry)}
                        className="self-start sm:self-auto rounded-lg border border-line bg-elevated px-3 py-1.5 text-xs font-semibold text-primary transition hover:border-accent hover:text-accent"
                      >
                        {t('aiPlanner.historyOpenBtn')}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
