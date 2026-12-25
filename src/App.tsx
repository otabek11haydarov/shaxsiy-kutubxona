import React, { useMemo, useState } from 'react';
import { BookOpen, Library, Loader2, Sparkles } from 'lucide-react';
import { ActiveView, Book, BookStatus, ReserveCategory } from './types/book';
import { LibraryProvider, useLibraryStore } from './hooks/useLibraryStore';
import { Layout } from './components/Layout';
import { AnalyticsDashboard } from './components/AnalyticsDashboard';
import { BookModal } from './components/BookModal';
import { LogPagesModal } from './components/LogPagesModal';
import { BookDetailDrawer } from './components/BookDetailDrawer';
import { LoginPage } from './pages/LoginPage';
import { AdminPage } from './pages/AdminPage';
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
    importingStarter,
    importStarterPlan,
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

  const [activeView, setActiveView] = useState<ActiveView>('dashboard');
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);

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
          alt="Shaxsiy Kutubxona"
          className="h-14 w-14 rounded-2xl border border-accent/30 object-cover shadow-md"
        />
        <div className="flex items-center gap-2 text-sm text-muted">
          <Loader2 className="h-4 w-4 animate-spin text-accent" />
          <span>Shaxsiy kutubxona yuklanmoqda...</span>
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
          <p className="text-sm">Javonlaringiz yuklanmoqda...</p>
        </div>
      ) : showOnboarding ? (
        <section
          aria-label="Yangi javonni boshlash"
          className="mx-auto my-8 max-w-2xl rounded-3xl border border-line bg-surface p-7 sm:p-10 shadow-xl"
        >
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/15 border border-accent/30 text-accent mb-5">
            <Sparkles className="h-6 w-6" />
          </div>
          <p className="text-xs font-semibold uppercase tracking-widest text-accent">
            Xush kelibsiz, {user.full_name}
          </p>
          <h2 className="mt-1.5 font-serif text-2xl sm:text-3xl font-bold text-primary">
            Shaxsiy kutubxonangizni qanday boshlaysiz?
          </h2>
          <p className="mt-2.5 text-sm text-muted leading-relaxed">
            Hozircha javoningizda kitoblar yo&apos;q. Noldan o&apos;z kitoblaringizni kiritishingiz
            yoki tayyor 1 yillik 81 ta kitoblik boshlang&apos;ich mutolaa rejasini bir bosishda
            hisobingizga yuklab olishingiz mumkin.
          </p>

          <div className="mt-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <button
              type="button"
              disabled={importingStarter}
              onClick={startEmptyShelf}
              className="flex flex-col items-start rounded-2xl border border-line bg-elevated/70 p-5 text-left transition hover:border-accent/60 hover:bg-elevated disabled:opacity-50"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface border border-line text-primary mb-3">
                <BookOpen className="h-5 w-5" />
              </div>
              <span className="font-serif text-base font-bold text-primary">
                O&apos;z javonimni noldan boshlash
              </span>
              <span className="mt-1 text-xs text-muted leading-relaxed">
                Bo&apos;sh javon bilan boshlab, global katalogdan o&apos;zingiz istagan kitoblarni
                qo&apos;shing.
              </span>
            </button>

            <button
              type="button"
              disabled={importingStarter}
              onClick={() => void importStarterPlan()}
              className="flex flex-col items-start rounded-2xl border border-accent/40 bg-accent/10 p-5 text-left transition hover:border-accent hover:bg-accent/15 disabled:opacity-60"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent text-stone-950 mb-3">
                {importingStarter ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <Library className="h-5 w-5" />
                )}
              </div>
              <span className="font-serif text-base font-bold text-primary">
                {importingStarter
                  ? 'Yuklanmoqda...'
                  : "81 ta boshlang'ich reja kitoblarini yuklash"}
              </span>
              <span className="mt-1 text-xs text-muted leading-relaxed">
                Tayyor choraklik mutolaa rejasi, arxiv va zaxira javonini bir bosishda
                hisobingizga ko&apos;chiring.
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

          {activeView === 'admin' && user.role === 'admin' && <AdminPage />}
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
      />
    </Layout>
  );
};

export default function App() {
  return (
    <LibraryProvider>
      <AppShell />
    </LibraryProvider>
  );
}
