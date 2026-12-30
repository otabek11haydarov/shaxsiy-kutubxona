import React, { useContext, useEffect, useMemo, useState } from 'react';
import { BookOpen, Loader2, Sparkles } from 'lucide-react';
import {
  ActiveView,
  Book,
  BookStatus,
  ReserveCategory,
  isAdminRole,
  isSuperAdminRole,
} from './types/book';
import { LibraryProvider, useLibraryStore } from './hooks/useLibraryStore';
import { I18nContext, I18nProvider, useI18n } from './i18n/I18nContext';
import { Layout } from './components/Layout';
import { AnalyticsDashboard } from './components/AnalyticsDashboard';
import { BookModal } from './components/BookModal';
import { LogPagesModal } from './components/LogPagesModal';
import { BookDetailDrawer } from './components/BookDetailDrawer';
import { LoginPage } from './pages/LoginPage';
import { AdminPage } from './pages/AdminPage';
import { AiChatPage } from './pages/AiChatPage';
import { AiPlannerPage } from './pages/AiPlannerPage';
import { ReelsStudioPage } from './pages/ReelsStudioPage';
import { ReadingShelf } from './pages/ReadingShelf';
import { PlanShelf } from './pages/PlanShelf';
import { CompletedShelf } from './pages/CompletedShelf';
import { ReserveShelf } from './pages/ReserveShelf';

