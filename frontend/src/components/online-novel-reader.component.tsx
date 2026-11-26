import { Events } from "@wailsio/runtime";
import {
  AlertCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  ImageIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldAlertIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookshelfService,
  OnlineSourcesService,
  TranslationService,
  type Bookmark,
  type ChapterTranslationResult,
  type OnlineChapterContent,
  type OnlineNovelPlaylist,
  type PlaylistChapter,
} from "../../bindings/theia/internal/service";
import {
  DEFAULT_READING_APPEARANCE,
  getFontStack,
  useReadingAppearance,
} from "../hooks/use-reading-appearance";
import { useTranslationStatus } from "../hooks/use-translation-status";
import {
  applyDomSearchHighlights,
  clearDomSearchHighlights,
  findTextRangesInElement,
  scrollRangeIntoContainer,
} from "../utils/dom-search";
import { canUseDictionary } from "../utils/dictionary-eligibility";
import { useWebSearchEngine } from "../utils/web-search";
import type { Book } from "./bookshelf.types";
import { Button } from "./button.component";
import { Modal } from "./modal.component";
import type { ActiveReaderCommands } from "./reader-commands.types";
import {
  ReaderContextMenu,
  type ReaderContextMenuState,
} from "./reader-context-menu.component";
import { ReaderDictionaryModal } from "./reader-dictionary-modal.component";
import { ReaderFindBar } from "./reader-find-bar.component";
import {
  getReaderThemeClass,
  ReaderShell,
  readerShellIconButtonClass,
} from "./reader-shell.component";
import {
  ReaderTranslationControl,
  type TranslationDisplayMode,
} from "./reader-translation-control.component";
import styles from "./online-novel-reader.module.css";

const CHAPTER_BOOKMARK_PREFIX = "chapter:";

export interface OnlineNovelReaderProps {
  book: Book;
  initialChapterPath?: string;
  onBack?: () => void;
  onUpdateProgress?: (bookId: string, progress: number) => void;
  onRefreshCover?: (book: Book) => Promise<void> | void;
  translationRefreshKey?: number;
  onOpenTranslationSettings?: () => void;
  onRegisterReaderCommands?: (commands: ActiveReaderCommands | null) => void;
}

