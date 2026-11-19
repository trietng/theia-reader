import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Popover } from "@base-ui/react/popover";
import { Slider } from "@base-ui/react/slider";
import { Tabs } from "@base-ui/react/tabs";
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  BookMarkedIcon,
  BookmarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ImageIcon,
  LoaderCircleIcon,
  Maximize2Icon,
  MenuIcon,
  Minimize2Icon,
  RefreshCwIcon,
  ShieldAlertIcon,
  Trash2Icon,
  TypeIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookshelfService,
  OnlineSourcesService,
  type Bookmark,
  type OnlineChapterContent,
  type OnlineNovelPlaylist,
  type PlaylistChapter,
} from "../../bindings/theia/internal/service";
import type { Book } from "./bookshelf.types";
import {
  type FontFamily,
  type LayoutFlow,
  type ReaderTheme,
  ReadingAppearanceControls,
} from "./reading-appearance-controls.component";
import styles from "./online-novel-reader.module.css";

const CHAPTER_BOOKMARK_PREFIX = "chapter:";

export interface OnlineNovelReaderProps {
  book: Book;
  initialChapterPath?: string;
  onBack?: () => void;
  onUpdateProgress?: (bookId: string, progress: number) => void;
  onRefreshCover?: (book: Book) => Promise<void> | void;
}

