import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookmarkCheck,
  BookmarkPlus,
  Camera,
  CheckCircle2,
  Clapperboard,
  Clock,
  Download,
  Film,
  ImagePlus,
  Instagram,
  Loader2,
  MessageSquarePlus,
  Music,
  Pin,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { useLibraryStore } from '../hooks/useLibraryStore';
import { useI18n } from '../i18n/I18nContext';
import {
  ApiError,
  ReelJobItem,
  ReelJobStatus,
  fetchReelJob,
  fetchReelJobs,
  generateReelJob,
  postReelComment,
  publishReelJob,
  publishReelTelegramJob,
  uploadReadyReelVideo,
} from '../services/api';
import { normalizeUzbekSearch } from '../types/book';

function stripOuterQuotes(value: string): string {
  let s = value.trim();
  const pairs: [string, string][] = [
    ['«', '»'],
    ['“', '”'],
    ['"', '"'],
    ['‘', '’'],
  ];
  for (const [l, r] of pairs) {
    if (s.length >= 2 && s.startsWith(l) && s.endsWith(r)) {
      s = s.slice(1, -1).trim();
    }
  }
  return s;
}

function isHashtagLine(line: string): boolean {
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((tok) => tok.startsWith('#') && tok.length > 1);
}

interface TelegramPreviewModel {
  quoteLine: string | null;
  bookTitle: string | null;
  author: string | null;
  bodyLines: string[];
  hashtags: string | null;
  approxLength: number;
}

function buildTelegramPreviewModel(
  quote: string,
  bookTitle: string,
  author: string,
  caption: string
): TelegramPreviewModel {
  const cleanQuote = stripOuterQuotes(quote);
  const cleanTitle = stripOuterQuotes(bookTitle);
  const cleanAuthor = author.trim();
  const rawCaption = caption.replace(/\r\n/g, '\n').trim();
  const lines = rawCaption ? rawCaption.split('\n') : [];
  const hashtagLines = lines.map((l) => l.trim()).filter((l) => isHashtagLine(l));
  const nonHashtagLines = lines
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !isHashtagLine(l));

  const hasStructuredMeta = Boolean(cleanQuote || cleanTitle);
  let isCustomOverride = false;
  if (hasStructuredMeta && nonHashtagLines.length > 0) {
    const hasTemplateMarker = nonHashtagLines.some((l) => l.includes('📖'));
    const mirrorsQuoteOnly =
      nonHashtagLines.length === 1 &&
      Boolean(cleanQuote) &&
      stripOuterQuotes(nonHashtagLines[0]) === cleanQuote;
    if (!hasTemplateMarker && !mirrorsQuoteOnly) {
      isCustomOverride = true;
    }
  }

  if (hasStructuredMeta && !isCustomOverride) {
    const hashtags =
      hashtagLines.length > 0
        ? hashtagLines.join(' ')
        : !rawCaption
          ? '#kitob #mutolaa #shaxsiykutubxona #iqtibos'
          : null;
    const quoteLine = cleanQuote ? `«${cleanQuote}»` : null;
    const bookText = cleanTitle
      ? `📖 «${cleanTitle}»${cleanAuthor ? ` — ${cleanAuthor}` : ''}`
      : cleanAuthor
        ? `— ${cleanAuthor}`
        : '';
    const approxLength = [quoteLine || '', bookText, hashtags || '']
      .filter(Boolean)
      .join('\n\n').length;
    return {
      quoteLine,
      bookTitle: cleanTitle || null,
      author: cleanAuthor || null,
      bodyLines: [],
      hashtags,
      approxLength: Math.min(1024, approxLength),
    };
  }

  let quoteLine: string | null = null;
  const bodyLines: string[] = [];
  for (const ln of lines) {
    const trimmed = ln.trim();
    if (!quoteLine && trimmed && !isHashtagLine(trimmed) && !trimmed.startsWith('📖')) {
      quoteLine = trimmed;
    } else if (!isHashtagLine(trimmed) && trimmed) {
      bodyLines.push(trimmed);
    }
  }
  const hashtags = hashtagLines.length > 0 ? hashtagLines.join(' ') : null;
  return {
    quoteLine,
    bookTitle: null,
    author: null,
    bodyLines,
    hashtags,
    approxLength: Math.min(1024, rawCaption.length),
  };
}

function buildCaptionTemplate(quote: string, bookTitle: string, author: string): string {
  const q = quote.trim();
  const title = bookTitle.trim();
  const auth = author.trim();
  const parts: string[] = [];
  if (q) parts.push(`“${q}”`);
  if (title || auth) {
    parts.push(
      `📖 ${title ? `«${title}»` : ''}${title && auth ? ' — ' : ''}${auth}`
    );
  }
  parts.push('#kitob #mutolaa #shaxsiykutubxona #iqtibos');
  return parts.join('\n\n');
}

function buildAttributionCommentTemplate(bookTitle: string, author: string): string {
  const title = bookTitle.trim() || 'Kitob nomi';
  const auth = author.trim() || 'Muallif';
  return [
    `📚 Kitob: «${title}» — ${auth}`,
    '🎙 Suxandon: ',
    '🏢 Nashriyot / Manba: Mutolaa',
    '⚖️ Mualliflik huquqi: Barcha huquqlar asl muallif va nashriyotga tegishli.',
  ].join('\n');
}