const AppShell: React.FC = () => {
  const {
    user,
    authLoading,
    shelfLoading,
    showOnboarding,
    dismissOnboarding,
    startEmptyShelf,
    books,
    readingLogs,
    dailyGoal,
    addBook,
    updateBook,
    deleteBook,
    logPages,
    completeBook,
    startReading,
    addQuote,
    removeQuote,
    toggleRereadOnPaper,
  } = useLibraryStore();

  const { t } = useI18n();

  const [activeView, setActiveView] = useState<ActiveView>(() => {
    if (typeof window !== 'undefined') {
      const path = window.location.pathname.replace(/\/+$/, '');
      if (path === '/admin/reels' || path === '/reels-studio') {
        return 'reels';
      }
    }
    return 'dashboard';
  });
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);
  const [chatTarget, setChatTarget] = useState<{ bookId: string | null; seq: number } | null>(null);

  // Sync /admin/reels URL route and enforce super_admin-only guard
  useEffect(() => {
    if (!user) return;
    if (activeView === 'reels' && !isSuperAdminRole(user.role)) {
      setActiveView('dashboard');
      if (typeof window !== 'undefined' && window.location.pathname !== '/') {
        window.history.replaceState({}, '', '/');
      }
      return;
    }
    if (activeView === 'admin' && !isAdminRole(user.role)) {
      setActiveView('dashboard');
      return;
    }
    if (typeof window !== 'undefined') {
      const path = window.location.pathname.replace(/\/+$/, '');
      if (activeView === 'reels' && path !== '/admin/reels' && path !== '/reels-studio') {
        window.history.pushState({}, '', '/admin/reels');
      } else if (activeView !== 'reels' && (path === '/admin/reels' || path === '/reels-studio')) {
        window.history.pushState({}, '', '/');
      }
    }
  }, [activeView, user]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onPopState = () => {
      const path = window.location.pathname.replace(/\/+$/, '');
      if (path === '/admin/reels' || path === '/reels-studio') {
        setActiveView(isSuperAdminRole(user?.role) ? 'reels' : 'dashboard');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [user]);

  // Add / Edit modal state
  const [bookModalOpen, setBookModalOpen] = useState(false);
  const [editingBook, setEditingBook] = useState<Book | null>(null);
  const [defaultReserveCategory, setDefaultReserveCategory] = useState<ReserveCategory>('year2');

  // Log pages / Complete modal state
  const [logModalBookId, setLogModalBookId] = useState<string | null>(null);
  const [logModalMode, setLogModalMode] = useState<'log' | 'complete'>('log');

  const selectedBook = useMemo(
    () => books.find((b) => b.id === selectedBookId) ?? null,
    [books, selectedBookId]
  );

  const logModalBook = useMemo(
    () => books.find((b) => b.id === logModalBookId) ?? null,
    [books, logModalBookId]
  );

  if (authLoading) {
    return (
      <div className="min-h-screen bg-app text-primary flex flex-col items-center justify-center gap-3">
        <img
          src="/logo.png"
          alt={t('app.title')}
          className="h-14 w-14 rounded-2xl border border-accent/30 object-cover shadow-md"
        />
        <div className="flex items-center gap-2 text-sm text-muted">
          <Loader2 className="h-4 w-4 animate-spin text-accent" />
          <span>{t('app.loadingSession')}</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  const defaultModalStatus: BookStatus =
    activeView === 'reading' ||
    activeView === 'want_to_read' ||
    activeView === 'completed' ||
    activeView === 'reserve'
      ? activeView
      : 'want_to_read';

  const handleOpenAddBook = (reserveCat?: ReserveCategory) => {
    setEditingBook(null);
    setDefaultReserveCategory(reserveCat ?? 'year2');
    setBookModalOpen(true);
  };

  const handleOpenEditBook = (book: Book) => {
    setEditingBook(book);
    setBookModalOpen(true);
  };

  const handleOpenCustomLog = (book: Book) => {
    setLogModalBookId(book.id);
    setLogModalMode('log');
  };

  const handleOpenComplete = (book: Book) => {
    setLogModalBookId(book.id);
    setLogModalMode('complete');
  };

  const handleSelectSearchBook = (book: Book, targetView: ActiveView) => {
    setActiveView(targetView);
    setSelectedBookId(book.id);
  };

  return (
    <Layout
      activeView={activeView}
      onChangeView={setActiveView}
      onOpenAddBook={handleOpenAddBook}
      onSelectSearchBook={handleSelectSearchBook}
    >
      {shelfLoading && books.length === 0 ? (
        <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-muted">
          <Loader2 className="h-6 w-6 animate-spin text-accent" />
          <p className="text-sm">{t('app.loadingHint')}</p>
        </div>
      ) : showOnboarding &&
        activeView !== 'ai_planner' &&
        activeView !== 'ai_chat' &&
        activeView !== 'admin' &&
        activeView !== 'reels' ? (
        <section
          aria-label={t('onboarding.kicker')}
          className="mx-auto my-8 max-w-2xl rounded-3xl border border-line bg-surface p-7 sm:p-10 shadow-xl"
        >
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/15 border border-accent/30 text-accent mb-5">
            <Sparkles className="h-6 w-6" />
          </div>
          <p className="text-xs font-semibold uppercase tracking-widest text-accent">
            {t('onboarding.kicker')}
          </p>
          <h2 className="mt-1.5 font-serif text-2xl sm:text-3xl font-bold text-primary">
            {t('onboarding.welcome', { name: user.full_name })}
          </h2>
          <p className="mt-2.5 text-sm text-muted leading-relaxed">
            {t('onboarding.description')}
          </p>

          <div className="mt-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <button
              type="button"
              onClick={startEmptyShelf}
              className="flex flex-col items-start rounded-2xl border border-line bg-elevated/70 p-5 text-left transition hover:border-accent/60 hover:bg-elevated"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface border border-line text-primary mb-3">
                <BookOpen className="h-5 w-5" />
              </div>
              <span className="font-serif text-base font-bold text-primary">
                {t('onboarding.startFreshTitle')}
              </span>
              <span className="mt-1 text-xs text-muted leading-relaxed">
                {t('onboarding.startFreshDesc')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                dismissOnboarding();
                setActiveView('ai_planner');
              }}
              className="flex flex-col items-start rounded-2xl border border-accent/40 bg-accent/10 p-5 text-left transition hover:border-accent hover:bg-accent/15"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent text-stone-950 mb-3">
                <Sparkles className="h-5 w-5" />
              </div>
              <span className="font-serif text-base font-bold text-primary">
                {t('onboarding.aiPlanTitle')}
              </span>
              <span className="mt-1 text-xs text-muted leading-relaxed">
                {t('onboarding.aiPlanDesc')}
              </span>
            </button>
          </div>
        </section>
      ) : (
        <>
          {activeView === 'dashboard' && (
            <AnalyticsDashboard
              onNavigate={setActiveView}
              onSelectBook={(book) => setSelectedBookId(book.id)}
              onOpenCustomLog={handleOpenCustomLog}
              onOpenComplete={handleOpenComplete}
            />
          )}

          {activeView === 'reading' && (
            <ReadingShelf
              onSelectBook={(book) => setSelectedBookId(book.id)}
              onOpenCustomLog={handleOpenCustomLog}
              onOpenComplete={handleOpenComplete}
              onOpenAddBook={handleOpenAddBook}
              onNavigate={setActiveView}
            />
          )}

          {activeView === 'want_to_read' && (
            <PlanShelf
              onSelectBook={(book) => setSelectedBookId(book.id)}
              onOpenAddBook={handleOpenAddBook}
            />
          )}

          {activeView === 'completed' && (
            <CompletedShelf onSelectBook={(book) => setSelectedBookId(book.id)} />
          )}

          {activeView === 'reserve' && (
            <ReserveShelf
              onSelectBook={(book) => setSelectedBookId(book.id)}
              onOpenAddBook={handleOpenAddBook}
            />
          )}

          {activeView === 'ai_planner' && <AiPlannerPage onNavigate={setActiveView} />}

          {activeView === 'ai_chat' && (
            <AiChatPage
              initialBookId={chatTarget?.bookId ?? null}
              launchSeq={chatTarget?.seq ?? 0}
            />
          )}

          {activeView === 'admin' && isAdminRole(user.role) && <AdminPage />}

          {activeView === 'reels' && isSuperAdminRole(user.role) && <ReelsStudioPage />}
        </>
      )}

      {/* Add / Edit Book Modal */}
      <BookModal
        isOpen={bookModalOpen}
        editingBook={editingBook}
        defaultStatus={defaultModalStatus}
        defaultReserveCategory={defaultReserveCategory}
        onClose={() => {
          setBookModalOpen(false);
          setEditingBook(null);
        }}
        onSaveNew={addBook}
        onSaveEdit={updateBook}
      />

      {/* Custom Page Logging & Book Completion Rating Modal */}
      <LogPagesModal
        book={logModalBook}
        mode={logModalMode}
        dailyGoal={dailyGoal}
        onClose={() => setLogModalBookId(null)}
        onLogPages={logPages}
        onCompleteBook={completeBook}
      />

      {/* Book Detail Slide-Over Drawer */}
      <BookDetailDrawer
        book={selectedBook}
        readingLogs={readingLogs}
        onClose={() => setSelectedBookId(null)}
        onEdit={(book) => {
          setSelectedBookId(null);
          handleOpenEditBook(book);
        }}
        onDelete={deleteBook}
        onUpdateBook={updateBook}
        onAddQuote={addQuote}
        onRemoveQuote={removeQuote}
        onToggleReread={toggleRereadOnPaper}
        onStartReading={(bookId) => {
          void startReading(bookId);
          setActiveView('reading');
        }}
        onOpenComplete={(book) => {
          setSelectedBookId(null);
          handleOpenComplete(book);
        }}
        onDiscussWithAi={(book) => {
          setSelectedBookId(null);
          setChatTarget({ bookId: book.bookId ?? null, seq: Date.now() });
          setActiveView('ai_chat');
        }}
      />
    </Layout>
  );
};

export default function App() {
  const existingI18n = useContext(I18nContext);
  const content = (
    <LibraryProvider>
      <AppShell />
    </LibraryProvider>
  );
  return existingI18n ? content : <I18nProvider>{content}</I18nProvider>;
}
