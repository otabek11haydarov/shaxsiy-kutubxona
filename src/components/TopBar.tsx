import React, { useEffect, useMemo, useState } from 'react';
import {
  Flame,
  LogOut,
  Moon,
  Plus,
  Search,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import {
  ActiveView,
  Book,
  normalizeUzbekSearch,
} from '../types/book';
import { useLibraryStore } from '../hooks/useLibraryStore';
import { LanguageSwitcher, translateGenre, useI18n } from '../i18n/I18nContext';
import { BookCoverArt, FormatBadge } from './BookCard';

interface TopBarProps {
  onOpenAddBook: () => void;
  onSelectSearchBook: (book: Book, targetView: ActiveView) => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  onOpenAddBook,
  onSelectSearchBook,
}) => {
  const {
    user,
    books,
    theme,
    dailyGoal,
    todayPages,
    streakDays,
    toggleTheme,
    setDailyGoal,
    logout,
  } = useLibraryStore();

  const { lang, t } = useI18n();
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user?.avatar_url]);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [goalModalOpen, setGoalModalOpen] = useState(false);
  const [goalDraft, setGoalDraft] = useState(String(dailyGoal));

  useEffect(() => {
    setGoalDraft(String(dailyGoal));
  }, [dailyGoal]);

  // Ctrl+K / Cmd+K shortcut for Global Search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
        setGoalModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const searchResults = useMemo(() => {
    const q = normalizeUzbekSearch(searchQuery);
    if (!q) {
      return books.slice(0, 6);
    }
    return books
      .filter((book) => {
        const genreEn = translateGenre(book.genre, 'en', book.genreEn);
        const haystack = normalizeUzbekSearch(
          `${book.title} ${book.author} ${book.genre} ${genreEn} ${book.notes} ${book.quotes.join(' ')}`
        );
        return haystack.includes(q);
      })
      .slice(0, 12);
  }, [books, searchQuery]);

  // SVG progress ring geometry
  const radius = 14;
  const circumference = 2 * Math.PI * radius;
  const progressRatio = Math.min(1, todayPages / Math.max(1, dailyGoal));
  const strokeDashoffset = circumference * (1 - progressRatio);
  const goalMet = todayPages >= dailyGoal;

  const handleSaveGoal = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Math.round(Number(goalDraft));
    if (!Number.isNaN(parsed) && parsed >= 5 && parsed <= 500) {
      void setDailyGoal(parsed);
      setGoalModalOpen(false);
    }
  };

  const userInitials = useMemo(() => {
    const name = user?.full_name?.trim() || user?.email || 'K';
    const parts = name.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return name.slice(0, 2).toUpperCase();
  }, [user]);

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-line bg-surface/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 sm:gap-4 px-4 sm:px-6 lg:px-8 h-16">
          {/* Global Search Trigger */}
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setSearchOpen(true);
            }}
            aria-label={t('topbar.searchPlaceholder')}
            className="flex flex-1 max-w-md items-center gap-2.5 rounded-xl border border-line bg-elevated px-3.5 py-2 text-left text-sm text-muted transition hover:border-accent/50 hover:text-primary"
          >
            <Search className="h-4 w-4 shrink-0 text-muted" />
            <span className="truncate flex-1 text-xs sm:text-sm">
              {t('topbar.searchPlaceholder')}
            </span>
            <kbd className="hidden sm:inline-flex items-center rounded-md border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] font-semibold text-muted">
              Ctrl+K
            </kbd>
          </button>

          {/* Right KPI Strip & Actions */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* Daily 20-page Progress Ring */}
            <button
              type="button"
              onClick={() => setGoalModalOpen(true)}
              title={t('topbar.editGoalTitle')}
              className={`flex items-center gap-2 rounded-xl border px-2 sm:px-3 py-1.5 transition ${
                goalMet
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-500 dark:text-emerald-400'
                  : 'border-line bg-elevated text-primary hover:border-accent/50'
              }`}
            >
              <svg className="h-8 w-8 -rotate-90 shrink-0" viewBox="0 0 36 36" aria-hidden="true">
                <circle
                  cx="18"
                  cy="18"
                  r={radius}
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity={0.18}
                  strokeWidth="3.2"
                />
                <circle
                  cx="18"
                  cy="18"
                  r={radius}
                  fill="none"
                  stroke={goalMet ? '#10B981' : 'var(--color-accent)'}
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={strokeDashoffset}
                  className="transition-all duration-500"
                />
              </svg>
              <div className="hidden sm:flex flex-col items-start leading-tight">
                <span className="text-[10px] uppercase tracking-wider text-muted font-medium">
                  {t('topbar.dailyNormLabel')}
                </span>
                <span className="text-xs font-bold tabular-nums">
                  {t('topbar.todayProgress', { read: todayPages, goal: dailyGoal })}
                </span>
              </div>
              <span className="sm:hidden text-xs font-bold tabular-nums">
                {todayPages}/{dailyGoal}
              </span>
            </button>

            {/* Streak Badge */}
            <div
              title={t('topbar.streakTitle')}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-2 sm:px-3 py-2 text-xs sm:text-sm font-bold tabular-nums ${
                streakDays > 0
                  ? 'border-amber-500/35 bg-amber-500/12 text-amber-600 dark:text-amber-300'
                  : 'border-line bg-elevated text-muted'
              }`}
            >
              <Flame
                className={`h-4 w-4 ${
                  streakDays > 0 ? 'fill-amber-500 text-amber-500' : 'text-muted'
                }`}
              />
              <span>🔥 {t('topbar.streakValue', { count: streakDays })}</span>
            </div>

            {/* Add Book CTA */}
            <button
              type="button"
              onClick={onOpenAddBook}
              className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-2.5 sm:px-3.5 py-2 text-xs sm:text-sm font-semibold text-stone-950 shadow-sm transition hover:bg-accentHover"
            >
              <Plus className="h-4 w-4 shrink-0" />
              <span className="hidden md:inline">{t('topbar.addBook')}</span>
            </button>

            {/* Language Switcher (UZ | EN) */}
            <LanguageSwitcher />

            {/* Theme Toggle */}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? t('common.themeLight') : t('common.themeDark')}
              title={theme === 'dark' ? t('common.themeLight') : t('common.themeDark')}
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-line bg-elevated text-muted transition hover:border-accent/50 hover:text-accent"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            {/* User Profile & Logout */}
            {user && (
              <div className="flex items-center gap-2 pl-1 sm:pl-2 border-l border-line">
                <div
                  title={`${user.full_name} (${user.email})`}
                  className="flex items-center gap-2 min-w-0"
                >
                  {user.avatar_url && !avatarFailed ? (
                    <img
                      src={user.avatar_url}
                      alt={user.full_name}
                      referrerPolicy="no-referrer"
                      onError={() => setAvatarFailed(true)}
                      className="h-8 w-8 rounded-full border border-line object-cover shrink-0"
                    />
                  ) : (
                    <div className="flex h-8 w-8 items-center justify-center rounded-full border border-accent/40 bg-accent/15 text-xs font-bold text-accent shrink-0">
                      {userInitials}
                    </div>
                  )}
                  <span className="hidden lg:inline-block max-w-[130px] truncate text-xs font-semibold text-primary">
                    {user.full_name}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => void logout()}
                  title={t('topbar.signOutTitle')}
                  aria-label={t('topbar.signOut')}
                  className="inline-flex items-center gap-1 rounded-xl border border-line bg-elevated px-2.5 py-2 text-xs font-medium text-muted transition hover:border-red-500/40 hover:text-red-400"
                >
                  <LogOut className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden xl:inline">{t('topbar.signOut')}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Global Search Command Modal */}
      {searchOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 backdrop-blur-sm px-4 pt-16 sm:pt-24"
          role="dialog"
          aria-modal="true"
          aria-label={t('common.search')}
          onClick={() => setSearchOpen(false)}
        >
          <div
            className="w-full max-w-2xl overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 border-b border-line px-4 py-3.5">
              <Search className="h-5 w-5 text-accent shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('topbar.searchModalPlaceholder')}
                className="flex-1 bg-transparent text-sm sm:text-base text-primary placeholder:text-muted/70 focus:outline-none"
                autoFocus
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="rounded-lg p-1 text-muted hover:bg-elevated hover:text-primary"
                  aria-label={t('common.close')}
                >
                  <X className="h-4 w-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                className="rounded-md border border-line bg-elevated px-2 py-1 text-[11px] font-medium text-muted hover:text-primary"
              >
                Esc
              </button>
            </div>

            <div className="max-h-[60vh] overflow-y-auto p-2">
              {searchResults.length > 0 ? (
                <ul className="divide-y divide-line/60">
                  {searchResults.map((book) => (
                    <li key={book.id}>
                      <button
                        type="button"
                        onClick={() => {
                          onSelectSearchBook(book, book.status);
                          setSearchOpen(false);
                        }}
                        className="flex w-full items-center gap-3.5 rounded-xl px-3 py-2.5 text-left transition hover:bg-elevated"
                      >
                        <BookCoverArt book={book} size="xs" />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-serif text-sm font-bold text-primary truncate">
                              {book.title}
                            </span>
                            <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-semibold text-accent shrink-0">
                              {t(`status.short.${book.status}`)}
                            </span>
                          </div>
                          <p className="text-xs text-muted truncate mt-0.5">
                            {book.author} · {translateGenre(book.genre, lang, book.genreEn)}
                          </p>
                        </div>
                        <div className="hidden sm:flex items-center gap-2 shrink-0">
                          <FormatBadge format={book.format} compact />
                          <span className="text-xs text-muted tabular-nums">
                            {t('common.pages', { count: book.totalPages })}
                          </span>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="py-12 text-center">
                  <p className="text-sm font-medium text-primary">
                    {t('topbar.searchEmpty')}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Daily Goal Settings Modal */}
      {goalModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="daily-goal-title"
          onClick={() => setGoalModalOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-line bg-surface p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 text-accent" />
                <h3 id="daily-goal-title" className="font-serif text-lg font-bold text-primary">
                  {t('topbar.goalModalTitle')}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setGoalModalOpen(false)}
                aria-label={t('common.close')}
                className="rounded-lg p-1 text-muted hover:bg-elevated hover:text-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveGoal} className="space-y-4">
              <div>
                <label htmlFor="daily-goal-input" className="block text-xs text-muted mb-1.5">
                  {t('topbar.goalModalSubtitle')}
                </label>
                <input
                  id="daily-goal-input"
                  type="number"
                  min={5}
                  max={500}
                  value={goalDraft}
                  onChange={(e) => setGoalDraft(e.target.value)}
                  className="w-full rounded-xl border border-line bg-elevated px-4 py-2.5 text-lg font-bold text-primary tabular-nums focus:border-accent focus:outline-none"
                />
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {[15, 20, 30, 40, 50].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setGoalDraft(String(preset))}
                      className={`rounded-lg border px-2.5 py-1 text-xs font-semibold tabular-nums transition ${
                        Number(goalDraft) === preset
                          ? 'border-accent bg-accent/15 text-accent'
                          : 'border-line bg-elevated text-muted hover:text-primary'
                      }`}
                    >
                      {t('topbar.goalPresetUnit', { count: preset })}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setGoalModalOpen(false)}
                  className="rounded-xl border border-line bg-elevated px-3.5 py-2 text-xs font-medium text-primary"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  className="rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-stone-950 hover:bg-accentHover"
                >
                  {t('common.save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
};
