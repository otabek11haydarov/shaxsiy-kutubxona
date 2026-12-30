import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  Copy,
  Library,
  Loader2,
  MessageSquare,
  PanelLeft,
  PanelLeftClose,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { useLibraryStore } from '../hooks/useLibraryStore';
import { useI18n } from '../i18n/I18nContext';
import {
  AiChatMessageItem,
  AiChatQuota,
  AiChatSessionItem,
  ApiError,
  createAiChatSession,
  deleteAiChatSession,
  fetchAiChatMessages,
  fetchAiChatQuota,
  fetchAiChatSessions,
  streamAiChatMessage,
} from '../services/api';
import { Book } from '../types/book';

interface AiChatPageProps {
  initialBookId?: string | null;
  launchSeq?: number;
}

/**
 * Pure React inline Markdown renderer (bold, italic, inline code) with zero dangerouslySetInnerHTML.
 */
function renderInlineMarkdown(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${tokenIdx}`} className="font-semibold text-primary">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${tokenIdx}`}
          className="rounded bg-surface px-1.5 py-0.5 font-mono text-[0.85em] text-accent border border-line/70"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={`${keyPrefix}-i-${tokenIdx}`} className="italic">
          {token.slice(1, -1)}
        </em>
      );
    } else {
      nodes.push(token);
    }
    lastIndex = regex.lastIndex;
    tokenIdx += 1;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function renderMarkdownBlocks(content: string): React.ReactNode {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Heading (# / ## / ###)
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push(
        <h4
          key={`h-${i}`}
          className="font-serif text-base font-bold text-primary mt-2 first:mt-0 leading-snug"
        >
          {renderInlineMarkdown(headingMatch[2], `h-${i}`)}
        </h4>
      );
      i += 1;
      continue;
    }

    // Blockquote (> ...)
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      const startIdx = i;
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`q-${startIdx}`}
          className="border-l-2 border-accent/70 bg-surface/60 pl-3.5 pr-3 py-2 rounded-r-lg italic font-serif text-primary/90 my-1.5"
        >
          {quoteLines.map((ql, idx) => (
            <p key={`ql-${startIdx}-${idx}`} className="leading-relaxed">
              {renderInlineMarkdown(ql, `ql-${startIdx}-${idx}`)}
            </p>
          ))}
        </blockquote>
      );
      continue;
    }

    // Unordered list (- or *)
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      const startIdx = i;
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${startIdx}`} className="list-disc pl-5 space-y-1 my-1.5">
          {items.map((item, idx) => (
            <li key={`li-${startIdx}-${idx}`} className="leading-relaxed">
              {renderInlineMarkdown(item, `li-${startIdx}-${idx}`)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list (1. 2. ...)
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      const startIdx = i;
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${startIdx}`} className="list-decimal pl-5 space-y-1 my-1.5">
          {items.map((item, idx) => (
            <li key={`oli-${startIdx}-${idx}`} className="leading-relaxed">
              {renderInlineMarkdown(item, `oli-${startIdx}-${idx}`)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Normal paragraph
    const paraLines: string[] = [];
    const startIdx = i;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,3})\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('>') &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p key={`p-${startIdx}`} className="leading-relaxed whitespace-pre-wrap">
        {renderInlineMarkdown(paraLines.join(' '), `p-${startIdx}`)}
      </p>
    );
  }

  return <div className="space-y-2">{blocks}</div>;
}

