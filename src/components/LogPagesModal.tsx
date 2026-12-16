import React, { useEffect, useState } from 'react';
import { Award, BookOpenCheck, Star, X } from 'lucide-react';
import { Book, CompleteBookPayload } from '../types/book';

interface LogPagesModalProps {
  book: Book | null;
  mode: 'log' | 'complete';
  dailyGoal: number;
  onClose: () => void;
  onLogPages: (bookId: string, pages: number) => void;
  onCompleteBook: (bookId: string, payload: CompleteBookPayload) => void;
}

const RATING_LABELS: Record<number, string> = {
  1: 'Juda sust',
  2: "O'rtacha",
  3: 'Yaxshi',
  4: 'Juda yaxshi',
  5: 'Shoh asar!',
};

export const LogPagesModal: React.FC<LogPagesModalProps> = ({
  book,
  mode,
  dailyGoal,
  onClose,
  onLogPages,
  onCompleteBook,
}) => {
  // Custom log state
  const [inputMode, setInputMode] = useState<'delta' | 'target'>('delta');
  const [deltaPages, setDeltaPages] = useState('25');
  const [targetPage, setTargetPage] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Complete mode state
  const [rating, setRating] = useState(5);
  const [notes, setNotes] = useState('');
  const [rereadOnPaper, setRereadOnPaper] = useState(false);
  const [logRemainingPages, setLogRemainingPages] = useState(true);

  useEffect(() => {
    if (!book) return;
    setError(null);
    setInputMode('delta');
    const remaining = Math.max(0, book.totalPages - book.currentPage);
    setDeltaPages(String(Math.min(remaining || dailyGoal, dailyGoal)));
    setTargetPage(String(Math.min(book.totalPages, book.currentPage + dailyGoal)));
    setRating(book.rating ?? 5);
    setNotes(book.notes);
    setRereadOnPaper(book.rereadOnPaper || book.format !== 'paper');
    setLogRemainingPages(remaining > 0 && remaining <= 120);
  }, [book, mode, dailyGoal]);

  useEffect(() => {
    if (!book) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [book, onClose]);

  if (!book) return null;

  const remaining = Math.max(0, book.totalPages - book.currentPage);

  const computedDelta =
    inputMode === 'delta'
      ? Math.round(Number(deltaPages) || 0)
      : Math.round((Number(targetPage) || 0) - book.currentPage);

  const previewNewPage = Math.min(book.totalPages, Math.max(book.currentPage, book.currentPage + Math.max(0, computedDelta)));
  const previewPct = Math.round((previewNewPage / Math.max(1, book.totalPages)) * 100);

  const handleLogSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (remaining === 0) {
      setError("Bu kitobning barcha sahifalari o'qib bo'lingan.");
      return;
    }
    if (computedDelta <= 0) {
      setError(
        inputMode === 'delta'
          ? "Kamida 1 bet kiriting."
          : `Hozirgi sahifadan (${book.currentPage}) kattaroq bet kiriting.`
      );
      return;
    }
    onLogPages(book.id, computedDelta);
    onClose();
  };

  const handleCompleteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onCompleteBook(book.id, {
      rating,
      notes: notes.trim(),
      rereadOnPaper,
      logRemainingPages,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="log-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-line bg-surface shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                mode === 'complete'
                  ? 'bg-emerald-500/15 text-emerald-500'
                  : 'bg-accent/15 text-accent'
              }`}
            >
              {mode === 'complete' ? (
                <Award className="h-5 w-5" />
              ) : (
                <BookOpenCheck className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <h2 id="log-modal-title" className="font-serif text-lg font-bold text-primary truncate">
                {mode === 'complete' ? "Mutolaani yakunlash" : "O'qilgan betlarni kiritish"}
              </h2>
              <p className="text-xs text-muted truncate">{book.title}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Oynani yopish"
            className="rounded-lg p-1.5 text-muted hover:bg-elevated hover:text-primary"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {mode === 'log' ? (
          <form onSubmit={handleLogSubmit} className="p-5 space-y-4">
            {error && (
              <div
                role="alert"
                className="rounded-xl border border-red-500/35 bg-red-500/10 px-3.5 py-2 text-xs text-red-500 dark:text-red-300"
              >
                {error}
              </div>
            )}

            {/* Mode Switcher */}
            <div className="grid grid-cols-2 rounded-xl bg-elevated p-1 border border-line">
              <button
                type="button"
                onClick={() => {
                  setInputMode('delta');
                  setError(null);
                }}
                className={`rounded-lg py-2 text-xs font-semibold transition ${
                  inputMode === 'delta'
                    ? 'bg-surface text-accent shadow-sm'
                    : 'text-muted hover:text-primary'
                }`}
              >
                Qo&apos;shiladigan betlar
              </button>
              <button
                type="button"
                onClick={() => {
                  setInputMode('target');
                  setError(null);
                }}
                className={`rounded-lg py-2 text-xs font-semibold transition ${
                  inputMode === 'target'
                    ? 'bg-surface text-accent shadow-sm'
                    : 'text-muted hover:text-primary'
                }`}
              >
                Hozirgi kelgan betim
              </button>
            </div>

            {inputMode === 'delta' ? (
              <div>
                <label htmlFor="delta-pages-input" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                  Nechta bet o&apos;qidingiz? (Qolgan: {remaining} bet)
                </label>
                <input
                  id="delta-pages-input"
                  type="number"
                  min={1}
                  max={Math.max(1, remaining)}
                  value={deltaPages}
                  onChange={(e) => {
                    setDeltaPages(e.target.value);
                    setError(null);
                  }}
                  className="w-full rounded-xl border border-line bg-elevated px-4 py-3 text-lg font-bold text-primary tabular-nums focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
                  autoFocus
                />
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {[5, 15, 25, 30, 50].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setDeltaPages(String(Math.min(remaining || preset, preset)))}
                      className="rounded-lg border border-line bg-elevated px-2.5 py-1 text-xs font-semibold text-primary transition hover:border-accent hover:text-accent tabular-nums"
                    >
                      +{preset} bet
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div>
                <label htmlFor="target-page-input" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                  Qaysi betga keldingiz? (Hozir: {book.currentPage} / {book.totalPages})
                </label>
                <input
                  id="target-page-input"
                  type="number"
                  min={book.currentPage + 1}
                  max={book.totalPages}
                  value={targetPage}
                  onChange={(e) => {
                    setTargetPage(e.target.value);
                    setError(null);
                  }}
                  className="w-full rounded-xl border border-line bg-elevated px-4 py-3 text-lg font-bold text-primary tabular-nums focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
                  autoFocus
                />
              </div>
            )}

            {/* Live Preview */}
            <div className="rounded-xl border border-line bg-elevated/70 p-3.5 text-xs space-y-2">
              <div className="flex items-center justify-between tabular-nums">
                <span className="text-muted">Yangi ko&apos;rsatkich:</span>
                <span className="font-bold text-primary">
                  {previewNewPage} / {book.totalPages} bet ({previewPct}%)
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-surface">
                <div
                  style={{ width: `${previewPct}%` }}
                  className="h-full rounded-full bg-accent transition-all duration-200"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-line bg-elevated px-4 py-2 text-sm font-medium text-primary hover:border-muted"
              >
                Bekor qilish
              </button>
              <button
                type="submit"
                className="rounded-xl bg-accent px-5 py-2 text-sm font-semibold text-stone-950 hover:bg-accentHover"
              >
                Betlarni saqlash
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleCompleteSubmit} className="p-5 space-y-4">
            <div className="text-center py-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted mb-2.5">
                Kitobga bahoyingizni tanlang
              </p>
              <div className="flex items-center justify-center gap-2">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setRating(star)}
                    aria-label={`${star} yulduz`}
                    className="p-1 transition-transform hover:scale-115 focus:outline-none"
                  >
                    <Star
                      className={`h-8 w-8 transition-colors ${
                        rating >= star
                          ? 'fill-amber-400 text-amber-400 drop-shadow-sm'
                          : 'text-muted/35 hover:text-amber-400/70'
                      }`}
                    />
                  </button>
                ))}
              </div>
              <p className="mt-2 text-sm font-semibold text-accent">
                {rating} / 5 — {RATING_LABELS[rating]}
              </p>
            </div>

            {remaining > 0 && (
              <label className="flex items-start gap-2.5 rounded-xl border border-line bg-elevated/70 p-3 text-xs sm:text-sm text-primary cursor-pointer">
                <input
                  type="checkbox"
                  checked={logRemainingPages}
                  onChange={(e) => setLogRemainingPages(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded accent-amber-500"
                />
                <span>
                  Qolgan <strong className="tabular-nums">{remaining} bet</strong>ni ham bugungi
                  o&apos;qish jurnaliga qo&apos;shish
                </span>
              </label>
            )}

            <label className="flex items-start gap-2.5 rounded-xl border border-line bg-elevated/70 p-3 text-xs sm:text-sm text-primary cursor-pointer">
              <input
                type="checkbox"
                checked={rereadOnPaper}
                onChange={(e) => setRereadOnPaper(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-amber-500"
              />
              <span>Qog&apos;oz kitobda qayta o&apos;qish ro&apos;yxatiga belgilash</span>
            </label>

            <div>
              <label htmlFor="complete-notes" className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                Yakuniy taassurot va xulosa
              </label>
              <textarea
                id="complete-notes"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Bu asardan olgan eng muhim xulosalaringiz..."
                className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none resize-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-line bg-elevated px-4 py-2 text-sm font-medium text-primary hover:border-muted"
              >
                Bekor qilish
              </button>
              <button
                type="submit"
                className="rounded-xl bg-emerald-500 px-5 py-2 text-sm font-semibold text-stone-950 shadow-sm transition hover:bg-emerald-400"
              >
                O&apos;qiganlarimga o&apos;tkazish
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