function formatShortTimestamp(iso: string, lang: 'uz' | 'en'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(lang === 'en' ? 'en-US' : 'uz-UZ', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const ReelsStudioPage: React.FC = () => {
  const { books, addBook, addQuote, pushToast } = useLibraryStore();
  const { lang, t } = useI18n();

  // Studio mode: 'upload' (default, zero-FFmpeg) | 'generate' (FFmpeg from page)
  const [studioMode, setStudioMode] = useState<'upload' | 'generate'>('upload');

  // Selected shelf book & automatic quote sync state
  const [selectedUserBookId, setSelectedUserBookId] = useState<string>('');
  const [alsoSaveToQuotes, setAlsoSaveToQuotes] = useState<boolean>(true);
  const [savingQuote, setSavingQuote] = useState<boolean>(false);

  // Upload Ready Video (.mp4) state
  const [readyVideoFile, setReadyVideoFile] = useState<File | null>(null);
  const [readyVideoPreviewUrl, setReadyVideoPreviewUrl] = useState<string | null>(null);
  const [videoDragOver, setVideoDragOver] = useState(false);
  const [showLocalVideoPreview, setShowLocalVideoPreview] = useState(false);

  // Form state (shared & FFmpeg generate mode)
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [imageDragOver, setImageDragOver] = useState(false);

  const [musicFile, setMusicFile] = useState<File | null>(null);
  const [musicDragOver, setMusicDragOver] = useState(false);
  const [musicStart, setMusicStart] = useState<string>('0');

  const [quote, setQuote] = useState('');
  const [bookTitle, setBookTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [duration, setDuration] = useState<number>(10);
  const [hookText, setHookText] = useState('');
  const [hookDurationMs, setHookDurationMs] = useState<number>(2500);
  const [thumbOffsetSec, setThumbOffsetSec] = useState<string>('0');
  const [caption, setCaption] = useState('#kitob #mutolaa #shaxsiykutubxona #iqtibos');
  const [captionTouched, setCaptionTouched] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [pinTelegramComment, setPinTelegramComment] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Manual comment modal for already-published Reels
  const [commentModalJob, setCommentModalJob] = useState<ReelJobItem | null>(null);
  const [commentModalPlatform, setCommentModalPlatform] = useState<'instagram' | 'telegram'>('instagram');
  const [commentModalText, setCommentModalText] = useState('');
  const [commentModalPin, setCommentModalPin] = useState(true);
  const [postingManualComment, setPostingManualComment] = useState(false);

  // Jobs & Active Preview state
  const [jobs, setJobs] = useState<ReelJobItem[]>([]);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [activeJob, setActiveJob] = useState<ReelJobItem | null>(null);
  const [publishTarget, setPublishTarget] = useState<'instagram' | 'telegram' | 'both' | null>(
    null
  );
  const [publishing, setPublishing] = useState(false);

  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const musicInputRef = useRef<HTMLInputElement | null>(null);
  const prevStatusRef = useRef<ReelJobStatus | null>(null);

  // Auto-sync caption until manually edited
  useEffect(() => {
    if (!captionTouched) {
      setCaption(buildCaptionTemplate(quote, bookTitle, author));
    }
  }, [quote, bookTitle, author, captionTouched]);

  // Revoke object URLs on unmount/change
  useEffect(() => {
    return () => {
      if (imagePreviewUrl) {
        URL.revokeObjectURL(imagePreviewUrl);
      }
    };
  }, [imagePreviewUrl]);

  useEffect(() => {
    return () => {
      if (readyVideoPreviewUrl) {
        URL.revokeObjectURL(readyVideoPreviewUrl);
      }
    };
  }, [readyVideoPreviewUrl]);

  const loadJobs = useCallback(async () => {
    setJobsLoading(true);
    try {
      const list = await fetchReelJobs(25);
      setJobs(list);
      setActiveJob((prev) => {
        if (!prev && list.length > 0) return list[0];
        if (prev) {
          const updated = list.find((j) => j.id === prev.id);
          return updated ?? prev;
        }
        return prev;
      });
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : 'Reels tarixini yuklab bo‘lmadi.';
      pushToast(msg, 'error');
    } finally {
      setJobsLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  // Poll active job every 3s while queued or rendering
  useEffect(() => {
    if (!activeJob) return undefined;
    const isPollingStatus =
      activeJob.status === 'queued' ||
      activeJob.status === 'rendering' ||
      activeJob.status === 'publishing';
    if (!isPollingStatus) return undefined;

    const jobId = activeJob.id;
    const intervalId = window.setInterval(async () => {
      try {
        const fresh = await fetchReelJob(jobId);
        setActiveJob(fresh);
        setJobs((prev) => {
          const exists = prev.some((j) => j.id === fresh.id);
          return exists
            ? prev.map((j) => (j.id === fresh.id ? fresh : j))
            : [fresh, ...prev];
        });
        if (
          prevStatusRef.current !== 'ready' &&
          fresh.status === 'ready'
        ) {
          pushToast(t('reels.toastReady'), 'success');
        }
        prevStatusRef.current = fresh.status;
      } catch {
        // Non-fatal polling hiccup; next tick will retry
      }
    }, 3000);

    return () => window.clearInterval(intervalId);
  }, [activeJob?.id, activeJob?.status, pushToast, t]);

  const booksWithQuotes = useMemo(() => {
    return books.filter((b) => b.title.trim().length > 0);
  }, [books]);

  const handleQuickFillBook = (bookId: string) => {
    setSelectedUserBookId(bookId);
    const selected = books.find((b) => b.id === bookId);
    if (!selected) return;
    setBookTitle(selected.title);
    setAuthor(selected.author);
    if (selected.quotes.length > 0) {
      setQuote(selected.quotes[0]);
    } else if (selected.notes.trim()) {
      setQuote(selected.notes.trim().slice(0, 260));
    }
    setCaptionTouched(false);
  };

  const resolvedShelfBook = useMemo(() => {
    const normTitle = normalizeUzbekSearch(bookTitle);
    if (selectedUserBookId) {
      const selected = books.find((b) => b.id === selectedUserBookId);
      if (selected && (!normTitle || normalizeUzbekSearch(selected.title) === normTitle)) {
        return selected;
      }
    }
    if (normTitle) {
      return books.find((b) => normalizeUzbekSearch(b.title) === normTitle) ?? null;
    }
    return null;
  }, [books, selectedUserBookId, bookTitle]);

  const quoteAlreadyOnShelf = useMemo(() => {
    const cleaned = stripOuterQuotes(quote).replace(/\s+/g, ' ').toLowerCase();
    if (!cleaned || !resolvedShelfBook) return false;
    return resolvedShelfBook.quotes.some(
      (q) => stripOuterQuotes(q).replace(/\s+/g, ' ').toLowerCase() === cleaned
    );
  }, [quote, resolvedShelfBook]);

  const resolveTargetUserBookId = useCallback(
    async (rawTitle: string, rawAuthor: string): Promise<string | null> => {
      const normTitle = normalizeUzbekSearch(rawTitle);
      if (selectedUserBookId) {
        const selected = books.find((b) => b.id === selectedUserBookId);
        if (selected && (!normTitle || normalizeUzbekSearch(selected.title) === normTitle)) {
          return selected.id;
        }
      }
      if (normTitle) {
        const matched = books.find((b) => normalizeUzbekSearch(b.title) === normTitle);
        if (matched) return matched.id;

        // Book is not on the user's shelf yet — gracefully add it so the quote can be saved
        try {
          const created = await addBook({
            title: rawTitle.trim(),
            author: rawAuthor.trim() || "Noma'lum muallif",
            genre: 'Boshqa',
            status: 'want_to_read',
            format: 'paper',
            track: 'main',
            quarter: 'Q1',
            reserveCategory: null,
            totalPages: 250,
            currentPage: 0,
            rating: null,
            notes: '',
            startedAt: null,
            completedAt: null,
            rereadOnPaper: false,
          });
          if (created?.id) {
            setSelectedUserBookId(created.id);
            return created.id;
          }
        } catch {
          return null;
        }
      }
      return null;
    },
    [addBook, books, selectedUserBookId]
  );

  const syncQuoteToMyQuotes = useCallback(
    async (opts: {
      manual: boolean;
      quoteOverride?: string;
      titleOverride?: string;
      authorOverride?: string;
    }) => {
      const cleaned = stripOuterQuotes(opts.quoteOverride ?? quote);
      if (!cleaned) return;
      if (!opts.manual && !alsoSaveToQuotes) return;

      const targetTitle = (opts.titleOverride ?? bookTitle).trim();
      const targetAuthor = (opts.authorOverride ?? author).trim();

      if (opts.manual) setSavingQuote(true);
      try {
        const userBookId = await resolveTargetUserBookId(targetTitle, targetAuthor);
        if (!userBookId) {
          if (opts.manual) {
            pushToast(t('reels.errQuoteSelectBook'), 'info');
          }
          return;
        }
        await addQuote(userBookId, cleaned, null, {
          source: 'reels',
          silentDuplicate: !opts.manual,
        });
      } finally {
        if (opts.manual) setSavingQuote(false);
      }
    },
    [addQuote, alsoSaveToQuotes, author, bookTitle, pushToast, quote, resolveTargetUserBookId, t]
  );

  const renderQuoteSyncControls = (checkboxId: string) => (
    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-line/80 bg-elevated/50 px-3 py-2">
      <label
        htmlFor={checkboxId}
        className="inline-flex items-center gap-2 text-xs font-medium text-primary cursor-pointer select-none"
      >
        <input
          id={checkboxId}
          type="checkbox"
          checked={alsoSaveToQuotes}
          onChange={(e) => setAlsoSaveToQuotes(e.target.checked)}
          className="h-4 w-4 rounded border-line accent-[#F27B35] cursor-pointer"
        />
        <span>{t('reels.alsoSaveQuoteLabel')}</span>
      </label>

      <button
        type="button"
        disabled={savingQuote || !quote.trim()}
        onClick={() => void syncQuoteToMyQuotes({ manual: true })}
        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-45 ${
          quoteAlreadyOnShelf
            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
            : 'border-[#F27B35]/40 bg-[#F27B35]/15 text-[#F5B73B] hover:border-[#F27B35] hover:bg-[#F27B35]/25'
        }`}
      >
        {savingQuote ? (
          <>
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {t('reels.savingQuoteBtn')}
          </>
        ) : quoteAlreadyOnShelf ? (
          <>
            <BookmarkCheck className="h-3.5 w-3.5" />
            {t('reels.quoteSavedBadge')}
          </>
        ) : (
          <>
            <BookmarkPlus className="h-3.5 w-3.5" />
            {t('reels.saveQuoteBtn')}
          </>
        )}
      </button>
    </div>
  );

  const applyVideoFile = (file: File | null | undefined) => {
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (ext !== 'mp4' && file.type !== 'video/mp4') {
      setFormError(t('reels.errVideoType'));
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      setFormError(t('reels.errVideoSize'));
      return;
    }
    setFormError(null);
    if (readyVideoPreviewUrl) {
      URL.revokeObjectURL(readyVideoPreviewUrl);
    }
    setReadyVideoFile(file);
    setReadyVideoPreviewUrl(URL.createObjectURL(file));
    setShowLocalVideoPreview(true);
    setPublishTarget(null);
  };

  const parsedThumbOffsetMs = useMemo(() => {
    const n = Number(thumbOffsetSec);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.round(n * 1000);
  }, [thumbOffsetSec]);

  const formattedThumbSec = useMemo(() => {
    return (parsedThumbOffsetMs / 1000).toFixed(1);
  }, [parsedThumbOffsetMs]);

  const handleUseCurrentVideoFrame = () => {
    const videoEl = previewVideoRef.current;
    if (!videoEl) return;
    const ms = Math.max(0, Math.round((videoEl.currentTime || 0) * 1000));
    setThumbOffsetSec((ms / 1000).toFixed(1));
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!readyVideoFile) {
      setFormError(t('reels.errVideoRequired'));
      return;
    }
    const rawThumbSec = Number(thumbOffsetSec || '0');
    if (!Number.isFinite(rawThumbSec) || rawThumbSec < 0) {
      setFormError(t('reels.errThumbNegative'));
      return;
    }
    if (hookText.trim().length > 90) {
      setFormError(t('reels.errHookTooLong'));
      return;
    }

    const thumbOffsetMsValue = Math.round(rawThumbSec * 1000);
    const fd = new FormData();
    fd.append('video', readyVideoFile);
    fd.append('caption', caption.trim());
    fd.append('thumb_offset_ms', String(thumbOffsetMsValue));
    if (hookText.trim()) {
      fd.append('hook_text', hookText.trim());
    }
    if (quote.trim()) {
      fd.append('quote', quote.trim());
    }
    if (bookTitle.trim()) {
      fd.append('book_title', bookTitle.trim());
    }
    if (author.trim()) {
      fd.append('author', author.trim());
    }
    if (commentText.trim()) {
      fd.append('comment_text', commentText.trim());
    }

    setSubmitting(true);
    try {
      const res = await uploadReadyReelVideo(fd);
      const nowIso = new Date().toISOString();
      const fallbackTitle =
        readyVideoFile.name.replace(/\.mp4$/i, '').trim() || 'Tayyor Reel';
      const resolvedTitle = bookTitle.trim() || fallbackTitle;
      const resolvedAuthor = author.trim();
      const resolvedCaption = caption.trim();
      const resolvedQuote = quote.trim();

      const uploadedJob: ReelJobItem = {
        id: res.job_id,
        job_id: res.job_id,
        user_id: null,
        book_title: resolvedTitle,
        author: resolvedAuthor,
        quote: resolvedQuote,
        caption: resolvedCaption,
        comment_text: commentText.trim() || null,
        hook_text: hookText.trim() || null,
        hook_duration_ms: hookDurationMs,
        thumb_offset_ms: thumbOffsetMsValue,
        status: res.status,
        video_url: res.video_url,
        ig_media_id: null,
        tg_message_id: null,
        tg_published_at: null,
        ig_comment_id: null,
        tg_comment_message_id: null,
        error_message: null,
        created_at: nowIso,
        updated_at: nowIso,
      };
      prevStatusRef.current = res.status;
      setShowLocalVideoPreview(false);
      setActiveJob(uploadedJob);
      setJobs((prev) => [uploadedJob, ...prev.filter((j) => j.id !== uploadedJob.id)]);
      setPublishTarget(null);
      pushToast(t('reels.toastUploaded'), 'success');
      if (resolvedQuote) {
        void syncQuoteToMyQuotes({
          manual: false,
          quoteOverride: resolvedQuote,
          titleOverride: bookTitle.trim(),
          authorOverride: resolvedAuthor,
        });
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : t('admin.errGeneric');
      setFormError(msg);
      pushToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const applyImageFile = (file: File | null | undefined) => {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setFormError(t('modal.errImageType'));
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setFormError(t('modal.errImageSize'));
      return;
    }
    setFormError(null);
    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
    }
    setImageFile(file);
    setImagePreviewUrl(URL.createObjectURL(file));
  };

  const applyMusicFile = (file: File | null | undefined) => {
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!['mp3', 'wav', 'mp4', 'm4a', 'aac', 'ogg'].includes(ext)) {
      setFormError(t('reels.musicHint'));
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      setFormError(t('reels.musicHint'));
      return;
    }
    setFormError(null);
    setMusicFile(file);
  };

  const handleGenerateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!imageFile || !quote.trim() || !bookTitle.trim() || !author.trim()) {
      setFormError(t('reels.errRequired'));
      return;
    }
    const cleanedHook = hookText.trim();
    if (cleanedHook.length > 90) {
      setFormError(t('reels.errHookTooLong'));
      return;
    }
    const rawThumbSec = Number(thumbOffsetSec || '0');
    if (!Number.isFinite(rawThumbSec) || rawThumbSec < 0) {
      setFormError(t('reels.errThumbNegative'));
      return;
    }
    const thumbOffsetMsValue = Math.round(rawThumbSec * 1000);

    const fd = new FormData();
    fd.append('image', imageFile);
    if (musicFile) {
      fd.append('music', musicFile);
    }
    fd.append('quote', quote.trim());
    fd.append('book_title', bookTitle.trim());
    fd.append('author', author.trim());
    fd.append('duration', String(duration));
    fd.append('music_start', String(Math.max(0, Number(musicStart) || 0)));
    if (cleanedHook) {
      fd.append('hook_text', cleanedHook);
    }
    fd.append('hook_duration_ms', String(hookDurationMs));
    fd.append('thumb_offset_ms', String(thumbOffsetMsValue));
    if (caption.trim()) {
      fd.append('caption', caption.trim());
    }
    if (commentText.trim()) {
      fd.append('comment_text', commentText.trim());
    }

    setSubmitting(true);
    try {
      const res = await generateReelJob(fd);
      const nowIso = new Date().toISOString();
      const optimisticJob: ReelJobItem = {
        id: res.job_id,
        job_id: res.job_id,
        user_id: null,
        book_title: bookTitle.trim(),
        author: author.trim(),
        quote: quote.trim(),
        caption: caption.trim(),
        comment_text: commentText.trim() || null,
        hook_text: cleanedHook || null,
        hook_duration_ms: hookDurationMs,
        thumb_offset_ms: thumbOffsetMsValue,
        status: res.status,
        video_url: null,
        ig_media_id: null,
        tg_message_id: null,
        tg_published_at: null,
        ig_comment_id: null,
        tg_comment_message_id: null,
        error_message: null,
        created_at: nowIso,
        updated_at: nowIso,
      };
      prevStatusRef.current = res.status;
      setActiveJob(optimisticJob);
      setJobs((prev) => [optimisticJob, ...prev.filter((j) => j.id !== optimisticJob.id)]);
      setPublishTarget(null);
      pushToast(t('reels.toastQueued'), 'info');
      void syncQuoteToMyQuotes({
        manual: false,
        quoteOverride: quote.trim(),
        titleOverride: bookTitle.trim(),
        authorOverride: author.trim(),
      });
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : t('admin.errGeneric');
      setFormError(msg);
      pushToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmPublish = async () => {
    if (!activeJob || !activeJob.video_url || !publishTarget) return;
    setPublishing(true);
    const finalCaption = caption.trim() || activeJob.caption || '';
    const finalComment = commentText.trim() || activeJob.comment_text || '';
    let workingJob: ReelJobItem = {
      ...activeJob,
      caption: finalCaption,
      comment_text: finalComment || null,
    };
    const commentWarnings: string[] = [];

    try {
      if (publishTarget === 'instagram' || publishTarget === 'both') {
        const igRes = await publishReelJob(workingJob.id, {
          caption: finalCaption,
          thumb_offset_ms: parsedThumbOffsetMs,
          ...(finalComment ? { comment_text: finalComment } : {}),
        });
        workingJob = {
          ...workingJob,
          status: igRes.status,
          ig_media_id: igRes.ig_media_id,
          ig_comment_id: igRes.ig_comment_id ?? workingJob.ig_comment_id ?? null,
          thumb_offset_ms: parsedThumbOffsetMs,
          error_message: null,
        };
        if (igRes.comment_error) {
          commentWarnings.push(igRes.comment_error);
        }
        setActiveJob(workingJob);
        setJobs((prev) => prev.map((j) => (j.id === workingJob.id ? workingJob : j)));
      }

      if (publishTarget === 'telegram' || publishTarget === 'both') {
        const tgQuote = quote.trim() || workingJob.quote || '';
        const tgBookTitle = bookTitle.trim() || workingJob.book_title || '';
        const tgAuthor = author.trim() || workingJob.author || '';
        const tgRes = await publishReelTelegramJob(workingJob.id, {
          caption: finalCaption,
          quote: tgQuote,
          book_title: tgBookTitle,
          author: tgAuthor,
          ...(finalComment
            ? { comment_text: finalComment, pin_telegram_comment: pinTelegramComment }
            : {}),
        });
        workingJob = {
          ...workingJob,
          quote: tgQuote,
          book_title: tgBookTitle || workingJob.book_title,
          author: tgAuthor,
          tg_message_id: tgRes.tg_message_id,
          tg_published_at: new Date().toISOString(),
          tg_comment_message_id:
            tgRes.tg_comment_message_id ?? workingJob.tg_comment_message_id ?? null,
          error_message: null,
        };
        if (tgRes.comment_error) {
          commentWarnings.push(tgRes.comment_error);
        }
        setActiveJob(workingJob);
        setJobs((prev) => prev.map((j) => (j.id === workingJob.id ? workingJob : j)));
      }

      setPublishTarget(null);
      if (commentWarnings.length > 0) {
        pushToast(
          t('reels.toastCommentPartialWarn', { error: commentWarnings.join(' | ') }),
          'info'
        );
      } else if (publishTarget === 'both') {
        pushToast(t('reels.toastPublishedBoth'), 'success');
      } else if (publishTarget === 'telegram') {
        pushToast(t('reels.toastPublishedTelegram'), 'success');
      } else {
        pushToast(t('reels.toastPublished'), 'success');
      }
      const pubQuote = quote.trim() || workingJob.quote || '';
      if (pubQuote) {
        void syncQuoteToMyQuotes({
          manual: false,
          quoteOverride: pubQuote,
          titleOverride: bookTitle.trim() || workingJob.book_title || '',
          authorOverride: author.trim() || workingJob.author || '',
        });
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : t('admin.errGeneric');
      pushToast(msg, 'error');
      // Refresh job so latest persisted IDs and error_message are shown cleanly
      try {
        const fresh = await fetchReelJob(activeJob.id);
        setActiveJob(fresh);
        setJobs((prev) => prev.map((j) => (j.id === fresh.id ? fresh : j)));
      } catch {
        // ignore
      }
    } finally {
      setPublishing(false);
    }
  };

  const handleSelectHistoryJob = (job: ReelJobItem) => {
    prevStatusRef.current = job.status;
    setShowLocalVideoPreview(false);
    setActiveJob(job);
    setPublishTarget(null);
    if (job.caption) {
      setCaption(job.caption);
      setCaptionTouched(true);
    }
    if (job.comment_text) {
      setCommentText(job.comment_text);
    }
    setThumbOffsetSec(
      job.thumb_offset_ms && job.thumb_offset_ms > 0
        ? (job.thumb_offset_ms / 1000).toFixed(1)
        : '0'
    );
    if (job.hook_text !== undefined) {
      setHookText(job.hook_text ?? '');
    }
    if (job.hook_duration_ms) {
      setHookDurationMs(job.hook_duration_ms);
    }
  };

  const openManualCommentModal = (job: ReelJobItem) => {
    setCommentModalJob(job);
    const defaultPlatform: 'instagram' | 'telegram' =
      job.ig_media_id && !job.ig_comment_id
        ? 'instagram'
        : job.tg_message_id && !job.tg_comment_message_id
          ? 'telegram'
          : job.ig_media_id
            ? 'instagram'
            : 'telegram';
    setCommentModalPlatform(defaultPlatform);
    setCommentModalText(
      job.comment_text || buildAttributionCommentTemplate(job.book_title, job.author)
    );
    setCommentModalPin(true);
  };

  const handleManualCommentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentModalJob || !commentModalText.trim()) return;
    setPostingManualComment(true);
    try {
      const res = await postReelComment(commentModalJob.id, {
        platform: commentModalPlatform,
        comment_text: commentModalText.trim(),
        pin: commentModalPlatform === 'telegram' ? commentModalPin : false,
      });
      const updatedJob: ReelJobItem = {
        ...commentModalJob,
        comment_text: commentModalText.trim(),
        ig_comment_id:
          res.platform === 'instagram'
            ? (res.ig_comment_id ?? commentModalJob.ig_comment_id ?? null)
            : (commentModalJob.ig_comment_id ?? null),
        tg_comment_message_id:
          res.platform === 'telegram'
            ? (res.tg_comment_message_id ?? commentModalJob.tg_comment_message_id ?? null)
            : (commentModalJob.tg_comment_message_id ?? null),
      };
      setJobs((prev) => prev.map((j) => (j.id === updatedJob.id ? updatedJob : j)));
      setActiveJob((prev) => (prev && prev.id === updatedJob.id ? updatedJob : prev));
      setCommentModalJob(null);

      if (res.platform === 'instagram') {
        pushToast(t('reels.toastCommentPostedIg'), 'success');
      } else if (res.pinned) {
        pushToast(t('reels.toastCommentPostedTgPinned'), 'success');
      } else {
        pushToast(t('reels.toastCommentPostedTg'), 'success');
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : t('admin.errGeneric');
      pushToast(msg, 'error');
    } finally {
      setPostingManualComment(false);
    }
  };

  const renderAutoCommentSection = (idPrefix: string) => (
    <div className="rounded-xl border border-line/80 bg-elevated/40 p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor={`${idPrefix}-auto-comment`}
          className="text-xs font-semibold uppercase tracking-wide text-muted"
        >
          {t('reels.autoCommentLabel')}
        </label>
        <button
          type="button"
          onClick={() =>
            setCommentText(buildAttributionCommentTemplate(bookTitle, author))
          }
          className="inline-flex items-center gap-1 rounded-lg border border-[#F5B73B]/40 bg-[#F27B35]/10 px-2.5 py-1 text-[11px] font-semibold text-[#F5B73B] transition hover:border-[#F5B73B] hover:bg-[#F27B35]/20"
        >
          <Sparkles className="h-3 w-3" />
          {t('reels.attributionTemplateBtn')}
        </button>
      </div>

      <textarea
        id={`${idPrefix}-auto-comment`}
        rows={3}
        maxLength={2200}
        value={commentText}
        onChange={(e) => setCommentText(e.target.value)}
        placeholder={t('reels.autoCommentPlaceholder')}
        className="w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-[#F27B35] focus:outline-none resize-y"
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor={`${idPrefix}-pin-tg`}
          className="inline-flex items-center gap-2 text-xs font-medium text-primary cursor-pointer select-none"
        >
          <input
            id={`${idPrefix}-pin-tg`}
            type="checkbox"
            checked={pinTelegramComment}
            onChange={(e) => setPinTelegramComment(e.target.checked)}
            className="h-4 w-4 rounded border-line accent-[#F27B35] cursor-pointer"
          />
          <Pin className="h-3.5 w-3.5 text-sky-400" />
          <span>{t('reels.pinTelegramCommentLabel')}</span>
        </label>
        <span className="text-[11px] text-muted">{t('reels.igPinManualNote')}</span>
      </div>
    </div>
  );

  const statusBadgeClass = (st: ReelJobStatus): string => {
    switch (st) {
      case 'published':
        return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400';
      case 'ready':
        return 'border-amber-500/40 bg-amber-500/15 text-amber-400';
      case 'failed':
        return 'border-red-500/40 bg-red-500/15 text-red-400';
      case 'rendering':
      case 'publishing':
        return 'border-sky-500/40 bg-sky-500/15 text-sky-400';
      default:
        return 'border-line bg-elevated text-muted';
    }
  };

  return (
    <div className="space-y-6">
      {/* Studio Header */}
      <section className="relative overflow-hidden rounded-2xl border border-[#F27B35]/30 bg-gradient-to-br from-[#140D08] via-surface to-surface p-5 sm:p-6">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-[#F27B35]/15 blur-3xl"
        />
        <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#F27B35]/40 bg-[#F27B35]/15 text-[#F5B73B]">
              <Clapperboard className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-[#F27B35]">
                {t('reels.badge')}
              </p>
              <h2 className="mt-0.5 font-serif text-2xl sm:text-3xl font-bold text-primary">
                {t('reels.title')}
              </h2>
              <p className="mt-1 text-xs sm:text-sm text-muted max-w-2xl">
                {t('reels.subtitle')}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadJobs()}
            disabled={jobsLoading}
            className="inline-flex items-center gap-2 self-start sm:self-auto rounded-xl border border-line bg-elevated px-3.5 py-2 text-xs font-semibold text-primary transition hover:border-[#F27B35] hover:text-[#F5B73B] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${jobsLoading ? 'animate-spin' : ''}`} />
            {t('common.refresh')}
          </button>
        </div>
      </section>

      {/* Main 2-Column Studio Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: Mode Switcher + Upload / Generate Form */}
        <form
          onSubmit={(e) =>
            void (studioMode === 'upload' ? handleUploadSubmit(e) : handleGenerateSubmit(e))
          }
          className="lg:col-span-7 rounded-2xl border border-line bg-surface p-5 sm:p-6 space-y-5"
        >
          {/* 2-Tab Mode Switcher */}
          <div
            role="tablist"
            aria-label="Reels Studio mode"
            className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-xl border border-line bg-elevated/60 p-1.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={studioMode === 'upload'}
              onClick={() => {
                setStudioMode('upload');
                setFormError(null);
              }}
              className={`flex items-center justify-center gap-2 rounded-lg px-3.5 py-2.5 text-xs sm:text-sm font-bold transition ${
                studioMode === 'upload'
                  ? 'bg-gradient-to-r from-[#F27B35] to-[#F5B73B] text-[#140D08] shadow-sm'
                  : 'text-muted hover:text-primary'
              }`}
            >
              <Upload className="h-4 w-4 shrink-0" />
              <span>{t('reels.tabUpload')}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={studioMode === 'generate'}
              onClick={() => {
                setStudioMode('generate');
                setShowLocalVideoPreview(false);
                setFormError(null);
              }}
              className={`flex items-center justify-center gap-2 rounded-lg px-3.5 py-2.5 text-xs sm:text-sm font-bold transition ${
                studioMode === 'generate'
                  ? 'bg-gradient-to-r from-[#F27B35] to-[#F5B73B] text-[#140D08] shadow-sm'
                  : 'text-muted hover:text-primary'
              }`}
            >
              <Sparkles className="h-4 w-4 shrink-0" />
              <span>{t('reels.tabGenerate')}</span>
            </button>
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

          {/* Optional Quick-Fill from User's Books */}
          {booksWithQuotes.length > 0 && (
            <div>
              <label
                htmlFor="reels-quick-fill"
                className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
              >
                {t('reels.quickFillLabel')}
              </label>
              <select
                id="reels-quick-fill"
                value={selectedUserBookId}
                onChange={(e) => handleQuickFillBook(e.target.value)}
                className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-[#F27B35] focus:outline-none"
              >
                <option value="">{t('reels.quickFillPlaceholder')}</option>
                {booksWithQuotes.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title} — {b.author}
                    {b.quotes.length > 0 ? ` (${b.quotes.length})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {studioMode === 'upload' ? (
            <>
              {/* Drag-and-Drop Ready .mp4 Uploader */}
              <div>
                <span className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                  {t('reels.videoFileLabel')}
                </span>
                <input
                  ref={videoInputRef}
                  type="file"
                  accept="video/mp4,.mp4"
                  aria-label={t('reels.videoFileLabel')}
                  onChange={(e) => {
                    applyVideoFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => videoInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      videoInputRef.current?.click();
                    }
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setVideoDragOver(true);
                  }}
                  onDragLeave={() => setVideoDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setVideoDragOver(false);
                    applyVideoFile(e.dataTransfer.files?.[0]);
                  }}
                  className={`flex min-h-[144px] cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-4 text-center transition ${
                    videoDragOver
                      ? 'border-[#F27B35] bg-[#F27B35]/10'
                      : 'border-line bg-elevated/60 hover:border-[#F27B35]/60'
                  }`}
                >
                  {readyVideoFile ? (
                    <div className="flex items-center gap-3 w-full text-left">
                      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#F27B35]/15 text-[#F5B73B]">
                        <Film className="h-6 w-6" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs sm:text-sm font-semibold text-primary truncate">
                          {readyVideoFile.name}
                        </p>
                        <p className="text-[11px] text-emerald-400 tabular-nums">
                          {(readyVideoFile.size / (1024 * 1024)).toFixed(2)} MB · MP4
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label={t('common.delete')}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (readyVideoPreviewUrl) {
                            URL.revokeObjectURL(readyVideoPreviewUrl);
                          }
                          setReadyVideoFile(null);
                          setReadyVideoPreviewUrl(null);
                          setShowLocalVideoPreview(false);
                        }}
                        className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-red-400"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <Film className="h-7 w-7 text-[#F27B35] mb-2" />
                      <span className="text-xs sm:text-sm text-muted leading-snug">
                        {t('reels.videoFileHint')}
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Optional Quote for Editorial Telegram HTML & Auto-Prefilled Caption */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="reels-upload-quote"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted"
                  >
                    {t('reels.optionalQuoteLabel')}
                  </label>
                  <span className="text-[11px] text-muted tabular-nums">{quote.length} / 1500</span>
                </div>
                <textarea
                  id="reels-upload-quote"
                  rows={3}
                  maxLength={1500}
                  value={quote}
                  onChange={(e) => setQuote(e.target.value)}
                  placeholder={t('reels.quotePlaceholder')}
                  className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-[#F27B35] focus:outline-none resize-y"
                />
                {renderQuoteSyncControls('reels-upload-also-save-quote')}
              </div>

              {/* Optional Book Title & Author */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="reels-upload-book-title"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                  >
                    {t('reels.optionalBookTitleLabel')}
                  </label>
                  <input
                    id="reels-upload-book-title"
                    type="text"
                    maxLength={255}
                    value={bookTitle}
                    onChange={(e) => setBookTitle(e.target.value)}
                    placeholder={t('reels.bookTitlePlaceholder')}
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-[#F27B35] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="reels-upload-author"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
                  >
                    {t('reels.optionalAuthorLabel')}
                  </label>
                  <input
                    id="reels-upload-author"
                    type="text"
                    maxLength={255}
                    value={author}
                    onChange={(e) => setAuthor(e.target.value)}
                    placeholder={t('reels.authorPlaceholder')}
                    className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-[#F27B35] focus:outline-none"
                  />
                </div>
              </div>

              {/* Instagram Cover Frame (thumb_offset) */}
              <div className="rounded-xl border border-line bg-elevated/50 p-3.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="reels-upload-thumb-offset"
                    className="text-xs font-semibold uppercase tracking-wide text-muted"
                  >
                    {t('reels.thumbOffsetLabel')}
                  </label>
                  <span className="rounded-md bg-[#F27B35]/15 px-2 py-0.5 text-[11px] font-bold text-[#F5B73B] tabular-nums">
                    {t('reels.coverTimestampBadge', { sec: formattedThumbSec })}
                  </span>
                </div>
                <input
                  id="reels-upload-thumb-offset"
                  type="number"
                  min={0}
                  step={0.5}
                  value={thumbOffsetSec}
                  onChange={(e) => setThumbOffsetSec(e.target.value)}
                  className="w-full rounded-xl border border-line bg-surface px-3.5 py-2 text-sm text-primary tabular-nums focus:border-[#F27B35] focus:outline-none"
                />
                <p className="text-[11px] text-muted">{t('reels.thumbOffsetHint')}</p>
              </div>

              {/* Caption Editor */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="reels-caption"
                    className="block text-xs font-semibold uppercase tracking-wide text-muted"
                  >
                    {t('reels.captionLabel')}
                  </label>
                  {captionTouched && (
                    <button
                      type="button"
                      onClick={() => {
                        setCaptionTouched(false);
                        setCaption(buildCaptionTemplate(quote, bookTitle, author));
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#F5B73B] hover:underline"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {t('reels.captionResetBtn')}
                    </button>
                  )}
                </div>
                <textarea
                  id="reels-caption"
                  rows={4}
                  maxLength={2200}
                  value={caption}
                  onChange={(e) => {
                    setCaptionTouched(true);
                    setCaption(e.target.value);
                  }}
                  className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-[#F27B35] focus:outline-none resize-y"
                />
              </div>

              {renderAutoCommentSection('upload')}

              {/* Primary Upload CTA */}
              <button
                type="submit"
                disabled={submitting || !readyVideoFile}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#F27B35] to-[#F5B73B] px-5 py-3 text-sm font-bold text-[#140D08] shadow-lg transition hover:brightness-105 disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('reels.uploadingBtn')}
                  </>
                ) : (
                  <>
                    <Upload className="h-4 w-4" />
                    {t('reels.uploadBtn')}
                  </>
                )}
              </button>
            </>
          ) : (
            <>

          {/* Drag-and-Drop Media Uploads */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Image Upload */}
            <div>
              <span className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                {t('reels.imageLabel')}
              </span>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                aria-label={t('reels.imageLabel')}
                onChange={(e) => {
                  applyImageFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
                className="hidden"
              />
              <div
                role="button"
                tabIndex={0}
                onClick={() => imageInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    imageInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setImageDragOver(true);
                }}
                onDragLeave={() => setImageDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setImageDragOver(false);
                  applyImageFile(e.dataTransfer.files?.[0]);
                }}
                className={`flex min-h-[124px] cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-3.5 text-center transition ${
                  imageDragOver
                    ? 'border-[#F27B35] bg-[#F27B35]/10'
                    : 'border-line bg-elevated/60 hover:border-[#F27B35]/60'
                }`}
              >
                {imagePreviewUrl && imageFile ? (
                  <div className="flex items-center gap-3 w-full text-left">
                    <img
                      src={imagePreviewUrl}
                      alt={imageFile.name}
                      className="h-16 w-12 rounded-lg object-cover border border-line shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-primary truncate">
                        {imageFile.name}
                      </p>
                      <p className="text-[11px] text-emerald-400 tabular-nums">
                        {Math.round(imageFile.size / 1024)} KB
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label={t('common.delete')}
                      onClick={(e) => {
                        e.stopPropagation();
                        setImageFile(null);
                        setImagePreviewUrl(null);
                      }}
                      className="rounded-lg p-1 text-muted hover:bg-surface hover:text-red-400"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ) : (
                  <>
                    <ImagePlus className="h-6 w-6 text-[#F27B35] mb-1.5" />
                    <span className="text-xs text-muted leading-snug">
                      {t('reels.imageHint')}
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Background Music Upload */}
            <div>
              <span className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5">
                {t('reels.musicLabel')}
              </span>
              <input
                ref={musicInputRef}
                type="file"
                accept=".mp3,.wav,.mp4,.m4a,.aac,.ogg,audio/*,video/mp4"
                aria-label={t('reels.musicLabel')}
                onChange={(e) => {
                  applyMusicFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
                className="hidden"
              />
              <div
                role="button"
                tabIndex={0}
                onClick={() => musicInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    musicInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setMusicDragOver(true);
                }}
                onDragLeave={() => setMusicDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setMusicDragOver(false);
                  applyMusicFile(e.dataTransfer.files?.[0]);
                }}
                className={`flex min-h-[124px] cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-3.5 text-center transition ${
                  musicDragOver
                    ? 'border-[#F5B73B] bg-[#F5B73B]/10'
                    : 'border-line bg-elevated/60 hover:border-[#F5B73B]/60'
                }`}
              >
                {musicFile ? (
                  <div className="flex items-center gap-3 w-full text-left">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#F5B73B]/15 text-[#F5B73B]">
                      <Music className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-primary truncate">
                        {musicFile.name}
                      </p>
                      <p className="text-[11px] text-emerald-400 tabular-nums">
                        {(musicFile.size / (1024 * 1024)).toFixed(2)} MB
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label={t('common.delete')}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMusicFile(null);
                      }}
                      className="rounded-lg p-1 text-muted hover:bg-surface hover:text-red-400"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ) : (
                  <>
                    <Music className="h-6 w-6 text-[#F5B73B] mb-1.5" />
                    <span className="text-xs text-muted leading-snug">
                      {t('reels.musicHint')}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Quote Textarea */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="reels-quote"
                className="block text-xs font-semibold uppercase tracking-wide text-muted"
              >
                {t('reels.quoteLabel')}
              </label>
              <span className="text-[11px] text-muted tabular-nums">{quote.length} / 1500</span>
            </div>
            <textarea
              id="reels-quote"
              rows={4}
              maxLength={1500}
              required
              value={quote}
              onChange={(e) => setQuote(e.target.value)}
              placeholder={t('reels.quotePlaceholder')}
              className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-[#F27B35] focus:outline-none resize-y"
            />
            <p className="mt-1 text-[11px] text-muted">{t('reels.noPageHint')}</p>
            {renderQuoteSyncControls('reels-generate-also-save-quote')}
          </div>

          {/* Book Title & Author */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="reels-book-title"
                className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
              >
                {t('reels.bookTitleLabel')}
              </label>
              <input
                id="reels-book-title"
                type="text"
                required
                maxLength={255}
                value={bookTitle}
                onChange={(e) => setBookTitle(e.target.value)}
                placeholder={t('reels.bookTitlePlaceholder')}
                className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-[#F27B35] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="reels-author"
                className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
              >
                {t('reels.authorLabel')}
              </label>
              <input
                id="reels-author"
                type="text"
                required
                maxLength={255}
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder={t('reels.authorPlaceholder')}
                className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-[#F27B35] focus:outline-none"
              />
            </div>
          </div>

          {/* Optional Opening Hook Headline (1–3.5s) */}
          <div className="rounded-xl border border-[#F27B35]/30 bg-elevated/50 p-4 space-y-3">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="reels-hook-text"
                  className="block text-xs font-semibold uppercase tracking-wide text-muted"
                >
                  {t('reels.hookTextLabel')}
                </label>
                <span
                  className={`text-[11px] tabular-nums ${
                    hookText.length > 80 ? 'text-[#F27B35] font-semibold' : 'text-muted'
                  }`}
                >
                  {hookText.length} / 90
                </span>
              </div>
              <input
                id="reels-hook-text"
                type="text"
                maxLength={90}
                value={hookText}
                onChange={(e) => setHookText(e.target.value)}
                placeholder={t('reels.hookTextPlaceholder')}
                className="w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm text-primary placeholder:text-muted/60 focus:border-[#F27B35] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted">
                {t('reels.hookDurationLabel')}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {[1500, 2000, 2500, 3000, 3500].map((ms) => {
                  const active = hookDurationMs === ms;
                  return (
                    <button
                      key={ms}
                      type="button"
                      onClick={() => setHookDurationMs(ms)}
                      className={`rounded-lg border px-2.5 py-1 text-xs font-bold tabular-nums transition ${
                        active
                          ? 'border-[#F27B35] bg-[#F27B35]/20 text-[#F5B73B]'
                          : 'border-line bg-surface text-muted hover:text-primary'
                      }`}
                    >
                      {(ms / 1000).toFixed(1)}s
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Duration Slider, Music Start & Instagram Cover Frame */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-start rounded-xl border border-line bg-elevated/50 p-4">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="reels-duration"
                  className="text-xs font-semibold uppercase tracking-wide text-muted"
                >
                  {t('reels.durationLabel')}
                </label>
                <span className="rounded-md bg-[#F27B35]/15 px-2 py-0.5 text-xs font-bold text-[#F5B73B] tabular-nums">
                  {t('reels.durationValue', { sec: duration })}
                </span>
              </div>
              <input
                id="reels-duration"
                type="range"
                min={7}
                max={15}
                step={1}
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
                className="w-full accent-[#F27B35] cursor-pointer"
              />
              <div className="flex justify-between text-[10px] text-muted tabular-nums mt-0.5">
                <span>7s</span>
                <span>10s</span>
                <span>15s</span>
              </div>
            </div>

            <div>
              <label
                htmlFor="reels-music-start"
                className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
              >
                {t('reels.musicStartLabel')}
              </label>
              <input
                id="reels-music-start"
                type="number"
                min={0}
                max={3600}
                step={1}
                value={musicStart}
                onChange={(e) => setMusicStart(e.target.value)}
                className="w-full rounded-xl border border-line bg-surface px-3.5 py-2 text-sm text-primary tabular-nums focus:border-[#F27B35] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="reels-generate-thumb-offset"
                className="block text-xs font-semibold uppercase tracking-wide text-muted mb-1.5"
              >
                {t('reels.thumbOffsetLabel')}
              </label>
              <input
                id="reels-generate-thumb-offset"
                type="number"
                min={0}
                step={0.5}
                value={thumbOffsetSec}
                onChange={(e) => setThumbOffsetSec(e.target.value)}
                className="w-full rounded-xl border border-line bg-surface px-3.5 py-2 text-sm text-primary tabular-nums focus:border-[#F27B35] focus:outline-none"
              />
            </div>
          </div>

          {/* Caption Editor */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="reels-caption"
                className="block text-xs font-semibold uppercase tracking-wide text-muted"
              >
                {t('reels.captionLabel')}
              </label>
              {captionTouched && (
                <button
                  type="button"
                  onClick={() => {
                    setCaptionTouched(false);
                    setCaption(buildCaptionTemplate(quote, bookTitle, author));
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#F5B73B] hover:underline"
                >
                  <RotateCcw className="h-3 w-3" />
                  {t('reels.captionResetBtn')}
                </button>
              )}
            </div>
            <textarea
              id="reels-caption"
              rows={4}
              maxLength={2200}
              value={caption}
              onChange={(e) => {
                setCaptionTouched(true);
                setCaption(e.target.value);
              }}
              className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-[#F27B35] focus:outline-none resize-y"
            />
          </div>

          {renderAutoCommentSection('generate')}

          {/* Primary Generate CTA */}
          <button
            type="submit"
            disabled={submitting}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#F27B35] to-[#F5B73B] px-5 py-3 text-sm font-bold text-[#140D08] shadow-lg transition hover:brightness-105 disabled:opacity-50"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {t('reels.generatingBtn')}
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                {t('reels.generateBtn')}
              </>
            )}
          </button>
            </>
          )}
        </form>

        {/* RIGHT COLUMN: 9:16 Vertical Preview & Instagram Publish */}
        <div className="lg:col-span-5 rounded-2xl border border-line bg-surface p-5 sm:p-6 space-y-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-serif text-lg font-bold text-primary">
              {t('reels.previewTitle')}
            </h3>
            {studioMode === 'upload' && showLocalVideoPreview && readyVideoPreviewUrl ? (
              <span className="rounded-full border border-[#F27B35]/35 bg-[#F27B35]/10 px-2.5 py-0.5 text-[11px] font-semibold text-[#F5B73B]">
                {t('reels.localPreviewBadge')}
              </span>
            ) : activeJob ? (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusBadgeClass(
                  activeJob.status
                )}`}
              >
                {(activeJob.status === 'queued' ||
                  activeJob.status === 'rendering' ||
                  activeJob.status === 'publishing') && (
                  <Loader2 className="h-3 w-3 animate-spin" />
                )}
                {t(`reels.status.${activeJob.status}`)}
              </span>
            ) : (
              <span className="rounded-full border border-[#F27B35]/35 bg-[#F27B35]/10 px-2.5 py-0.5 text-[11px] font-semibold text-[#F5B73B]">
                {t('reels.liveStyleBadge')}
              </span>
            )}
          </div>

          {/* 9:16 Vertical Stage */}
          <div className="mx-auto w-full max-w-[310px] aspect-[9/16] overflow-hidden rounded-3xl border border-[#F27B35]/35 bg-[#140D08] shadow-2xl relative flex flex-col justify-center">
            {studioMode === 'upload' && showLocalVideoPreview && readyVideoPreviewUrl ? (
              <video
                ref={previewVideoRef}
                key={readyVideoPreviewUrl}
                src={readyVideoPreviewUrl}
                controls
                playsInline
                preload="metadata"
                className="h-full w-full object-cover"
              />
            ) : activeJob && (activeJob.status === 'ready' || activeJob.status === 'published') && activeJob.video_url ? (
              <video
                ref={previewVideoRef}
                key={activeJob.video_url}
                src={activeJob.video_url}
                controls
                playsInline
                preload="metadata"
                className="h-full w-full object-cover"
              />
            ) : activeJob && (activeJob.status === 'queued' || activeJob.status === 'rendering') ? (
              <div className="flex flex-col items-center justify-center gap-4 px-6 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#F27B35]/40 bg-[#F27B35]/15 text-[#F5B73B]">
                  <Loader2 className="h-7 w-7 animate-spin" />
                </div>
                <p className="font-serif text-lg font-bold text-[#FAF3EB]">
                  {t(`reels.status.${activeJob.status}`)}
                </p>
                <p className="text-xs text-[#C4AC94] leading-relaxed">
                  {t('reels.renderingWait')}
                </p>
              </div>
            ) : (
              /* Live Editorial Brand Style Preview (Dark Obsidian #140D08 + Amber #F27B35/#F5B73B, NO page number) */
              <div className="relative h-full w-full flex flex-col items-center justify-center p-5 text-center gap-3">
                {imagePreviewUrl && (
                  <img
                    src={imagePreviewUrl}
                    alt=""
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-25 blur-sm"
                  />
                )}
                {hookText.trim() && (
                  <div className="relative z-10 w-full rounded-xl border border-[#F27B35]/70 bg-[#140D08]/90 px-3.5 py-2 text-center shadow-lg">
                    <span
                      aria-hidden="true"
                      className="absolute left-2 top-2 bottom-2 w-1 rounded-full bg-[#F27B35]"
                    />
                    <p className="pl-2 text-[11px] font-bold text-[#FFF7ED] leading-snug line-clamp-2">
                      {hookText.trim()}
                    </p>
                  </div>
                )}
                <div className="relative z-10 w-full rounded-2xl border border-[#F27B35]/40 bg-[#140D08]/80 px-5 py-7 backdrop-blur-sm space-y-4">
                  <div className="mx-auto h-1 w-10 rounded-full bg-[#F5B73B]" />
                  <p className="font-serif text-3xl leading-none text-[#F27B35]">“</p>
                  <p className="font-serif text-sm sm:text-base font-semibold text-[#FAF3EB] leading-relaxed line-clamp-6">
                    {quote.trim() || t('reels.quotePlaceholder')}
                  </p>
                  <div className="mx-auto h-px w-12 bg-[#F27B35]/60" />
                  <p className="text-xs font-bold text-[#F5B73B] tracking-wide">
                    «{bookTitle.trim() || t('reels.bookTitlePlaceholder')}»
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Cover Frame Picker Helper when HTML5 <video> is rendered */}
          {((studioMode === 'upload' && showLocalVideoPreview && readyVideoPreviewUrl) ||
            (activeJob &&
              (activeJob.status === 'ready' || activeJob.status === 'published') &&
              activeJob.video_url)) && (
            <div className="mx-auto w-full max-w-[310px] flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-elevated/60 px-3 py-2">
              <button
                type="button"
                onClick={handleUseCurrentVideoFrame}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#F27B35]/45 bg-[#F27B35]/15 px-2.5 py-1.5 text-xs font-semibold text-[#F5B73B] transition hover:border-[#F27B35] hover:bg-[#F27B35]/25"
              >
                <Camera className="h-3.5 w-3.5" />
                {t('reels.useCurrentFrameBtn')}
              </button>
              <span className="text-xs font-bold text-primary tabular-nums">
                {t('reels.coverTimestampBadge', { sec: formattedThumbSec })}
              </span>
            </div>
          )}

          {/* Error Notice */}
          {activeJob?.error_message && (
            <div
              role="alert"
              className="rounded-xl border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-400 break-words"
            >
              {activeJob.error_message}
            </div>
          )}

          {/* Published Channel Status Pills (Instagram & Telegram) */}
          {(activeJob?.ig_media_id || activeJob?.tg_message_id) && (
            <div className="space-y-2">
              {activeJob.ig_media_id && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-400">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    {t('reels.publishedBadge')}
                  </span>
                  <span className="font-mono text-[11px] text-primary">
                    {t('reels.igMediaIdLabel')} {activeJob.ig_media_id}
                  </span>
                </div>
              )}
              {activeJob.tg_message_id && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-sky-500/35 bg-sky-500/10 px-3.5 py-2.5 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-sky-400">
                    <Send className="h-3.5 w-3.5 shrink-0" />
                    {t('reels.publishedTelegramBadge')}
                  </span>
                  <span className="font-mono text-[11px] text-primary">
                    {t('reels.tgMessageIdLabel')} {activeJob.tg_message_id}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Download & Publish Actions */}
          {activeJob?.video_url && (
            <div className="space-y-3">
              {/* Instagram Cover Frame (thumb_offset) Override in Job Detail / Publish Card */}
              <div className="rounded-xl border border-line bg-elevated/50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="reels-publish-thumb-offset"
                  className="text-xs font-semibold text-muted"
                >
                  {t('reels.thumbOffsetLabel')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="reels-publish-thumb-offset"
                    type="number"
                    min={0}
                    step={0.5}
                    value={thumbOffsetSec}
                    onChange={(e) => setThumbOffsetSec(e.target.value)}
                    className="w-24 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-semibold text-primary tabular-nums focus:border-[#F27B35] focus:outline-none"
                  />
                  <span className="text-[11px] font-semibold text-[#F5B73B] tabular-nums">
                    {t('reels.coverTimestampBadge', { sec: formattedThumbSec })}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {activeJob.status === 'ready' && !activeJob.ig_media_id && (
                  <button
                    type="button"
                    disabled={publishing}
                    onClick={() => setPublishTarget('instagram')}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#F27B35] to-[#F5B73B] px-4 py-2.5 text-xs font-bold text-[#140D08] shadow-sm transition hover:brightness-105 disabled:opacity-50"
                  >
                    <Instagram className="h-4 w-4" />
                    {t('reels.publishBtn')}
                  </button>
                )}

                {(activeJob.status === 'ready' || activeJob.status === 'published') &&
                  !activeJob.tg_message_id && (
                    <button
                      type="button"
                      disabled={publishing}
                      onClick={() => setPublishTarget('telegram')}
                      className="inline-flex items-center justify-center gap-2 rounded-xl border border-sky-500/45 bg-sky-500/15 px-4 py-2.5 text-xs font-bold text-sky-300 shadow-sm transition hover:bg-sky-500/25 disabled:opacity-50"
                    >
                      <Send className="h-4 w-4" />
                      {t('reels.publishTelegramBtn')}
                    </button>
                  )}

                {activeJob.status === 'ready' &&
                  !activeJob.ig_media_id &&
                  !activeJob.tg_message_id && (
                    <button
                      type="button"
                      disabled={publishing}
                      onClick={() => setPublishTarget('both')}
                      className="sm:col-span-2 inline-flex items-center justify-center gap-2 rounded-xl border border-[#F5B73B]/45 bg-[#F27B35]/15 px-4 py-2.5 text-xs font-bold text-[#F5B73B] transition hover:bg-[#F27B35]/25 disabled:opacity-50"
                    >
                      <Sparkles className="h-4 w-4" />
                      {t('reels.publishBothBtn')}
                    </button>
                  )}

                <a
                  href={activeJob.video_url}
                  download={`reel-${activeJob.id.slice(0, 8)}.mp4`}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => {
                    const dlQuote = quote.trim() || activeJob.quote || '';
                    if (dlQuote) {
                      void syncQuoteToMyQuotes({
                        manual: false,
                        quoteOverride: dlQuote,
                        titleOverride: bookTitle.trim() || activeJob.book_title || '',
                        authorOverride: author.trim() || activeJob.author || '',
                      });
                    }
                  }}
                  className="sm:col-span-2 inline-flex items-center justify-center gap-2 rounded-xl border border-line bg-elevated px-4 py-2.5 text-xs font-semibold text-primary transition hover:border-[#F5B73B] hover:text-[#F5B73B]"
                >
                  <Download className="h-4 w-4" />
                  {t('reels.downloadBtn')}
                </a>
              </div>

              {/* Inline Confirmation Box before Publishing */}
              {publishTarget && (() => {
                const tgPreview =
                  publishTarget === 'telegram' || publishTarget === 'both'
                    ? buildTelegramPreviewModel(
                        quote.trim() || activeJob.quote || '',
                        bookTitle.trim() || activeJob.book_title || '',
                        author.trim() || activeJob.author || '',
                        caption.trim() || activeJob.caption || ''
                      )
                    : null;

                return (
                  <div className="rounded-xl border border-[#F27B35]/40 bg-[#F27B35]/10 p-4 space-y-3">
                    <p className="text-xs font-bold text-primary">
                      {publishTarget === 'both'
                        ? t('reels.publishBothConfirmTitle')
                        : publishTarget === 'telegram'
                          ? t('reels.publishTelegramConfirmTitle')
                          : t('reels.publishConfirmTitle')}
                    </p>
                    <p className="text-xs text-muted leading-relaxed">
                      {publishTarget === 'both'
                        ? t('reels.publishBothConfirmBody')
                        : publishTarget === 'telegram'
                          ? t('reels.publishTelegramConfirmBody')
                          : t('reels.publishConfirmBody')}
                    </p>

                    {tgPreview && (
                      <div className="rounded-xl border border-sky-500/35 bg-[#121922] p-3 space-y-2 text-xs text-slate-100">
                        <div className="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wide text-sky-400">
                          <span className="inline-flex items-center gap-1">
                            <Send className="h-3 w-3" />
                            {t('reels.telegramPreviewLabel')}
                          </span>
                          <span className="tabular-nums text-slate-400">
                            {tgPreview.approxLength} / 1024
                          </span>
                        </div>
                        {tgPreview.quoteLine && (
                          <blockquote className="border-l-2 border-sky-400 bg-sky-400/10 rounded-r-md px-2.5 py-1.5 text-slate-100 leading-relaxed">
                            {tgPreview.quoteLine}
                          </blockquote>
                        )}
                        {(tgPreview.bookTitle || tgPreview.author) && (
                          <p className="leading-snug">
                            {tgPreview.bookTitle && (
                              <>
                                📖 <strong>«{tgPreview.bookTitle}»</strong>
                              </>
                            )}
                            {tgPreview.bookTitle && tgPreview.author ? ' — ' : ''}
                            {tgPreview.author && <em>{tgPreview.author}</em>}
                          </p>
                        )}
                        {tgPreview.bodyLines.length > 0 && (
                          <p className="whitespace-pre-line text-slate-200 leading-relaxed">
                            {tgPreview.bodyLines.join('\n')}
                          </p>
                        )}
                        {tgPreview.hashtags && (
                          <p className="text-sky-400 font-medium">{tgPreview.hashtags}</p>
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={publishing}
                        onClick={() => setPublishTarget(null)}
                        className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-primary"
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="button"
                        disabled={publishing}
                        onClick={() => void handleConfirmPublish()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#F27B35] px-3.5 py-1.5 text-xs font-bold text-[#140D08] hover:brightness-110 disabled:opacity-50"
                      >
                        {publishing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Send className="h-3.5 w-3.5" />
                        )}
                        {t('reels.publishConfirmYes')}
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      </div>

      {/* Compact Recent Reels History */}
      <section className="rounded-2xl border border-line bg-surface p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-serif text-lg font-bold text-primary">
            {t('reels.recentTitle')}
          </h3>
          <span className="text-xs text-muted tabular-nums">{jobs.length}</span>
        </div>

        {jobs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-elevated/40 px-4 py-8 text-center text-xs sm:text-sm text-muted flex flex-col items-center gap-2">
            <Upload className="h-5 w-5 text-muted" />
            <p>{t('reels.recentEmpty')}</p>
          </div>
        ) : (
          <div className="divide-y divide-line rounded-xl border border-line overflow-hidden">
            {jobs.map((job) => {
              const isSelected = activeJob?.id === job.id;
              return (
                <div
                  key={job.id}
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 text-xs transition ${
                    isSelected ? 'bg-[#F27B35]/10' : 'hover:bg-elevated/40'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadgeClass(
                          job.status
                        )}`}
                      >
                        {t(`reels.status.${job.status}`)}
                      </span>
                      <span className="font-serif text-sm font-bold text-primary truncate">
                        «{job.book_title}»
                      </span>
                      {job.author && <span className="text-muted truncate">— {job.author}</span>}
                    </div>
                    {(job.quote || job.caption) && (
                      <p className="text-muted line-clamp-1">
                        {job.quote ? `“${job.quote}”` : job.caption}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {formatShortTimestamp(job.created_at, lang)}
                      </span>
                      {job.ig_media_id && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-400">
                          <Instagram className="h-2.5 w-2.5" />
                          {t('reels.igMediaIdLabel')} {job.ig_media_id}
                        </span>
                      )}
                      {job.tg_message_id && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-400">
                          <Send className="h-2.5 w-2.5" />
                          {t('reels.tgMessageIdLabel')} {job.tg_message_id}
                        </span>
                      )}
                      {job.ig_comment_id && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                          <MessageSquarePlus className="h-2.5 w-2.5" />
                          {t('reels.igCommentBadge')} {job.ig_comment_id}
                        </span>
                      )}
                      {job.tg_comment_message_id && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-300">
                          <MessageSquarePlus className="h-2.5 w-2.5" />
                          {t('reels.tgCommentBadge')} {job.tg_comment_message_id}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {(job.ig_media_id || job.tg_message_id) && (
                      <button
                        type="button"
                        onClick={() => openManualCommentModal(job)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#F5B73B]/40 bg-[#F27B35]/10 px-3 py-1.5 text-xs font-semibold text-[#F5B73B] transition hover:border-[#F5B73B] hover:bg-[#F27B35]/20"
                      >
                        <MessageSquarePlus className="h-3.5 w-3.5" />
                        {t('reels.addCommentBtn')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleSelectHistoryJob(job)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-elevated px-3 py-1.5 text-xs font-semibold text-primary transition hover:border-[#F27B35] hover:text-[#F5B73B]"
                    >
                      <Play className="h-3 w-3 fill-current" />
                      {t('reels.previewBtn')}
                    </button>
                    {job.video_url && (
                      <a
                        href={job.video_url}
                        download={`reel-${job.id.slice(0, 8)}.mp4`}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={t('reels.downloadBtn')}
                        className="rounded-lg border border-line bg-elevated p-1.5 text-muted hover:border-[#F5B73B] hover:text-[#F5B73B]"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Manual Comment / Retry Modal for Published Reels */}
      {commentModalJob && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reels-comment-modal-title"
          onClick={() => !postingManualComment && setCommentModalJob(null)}
        >
          <form
            onSubmit={(e) => void handleManualCommentSubmit(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-line bg-surface p-5 sm:p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3
                  id="reels-comment-modal-title"
                  className="font-serif text-lg font-bold text-primary truncate"
                >
                  {t('reels.commentModalTitle')}
                </h3>
                <p className="text-xs text-muted truncate">
                  «{commentModalJob.book_title}»
                  {commentModalJob.author ? ` — ${commentModalJob.author}` : ''}
                </p>
              </div>
              <button
                type="button"
                disabled={postingManualComment}
                onClick={() => setCommentModalJob(null)}
                aria-label={t('common.close')}
                className="rounded-lg p-1.5 text-muted hover:bg-elevated hover:text-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Platform Selector */}
            <div className="space-y-1.5">
              <span className="block text-xs font-semibold uppercase tracking-wide text-muted">
                {t('reels.commentPlatformLabel')}
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={!commentModalJob.ig_media_id || postingManualComment}
                  onClick={() => setCommentModalPlatform('instagram')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition disabled:opacity-40 ${
                    commentModalPlatform === 'instagram'
                      ? 'border-[#F27B35] bg-[#F27B35]/15 text-[#F5B73B]'
                      : 'border-line bg-elevated text-muted hover:text-primary'
                  }`}
                >
                  <Instagram className="h-3.5 w-3.5" />
                  Instagram
                </button>
                <button
                  type="button"
                  disabled={!commentModalJob.tg_message_id || postingManualComment}
                  onClick={() => setCommentModalPlatform('telegram')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition disabled:opacity-40 ${
                    commentModalPlatform === 'telegram'
                      ? 'border-sky-400 bg-sky-500/15 text-sky-300'
                      : 'border-line bg-elevated text-muted hover:text-primary'
                  }`}
                >
                  <Send className="h-3.5 w-3.5" />
                  Telegram
                </button>
              </div>
            </div>

            {/* Comment Textarea + Template Button */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="reels-manual-comment-text"
                  className="text-xs font-semibold uppercase tracking-wide text-muted"
                >
                  {t('reels.autoCommentLabel')}
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setCommentModalText(
                      buildAttributionCommentTemplate(
                        commentModalJob.book_title,
                        commentModalJob.author
                      )
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-[#F5B73B]/40 bg-[#F27B35]/10 px-2.5 py-1 text-[11px] font-semibold text-[#F5B73B] hover:bg-[#F27B35]/20"
                >
                  <Sparkles className="h-3 w-3" />
                  {t('reels.attributionTemplateBtn')}
                </button>
              </div>
              <textarea
                id="reels-manual-comment-text"
                rows={4}
                maxLength={2200}
                required
                value={commentModalText}
                onChange={(e) => setCommentModalText(e.target.value)}
                placeholder={t('reels.autoCommentPlaceholder')}
                className="w-full rounded-xl border border-line bg-elevated px-3.5 py-2.5 text-sm text-primary focus:border-[#F27B35] focus:outline-none resize-y"
              />
            </div>

            {commentModalPlatform === 'telegram' ? (
              <label
                htmlFor="reels-manual-comment-pin"
                className="inline-flex items-center gap-2 text-xs font-medium text-primary cursor-pointer select-none"
              >
                <input
                  id="reels-manual-comment-pin"
                  type="checkbox"
                  checked={commentModalPin}
                  onChange={(e) => setCommentModalPin(e.target.checked)}
                  className="h-4 w-4 rounded border-line accent-[#F27B35]"
                />
                <Pin className="h-3.5 w-3.5 text-sky-400" />
                <span>{t('reels.pinTelegramCommentLabel')}</span>
              </label>
            ) : (
              <p className="text-[11px] text-muted">{t('reels.igPinManualNote')}</p>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={postingManualComment}
                onClick={() => setCommentModalJob(null)}
                className="rounded-xl border border-line bg-elevated px-4 py-2 text-xs font-medium text-primary"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={postingManualComment || !commentModalText.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#F27B35] to-[#F5B73B] px-4 py-2 text-xs font-bold text-[#140D08] hover:brightness-105 disabled:opacity-50"
              >
                {postingManualComment ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t('reels.commentSubmittingBtn')}
                  </>
                ) : (
                  <>
                    <Send className="h-3.5 w-3.5" />
                    {t('reels.commentSubmitBtn')}
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