export const AiChatPage: React.FC<AiChatPageProps> = ({
  initialBookId = null,
  launchSeq = 0,
}) => {
  const { books, pushToast } = useLibraryStore();
  const { lang, t } = useI18n();

  const [sessions, setSessions] = useState<AiChatSessionItem[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [selectedBookId, setSelectedBookId] = useState<string>(initialBookId ?? '');

  const [messages, setMessages] = useState<AiChatMessageItem[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);

  const [quota, setQuota] = useState<AiChatQuota | null>(null);
  const [inputText, setInputText] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const [lastFailedUserMsgId, setLastFailedUserMsgId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const lastHandledLaunchRef = useRef<number>(-1);

  // Deduplicated shelf books that have a global catalog bookId
  const catalogShelfBooks = useMemo(() => {
    const seen = new Set<string>();
    const list: Book[] = [];
    const statusRank: Record<string, number> = {
      reading: 0,
      want_to_read: 1,
      completed: 2,
      reserve: 3,
    };
    const sorted = [...books].sort(
      (a, b) => (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9) || a.title.localeCompare(b.title)
    );
    for (const b of sorted) {
      if (b.bookId && !seen.has(b.bookId)) {
        seen.add(b.bookId);
        list.push(b);
      }
    }
    return list;
  }, [books]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId]
  );

  const effectiveBookId = activeSession ? activeSession.book_id : selectedBookId || null;

  const activeShelfBook = useMemo(() => {
    if (!effectiveBookId) return null;
    return catalogShelfBooks.find((b) => b.bookId === effectiveBookId) ?? null;
  }, [catalogShelfBooks, effectiveBookId]);

  const activeBookMeta = useMemo(() => {
    if (activeShelfBook) {
      return {
        id: activeShelfBook.bookId!,
        title: activeShelfBook.title,
        author: activeShelfBook.author,
        coverUrl: activeShelfBook.coverUrl ?? null,
        status: activeShelfBook.status,
        currentPage: activeShelfBook.currentPage,
        totalPages: activeShelfBook.totalPages,
      };
    }
    if (activeSession?.book) {
      return {
        id: activeSession.book.id,
        title: activeSession.book.title,
        author: activeSession.book.author,
        coverUrl: activeSession.book.cover_url,
        status: activeSession.book.shelf_status,
        currentPage: activeSession.book.current_page ?? 0,
        totalPages: activeSession.book.total_pages ?? 0,
      };
    }
    return null;
  }, [activeShelfBook, activeSession]);

  const loadQuotaAndSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const [q, sess] = await Promise.all([fetchAiChatQuota(), fetchAiChatSessions()]);
      setQuota(q);
      setSessions(sess);
      return sess;
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMsg(err.detail);
      }
      return [] as AiChatSessionItem[];
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  // Initial load + handle direct launch from BookDetailDrawer ("AI bilan muhokama")
  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      const loadedSessions = await loadQuotaAndSessions();
      if (cancelled) return;

      if (initialBookId && launchSeq !== lastHandledLaunchRef.current) {
        lastHandledLaunchRef.current = launchSeq;
        setSelectedBookId(initialBookId);
        const existing = loadedSessions.find((s) => s.book_id === initialBookId);
        if (existing) {
          setActiveSessionId(existing.id);
        } else {
          try {
            const created = await createAiChatSession({
              book_id: initialBookId,
              language: lang,
            });
            if (!cancelled) {
              setSessions((prev) => [created, ...prev]);
              setActiveSessionId(created.id);
              setMessages([]);
            }
          } catch (err) {
            if (!cancelled && err instanceof ApiError) {
              setErrorMsg(err.detail);
            }
          }
        }
      } else if (!activeSessionId && loadedSessions.length > 0) {
        setActiveSessionId(loadedSessions[0].id);
        setSelectedBookId(loadedSessions[0].book_id ?? '');
      }
    };
    void init();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialBookId, launchSeq]);

  // Load messages when activeSessionId changes
  useEffect(() => {
    if (!activeSessionId) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    setMessagesLoading(true);
    setErrorMsg(null);
    fetchAiChatMessages(activeSessionId)
      .then((msgs) => {
        if (!cancelled) setMessages(msgs);
      })
      .catch((err) => {
        if (!cancelled && err instanceof ApiError) setErrorMsg(err.detail);
      })
      .finally(() => {
        if (!cancelled) setMessagesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId]);

  // Smooth auto-scroll on new messages or streamed tokens
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
  }, [messages.length, streamingText]);

  // Abort active SSE stream on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleCreateNewSession = async (targetBookId?: string | null) => {
    if (streaming) return;
    setErrorMsg(null);
    const chosenBookId = targetBookId !== undefined ? targetBookId : selectedBookId || null;
    try {
      const created = await createAiChatSession({
        book_id: chosenBookId,
        language: lang,
      });
      setSessions((prev) => [created, ...prev]);
      setActiveSessionId(created.id);
      setSelectedBookId(created.book_id ?? '');
      setMessages([]);
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : String(err);
      setErrorMsg(msg);
      pushToast(msg, 'error');
    }
  };

  const handleContextSelectChange = async (newBookId: string) => {
    setSelectedBookId(newBookId);
    if (streaming) return;
    const normalized = newBookId || null;
    const existing = sessions.find((s) => (s.book_id ?? null) === normalized);
    if (existing) {
      setActiveSessionId(existing.id);
    } else {
      await handleCreateNewSession(normalized);
    }
  };

  const handleDeleteSession = async (sessionId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (streaming && activeSessionId === sessionId) {
      abortRef.current?.abort();
      setStreaming(false);
      setStreamingText('');
    }
    try {
      await deleteAiChatSession(sessionId);
      setSessions((prev) => {
        const remaining = prev.filter((s) => s.id !== sessionId);
        if (activeSessionId === sessionId) {
          const next = remaining[0] ?? null;
          setActiveSessionId(next ? next.id : null);
          setSelectedBookId(next?.book_id ?? '');
          if (!next) setMessages([]);
        }
        return remaining;
      });
      pushToast(t('aiChat.toastDeleted'), 'info');
    } catch (err) {
      if (err instanceof ApiError) pushToast(err.detail, 'error');
    }
  };

  const handleSend = async (overrideText?: string, removeMessageId?: string | null) => {
    const content = (overrideText ?? inputText).trim();
    if (!content || streaming) return;

    setErrorMsg(null);
    setLastFailedPrompt(null);
    setLastFailedUserMsgId(null);
    let sessionId = activeSessionId;

    // Auto-create session if user starts typing without an active session
    if (!sessionId) {
      try {
        const created = await createAiChatSession({
          book_id: selectedBookId || null,
          language: lang,
        });
        setSessions((prev) => [created, ...prev]);
        setActiveSessionId(created.id);
        sessionId = created.id;
      } catch (err) {
        const msg = err instanceof ApiError ? err.detail : t('aiChat.busyError');
        setErrorMsg(msg);
        pushToast(msg, 'error');
        return;
      }
    }

    if (!overrideText) {
      setInputText('');
    }

    const optimisticUserMsg: AiChatMessageItem = {
      id: `local-user-${Date.now()}`,
      session_id: sessionId,
      role: 'user',
      content,
      model_used: null,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [
      ...(removeMessageId ? prev.filter((m) => m.id !== removeMessageId) : prev),
      optimisticUserMsg,
    ]);
    setStreaming(true);
    setStreamingText('');

    const controller = new AbortController();
    abortRef.current = controller;
    let accumulated = '';
    let completed = false;
    let streamFailed = false;

    try {
      await streamAiChatMessage(
        sessionId,
        { content, language: lang },
        {
          onReset: () => {
            accumulated = '';
            setStreamingText('');
          },
          onDelta: (delta) => {
            accumulated += delta;
            setStreamingText(accumulated);
          },
          onDone: (evt) => {
            completed = true;
            const finalAssistant: AiChatMessageItem = {
              id: evt.message_id || `local-assistant-${Date.now()}`,
              session_id: sessionId!,
              role: 'assistant',
              content: accumulated,
              model_used: evt.model_used || null,
              created_at: new Date().toISOString(),
            };
            setMessages((prev) => [...prev, finalAssistant]);
            setStreamingText('');
            setQuota((prev) =>
              prev
                ? {
                    ...prev,
                    used_today: prev.used_today + 1,
                    remaining_today: prev.is_unlimited
                      ? prev.daily_limit
                      : evt.remaining_today,
                  }
                : prev
            );
            // Refresh session ordering/title silently
            void fetchAiChatSessions().then((fresh) => setSessions(fresh)).catch(() => {});
          },
          onError: (detail) => {
            streamFailed = true;
            accumulated = '';
            setStreamingText('');
            const cleanDetail = detail && !detail.includes("{'error'") ? detail : t('aiChat.busyError');
            setErrorMsg(cleanDetail);
            setLastFailedPrompt(content);
            setLastFailedUserMsgId(optimisticUserMsg.id);
            pushToast(cleanDetail, 'error');
          },
        },
        controller.signal
      );

      if (!completed && !streamFailed && accumulated.trim()) {
        setMessages((prev) => [
          ...prev,
          {
            id: `local-assistant-${Date.now()}`,
            session_id: sessionId!,
            role: 'assistant',
            content: accumulated,
            model_used: null,
            created_at: new Date().toISOString(),
          },
        ]);
        setStreamingText('');
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        if (accumulated.trim()) {
          setMessages((prev) => [
            ...prev,
            {
              id: `local-aborted-${Date.now()}`,
              session_id: sessionId!,
              role: 'assistant',
              content: accumulated,
              model_used: null,
              created_at: new Date().toISOString(),
            },
          ]);
        }
        setStreamingText('');
      } else {
        streamFailed = true;
        accumulated = '';
        setStreamingText('');
        const rawMsg = err instanceof ApiError ? err.detail : t('aiChat.busyError');
        const cleanMsg = rawMsg && !rawMsg.includes("{'error'") ? rawMsg : t('aiChat.busyError');
        setErrorMsg(cleanMsg);
        setLastFailedPrompt(content);
        setLastFailedUserMsgId(optimisticUserMsg.id);
        pushToast(cleanMsg, 'error');
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const handleRetryLastMessage = () => {
    if (!lastFailedPrompt || streaming) return;
    void handleSend(lastFailedPrompt, lastFailedUserMsgId);
  };

  const handleStopStreaming = () => {
    abortRef.current?.abort();
  };

  const handleCopyMessage = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const quickPrompts = useMemo(() => {
    if (activeBookMeta) {
      return [
        t('aiChat.chip.book.summary'),
        t('aiChat.chip.book.themes'),
        t('aiChat.chip.book.quiz'),
        t('aiChat.chip.book.compare'),
      ];
    }
    return [
      t('aiChat.chip.general.nextBook'),
      t('aiChat.chip.general.compareTwo'),
      t('aiChat.chip.general.notesSummary'),
    ];
  }, [activeBookMeta, t]);

  const isSpoilerProtected =
    activeBookMeta !== null &&
    activeBookMeta.status === 'reading' &&
    activeBookMeta.totalPages > 0 &&
    activeBookMeta.currentPage < activeBookMeta.totalPages;

  const isFullAnalysis =
    activeBookMeta !== null && activeBookMeta.status === 'completed';

  return (
    <section
      aria-label={t('aiChat.title')}
      className="flex flex-col lg:flex-row gap-4 min-h-[calc(100vh-11rem)] max-h-[calc(100vh-9rem)]"
    >
      {/* Left Collapsible Sessions Sidebar */}
      {sidebarOpen && (
        <aside className="w-full lg:w-72 xl:w-80 shrink-0 flex flex-col rounded-2xl border border-line bg-surface overflow-hidden max-h-[42vh] lg:max-h-none">
          <div className="p-3.5 border-b border-line space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <MessageSquare className="h-4 w-4 text-accent shrink-0" />
                <span className="font-serif text-base font-bold text-primary truncate">
                  {t('aiChat.title')}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleCreateNewSession()}
                disabled={streaming}
                className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3 py-2 text-xs font-semibold text-stone-950 transition hover:bg-accentHover disabled:opacity-50 min-h-[36px]"
              >
                <Plus className="h-3.5 w-3.5" />
                {t('aiChat.newChatBtn')}
              </button>
            </div>

            {/* Book Context Selector */}
            <div>
              <label
                htmlFor="ai-chat-book-select"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted mb-1.5"
              >
                {t('aiChat.contextLabel')}
              </label>
              <select
                id="ai-chat-book-select"
                value={effectiveBookId ?? ''}
                onChange={(e) => void handleContextSelectChange(e.target.value)}
                disabled={streaming}
                className="w-full rounded-xl border border-line bg-elevated px-3 py-2 text-base sm:text-xs font-medium text-primary focus:border-accent focus:outline-none"
              >
                <option value="">{t('aiChat.generalOption')}</option>
                {catalogShelfBooks.map((b) => (
                  <option key={b.bookId} value={b.bookId}>
                    {b.title} — {b.author}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Saved Sessions List */}
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
            <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted">
              {t('aiChat.sessionsTitle')}
            </p>
            {sessionsLoading ? (
              <div className="flex items-center gap-2 px-3 py-4 text-xs text-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                <span>{t('aiChat.loadingSessions')}</span>
              </div>
            ) : sessions.length === 0 ? (
              <p className="px-3 py-4 text-xs text-muted leading-relaxed">
                {t('aiChat.sessionsEmpty')}
              </p>
            ) : (
              sessions.map((sess) => {
                const isActive = sess.id === activeSessionId;
                return (
                  <div
                    key={sess.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (!streaming) {
                        setActiveSessionId(sess.id);
                        setSelectedBookId(sess.book_id ?? '');
                      }
                    }}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && !streaming) {
                        e.preventDefault();
                        setActiveSessionId(sess.id);
                        setSelectedBookId(sess.book_id ?? '');
                      }
                    }}
                    className={`group flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left transition cursor-pointer ${
                      isActive
                        ? 'bg-accent/15 border border-accent/30 text-primary'
                        : 'border border-transparent text-muted hover:bg-elevated hover:text-primary'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {sess.book_id ? (
                        <BookOpen className="h-3.5 w-3.5 shrink-0 text-accent" />
                      ) : (
                        <Library className="h-3.5 w-3.5 shrink-0 text-muted" />
                      )}
                      <span className="text-xs font-medium truncate">{sess.title}</span>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => void handleDeleteSession(sess.id, e)}
                      aria-label={t('aiChat.deleteSessionAria')}
                      className="rounded-lg p-1.5 text-muted opacity-70 transition hover:bg-red-500/15 hover:text-red-400 hover:opacity-100 shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* Main Chat Workspace */}
      <div className="flex-1 min-w-0 flex flex-col rounded-2xl border border-line bg-surface overflow-hidden">
        {/* Active Chat Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 sm:px-5 py-3.5 bg-elevated/40">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label={t('aiChat.toggleSidebarAria')}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line bg-surface text-muted transition hover:border-accent hover:text-primary"
            >
              {sidebarOpen ? (
                <PanelLeftClose className="h-4 w-4" />
              ) : (
                <PanelLeft className="h-4 w-4" />
              )}
            </button>

            {activeBookMeta ? (
              <div className="flex items-center gap-3 min-w-0">
                {activeBookMeta.coverUrl ? (
                  <img
                    src={activeBookMeta.coverUrl}
                    alt={activeBookMeta.title}
                    className="h-11 w-8 shrink-0 rounded-md object-cover border border-line shadow-sm"
                  />
                ) : (
                  <div className="flex h-11 w-8 shrink-0 items-center justify-center rounded-md border border-accent/30 bg-accent/10 text-accent">
                    <BookOpen className="h-4 w-4" />
                  </div>
                )}
                <div className="min-w-0">
                  <h2 className="font-serif text-base sm:text-lg font-bold text-primary truncate leading-tight">
                    {activeBookMeta.title}
                  </h2>
                  <p className="text-xs text-muted truncate">{activeBookMeta.author}</p>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 text-accent">
                  <Library className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold uppercase tracking-widest text-accent">
                    {t('aiChat.kicker')}
                  </p>
                  <h2 className="font-serif text-base sm:text-lg font-bold text-primary truncate leading-tight">
                    {t('aiChat.generalOption')}
                  </h2>
                </div>
              </div>
            )}
          </div>

          {/* Spoiler Status & Quota Badges */}
          <div className="flex flex-wrap items-center gap-2">
            {isSpoilerProtected && activeBookMeta ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-600 dark:text-emerald-300 tabular-nums">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                {t('aiChat.spoilerActive', {
                  current: activeBookMeta.currentPage,
                  total: activeBookMeta.totalPages,
                })}
              </span>
            ) : isFullAnalysis ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/40 bg-accent/15 px-3 py-1 text-xs font-semibold text-accent">
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                {t('aiChat.fullAnalysisMode')}
              </span>
            ) : activeBookMeta ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-300">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                {t('aiChat.cautionModeBadge')}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1 text-xs font-medium text-muted">
                <Library className="h-3.5 w-3.5 shrink-0 text-accent" />
                {t('aiChat.generalModeBadge')}
              </span>
            )}

            {quota && (
              <span className="inline-flex items-center rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] font-semibold text-muted tabular-nums">
                {quota.is_unlimited
                  ? t('aiChat.quotaUnlimited')
                  : t('aiChat.quotaRemaining', {
                      remaining: quota.remaining_today,
                      limit: quota.daily_limit,
                    })}
              </span>
            )}
          </div>
        </header>

        {/* Messages Feed */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-4">
          {messagesLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-accent" />
              <span>{t('aiChat.loadingMessages')}</span>
            </div>
          ) : messages.length === 0 && !streaming ? (
            <div className="mx-auto max-w-xl py-8 text-center space-y-5">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-accent/30 bg-accent/15 text-accent">
                <Sparkles className="h-6 w-6" />
              </div>
              <div className="space-y-1.5">
                <h3 className="font-serif text-xl sm:text-2xl font-bold text-primary">
                  {activeBookMeta
                    ? t('aiChat.emptyBookTitle', { title: activeBookMeta.title })
                    : t('aiChat.emptyGeneralTitle')}
                </h3>
                <p className="text-sm text-muted leading-relaxed">
                  {activeBookMeta
                    ? t('aiChat.emptyBookSubtitle')
                    : t('aiChat.emptyGeneralSubtitle')}
                </p>
              </div>

              {/* Quick-start prompt chips */}
              <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                {quickPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void handleSend(prompt)}
                    className="rounded-xl border border-line bg-elevated/80 px-3.5 py-2 text-xs font-medium text-primary transition hover:border-accent hover:bg-accent/10 hover:text-accent text-left"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                return (
                  <div
                    key={msg.id}
                    className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[88%] sm:max-w-[78%] rounded-2xl px-4 py-3 text-sm ${
                        isUser
                          ? 'bg-accent text-stone-950 font-medium rounded-br-md shadow-sm'
                          : 'border border-line bg-elevated/75 text-primary rounded-bl-md'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3 mb-1">
                        <span
                          className={`text-[11px] font-semibold uppercase tracking-wider ${
                            isUser ? 'text-stone-900/70' : 'text-accent'
                          }`}
                        >
                          {isUser ? t('aiChat.userLabel') : t('aiChat.assistantLabel')}
                        </span>
                        {!isUser && (
                          <button
                            type="button"
                            onClick={() => void handleCopyMessage(msg.id, msg.content)}
                            aria-label={t('aiChat.copyAria')}
                            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted transition hover:bg-surface hover:text-primary"
                          >
                            {copiedId === msg.id ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-500" />
                                <span className="text-emerald-500">{t('aiChat.copiedLabel')}</span>
                              </>
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        )}
                      </div>

                      {isUser ? (
                        <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                      ) : (
                        renderMarkdownBlocks(msg.content)
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Live Streaming Assistant Bubble */}
              {streaming && (
                <div className="flex justify-start">
                  <div className="max-w-[88%] sm:max-w-[78%] rounded-2xl rounded-bl-md border border-accent/35 bg-elevated/80 px-4 py-3 text-sm text-primary">
                    <div className="flex items-center gap-2 mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-accent">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      <span>{t('aiChat.streamingStatus')}</span>
                    </div>
                    {streamingText ? (
                      <div className="space-y-1">
                        {renderMarkdownBlocks(streamingText)}
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 py-1">
                        <span className="h-2 w-2 rounded-full bg-accent/70 animate-pulse" />
                        <span className="h-2 w-2 rounded-full bg-accent/50 animate-pulse" />
                        <span className="h-2 w-2 rounded-full bg-accent/30 animate-pulse" />
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-400"
            >
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{errorMsg}</span>
              </div>
              {lastFailedPrompt && !streaming && (
                <button
                  type="button"
                  onClick={handleRetryLastMessage}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-400/40 bg-red-500/15 px-3 py-1.5 text-xs font-semibold text-red-200 transition hover:bg-red-500/25 shrink-0"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t('aiChat.retryBtn')}
                </button>
              )}
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Compact Quick Chips Bar when conversation already has messages */}
        {messages.length > 0 && !streaming && (
          <div className="flex items-center gap-1.5 overflow-x-auto border-t border-line/60 px-4 py-2 bg-elevated/25">
            {quickPrompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => void handleSend(prompt)}
                className="shrink-0 rounded-full border border-line bg-surface px-3 py-1 text-[11px] font-medium text-muted transition hover:border-accent hover:text-accent"
              >
                {prompt}
              </button>
            ))}
          </div>
        )}

        {/* Composer Footer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSend();
          }}
          className="border-t border-line bg-elevated/40 p-3 sm:p-4"
        >
          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={streaming}
              placeholder={t('aiChat.inputPlaceholder')}
              className="flex-1 resize-none rounded-xl border border-line bg-surface px-3.5 py-2.5 text-base sm:text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none disabled:opacity-60"
            />
            {streaming ? (
              <button
                type="button"
                onClick={handleStopStreaming}
                aria-label={t('aiChat.stopAria')}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-red-500/40 bg-red-500/15 text-red-400 transition hover:bg-red-500/25"
              >
                <Square className="h-4 w-4 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!inputText.trim()}
                aria-label={t('aiChat.sendAria')}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent text-stone-950 transition hover:bg-accentHover disabled:opacity-40"
              >
                <Send className="h-4 w-4" />
              </button>
            )}
          </div>
        </form>
      </div>
    </section>
  );
};