export function OnlineNovelReader({
  book,
  initialChapterPath,
  onBack,
  onUpdateProgress,
  onRefreshCover,
}: OnlineNovelReaderProps) {
  const paperRef = useRef<HTMLDivElement>(null);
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

  // Sidebar & UI
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<"contents" | "bookmarks" | "details">("contents");
  const [tocFilter, setTocFilter] = useState("");
  const [isAppearanceOpen, setIsAppearanceOpen] = useState(false);
  const [isZenMode, setIsZenMode] = useState(false);

  // Reading appearance
  const [theme, setTheme] = useState<ReaderTheme>("parchment");
  const [fontFamily, setFontFamily] = useState<FontFamily>("Literata");
  const [fontSize, setFontSize] = useState<number>(18);
  const [lineHeight, setLineHeight] = useState<number>(1.65);
  const [isJustified, setIsJustified] = useState(true);
  const [layoutFlow, setLayoutFlow] = useState<LayoutFlow>("scrolled");
  const [isAppearanceReady, setIsAppearanceReady] = useState(false);
  const lastSavedAppearanceRef = useRef<string>("");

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

  // Load per-book reading appearance
  useEffect(() => {
    let cancelled = false;
    setIsAppearanceReady(false);
    BookshelfService.GetBookReadingAppearance(book.id)
      .then((loaded) => {
        if (cancelled || !loaded) return;
        const nextTheme: ReaderTheme =
          loaded.theme === "parchment" ||
          loaded.theme === "crisp" ||
          loaded.theme === "sepia" ||
          loaded.theme === "night"
            ? loaded.theme
            : "parchment";
        const nextFont: FontFamily =
          loaded.fontFamily === "Literata" ||
          loaded.fontFamily === "Hanken Grotesk" ||
          loaded.fontFamily === "Georgia" ||
          loaded.fontFamily === "serif"
            ? loaded.fontFamily
            : "Literata";
        const nextSize =
          typeof loaded.fontSize === "number" && loaded.fontSize >= 13 && loaded.fontSize <= 28
            ? loaded.fontSize
            : 18;
        const nextLineHeight =
          typeof loaded.lineHeight === "number" && loaded.lineHeight > 0
            ? loaded.lineHeight
            : 1.65;
        const nextJustified = typeof loaded.isJustified === "boolean" ? loaded.isJustified : true;
        const nextFlow: LayoutFlow =
          loaded.layoutFlow === "paginated" || loaded.layoutFlow === "scrolled"
            ? loaded.layoutFlow
            : "scrolled";

        lastSavedAppearanceRef.current = JSON.stringify({
          theme: nextTheme,
          fontFamily: nextFont,
          fontSize: nextSize,
          lineHeight: nextLineHeight,
          isJustified: nextJustified,
          layoutFlow: nextFlow,
        });

        setTheme(nextTheme);
        setFontFamily(nextFont);
        setFontSize(nextSize);
        setLineHeight(nextLineHeight);
        setIsJustified(nextJustified);
        setLayoutFlow(nextFlow);
      })
      .catch((err) => console.warn("Could not load reading appearance:", err))
      .finally(() => {
        if (!cancelled) setIsAppearanceReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [book.id]);

  // Persist reading appearance changes
  useEffect(() => {
    if (!isAppearanceReady) return;
    const payload = {
      theme,
      fontFamily,
      fontSize,
      lineHeight,
      isJustified,
      layoutFlow,
    };
    const serialized = JSON.stringify(payload);
    if (serialized === lastSavedAppearanceRef.current) return;

    const timer = window.setTimeout(() => {
      lastSavedAppearanceRef.current = serialized;
      BookshelfService.UpdateBookReadingAppearance(book.id, payload).catch((err) => {
        console.warn("Could not save book reading appearance:", err);
      });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [isAppearanceReady, book.id, theme, fontFamily, fontSize, lineHeight, isJustified, layoutFlow]);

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
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, initialChapterPath]);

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

  const resolvedFontStack = useMemo(() => {
    switch (fontFamily) {
      case "Hanken Grotesk":
        return `'Hanken Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
      case "Georgia":
        return `Georgia, 'Times New Roman', serif`;
      case "serif":
        return `serif`;
      default:
        return `'Literata', Georgia, serif`;
    }
  }, [fontFamily]);

  const themeClass =
    theme === "crisp"
      ? styles.ThemeCrisp
      : theme === "sepia"
        ? styles.ThemeSepia
        : theme === "night"
          ? styles.ThemeNight
          : styles.ThemeParchment;

  const progressPct =
    chapters.length > 0 && activeChapterIndex >= 0
      ? Math.round(((activeChapterIndex + 1) / chapters.length) * 100)
      : book.progress ?? 0;

  return (
    <div className={`${styles.ReaderRoot} ${themeClass}`}>
      {/* ── Top Header Bar ── */}
      <header className={`${styles.Header} ${isZenMode ? styles.HeaderHidden : ""}`}>
        <div className={styles.HeaderLeft}>
          {onBack && (
            <button
              type="button"
              className={styles.IconButton}
              onClick={onBack}
              title="Return to Bookshelf"
              aria-label="Return to Bookshelf"
            >
              <ArrowLeftIcon size={18} />
            </button>
          )}

          <button
            type="button"
            className={`${styles.IconButton} ${isSidebarOpen ? styles.IconButtonActive : ""}`}
            onClick={() => setIsSidebarOpen((v) => !v)}
            title={isSidebarOpen ? "Hide Contents" : "Show Contents"}
            aria-label="Toggle contents panel"
          >
            <MenuIcon size={18} />
          </button>

          <div className={styles.Divider} />

          <div className={styles.BookTitleGroup}>
            <span className={styles.BrandLabel} title={book.title}>
              {playlist?.title || book.title}
            </span>
            {book.author && (
              <>
                <span style={{ opacity: 0.4, flexShrink: 0 }}>/</span>
                <span className={styles.BookTitleText} title={book.author}>
                  {playlist?.author || book.author}
                </span>
              </>
            )}
            {(activePlaylistEntry?.name || chapterData?.name) && (
              <>
                <span style={{ opacity: 0.4, flexShrink: 0 }}>•</span>
                <span className={styles.ChapterText} title={activePlaylistEntry?.name || chapterData?.name}>
                  {activePlaylistEntry?.name || chapterData?.name}
                </span>
              </>
            )}
          </div>
        </div>

        <div className={styles.HeaderRight}>
          {activeChapterPath && (
            <button
              type="button"
              className={styles.IconButton}
              disabled={isLoadingChapter || refetchingChapterPath === activeChapterPath}
              onClick={() => void openChapter(activeChapterPath, true)}
              title="Refetch current chapter from source"
              aria-label="Refetch current chapter"
            >
              <RefreshCwIcon
                size={17}
                className={refetchingChapterPath === activeChapterPath ? styles.SpinIcon : undefined}
              />
            </button>
          )}

          {onRefreshCover && (
            <button
              type="button"
              className={styles.IconButton}
              disabled={isRefreshingCover}
              onClick={() => void handleRefreshCoverClick()}
              title={coverStatusMsg || "Refresh cover from source"}
              aria-label="Refresh cover from source"
            >
              <ImageIcon size={17} className={isRefreshingCover ? styles.SpinIcon : undefined} />
            </button>
          )}

          <Popover.Root open={isAppearanceOpen} onOpenChange={setIsAppearanceOpen}>
            <Popover.Trigger
              className={`${styles.IconButton} ${isAppearanceOpen ? styles.IconButtonActive : ""}`}
              title="Appearance & Typography"
              aria-label="Appearance & Typography"
            >
              <TypeIcon size={18} />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner className={styles.PopoverPositioner} sideOffset={8} align="end">
                <Popover.Popup className={`${styles.Popover} ${themeClass}`}>
                  <div className={styles.PopoverTitle}>
                    <Popover.Title render={<span />}>Reading Appearance</Popover.Title>
                    <Popover.Close className={styles.IconButton} aria-label="Close settings">
                      <XIcon size={14} />
                    </Popover.Close>
                  </div>

                  <ReadingAppearanceControls
                    value={{
                      theme,
                      fontFamily,
                      fontSize,
                      lineHeight,
                      isJustified,
                      layoutFlow,
                    }}
                    onChange={(next) => {
                      setTheme(next.theme);
                      setFontFamily(next.fontFamily);
                      setFontSize(next.fontSize);
                      setLineHeight(next.lineHeight);
                      setIsJustified(next.isJustified);
                      setLayoutFlow(next.layoutFlow);
                    }}
                  />
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>

          <button
            type="button"
            className={`${styles.IconButton} ${activeBookmark ? styles.IconButtonActive : ""}`}
            onClick={() => void handleToggleBookmark()}
            disabled={!activeChapterPath}
            title={activeBookmark ? "Remove Chapter Bookmark" : "Bookmark Current Chapter"}
            aria-label="Bookmark Current Chapter"
          >
            <BookmarkIcon size={18} />
          </button>

          <button
            type="button"
            className={styles.IconButton}
            onClick={() => setIsZenMode((v) => !v)}
            title={isZenMode ? "Exit Zen Mode" : "Zen Fullscreen"}
            aria-label="Toggle zen mode"
          >
            {isZenMode ? <Minimize2Icon size={18} /> : <Maximize2Icon size={18} />}
          </button>
        </div>
      </header>

      {/* ── Main Body ── */}
      <div className={styles.ReaderBody}>
        <aside
          className={`${styles.Sidebar} ${
            !isSidebarOpen || isZenMode ? styles.SidebarClosed : ""
          }`}
        >
          <div className={styles.SidebarHeader}>
            <h3 className={styles.SidebarBookTitle}>{playlist?.title || book.title}</h3>
            <p className={styles.SidebarBookAuthor}>{playlist?.author || book.author}</p>
          </div>

          <Tabs.Root
            value={sidebarTab}
            onValueChange={(val) => {
              if (val === "contents" || val === "bookmarks" || val === "details") {
                setSidebarTab(val);
              }
            }}
            className={styles.SidebarTabsRoot}
          >
            <Tabs.List className={styles.SidebarTabs} aria-label="Reader panels">
              <Tabs.Tab value="contents" className={styles.SidebarTabBtn}>
                Contents ({chapters.length})
              </Tabs.Tab>
              <Tabs.Tab value="bookmarks" className={styles.SidebarTabBtn}>
                Marks ({bookmarks.length})
              </Tabs.Tab>
              <Tabs.Tab value="details" className={styles.SidebarTabBtn}>
                Details
              </Tabs.Tab>
            </Tabs.List>

            <Tabs.Panel value="contents" className={styles.SidebarTabPanel}>
              <div className={styles.SidebarToolbar}>
                <button
                  type="button"
                  className={styles.ToolbarBtn}
                  onClick={() => void handleRefreshPlaylist()}
                  disabled={isRefreshingPlaylist || isLoadingPlaylist}
                  title="Refetch entire chapter list from source"
                >
                  <RefreshCwIcon size={12} className={isRefreshingPlaylist ? styles.SpinIcon : undefined} />
                  <span>{isRefreshingPlaylist ? "Refreshing…" : "Refresh List"}</span>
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

              {playlistActionError && (
                <div
                  style={{
                    padding: "0.45rem 0.65rem",
                    fontSize: "0.75rem",
                    color: "#b42318",
                    borderBottom: "1px solid var(--reader-chrome-border)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "0.4rem",
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                    {playlistActionError}
                  </span>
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
                                    ch.stubbed
                                      ? "Cached locally (stubbed on source)"
                                      : "Cached locally"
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
                          <RefreshCwIcon
                            size={12}
                            className={isRefetchingThis ? styles.SpinIcon : undefined}
                          />
                        </button>
                      </div>
                    );
                  })
                ) : (
                  <p style={{ padding: "1rem", fontSize: "0.8rem", opacity: 0.65, textAlign: "center" }}>
                    {tocFilter ? "No chapters match your filter." : "No chapters in playlist."}
                  </p>
                )}
              </div>
            </Tabs.Panel>

            <Tabs.Panel value="bookmarks" className={styles.SidebarTabPanel}>
              <div className={styles.SidebarContent}>
                {bookmarks.length > 0 ? (
                  bookmarks.map((bm) => (
                    <div
                      key={bm.id}
                      className={styles.BookmarkItem}
                      onClick={() => {
                        if (bm.cfi.startsWith(CHAPTER_BOOKMARK_PREFIX)) {
                          const targetPath = bm.cfi.slice(CHAPTER_BOOKMARK_PREFIX.length);
                          void openChapter(targetPath);
                        }
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600, fontSize: "0.82rem" }}>{bm.chapterTitle}</div>
                        <div style={{ fontSize: "0.72rem", opacity: 0.65, marginTop: "0.2rem" }}>
                          {bm.percentage}% • {new Date(bm.createdAt).toLocaleDateString()}
                        </div>
                      </div>
                      <BookMarkedIcon size={14} color="var(--reader-primary)" />
                    </div>
                  ))
                ) : (
                  <p style={{ padding: "1.5rem 1rem", fontSize: "0.8rem", opacity: 0.6, textAlign: "center" }}>
                    No bookmarks yet. Click the bookmark icon in the top bar to save your current chapter.
                  </p>
                )}
              </div>
            </Tabs.Panel>

            <Tabs.Panel value="details" className={styles.SidebarTabPanel}>
              <div className={styles.DetailsPanel}>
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
                    <strong>Last Synced:</strong>{" "}
                    {new Date(playlist.lastSyncedAt).toLocaleString()}
                  </p>
                ) : null}
                {onRefreshCover && (
                  <div style={{ marginTop: "0.5rem", display: "flex", flexDirection: "column", gap: "0.35rem" }}>
                    <button
                      type="button"
                      className={styles.SecondaryActionBtn}
                      disabled={isRefreshingCover}
                      onClick={() => void handleRefreshCoverClick()}
                    >
                      <ImageIcon size={14} className={isRefreshingCover ? styles.SpinIcon : undefined} />
                      <span>{isRefreshingCover ? "Refreshing Cover…" : "Refresh Cover from Source"}</span>
                    </button>
                    {coverStatusMsg && (
                      <span style={{ fontSize: "0.75rem", color: "var(--reader-primary)" }}>
                        {coverStatusMsg}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </Tabs.Panel>
          </Tabs.Root>
        </aside>

        {/* ── Reading Stage ── */}
        <main className={styles.ReadingStage}>
          {isLoadingPlaylist ? (
            <div className={styles.StateCard}>
              <LoaderCircleIcon size={30} className={styles.SpinIcon} />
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
              <button
                type="button"
                className={styles.PrimaryActionBtn}
                disabled={isRefreshingPlaylist}
                onClick={() => void handleRefreshPlaylist()}
              >
                <RefreshCwIcon size={14} className={isRefreshingPlaylist ? styles.SpinIcon : undefined} />
                <span>Refresh Chapter List</span>
              </button>
            </div>
          ) : isLoadingChapter && (!chapterData || chapterData.path !== activeChapterPath) ? (
            <div className={styles.StateCard}>
              <LoaderCircleIcon size={32} className={styles.SpinIcon} color="var(--reader-primary)" />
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
                  <button
                    type="button"
                    className={styles.PrimaryActionBtn}
                    disabled={isAuthenticating}
                    onClick={() =>
                      void handleAuthenticateAndRetry(() => void openChapter(activeChapterPath, true))
                    }
                  >
                    <ShieldAlertIcon size={14} />
                    <span>{isAuthenticating ? "Waiting…" : "Verify in Browser"}</span>
                  </button>
                )}
                <button
                  type="button"
                  className={styles.SecondaryActionBtn}
                  onClick={() => void openChapter(activeChapterPath, true)}
                >
                  <RefreshCwIcon size={14} />
                  <span>Refetch Chapter</span>
                </button>
                {activeChapterIndex < chapters.length - 1 && (
                  <button
                    type="button"
                    className={styles.SecondaryActionBtn}
                    onClick={handleNextChapter}
                  >
                    <span>Next Chapter</span>
                    <ChevronRightIcon size={14} />
                  </button>
                )}
              </div>
            </div>
          ) : chapterData ? (
            <div ref={paperRef} className={styles.BookPaperContainer}>
              {isLoadingChapter && (
                <div className={styles.LoadingStageBanner}>
                  <LoaderCircleIcon size={14} className={styles.SpinIcon} />
                  <span>Refetching chapter…</span>
                </div>
              )}
              <article className={styles.ArticleContainer}>
                <div className={styles.ChapterHeaderBlock}>
                  <h1 className={styles.ChapterTitleHeading}>{chapterData.name}</h1>
                  <div className={styles.ChapterMetaRow}>
                    {chapterData.releaseTime && <span>{chapterData.releaseTime}</span>}
                    {chapterData.cached && <span className={styles.BadgeCached}>CACHED</span>}
                    {chapterData.stubbed && (
                      <span className={styles.BadgeStubNote}>Stubbed on source (reading cache)</span>
                    )}
                    {chapterError && (
                      <span style={{ color: "#b42318" }}>• {chapterError.message}</span>
                    )}
                  </div>
                </div>

                <div
                  className={styles.ChapterProse}
                  style={{
                    fontFamily: resolvedFontStack,
                    fontSize: `${fontSize}px`,
                    lineHeight,
                    textAlign: isJustified ? "justify" : "left",
                  }}
                  // Pre-sanitized by @lnreader/cli (sanitizeChapter)
                  dangerouslySetInnerHTML={{ __html: chapterData.contentHtml ?? "" }}
                />

                <div className={styles.ChapterEndNav}>
                  <button
                    type="button"
                    className={styles.SecondaryActionBtn}
                    disabled={activeChapterIndex <= 0}
                    onClick={handlePrevChapter}
                  >
                    <ChevronLeftIcon size={15} />
                    <span>Previous Chapter</span>
                  </button>
                  <button
                    type="button"
                    className={styles.PrimaryActionBtn}
                    disabled={activeChapterIndex < 0 || activeChapterIndex >= chapters.length - 1}
                    onClick={handleNextChapter}
                  >
                    <span>Next Chapter</span>
                    <ChevronRightIcon size={15} />
                  </button>
                </div>
              </article>
            </div>
          ) : null}
        </main>
      </div>

      {/* ── Footer Scrubber ── */}
      <footer className={`${styles.Footer} ${isZenMode ? styles.FooterHidden : ""}`}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
          <button
            type="button"
            className={styles.IconButton}
            disabled={activeChapterIndex <= 0}
            onClick={handlePrevChapter}
            title="Previous Chapter (Left Arrow)"
            aria-label="Previous Chapter"
          >
            <ChevronLeftIcon size={18} />
          </button>
          <button
            type="button"
            className={styles.IconButton}
            disabled={activeChapterIndex < 0 || activeChapterIndex >= chapters.length - 1}
            onClick={handleNextChapter}
            title="Next Chapter (Right Arrow)"
            aria-label="Next Chapter"
          >
            <ChevronRightIcon size={18} />
          </button>
        </div>

        <div className={styles.FooterSliderGroup}>
          <Slider.Root
            className={styles.ScrubberRoot}
            min={0}
            max={Math.max(0, chapters.length - 1)}
            step={1}
            value={Math.max(0, activeChapterIndex)}
            disabled={chapters.length <= 1}
            onValueChange={(nextVal) => {
              const val = Array.isArray(nextVal) ? nextVal[0] : nextVal;
              if (typeof val === "number" && chapters[val]) {
                void openChapter(chapters[val].path);
              }
            }}
          >
            <Slider.Control className={styles.ScrubberControl}>
              <Slider.Track className={styles.ScrubberTrack}>
                <Slider.Indicator className={styles.ScrubberIndicator} />
                <Slider.Thumb className={styles.ScrubberThumb} aria-label="Chapter progress scrubber" />
              </Slider.Track>
            </Slider.Control>
          </Slider.Root>
          <span className={styles.ProgressPercent}>{progressPct}%</span>
        </div>

        <div>
          {chapters.length > 0 && activeChapterIndex >= 0 && (
            <span className={styles.LocationLabel}>
              Ch {activeChapterIndex + 1} / {chapters.length}
            </span>
          )}
        </div>
      </footer>

      {/* ── Clear Locally Cached Stubbed Chapters Confirmation Dialog ── */}
      <AlertDialog.Root
        open={isConfirmClearStubbedOpen}
        onOpenChange={(open) => {
          if (!open && !isClearingStubbed) setIsConfirmClearStubbedOpen(false);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className={styles.ModalBackdrop} />
          <AlertDialog.Popup className={`${styles.ModalPopup} ${themeClass}`}>
            <div className={styles.ModalHeader}>
              <AlertDialog.Title className={styles.ModalTitle}>
                Clear Cached Stubbed Chapters
              </AlertDialog.Title>
              <AlertDialog.Close
                className={styles.IconButton}
                aria-label="Close confirmation dialog"
                disabled={isClearingStubbed}
              >
                <XIcon size={16} />
              </AlertDialog.Close>
            </div>
            <div className={styles.ModalBody}>
              <AlertDialog.Description style={{ margin: 0 }}>
                Delete locally cached JSON files for{" "}
                <strong>{playlist?.cachedStubbedCount ?? 0}</strong> stubbed chapter(s)? Those
                chapters were removed from the source and will no longer be readable offline once
                cleared. Normal cached chapters will not be affected.
              </AlertDialog.Description>
            </div>
            <div className={styles.ModalFooter}>
              <AlertDialog.Close className={styles.SecondaryActionBtn} disabled={isClearingStubbed}>
                Cancel
              </AlertDialog.Close>
              <button
                type="button"
                className={styles.DangerActionBtn}
                disabled={isClearingStubbed}
                onClick={() => void handleConfirmClearStubbed()}
              >
                <Trash2Icon size={14} />
                <span>{isClearingStubbed ? "Clearing…" : "Clear Cached Stubs"}</span>
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
