import React, { useMemo, useRef, useState } from 'react';
import {
  Archive,
  BarChart3,
  BookMarked,
  BookOpen,
  CalendarRange,
  CheckCircle2,
  Clapperboard,
  Download,
  RotateCcw,
  Shield,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  ActiveView,
  Book,
  isAdminRole,
  isReserveShelfBook,
  isSuperAdminRole,
} from '../types/book';
import { useLibraryStore } from '../hooks/useLibraryStore';
import { useI18n } from '../i18n/I18nContext';
import { TopBar } from './TopBar';

interface LayoutProps {
  activeView: ActiveView;
  onChangeView: (view: ActiveView) => void;
  onOpenAddBook: () => void;
  onSelectSearchBook: (book: Book, targetView: ActiveView) => void;
  children: React.ReactNode;
}

export const Layout: React.FC<LayoutProps> = ({
  activeView,
  onChangeView,
  onOpenAddBook,
  onSelectSearchBook,
  children,
}) => {
  const {
    user,
    books,
    toasts,
    dismissToast,
    exportBackupJson,
    importBackupJson,
    resetToSeedData,
  } = useLibraryStore();
  const { t } = useI18n();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingImport, setPendingImport] = useState<{
    fileName: string;
    rawJson: string;
    bookCount: number;
    logCount: number;
  } | null>(null);
  const [resetModalOpen, setResetModalOpen] = useState(false);

  const counts = useMemo(() => {
    return {
      reading: books.filter((b) => b.status === 'reading').length,
      want_to_read: books.filter((b) => b.status === 'want_to_read').length,
      completed: books.filter((b) => b.status === 'completed').length,
      reserve: books.filter(isReserveShelfBook).length,
    };
  }, [books]);

  const navItems: Array<{
    id: ActiveView;
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }> = [
    {
      id: 'dashboard',
      label: t('nav.dashboard'),
      shortLabel: t('nav.dashboard').split(' ')[0],
      icon: BarChart3,
    },
    {
      id: 'reading',
      label: t('nav.reading'),
      shortLabel: t('status.short.reading'),
      icon: BookOpen,
      count: counts.reading,
    },
    {
      id: 'want_to_read',
      label: t('nav.plan'),
      shortLabel: t('status.short.want_to_read'),
      icon: CalendarRange,
      count: counts.want_to_read,
    },
    {
      id: 'ai_planner',
      label: t('nav.aiPlanner'),
      shortLabel: 'AI',
      icon: Sparkles,
    },
    {
      id: 'completed',
      label: t('nav.completed'),
      shortLabel: t('status.short.completed'),
      icon: BookMarked,
      count: counts.completed,
    },
    {
      id: 'reserve',
      label: t('nav.reserve'),
      shortLabel: t('status.short.reserve'),
      icon: Archive,
      count: counts.reserve,
    },
    ...(isAdminRole(user?.role)
      ? [
          {
            id: 'admin' as ActiveView,
            label: t('nav.admin'),
            shortLabel: 'Admin',
            icon: Shield,
          },
        ]
      : []),
    ...(isSuperAdminRole(user?.role)
      ? [
          {
            id: 'reels' as ActiveView,
            label: t('nav.reels'),
            shortLabel: 'Reels',
            icon: Clapperboard,
          },
        ]
      : []),
  ];

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      try {
        const parsed = JSON.parse(text) as { books?: unknown[]; readingLogs?: unknown[] };
        if (!parsed || !Array.isArray(parsed.books)) {
          importBackupJson(text); // Triggers error toast cleanly
          return;
        }
        setPendingImport({
          fileName: file.name,
          rawJson: text,
          bookCount: parsed.books.length,
          logCount: Array.isArray(parsed.readingLogs) ? parsed.readingLogs.length : 0,
        });
      } catch {
        importBackupJson(text);
      }
    };
    reader.readAsText(file, 'utf-8');
  };

  return (
    <div className="flex min-h-screen bg-app text-primary">
      {/* Hidden JSON File Input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleFileSelect}
        className="hidden"
        aria-hidden="true"
      />

      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-64 lg:w-72 shrink-0 flex-col border-r border-line bg-surface sticky top-0 h-screen">
        {/* Editorial Library Emblem */}
        <div className="flex items-center gap-3 border-b border-line px-5 h-16">
          <img
            src="/logo.png"
            alt={t('app.title')}
            className="h-10 w-10 shrink-0 rounded-xl border border-accent/30 object-cover shadow-sm"
          />
          <div className="min-w-0">
            <h1 className="font-serif text-lg font-bold tracking-tight text-primary truncate">
              {t('app.title')}
            </h1>
            <p className="text-[11px] text-muted truncate">{t('app.subtitle')}</p>
          </div>
        </div>

        {/* Navigation Links */}
        <nav aria-label="Asosiy javonlar" className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeView(item.id)}
                className={`group flex w-full items-center justify-between gap-2.5 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium transition ${
                  isActive
                    ? 'bg-accent/15 text-accent border border-accent/25 shadow-sm'
                    : 'text-muted border border-transparent hover:bg-elevated hover:text-primary'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      isActive ? 'text-accent' : 'text-muted group-hover:text-primary'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.count !== undefined && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums shrink-0 ${
                      isActive
                        ? 'bg-accent text-stone-950'
                        : 'bg-elevated text-muted group-hover:text-primary'
                    }`}
                  >
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Backup & Local Storage Controls */}
        <div className="border-t border-line p-4 space-y-2.5">
          <div className="rounded-xl border border-line bg-elevated/70 p-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                {t('backup.title')}
              </span>
              <span className="text-[10px] text-muted tabular-nums">
                {t('backup.booksShort', { count: books.length })}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={exportBackupJson}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-2 text-xs font-semibold text-primary transition hover:border-accent hover:text-accent"
              >
                <Download className="h-3.5 w-3.5" />
                {t('backup.export')}
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-2 text-xs font-semibold text-primary transition hover:border-accent hover:text-accent"
              >
                <Upload className="h-3.5 w-3.5" />
                {t('backup.import')}
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setResetModalOpen(true)}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium text-muted transition hover:bg-elevated hover:text-primary"
          >
            <RotateCcw className="h-3 w-3" />
            {t('backup.resetSeed')}
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex flex-1 min-w-0 flex-col">
        <TopBar
          onOpenAddBook={onOpenAddBook}
          onSelectSearchBook={onSelectSearchBook}
        />

        {/* Mobile quick backup bar */}
        <div className="flex md:hidden items-center justify-between border-b border-line bg-surface/60 px-4 py-2 text-xs">
          <span className="font-serif font-bold text-primary flex items-center gap-1.5">
            <img
              src="/logo.png"
              alt=""
              className="h-5 w-5 shrink-0 rounded-md border border-accent/30 object-cover"
            />
            {t('app.title')}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={exportBackupJson}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-elevated px-2.5 py-1 font-medium text-primary"
            >
              <Download className="h-3 w-3 text-accent" />
              {t('backup.export')}
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-elevated px-2.5 py-1 font-medium text-primary"
            >
              <Upload className="h-3 w-3 text-accent" />
              {t('backup.import')}
            </button>
          </div>
        </div>

        <main className="flex-1 mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8 py-6 pb-24 md:pb-10">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobil navigatsiya"
        className="fixed bottom-0 inset-x-0 z-30 flex md:hidden items-center justify-around border-t border-line bg-surface/95 backdrop-blur-md px-1 py-1.5"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeView(item.id)}
              className={`flex flex-1 flex-col items-center gap-0.5 rounded-lg py-1.5 text-[10px] font-medium transition ${
                isActive ? 'text-accent' : 'text-muted'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span className="truncate max-w-[68px]">{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* Non-Blocking Toast Notifications */}
      <div
        aria-live="polite"
        className="fixed bottom-20 right-4 md:bottom-6 md:right-6 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] sm:w-auto pointer-events-none"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role="status"
            className={`pointer-events-auto flex items-center gap-2.5 rounded-xl border px-4 py-3 text-sm font-medium shadow-xl backdrop-blur-md transition-all ${
              toast.type === 'error'
                ? 'border-red-500/40 bg-red-950/90 text-red-100'
                : toast.type === 'info'
                  ? 'border-secondary/40 bg-surface/95 text-primary'
                  : 'border-emerald-500/40 bg-surface/95 text-primary'
            }`}
          >
            <CheckCircle2
              className={`h-4 w-4 shrink-0 ${
                toast.type === 'error'
                  ? 'text-red-400'
                  : toast.type === 'info'
                    ? 'text-secondary'
                    : 'text-emerald-500'
              }`}
            />
            <span className="flex-1 leading-snug">{toast.message}</span>
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              aria-label={t('common.close')}
              className="rounded-md p-1 text-muted hover:bg-elevated hover:text-primary"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      {/* Custom JSON Import Confirmation Modal */}
      {pendingImport && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="import-modal-title"
          onClick={() => setPendingImport(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="import-modal-title" className="font-serif text-xl font-bold text-primary">
              {t('backup.confirmTitle')}
            </h3>
            <p className="text-sm text-muted leading-relaxed">
              <strong className="text-primary">{pendingImport.fileName}</strong> —{' '}
              {t('backup.confirmBody', { count: pendingImport.bookCount })}
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setPendingImport(null)}
                className="rounded-xl border border-line bg-elevated px-4 py-2 text-sm font-medium text-primary"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  void importBackupJson(pendingImport.rawJson);
                  setPendingImport(null);
                }}
                className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-stone-950 hover:bg-accentHover"
              >
                {t('backup.confirmAccept')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Custom Reset Seed Data Confirmation Modal */}
      {resetModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-modal-title"
          onClick={() => setResetModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="reset-modal-title" className="font-serif text-xl font-bold text-primary">
              {t('onboarding.import81Title')}
            </h3>
            <p className="text-sm text-muted leading-relaxed">
              {t('onboarding.import81Desc')}
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setResetModalOpen(false)}
                className="rounded-xl border border-line bg-elevated px-4 py-2 text-sm font-medium text-primary"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  void resetToSeedData();
                  setResetModalOpen(false);
                }}
                className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-stone-950 hover:bg-accentHover"
              >
                {t('backup.confirmAccept')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