export function OnlineNovelReader({
  book,
  initialChapterPath,
  onBack,
  onUpdateProgress,
  onRefreshCover,
  translationRefreshKey = 0,
  onOpenTranslationSettings,
  onRegisterReaderCommands,
}: OnlineNovelReaderProps) {
  const paperRef = useRef<HTMLDivElement>(null);
  const proseRef = useRef<HTMLDivElement>(null);
  const onUpdateProgressRef = useRef(onUpdateProgress);
  onUpdateProgressRef.current = onUpdateProgress;
  const lastReportedPctRef = useRef<number | null>(null);
  const chapterSeqRef = useRef(0);

  // Playlist & chapter state
  const [playlist, setPlaylist] = useState<OnlineNovelPlaylist | null>(null);
  const [isLoadingPlaylist, setIsLoadingPlaylist] = useState(true);
  const [playlistError, setPlaylistError] = useState<string | null>(null);
  const [isRefreshingPlaylist, setIsRefreshingPlaylist] = useState(false);
  const [playlistActionError, setPlaylistActionError] = useState<string | null>(null);
  const [playlistNeedsAuth, setPlaylistNeedsAuth] = useState(false);

  const [activeChapterPath, setActiveChapterPath] = useState<string>("");
  const [chapterData, setChapterData] = useState<OnlineChapterContent | null>(null);
  const [isLoadingChapter, setIsLoadingChapter] = useState(false);
  const [refetchingChapterPath, setRefetchingChapterPath] = useState<string | null>(null);
  const [chapterError, setChapterError] = useState<{
    code: string;
    message: string;
    hint?: string;
  } | null>(null);

  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [isConfirmClearStubbedOpen, setIsConfirmClearStubbedOpen] = useState(false);
  const [isClearingStubbed, setIsClearingStubbed] = useState(false);
  const [isRefreshingCover, setIsRefreshingCover] = useState(false);
  const [coverStatusMsg, setCoverStatusMsg] = useState<string | null>(null);

  // Batch chapter caching state
  const [isBatchDialogOpen, setIsBatchDialogOpen] = useState(false);
  const [batchPreset, setBatchPreset] = useState<"next20" | "next50" | "all" | "custom">("next20");
  const [batchFromInput, setBatchFromInput] = useState("1");
  const [batchToInput, setBatchToInput] = useState("20");
  const [batchProgress, setBatchProgress] = useState<{
    active: boolean;
    done: number;
    total: number;
    cached: number;
    failed: number;
    error: string;
    needsAuth: boolean;
    cancelled: boolean;
  } | null>(null);
  const batchCancelRef = useRef(false);
  const lastBatchPathsRef = useRef<string[]>([]);

  // TOC filter & reading appearance
  const [tocFilter, setTocFilter] = useState("");
  const { appearance, setAppearance } = useReadingAppearance(book.id, "scrolled");
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  const webSearchEngine = useWebSearchEngine(translationRefreshKey);
  const [sidebarToggleSeq, setSidebarToggleSeq] = useState(0);
  const [isZenMode, setIsZenMode] = useState(false);
  const onRegisterReaderCommandsRef = useRef(onRegisterReaderCommands);
  onRegisterReaderCommandsRef.current = onRegisterReaderCommands;
  const openFindBarRef = useRef<(initialQuery?: string) => void>(() => {});

  // In-chapter find bar & text-selection context menu
  const [isFindOpen, setIsFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findMatchCase, setFindMatchCase] = useState(false);
  const [findMatchCount, setFindMatchCount] = useState(0);
  const [findActiveIndex, setFindActiveIndex] = useState(0);
  const [findFocusSeq, setFindFocusSeq] = useState(0);
  const findRangesRef = useRef<Range[]>([]);
  const [contextMenu, setContextMenu] = useState<ReaderContextMenuState | null>(null);
  const [dictionaryText, setDictionaryText] = useState<string | null>(null);
  const [pluginLang, setPluginLang] = useState<string>("");

  // Local chapter translation state
  const {
    status: translationStatus,
    languages: translationLanguages,
    isChecking: isCheckingTranslation,
    recheck: recheckTranslation,
  } = useTranslationStatus(translationRefreshKey);
  const [targetLang, setTargetLang] = useState("English");
  const targetLangInitRef = useRef(false);
  const [translationMode, setTranslationMode] = useState<TranslationDisplayMode>("original");
  const [translationResult, setTranslationResult] = useState<ChapterTranslationResult | null>(null);
  const [isTranslating, setIsTranslating] = useState(false);
  const [translationProgress, setTranslationProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [translationError, setTranslationError] = useState<string | null>(null);
  const [bookTranslationCount, setBookTranslationCount] = useState(0);
  const [isClearingTranslation, setIsClearingTranslation] = useState(false);
  const activeTranslatePathRef = useRef<string>("");

  const refreshBookTranslationCount = useCallback(async () => {
    try {
      const count = await TranslationService.CountBookTranslations(book.id);
      setBookTranslationCount(count ?? 0);
    } catch {
      // ignore count errors
    }
  }, [book.id]);

  useEffect(() => {
    void refreshBookTranslationCount();
  }, [refreshBookTranslationCount]);

  useEffect(() => {
    if (!targetLangInitRef.current && translationStatus?.config.targetLanguage) {
      targetLangInitRef.current = true;
      setTargetLang(translationStatus.config.targetLanguage);
    }
  }, [translationStatus]);

  // Subscribe to streaming paragraph translation progress
  useEffect(() => {
    let unsub: (() => void) | undefined;
    try {
      unsub = Events.On("translation:chapter-progress", (ev) => {
        const raw = Array.isArray(ev?.data) ? ev.data[0] : ev?.data;
        if (!raw || typeof raw !== "object") return;
        const p = raw as {
          bookId: string;
          sectionKey: string;
          targetLang: string;
          completed: number;
          total: number;
          done: boolean;
          cancelled: boolean;
          error: string;
        };
        if (p.bookId !== book.id || p.sectionKey !== activeTranslatePathRef.current) return;
        setTranslationProgress({ completed: p.completed, total: p.total });
        if (p.error) {
          setTranslationError(p.error);
        }
      });
    } catch {
      // ignore outside Wails runtime
    }
    return () => {
      unsub?.();
    };
  }, [book.id]);

  // Cancel active translation & check disk cache when active chapter or target language changes
  useEffect(() => {
    const prevPath = activeTranslatePathRef.current;
    if (prevPath && prevPath !== activeChapterPath) {
      void TranslationService.CancelChapterTranslation(book.id, prevPath).catch(() => {});
    }
    activeTranslatePathRef.current = activeChapterPath;
    setIsTranslating(false);
    setTranslationProgress(null);
    setTranslationError(null);
    setTranslationResult(null);

    if (!activeChapterPath) return;
    let cancelled = false;
    TranslationService.GetCachedChapterTranslation(book.id, activeChapterPath, targetLang)
      .then((cached) => {
        if (cancelled) return;
        if (cached && cached.cached && cached.translatedHtml) {
          setTranslationResult(cached);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [book.id, activeChapterPath, targetLang]);

  useEffect(() => {
    return () => {
      if (activeTranslatePathRef.current) {
        void TranslationService.CancelChapterTranslation(
          book.id,
          activeTranslatePathRef.current,
        ).catch(() => {});
      }
    };
  }, [book.id]);

  const handleTranslateChapter = useCallback(
    async (force: boolean) => {
      if (!activeChapterPath || !chapterData) return;
      if (
        !force &&
        translationResult &&
        translationResult.sectionKey === activeChapterPath &&
        translationResult.targetLang === targetLang &&
        translationResult.translatedHtml
      ) {
        if (translationMode === "original") {
          setTranslationMode("translated");
        }
        return;
      }

      setIsTranslating(true);
      setTranslationError(null);
      setTranslationProgress({ completed: 0, total: 0 });
      if (force) {
        setTranslationResult(null);
      }
      const startedPath = activeChapterPath;
      const startedLang = targetLang;

      try {
        const res = await TranslationService.TranslateOnlineChapter(
          book.id,
          startedPath,
          startedLang,
          force,
        );
        if (activeTranslatePathRef.current !== startedPath) return;
        if (res.errorCode || res.error) {
          setTranslationError(res.error || "Translation failed.");
          if (res.errorCode === "TRANSLATION_NOT_READY") {
            void recheckTranslation();
          }
          return;
        }
        if (res.cancelled) {
          return;
        }
        setTranslationResult(res);
        setTranslationMode((prev) => (prev === "original" ? "translated" : prev));
        void refreshBookTranslationCount();
      } catch (err) {
        if (activeTranslatePathRef.current !== startedPath) return;
        setTranslationError(err instanceof Error ? err.message : String(err));
      } finally {
        if (activeTranslatePathRef.current === startedPath) {
          setIsTranslating(false);
          setTranslationProgress(null);
        }
      }
    },
    [
      activeChapterPath,
      book.id,
      chapterData,
      recheckTranslation,
      refreshBookTranslationCount,
      targetLang,
      translationMode,
      translationResult,
    ],
  );

  const handleCancelTranslation = useCallback(() => {
    if (!activeChapterPath) return;
    void TranslationService.CancelChapterTranslation(book.id, activeChapterPath).catch(() => {});
  }, [activeChapterPath, book.id]);

  const handleClearCurrentTranslation = useCallback(async () => {
    if (!activeChapterPath || isTranslating || isClearingTranslation) return;
    setIsClearingTranslation(true);
    setTranslationError(null);
    try {
      await TranslationService.DeleteChapterTranslation(book.id, activeChapterPath, targetLang);
      setTranslationResult(null);
      setTranslationMode("original");
      await refreshBookTranslationCount();
    } catch (err) {
      setTranslationError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsClearingTranslation(false);
    }
  }, [
    activeChapterPath,
    book.id,
    isClearingTranslation,
    isTranslating,
    refreshBookTranslationCount,
    targetLang,
  ]);

  const handleClearAllTranslations = useCallback(async () => {
    if (isTranslating || isClearingTranslation) return;
    setIsClearingTranslation(true);
    setTranslationError(null);
    try {
      await TranslationService.DeleteAllBookTranslations(book.id);
      setTranslationResult(null);
      setTranslationMode("original");
      setBookTranslationCount(0);
    } catch (err) {
      setTranslationError(err instanceof Error ? err.message : String(err));
      await refreshBookTranslationCount();
    } finally {
      setIsClearingTranslation(false);
    }
  }, [book.id, isClearingTranslation, isTranslating, refreshBookTranslationCount]);

  // In-chapter DOM search (works seamlessly across Original / Translated / Bilingual)
  const openFindBar = useCallback((initialQuery?: string) => {
    setIsFindOpen(true);
    if (initialQuery !== undefined) {
      setFindQuery(initialQuery);
    }
    setFindFocusSeq((n) => n + 1);
  }, []);
  openFindBarRef.current = openFindBar;

  useEffect(() => {
    onRegisterReaderCommandsRef.current?.({
      isZenMode,
      toggleZenMode: () => setIsZenMode((v) => !v),
      toggleContentsSidebar: () => setSidebarToggleSeq((s) => s + 1),
      openFind: () => openFindBarRef.current(),
      increaseFontSize: () => {
        const cur = appearanceRef.current;
        setAppearance({ ...cur, fontSize: Math.min(28, cur.fontSize + 1) });
      },
      decreaseFontSize: () => {
        const cur = appearanceRef.current;
        setAppearance({ ...cur, fontSize: Math.max(13, cur.fontSize - 1) });
      },
      resetFontSize: () => {
        const cur = appearanceRef.current;
        setAppearance({ ...cur, fontSize: DEFAULT_READING_APPEARANCE.fontSize });
      },
    });
  }, [isZenMode, setAppearance]);

  useEffect(() => {
    return () => {
      onRegisterReaderCommandsRef.current?.(null);
    };
  }, []);

  const closeFindBar = useCallback(() => {
    setIsFindOpen(false);
    findRangesRef.current = [];
    setFindMatchCount(0);
    setFindActiveIndex(0);
    clearDomSearchHighlights();
  }, []);

  const stepFindMatch = useCallback((delta: number) => {
    const ranges = findRangesRef.current;
    if (ranges.length === 0) return;
    setFindActiveIndex((prev) => {
      const next = (prev + delta + ranges.length) % ranges.length;
      applyDomSearchHighlights(ranges, next);
      scrollRangeIntoContainer(ranges[next], paperRef.current);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!isFindOpen || !findQuery.trim()) {
      findRangesRef.current = [];
      setFindMatchCount(0);
      setFindActiveIndex(0);
      clearDomSearchHighlights();
      return;
    }

    const rafId = window.requestAnimationFrame(() => {
      const ranges = findTextRangesInElement(proseRef.current, findQuery, findMatchCase);
      findRangesRef.current = ranges;
      setFindMatchCount(ranges.length);
      setFindActiveIndex(0);
      applyDomSearchHighlights(ranges, 0);
      if (ranges.length > 0) {
        scrollRangeIntoContainer(ranges[0], paperRef.current);
      }
    });

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [
    isFindOpen,
    findQuery,
    findMatchCase,
    chapterData?.contentHtml,
    translationMode,
    translationResult?.translatedHtml,
    translationResult?.bilingualHtml,
  ]);

  useEffect(() => {
    return () => {
      clearDomSearchHighlights();
    };
  }, []);

  // Intercept Ctrl+F / Cmd+F to open the in-chapter find bar
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        const sel = window.getSelection()?.toString().trim() ?? "";
        const prefill = sel && sel.length <= 120 && !sel.includes("\n") ? sel : undefined;
        openFindBar(prefill);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [openFindBar]);

  // Resolve source plugin language (preferring playlist.pluginLang, falling back to cached/CLI lookup)
  useEffect(() => {
    const fromPlaylist = playlist?.pluginLang?.trim() ?? "";
    if (fromPlaylist) {
      setPluginLang(fromPlaylist);
      return;
    }
    const pluginId = playlist?.pluginId?.trim() ?? "";
    if (!pluginId) {
      setPluginLang("");
      return;
    }
    let cancelled = false;
    OnlineSourcesService.GetOnlinePluginLanguage(pluginId)
      .then((lang) => {
        if (!cancelled) setPluginLang(lang?.trim() ?? "");
      })
      .catch(() => {
        if (!cancelled) setPluginLang("");
      });
    return () => {
      cancelled = true;
    };
  }, [playlist?.pluginId, playlist?.pluginLang]);

  const handleProseContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const sel = window.getSelection()?.toString().trim() ?? "";
      if (!sel) return;
      e.preventDefault();
      const canDefine = canUseDictionary(
        translationMode,
        Boolean(translationResult?.translatedHtml),
        pluginLang,
      );
      setContextMenu({ x: e.clientX, y: e.clientY, selectedText: sel, canDefine });
    },
    [pluginLang, translationMode, translationResult?.translatedHtml],
  );

  // Bookmarks
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);

  useEffect(() => {
    let cancelled = false;
    BookshelfService.GetBookmarks(book.id)
      .then((list) => {
        if (!cancelled) setBookmarks(list ?? []);
      })
      .catch((err) => console.warn("Could not load bookmarks:", err));
    return () => {
      cancelled = true;
    };
  }, [book.id]);

  const chapters = playlist?.chapters ?? [];

  const activeChapterIndex = useMemo(() => {
    if (!activeChapterPath || chapters.length === 0) return -1;
    return chapters.findIndex((c) => c.path === activeChapterPath);
  }, [chapters, activeChapterPath]);

  const activePlaylistEntry: PlaylistChapter | null =
    activeChapterIndex >= 0 ? chapters[activeChapterIndex] : null;

  const openChapter = useCallback(
    async (chapterPath: string, forceRefetch = false, knownChapters?: PlaylistChapter[]) => {
      if (!chapterPath) return;
      const seq = ++chapterSeqRef.current;
      setActiveChapterPath(chapterPath);
      setChapterError(null);
      if (forceRefetch) {
        setRefetchingChapterPath(chapterPath);
      }
      if (!forceRefetch || chapterData?.path === chapterPath) {
        setIsLoadingChapter(true);
      }

      try {
        const res = await OnlineSourcesService.GetOnlineChapter(book.id, chapterPath, forceRefetch);
        if (chapterSeqRef.current !== seq) return;

        if (res.errorCode || res.error) {
          if (!res.cached) {
            setChapterData(null);
          }
          setChapterError({
            code: res.errorCode || "ERROR",
            message: res.error || "Failed to load chapter.",
            hint: res.hint,
          });
          // Sync playlist status (e.g. if marked STUBBED by CHAPTER_NOT_FOUND)
          OnlineSourcesService.GetOnlineNovelPlaylist(book.id)
            .then((fresh) => {
              if (chapterSeqRef.current === seq) setPlaylist(fresh);
            })
            .catch(() => {});
          return;
        }

        setChapterData(res);
        if (paperRef.current) {
          paperRef.current.scrollTop = 0;
        }

        // Refresh playlist stats/badges cleanly
        OnlineSourcesService.GetOnlineNovelPlaylist(book.id)
          .then((fresh) => {
            if (chapterSeqRef.current === seq) setPlaylist(fresh);
          })
          .catch(() => {});

        const list = knownChapters ?? chapters;
        const idx = list.findIndex((c) => c.path === chapterPath);
        if (idx >= 0 && list.length > 0 && onUpdateProgressRef.current) {
          const pct = Math.round(((idx + 1) / list.length) * 100);
          if (lastReportedPctRef.current !== pct) {
            lastReportedPctRef.current = pct;
            onUpdateProgressRef.current(book.id, pct);
          }
        }
      } catch (err) {
        if (chapterSeqRef.current !== seq) return;
        setChapterError({
          code: "ERROR",
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (chapterSeqRef.current === seq) {
          setIsLoadingChapter(false);
          setRefetchingChapterPath(null);
        }
      }
    },
    [book.id, chapters, chapterData?.path],
  );

  // Load playlist on mount or when book changes
  useEffect(() => {
    let cancelled = false;
    lastReportedPctRef.current = null;
    setIsLoadingPlaylist(true);
    setPlaylistError(null);
    setChapterData(null);
    setChapterError(null);

    OnlineSourcesService.GetOnlineNovelPlaylist(book.id)
      .then((pl) => {
        if (cancelled) return;
        setPlaylist(pl);
        setIsLoadingPlaylist(false);

        const list = pl.chapters ?? [];
        if (list.length === 0) return;

        let targetPath = "";
        if (initialChapterPath && list.some((c) => c.path === initialChapterPath)) {
          targetPath = initialChapterPath;
        } else if (pl.lastReadChapterPath && list.some((c) => c.path === pl.lastReadChapterPath)) {
          targetPath = pl.lastReadChapterPath;
        } else {
          const firstReadable = list.find((c) => !c.stubbed || c.cached) ?? list[0];
          targetPath = firstReadable?.path ?? "";
        }

        if (targetPath) {
          void openChapter(targetPath, false, list);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setPlaylistError(err instanceof Error ? err.message : String(err));
        setIsLoadingPlaylist(false);
      });

    return () => {
      cancelled = true;
      chapterSeqRef.current += 1;
      batchCancelRef.current = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, initialChapterPath]);

  const computeBatchTargetPaths = useCallback(
    (preset: "next20" | "next50" | "all" | "custom", fromRaw: string, toRaw: string): string[] => {
      if (chapters.length === 0) return [];
      const startFromActive = activeChapterIndex >= 0 ? activeChapterIndex : 0;
      if (preset === "next20" || preset === "next50") {
        const limit = preset === "next20" ? 20 : 50;
        const picked: string[] = [];
        for (let i = startFromActive; i < chapters.length && picked.length < limit; i++) {
          const ch = chapters[i];
          if (!ch.cached && !ch.stubbed) {
            picked.push(ch.path);
          }
        }
        return picked;
      }
      if (preset === "all") {
        return chapters.filter((ch) => !ch.cached && !ch.stubbed).map((ch) => ch.path);
      }
      const parsedFrom = Math.max(1, Math.min(chapters.length, Number.parseInt(fromRaw, 10) || 1));
      const parsedTo = Math.max(
        parsedFrom,
        Math.min(chapters.length, Number.parseInt(toRaw, 10) || chapters.length),
      );
      return chapters
        .slice(parsedFrom - 1, parsedTo)
        .filter((ch) => !ch.cached && !ch.stubbed)
        .map((ch) => ch.path);
    },
    [chapters, activeChapterIndex],
  );

  const previewBatchPaths = useMemo(
    () => computeBatchTargetPaths(batchPreset, batchFromInput, batchToInput),
    [computeBatchTargetPaths, batchPreset, batchFromInput, batchToInput],
  );

  const openBatchDialog = () => {
    const start1 = activeChapterIndex >= 0 ? activeChapterIndex + 1 : 1;
    const end1 = Math.min(chapters.length, start1 + 19);
    setBatchFromInput(String(start1));
    setBatchToInput(String(Math.max(start1, end1)));
    setIsBatchDialogOpen(true);
  };

  const runBatchCache = async (targetPaths: string[]) => {
    if (targetPaths.length === 0) return;
    setIsBatchDialogOpen(false);
    lastBatchPathsRef.current = targetPaths;
    batchCancelRef.current = false;

    const total = targetPaths.length;
    let done = 0;
    let cached = 0;
    let failed = 0;
    const chunkSize = 15;

    setBatchProgress({
      active: true,
      done: 0,
      total,
      cached: 0,
      failed: 0,
      error: "",
      needsAuth: false,
      cancelled: false,
    });

    for (let offset = 0; offset < targetPaths.length; offset += chunkSize) {
      if (batchCancelRef.current) {
        setBatchProgress({
          active: false,
          done,
          total,
          cached,
          failed,
          error: "",
          needsAuth: false,
          cancelled: true,
        });
        return;
      }

      const chunk = targetPaths.slice(offset, offset + chunkSize);
      try {
        const res = await OnlineSourcesService.CacheOnlineChaptersBatch(book.id, chunk);
        if (res.playlist) {
          setPlaylist(res.playlist);
        }
        cached += res.cachedCount;
        failed += res.failedCount;
        done = Math.min(total, offset + chunk.length);

        if (res.errorCode || res.error) {
          setBatchProgress({
            active: false,
            done,
            total,
            cached,
            failed,
            error: res.error || res.errorCode,
            needsAuth: res.errorCode === "NEEDS_AUTH",
            cancelled: false,
          });
          return;
        }

        setBatchProgress({
          active: done < total,
          done,
          total,
          cached,
          failed,
          error: "",
          needsAuth: false,
          cancelled: false,
        });
      } catch (err) {
        setBatchProgress({
          active: false,
          done,
          total,
          cached,
          failed,
          error: err instanceof Error ? err.message : String(err),
          needsAuth: false,
          cancelled: false,
        });
        return;
      }
    }
  };

  const handleRefreshPlaylist = async () => {
    if (isRefreshingPlaylist) return;
    setIsRefreshingPlaylist(true);
    setPlaylistActionError(null);
    setPlaylistNeedsAuth(false);
    try {
      const updated = await OnlineSourcesService.RefreshOnlineNovelPlaylist(book.id);
      if (updated.errorCode || updated.error) {
        setPlaylistActionError(updated.error || "Failed to refresh chapter list.");
        setPlaylistNeedsAuth(updated.errorCode === "NEEDS_AUTH");
        return;
      }
      setPlaylist(updated);
    } catch (err) {
      setPlaylistActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRefreshingPlaylist(false);
    }
  };

  const handleConfirmClearStubbed = async () => {
    if (isClearingStubbed) return;
    setIsClearingStubbed(true);
    try {
      const res = await OnlineSourcesService.ClearCachedStubbedChapters(book.id);
      setPlaylist(res.playlist);
      // If currently viewing a stubbed chapter whose cache was just cleared, clear the rendered body
      if (chapterData && chapterData.path === activeChapterPath) {
        const updatedEntry = res.playlist.chapters?.find((c) => c.path === activeChapterPath);
        if (updatedEntry && updatedEntry.stubbed && !updatedEntry.cached) {
          setChapterData(null);
          setChapterError({
            code: "CHAPTER_STUBBED",
            message: "Local cache for this stubbed chapter was cleared.",
          });
        }
      }
      setIsConfirmClearStubbedOpen(false);
    } catch (err) {
      setPlaylistActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsClearingStubbed(false);
    }
  };

  const handleAuthenticateAndRetry = async (retryFn: () => void) => {
    const pluginId = playlist?.pluginId;
    if (!pluginId || isAuthenticating) return;
    setIsAuthenticating(true);
    try {
      const res = await OnlineSourcesService.AuthenticateOnlinePlugin(pluginId);
      if (res.success) {
        retryFn();
      } else {
        setPlaylistActionError(res.error || "Browser verification did not complete.");
      }
    } catch (err) {
      setPlaylistActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleRefreshCoverClick = async () => {
    if (!onRefreshCover || isRefreshingCover) return;
    setIsRefreshingCover(true);
    setCoverStatusMsg(null);
    try {
      await onRefreshCover(book);
      setCoverStatusMsg("Cover updated");
      window.setTimeout(() => setCoverStatusMsg(null), 2500);
    } catch (err) {
      setCoverStatusMsg(err instanceof Error ? err.message : "Failed to refresh cover");
    } finally {
      setIsRefreshingCover(false);
    }
  };

  const handlePrevChapter = useCallback(() => {
    if (activeChapterIndex > 0) {
      const prev = chapters[activeChapterIndex - 1];
      if (prev) void openChapter(prev.path);
    }
  }, [activeChapterIndex, chapters, openChapter]);

  const handleNextChapter = useCallback(() => {
    if (activeChapterIndex >= 0 && activeChapterIndex < chapters.length - 1) {
      const next = chapters[activeChapterIndex + 1];
      if (next) void openChapter(next.path);
    }
  }, [activeChapterIndex, chapters, openChapter]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "h") {
        e.preventDefault();
        handlePrevChapter();
      } else if (e.key === "ArrowRight" || e.key === "l") {
        e.preventDefault();
        handleNextChapter();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handlePrevChapter, handleNextChapter]);

  const activeBookmarkCfi = activeChapterPath ? `${CHAPTER_BOOKMARK_PREFIX}${activeChapterPath}` : "";
  const activeBookmark = bookmarks.find((b) => b.cfi === activeBookmarkCfi) ?? null;

  const handleToggleBookmark = async () => {
    if (!activeBookmarkCfi) return;
    if (activeBookmark) {
      try {
        await BookshelfService.DeleteBookmark(activeBookmark.id);
        setBookmarks((prev) => prev.filter((b) => b.id !== activeBookmark.id));
      } catch (err) {
        console.warn("Could not delete bookmark:", err);
      }
      return;
    }
    const pct =
      chapters.length > 0 && activeChapterIndex >= 0
        ? Math.round(((activeChapterIndex + 1) / chapters.length) * 100)
        : 0;
    try {
      const saved = await BookshelfService.AddBookmark({
        id: "",
        bookId: book.id,
        cfi: activeBookmarkCfi,
        chapterTitle: activePlaylistEntry?.name || chapterData?.name || book.title,
        percentage: pct,
        createdAt: Date.now(),
      });
      if (saved) setBookmarks((prev) => [saved, ...prev]);
    } catch (err) {
      console.warn("Could not save bookmark:", err);
    }
  };

  const filteredChapters = useMemo(() => {
    const q = tocFilter.trim().toLowerCase();
    if (!q) return chapters;
    return chapters.filter((ch) => ch.name.toLowerCase().includes(q));
  }, [chapters, tocFilter]);

  const resolvedFontStack = getFontStack(appearance.fontFamily);
  const themeClass = getReaderThemeClass(appearance.theme);

  const progressPct =
    chapters.length > 0 && activeChapterIndex >= 0
      ? Math.round(((activeChapterIndex + 1) / chapters.length) * 100)
      : book.progress ?? 0;

  const contentsPanel = (
    <>
      <div className={styles.SidebarToolbar}>
        <button
          type="button"
          className={styles.ToolbarBtn}
          onClick={() => void handleRefreshPlaylist()}
          disabled={isRefreshingPlaylist || isLoadingPlaylist}
          title="Refetch entire chapter list from source"
        >
          <RefreshCwIcon size={12} className={isRefreshingPlaylist ? "theia-spin" : undefined} />
          <span>{isRefreshingPlaylist ? "Refreshing…" : "Refresh List"}</span>
        </button>

        <button
          type="button"
          className={styles.ToolbarBtn}
          onClick={openBatchDialog}
          disabled={
            isLoadingPlaylist || chapters.length === 0 || Boolean(batchProgress?.active)
          }
          title="Pre-cache chapters for offline reading"
        >
          <DownloadIcon size={12} />
          <span>Download</span>
        </button>

        {(playlist?.cachedStubbedCount ?? 0) > 0 && (
          <button
            type="button"
            className={`${styles.ToolbarBtn} ${styles.ToolbarBtnDanger}`}
            onClick={() => setIsConfirmClearStubbedOpen(true)}
            disabled={isClearingStubbed}
            title="Delete locally cached JSON files for stubbed chapters"
          >
            <Trash2Icon size={12} />
            <span>Clear Stubbed ({playlist?.cachedStubbedCount})</span>
          </button>
        )}
      </div>

      {batchProgress && (
        <div className={styles.BatchProgressBanner}>
          <div className={styles.BatchProgressHeader}>
            <span className={styles.BatchProgressText}>
              {batchProgress.active
                ? `Caching ${batchProgress.done} / ${batchProgress.total}…`
                : batchProgress.error
                  ? batchProgress.error
                  : batchProgress.cancelled
                    ? `Stopped (${batchProgress.cached} cached)`
                    : `Cached ${batchProgress.cached} chapter${batchProgress.cached === 1 ? "" : "s"}${batchProgress.failed > 0 ? ` (${batchProgress.failed} failed)` : ""}`}
            </span>
            <div className={styles.BatchProgressActions}>
              {batchProgress.active ? (
                <button
                  type="button"
                  className={styles.BatchTinyBtn}
                  onClick={() => {
                    batchCancelRef.current = true;
                  }}
                  title="Stop downloading"
                >
                  <SquareIcon size={10} />
                  <span>Stop</span>
                </button>
              ) : (
                <>
                  {batchProgress.needsAuth && playlist?.pluginId && (
                    <button
                      type="button"
                      className={styles.BatchTinyBtn}
                      disabled={isAuthenticating}
                      onClick={() =>
                        void handleAuthenticateAndRetry(() => {
                          const remaining = lastBatchPathsRef.current;
                          if (remaining.length > 0) void runBatchCache(remaining);
                        })
                      }
                    >
                      Verify
                    </button>
                  )}
                  <button
                    type="button"
                    className={styles.BatchDismissBtn}
                    onClick={() => setBatchProgress(null)}
                    aria-label="Dismiss download status"
                  >
                    <XIcon size={12} />
                  </button>
                </>
              )}
            </div>
          </div>
          {batchProgress.active && batchProgress.total > 0 && (
            <div className={styles.BatchProgressTrack}>
              <div
                className={styles.BatchProgressFill}
                style={{
                  width: `${Math.round((batchProgress.done / batchProgress.total) * 100)}%`,
                }}
              />
            </div>
          )}
        </div>
      )}

      {playlistActionError && (
        <div className={styles.PlaylistErrorBar}>
          <span className={styles.PlaylistErrorText}>{playlistActionError}</span>
          {playlistNeedsAuth && (
            <button
              type="button"
              className={styles.ToolbarBtn}
              disabled={isAuthenticating}
              onClick={() => void handleAuthenticateAndRetry(() => void handleRefreshPlaylist())}
            >
              Verify
            </button>
          )}
        </div>
      )}

      {playlist && (
        <div className={styles.SidebarStats}>
          <span>{playlist.cachedCount} cached</span>
          <span>{playlist.stubbedCount} stubbed</span>
        </div>
      )}

      <div className={styles.SidebarFilter}>
        <input
          type="search"
          className={styles.SidebarFilterInput}
          placeholder="Filter chapters…"
          value={tocFilter}
          onChange={(e) => setTocFilter(e.target.value)}
        />
      </div>

      <div className={styles.SidebarContent}>
        {filteredChapters.length > 0 ? (
          filteredChapters.map((ch, idx) => {
            const isActive = ch.path === activeChapterPath;
            const isRefetchingThis = refetchingChapterPath === ch.path;
            return (
              <div
                key={`${ch.path}-${idx}`}
                className={`${styles.TocItemRow} ${isActive ? styles.TocItemActive : ""}`}
              >
                <button
                  type="button"
                  className={styles.TocSelectBtn}
                  onClick={() => void openChapter(ch.path)}
                  title={ch.name}
                >
                  <span className={styles.TocChapterTitle}>{ch.name}</span>
                  <span className={styles.TocBadges}>
                    {ch.cached ? (
                      <>
                        <span
                          className={styles.BadgeCached}
                          title={
                            ch.stubbed ? "Cached locally (stubbed on source)" : "Cached locally"
                          }
                        >
                          CACHED
                        </span>
                        {ch.stubbed && (
                          <span
                            className={styles.BadgeStubNote}
                            title="Removed from source; reading from local cache"
                          >
                            STUB
                          </span>
                        )}
                      </>
                    ) : ch.stubbed ? (
                      <span
                        className={styles.BadgeStubbed}
                        title="Removed from source and not cached locally"
                      >
                        STUBBED
                      </span>
                    ) : null}
                  </span>
                </button>

                <button
                  type="button"
                  className={styles.ChapterRefetchBtn}
                  disabled={isRefetchingThis || isLoadingChapter}
                  onClick={(e) => {
                    e.stopPropagation();
                    void openChapter(ch.path, true);
                  }}
                  title={`Refetch "${ch.name}"`}
                  aria-label={`Refetch ${ch.name}`}
                >
                  <RefreshCwIcon size={12} className={isRefetchingThis ? "theia-spin" : undefined} />
                </button>
              </div>
            );
          })
        ) : (
          <p className={styles.EmptyTocText}>
            {tocFilter ? "No chapters match your filter." : "No chapters in playlist."}
          </p>
        )}
      </div>
    </>
  );

  const detailsPanel = (
    <>
      <p>
        <strong>Title:</strong> {playlist?.title || book.title}
      </p>
      <p>
        <strong>Author:</strong> {playlist?.author || book.author || "Unknown"}
      </p>
      {playlist?.pluginId && (
        <p>
          <strong>Source Plugin:</strong> {playlist.pluginId}
        </p>
      )}
      <p>
        <strong>Chapters:</strong> {chapters.length} ({playlist?.cachedCount ?? 0} cached,{" "}
        {playlist?.stubbedCount ?? 0} stubbed)
      </p>
      {playlist?.lastSyncedAt ? (
        <p>
          <strong>Last Synced:</strong> {new Date(playlist.lastSyncedAt).toLocaleString()}
        </p>
      ) : null}
      {onRefreshCover && (
        <div className={styles.DetailsActionGroup}>
          <Button
            variant="secondary"
            disabled={isRefreshingCover}
            onClick={() => void handleRefreshCoverClick()}
          >
            <ImageIcon size={14} className={isRefreshingCover ? "theia-spin" : undefined} />
            <span>{isRefreshingCover ? "Refreshing Cover…" : "Refresh Cover from Source"}</span>
          </Button>
          {coverStatusMsg && (
            <span className={styles.CoverStatusMsg}>{coverStatusMsg}</span>
          )}
        </div>
      )}
    </>
  );

  return (
    <ReaderShell
      title={playlist?.title || book.title}
      author={playlist?.author || book.author}
      chapterLabel={activePlaylistEntry?.name || chapterData?.name}
      onBack={onBack}
      appearance={appearance}
      onAppearanceChange={setAppearance}
      sidebarWidth={320}
      sidebarToggleSeq={sidebarToggleSeq}
      zenMode={isZenMode}
      onZenModeChange={setIsZenMode}
      selectableStage
      headerExtraActions={
        <>
          <button
            type="button"
            className={`${readerShellIconButtonClass}`}
            disabled={!chapterData || isLoadingChapter}
            onClick={() => openFindBar()}
            title="Find in Chapter (Ctrl+F)"
            aria-label="Find in chapter"
          >
            <SearchIcon size={17} />
          </button>
          <ReaderTranslationControl
            theme={appearance.theme}
            status={translationStatus}
            isCheckingStatus={isCheckingTranslation}
            languages={translationLanguages}
            targetLang={targetLang}
            onTargetLangChange={setTargetLang}
            displayMode={translationMode}
            onDisplayModeChange={setTranslationMode}
            isTranslating={isTranslating}
            progress={translationProgress}
            hasTranslation={Boolean(translationResult?.translatedHtml)}
            isCached={Boolean(translationResult?.cached)}
            bookTranslationCount={bookTranslationCount}
            isClearing={isClearingTranslation}
            error={translationError}
            disabled={!chapterData || isLoadingChapter}
            onTranslate={(force) => void handleTranslateChapter(force)}
            onCancel={handleCancelTranslation}
            onClearCurrent={handleClearCurrentTranslation}
            onClearAll={handleClearAllTranslations}
            onRecheck={() => void recheckTranslation()}
            onOpenSettings={onOpenTranslationSettings}
          />
          {activeChapterPath && (
            <button
              type="button"
              className={readerShellIconButtonClass}
              disabled={isLoadingChapter || refetchingChapterPath === activeChapterPath}
              onClick={() => void openChapter(activeChapterPath, true)}
              title="Refetch current chapter from source"
              aria-label="Refetch current chapter"
            >
              <RefreshCwIcon
                size={17}
                className={refetchingChapterPath === activeChapterPath ? "theia-spin" : undefined}
              />
            </button>
          )}
          {onRefreshCover && (
            <button
              type="button"
              className={readerShellIconButtonClass}
              disabled={isRefreshingCover}
              onClick={() => void handleRefreshCoverClick()}
              title={coverStatusMsg || "Refresh cover from source"}
              aria-label="Refresh cover from source"
            >
              <ImageIcon size={17} className={isRefreshingCover ? "theia-spin" : undefined} />
            </button>
          )}
        </>
      }
      isBookmarked={Boolean(activeBookmark)}
      bookmarkDisabled={!activeChapterPath}
      bookmarkTitle={activeBookmark ? "Remove Chapter Bookmark" : "Bookmark Current Chapter"}
      onToggleBookmark={() => void handleToggleBookmark()}
      contentsTabLabel={`Contents (${chapters.length})`}
      contentsPanel={contentsPanel}
      bookmarks={bookmarks}
      bookmarksEmptyText="No bookmarks yet. Click the bookmark icon in the top bar to save your current chapter."
      onSelectBookmark={(bm) => {
        const full = bookmarks.find((b) => b.id === bm.id);
        if (full && full.cfi.startsWith(CHAPTER_BOOKMARK_PREFIX)) {
          const targetPath = full.cfi.slice(CHAPTER_BOOKMARK_PREFIX.length);
          void openChapter(targetPath);
        }
      }}
      detailsPanel={detailsPanel}
      onPrev={handlePrevChapter}
      onNext={handleNextChapter}
      prevDisabled={activeChapterIndex <= 0}
      nextDisabled={activeChapterIndex < 0 || activeChapterIndex >= chapters.length - 1}
      prevTitle="Previous Chapter (Left Arrow)"
      nextTitle="Next Chapter (Right Arrow)"
      scrubberMin={0}
      scrubberMax={Math.max(0, chapters.length - 1)}
      scrubberStep={1}
      scrubberValue={Math.max(0, activeChapterIndex)}
      scrubberDisabled={chapters.length <= 1}
      onScrubberChange={(val) => {
        if (chapters[val]) {
          void openChapter(chapters[val].path);
        }
      }}
      progressPercent={progressPct}
      locationLabel={
        chapters.length > 0 && activeChapterIndex >= 0
          ? `Ch ${activeChapterIndex + 1} / ${chapters.length}`
          : undefined
      }
      afterShell={
        <>
          {/* ── Batch Chapter Pre-Caching Dialog ── */}
          <Modal
            size="sm"
            open={isBatchDialogOpen}
            onOpenChange={setIsBatchDialogOpen}
            title="Download Chapters for Offline Reading"
            closeLabel="Close download dialog"
            popupClassName={`${styles.ReaderModalPopup} ${themeClass}`}
            footer={
              <>
                <Button variant="secondary" onClick={() => setIsBatchDialogOpen(false)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  disabled={previewBatchPaths.length === 0}
                  onClick={() => void runBatchCache(previewBatchPaths)}
                >
                  <DownloadIcon size={14} />
                  <span>Download ({previewBatchPaths.length})</span>
                </Button>
              </>
            }
          >
            <div className={styles.BatchPresetGrid}>
              {(
                [
                  { id: "next20", label: "Next 20 uncached" },
                  { id: "next50", label: "Next 50 uncached" },
                  { id: "all", label: "All uncached" },
                  { id: "custom", label: "Custom range" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`${styles.BatchPresetBtn} ${
                    batchPreset === opt.id ? styles.BatchPresetBtnActive : ""
                  }`}
                  onClick={() => setBatchPreset(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {batchPreset === "custom" && (
              <div className={styles.BatchRangeRow}>
                <label className={styles.BatchRangeField}>
                  <span>From chapter</span>
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, chapters.length)}
                    className={styles.BatchRangeInput}
                    value={batchFromInput}
                    onChange={(e) => setBatchFromInput(e.target.value)}
                  />
                </label>
                <label className={styles.BatchRangeField}>
                  <span>To chapter</span>
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, chapters.length)}
                    className={styles.BatchRangeInput}
                    value={batchToInput}
                    onChange={(e) => setBatchToInput(e.target.value)}
                  />
                </label>
              </div>
            )}

            <p className={styles.BatchSummaryText}>
              {previewBatchPaths.length > 0
                ? `${previewBatchPaths.length} uncached chapter${previewBatchPaths.length === 1 ? "" : "s"} will be saved locally.`
                : "All chapters in this selection are already cached or stubbed."}
            </p>
          </Modal>

          {/* ── Clear Locally Cached Stubbed Chapters Confirmation Dialog ── */}
          <Modal
            variant="alert"
            size="sm"
            open={isConfirmClearStubbedOpen}
            onOpenChange={(open) => {
              if (!open) setIsConfirmClearStubbedOpen(false);
            }}
            title="Clear Cached Stubbed Chapters"
            closeLabel="Close confirmation dialog"
            closeDisabled={isClearingStubbed}
            popupClassName={`${styles.ReaderModalPopup} ${themeClass}`}
            description={
              <>
                Delete locally cached JSON files for{" "}
                <strong>{playlist?.cachedStubbedCount ?? 0}</strong> stubbed chapter(s)? Those
                chapters were removed from the source and will no longer be readable offline once
                cleared. Normal cached chapters will not be affected.
              </>
            }
            footer={
              <>
                <Button
                  variant="secondary"
                  disabled={isClearingStubbed}
                  onClick={() => setIsConfirmClearStubbedOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  disabled={isClearingStubbed}
                  onClick={() => void handleConfirmClearStubbed()}
                >
                  <Trash2Icon size={14} />
                  <span>{isClearingStubbed ? "Clearing…" : "Clear Cached Stubs"}</span>
                </Button>
              </>
            }
          />

          <ReaderContextMenu
            menu={contextMenu}
            theme={appearance.theme}
            findLabel="Find in Chapter"
            searchEngine={webSearchEngine}
            onFind={(text) => openFindBar(text)}
            onDefine={(text) => setDictionaryText(text)}
            onClose={() => setContextMenu(null)}
          />

          <ReaderDictionaryModal
            text={dictionaryText}
            theme={appearance.theme}
            searchEngine={webSearchEngine}
            onClose={() => setDictionaryText(null)}
          />
        </>
      }
    >
      <ReaderFindBar
        open={isFindOpen && Boolean(chapterData)}
        query={findQuery}
        onQueryChange={setFindQuery}
        matchCase={findMatchCase}
        onMatchCaseChange={setFindMatchCase}
        matchCount={findMatchCount}
        activeIndex={findActiveIndex}
        onPrev={() => stepFindMatch(-1)}
        onNext={() => stepFindMatch(1)}
        onClose={closeFindBar}
        focusSeq={findFocusSeq}
        placeholder="Find in chapter…"
      />
      {isLoadingPlaylist ? (
        <div className={styles.StateCard}>
          <LoaderCircleIcon size={30} className="theia-spin" />
          <h3 className={styles.StateTitle}>Loading chapter playlist…</h3>
        </div>
      ) : playlistError ? (
        <div className={styles.StateCard}>
          <AlertCircleIcon size={30} color="#ba1a1a" />
          <h3 className={styles.StateTitle}>Could not load novel playlist</h3>
          <p className={styles.StateMessage}>{playlistError}</p>
        </div>
      ) : chapters.length === 0 ? (
        <div className={styles.StateCard}>
          <AlertCircleIcon size={30} />
          <h3 className={styles.StateTitle}>No chapters in playlist</h3>
          <p className={styles.StateMessage}>
            Refresh the chapter list from the source to fetch available chapters.
          </p>
          <Button
            variant="primary"
            disabled={isRefreshingPlaylist}
            onClick={() => void handleRefreshPlaylist()}
          >
            <RefreshCwIcon size={14} className={isRefreshingPlaylist ? "theia-spin" : undefined} />
            <span>Refresh Chapter List</span>
          </Button>
        </div>
      ) : isLoadingChapter && (!chapterData || chapterData.path !== activeChapterPath) ? (
        <div className={styles.StateCard}>
          <LoaderCircleIcon size={32} className="theia-spin" color="var(--reader-primary)" />
          <h3 className={styles.StateTitle}>
            {activePlaylistEntry?.cached ? "Opening chapter…" : "Fetching chapter from source…"}
          </h3>
          <p className={styles.StateMessage}>
            {activePlaylistEntry?.name || activeChapterPath}
          </p>
          <div className={styles.SkeletonLines} aria-hidden="true">
            <div className={styles.SkeletonLine} style={{ width: "92%" }} />
            <div className={styles.SkeletonLine} style={{ width: "100%" }} />
            <div className={styles.SkeletonLine} style={{ width: "86%" }} />
            <div className={styles.SkeletonLine} style={{ width: "70%" }} />
          </div>
        </div>
      ) : chapterError && !chapterData ? (
        <div className={styles.StateCard}>
          {chapterError.code === "NEEDS_AUTH" ? (
            <ShieldAlertIcon size={30} />
          ) : (
            <AlertCircleIcon size={30} />
          )}
          <h3 className={styles.StateTitle}>
            {chapterError.code === "NEEDS_AUTH"
              ? "Browser verification required"
              : chapterError.code === "CHAPTER_STUBBED"
                ? "Chapter unavailable (Stubbed)"
                : "Could not load chapter"}
          </h3>
          <p className={styles.StateMessage}>{chapterError.message}</p>
          <div className={styles.StateActions}>
            {chapterError.code === "NEEDS_AUTH" && playlist?.pluginId && (
              <Button
                variant="primary"
                disabled={isAuthenticating}
                onClick={() =>
                  void handleAuthenticateAndRetry(() => void openChapter(activeChapterPath, true))
                }
              >
                <ShieldAlertIcon size={14} />
                <span>{isAuthenticating ? "Waiting…" : "Verify in Browser"}</span>
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={() => void openChapter(activeChapterPath, true)}
            >
              <RefreshCwIcon size={14} />
              <span>Refetch Chapter</span>
            </Button>
            {activeChapterIndex < chapters.length - 1 && (
              <Button variant="secondary" onClick={handleNextChapter}>
                <span>Next Chapter</span>
                <ChevronRightIcon size={14} />
              </Button>
            )}
          </div>
        </div>
      ) : chapterData ? (
        <div
          ref={paperRef}
          className={styles.BookPaperContainer}
          onContextMenu={handleProseContextMenu}
        >
          {(isLoadingChapter || isTranslating) && (
            <div className={styles.LoadingStageBanner}>
              <LoaderCircleIcon size={14} className="theia-spin" />
              <span>
                {isTranslating
                  ? translationProgress && translationProgress.total > 0
                    ? `Translating ${translationProgress.completed} / ${translationProgress.total}…`
                    : "Translating chapter…"
                  : "Refetching chapter…"}
              </span>
              {isTranslating && (
                <button
                  type="button"
                  className={styles.BannerStopBtn}
                  onClick={handleCancelTranslation}
                  title="Stop translation"
                >
                  Stop
                </button>
              )}
            </div>
          )}
          <article className={styles.ArticleContainer}>
            <div className={styles.ChapterHeaderBlock}>
              <h1 className={styles.ChapterTitleHeading}>{chapterData.name}</h1>
              <div className={styles.ChapterMetaRow}>
                {chapterData.releaseTime && <span>{chapterData.releaseTime}</span>}
                {chapterData.cached && <span className={styles.BadgeCached}>CACHED</span>}
                {translationMode !== "original" && translationResult?.translatedHtml && (
                  <span className={styles.BadgeTranslated}>
                    {translationMode === "bilingual" ? "BILINGUAL" : "TRANSLATED"} •{" "}
                    {translationResult.targetLang}
                  </span>
                )}
                {chapterData.stubbed && (
                  <span className={styles.BadgeStubNote}>Stubbed on source (reading cache)</span>
                )}
                {chapterError && (
                  <span style={{ color: "#b42318" }}>• {chapterError.message}</span>
                )}
              </div>
            </div>

            <div
              ref={proseRef}
              className={styles.ChapterProse}
              style={{
                fontFamily: resolvedFontStack,
                fontSize: `${appearance.fontSize}px`,
                lineHeight: appearance.lineHeight,
                textAlign: appearance.isJustified ? "justify" : "left",
              }}
              // Pre-sanitized by @lnreader/cli or HTML-escaped by TranslationService
              dangerouslySetInnerHTML={{
                __html:
                  translationMode === "translated" && translationResult?.translatedHtml
                    ? translationResult.translatedHtml
                    : translationMode === "bilingual" && translationResult?.bilingualHtml
                      ? translationResult.bilingualHtml
                      : (chapterData.contentHtml ?? ""),
              }}
            />

            <div className={styles.ChapterEndNav}>
              <Button
                variant="secondary"
                disabled={activeChapterIndex <= 0}
                onClick={handlePrevChapter}
              >
                <ChevronLeftIcon size={15} />
                <span>Previous Chapter</span>
              </Button>
              <Button
                variant="primary"
                disabled={activeChapterIndex < 0 || activeChapterIndex >= chapters.length - 1}
                onClick={handleNextChapter}
              >
                <span>Next Chapter</span>
                <ChevronRightIcon size={15} />
              </Button>
            </div>
          </article>
        </div>
      ) : null}
    </ReaderShell>
  );
}
