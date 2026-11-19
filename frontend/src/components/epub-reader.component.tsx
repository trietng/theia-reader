import { Popover } from "@base-ui/react/popover";
import { Slider } from "@base-ui/react/slider";
import { Tabs } from "@base-ui/react/tabs";
import {
  ArrowLeftIcon,
  BookMarkedIcon,
  BookmarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileUpIcon,
  Loader2Icon,
  Maximize2Icon,
  MenuIcon,
  Minimize2Icon,
  TypeIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FoliateView } from "foliate-js";
import type { Book } from "./bookshelf.types";
import { getBookFile } from "../utils/book-file-store";
import { BookshelfService, ConfigService } from "../../bindings/theia/internal/service";
import {
  type FontFamily,
  type LayoutFlow,
  type ReaderTheme,
  ReadingAppearanceControls,
} from "./reading-appearance-controls.component";
import styles from "./epub-reader.module.css";

// Import foliate-js view custom element definition
import "foliate-js/view.js";

export type { FontFamily, LayoutFlow, ReaderTheme };

export interface Bookmark {
  id: string;
  cfi: string;
  chapterTitle: string;
  percentage: number;
  createdAt: number;
}

export interface EpubReaderProps {
  book?: Book;
  initialFile?: File | Blob;
  onBack?: () => void;
  onUpdateProgress?: (bookId: string, progress: number) => void;
}

export function EpubReader({
  book,
  initialFile,
  onBack,
  onUpdateProgress,
}: EpubReaderProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<FoliateView | null>(null);
  const bookRef = useRef(book);
  bookRef.current = book;
  const onUpdateProgressRef = useRef(onUpdateProgress);
  onUpdateProgressRef.current = onUpdateProgress;
  const lastReportedPctRef = useRef<number | null>(null);

  // Loading and error states
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isBookLoaded, setIsBookLoaded] = useState(false);

  // Book metadata & reading state
  const [bookTitle, setBookTitle] = useState(book?.title || "Folio Reader");
  const [bookAuthor, setBookAuthor] = useState(book?.author || "");
  const [currentChapter, setCurrentChapter] = useState("");
  const [progressFraction, setProgressFraction] = useState(
    book ? book.progress / 100 : 0,
  );
  const [locationLabel, setLocationLabel] = useState("");
  const [tocList, setTocList] = useState<
    Array<{ label: string; href: string }>
  >([]);
  const [activeTocHref, setActiveTocHref] = useState("");
  const [tocSearchQuery, setTocSearchQuery] = useState("");

  // Appearance & Settings
  const [theme, setTheme] = useState<ReaderTheme>("parchment");
  const [fontFamily, setFontFamily] = useState<FontFamily>("Literata");
  const [fontSize, setFontSize] = useState<number>(18);
  const [lineHeight, setLineHeight] = useState<number>(1.65);
  const [isJustified, setIsJustified] = useState(true);
  const [layoutFlow, setLayoutFlow] = useState<LayoutFlow>("paginated");
  const [isAppearanceReady, setIsAppearanceReady] = useState(false);
  const lastSavedAppearanceRef = useRef<string>("");

  // UI Panels
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<
    "contents" | "bookmarks" | "details"
  >("contents");
  const [isAppearanceOpen, setIsAppearanceOpen] = useState(false);
  const [isZenMode, setIsZenMode] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [isTwoColumnSpread, setIsTwoColumnSpread] = useState(false);

  const appearanceRef = useRef({
    theme,
    fontFamily,
    fontSize,
    lineHeight,
    isJustified,
    layoutFlow,
  });
  appearanceRef.current = {
    theme,
    fontFamily,
    fontSize,
    lineHeight,
    isJustified,
    layoutFlow,
  };

  // Bookmarks
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);

  useEffect(() => {
    let cancelled = false;
    if (!book?.id) {
      setBookmarks([]);
      return;
    }
    BookshelfService.GetBookmarks(book.id)
      .then((list) => {
        if (!cancelled) {
          setBookmarks(list ?? []);
        }
      })
      .catch((err) => {
        console.warn("Could not load bookmarks:", err);
      });
    return () => {
      cancelled = true;
    };
  }, [book?.id]);

  // Load reading appearance (per-book from SQLite if book?.id exists, else global config.json)
  useEffect(() => {
    let cancelled = false;
    setIsAppearanceReady(false);

    const loadAppearance = async () => {
      try {
        const loaded = book?.id
          ? await BookshelfService.GetBookReadingAppearance(book.id)
          : (await ConfigService.GetConfigData()).readingAppearance;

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
        const nextJustified =
          typeof loaded.isJustified === "boolean" ? loaded.isJustified : true;
        const nextFlow: LayoutFlow =
          loaded.layoutFlow === "paginated" || loaded.layoutFlow === "scrolled"
            ? loaded.layoutFlow
            : "paginated";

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
      } catch (err) {
        console.warn("Could not load reading appearance:", err);
      } finally {
        if (!cancelled) {
          setIsAppearanceReady(true);
        }
      }
    };

    loadAppearance();
    return () => {
      cancelled = true;
    };
  }, [book?.id]);

  // Persist reading appearance changes to config.json and (when linked) to SQLite reading_appearance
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
    if (serialized === lastSavedAppearanceRef.current) {
      return;
    }

    const timer = window.setTimeout(() => {
      lastSavedAppearanceRef.current = serialized;
      if (book?.id) {
        BookshelfService.UpdateBookReadingAppearance(book.id, payload).catch((err) => {
          console.warn("Could not save book reading appearance:", err);
        });
      } else {
        ConfigService.SetReadingAppearance(payload).catch((err) => {
          console.warn("Could not save reading appearance to config.json:", err);
        });
      }
    }, 200);

    return () => window.clearTimeout(timer);
  }, [
    isAppearanceReady,
    book?.id,
    theme,
    fontFamily,
    fontSize,
    lineHeight,
    isJustified,
    layoutFlow,
  ]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Generate CSS to inject into foliate-js renderer
  const generateReaderStyles = useCallback(
    (
      currentTheme: ReaderTheme,
      currentFont: FontFamily,
      currentSize: number,
      currentLineHeight: number,
      justify: boolean,
    ) => {
      let textColor = "#24272a";
      let linkColor = "#8c4a32";
      let bodyBg = "transparent";

      if (currentTheme === "crisp") {
        textColor = "#191c1f";
        linkColor = "#6f331d";
      } else if (currentTheme === "sepia") {
        textColor = "#382e2b";
        linkColor = "#785600";
      } else if (currentTheme === "night") {
        textColor = "#dcd7ce";
        linkColor = "#ffb59c";
      }

      const origin = window.location.origin;
      const fontStackMap: Record<FontFamily, string> = {
        Literata: `'Literata', Georgia, serif`,
        "Hanken Grotesk": `'Hanken Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`,
        Georgia: `Georgia, 'Times New Roman', serif`,
        serif: `serif`,
      };
      const resolvedFontFamily = fontStackMap[currentFont];

      return `
      @namespace epub "http://www.idpf.org/2007/ops";
      @font-face {
        font-family: 'Hanken Grotesk';
        font-style: normal;
        font-weight: 100 900;
        font-display: swap;
        src: url('${origin}/fonts/HankenGrotesk-VariableFont_wght.ttf') format('truetype');
      }
      @font-face {
        font-family: 'Hanken Grotesk';
        font-style: italic;
        font-weight: 100 900;
        font-display: swap;
        src: url('${origin}/fonts/HankenGrotesk-Italic-VariableFont_wght.ttf') format('truetype');
      }
      @font-face {
        font-family: 'Literata';
        font-style: normal;
        font-weight: 200 900;
        font-display: swap;
        src: url('${origin}/fonts/Literata-VariableFont_opsz,wght.ttf') format('truetype');
      }
      @font-face {
        font-family: 'Literata';
        font-style: italic;
        font-weight: 200 900;
        font-display: swap;
        src: url('${origin}/fonts/Literata-Italic-VariableFont_opsz,wght.ttf') format('truetype');
      }
      html {
        color-scheme: ${currentTheme === "night" ? "dark" : "light"};
      }
      body {
        background-color: ${bodyBg} !important;
        color: ${textColor} !important;
        font-family: ${resolvedFontFamily} !important;
        font-size: ${currentSize}px !important;
        padding: 0 1rem;
      }
      body *:not(code):not(pre):not(kbd):not(samp):not(tt) {
        font-family: ${resolvedFontFamily} !important;
      }
      p, li, blockquote, dd, div {
        line-height: ${currentLineHeight} !important;
        text-align: ${justify ? "justify" : "start"} !important;
        -webkit-hyphens: auto;
        hyphens: auto;
      }
      h1, h2, h3, h4 {
        color: ${textColor} !important;
        font-family: ${resolvedFontFamily} !important;
      }
      a:link, a:visited {
        color: ${linkColor} !important;
      }
    `;
    },
    [],
  );

  // Apply appearance styles to the renderer whenever settings change
  useEffect(() => {
    if (!viewRef.current || !viewRef.current.renderer) return;
    try {
      const css = generateReaderStyles(
        theme,
        fontFamily,
        fontSize,
        lineHeight,
        isJustified,
      );
      viewRef.current.renderer.setStyles?.(css);
      viewRef.current.renderer.setAttribute("flow", layoutFlow);
    } catch (err) {
      console.warn("Could not apply styles to foliate renderer:", err);
    }

    const updateSpread = () => {
      const cols = (viewRef.current?.renderer as { columnCount?: number } | undefined)?.columnCount;
      setIsTwoColumnSpread(layoutFlow === "paginated" && (cols ?? 0) >= 2);
    };

    const rafId = window.requestAnimationFrame(updateSpread);
    const el = containerRef.current;
    let observer: ResizeObserver | undefined;
    if (el && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        window.requestAnimationFrame(updateSpread);
      });
      observer.observe(el);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [
    theme,
    fontFamily,
    fontSize,
    lineHeight,
    isJustified,
    layoutFlow,
    generateReaderStyles,
    isBookLoaded,
  ]);

  // Open an EPUB file (File, Blob, or URL)
  const loadEpub = useCallback(
    async (source: File | Blob | string) => {
      setIsLoading(true);
      setLoadError(null);

      try {
        if (!containerRef.current) return;

        // Clean up previous view if exists
        if (viewRef.current) {
          viewRef.current.close();
          viewRef.current.remove();
          viewRef.current = null;
        }

        // Create new foliate-view custom element
        const view = document.createElement("foliate-view") as FoliateView;
        containerRef.current.replaceChildren(view);
        viewRef.current = view;

        // Open book
        await view.open(source);

        // Apply initial styles
        const currentAppearance = appearanceRef.current;
        const initialCss = generateReaderStyles(
          currentAppearance.theme,
          currentAppearance.fontFamily,
          currentAppearance.fontSize,
          currentAppearance.lineHeight,
          currentAppearance.isJustified,
        );
        view.renderer?.setStyles?.(initialCss);
        view.renderer?.setAttribute("flow", currentAppearance.layoutFlow);

        // Initialize view location
        await view.init({ showTextStart: true });

        // Retrieve book metadata
        const metadata = view.book?.metadata;
        if (metadata?.title) {
          const t =
            typeof metadata.title === "string"
              ? metadata.title
              : Object.values(metadata.title)[0];
          if (t) setBookTitle(t);
        }
        if (metadata?.author) {
          const a =
            typeof metadata.author === "string"
              ? metadata.author
              : Array.isArray(metadata.author)
                ? metadata.author.join(", ")
                : Object.values(metadata.author)[0];
          if (a) setBookAuthor(a);
        }

        // Retrieve table of contents
        if (view.book?.toc && Array.isArray(view.book.toc)) {
          const flatToc: Array<{ label: string; href: string }> = [];
          const flatten = (items: any[]) => {
            for (const item of items) {
              if (item.label && item.href) {
                flatToc.push({ label: item.label.trim(), href: item.href });
              }
              if (item.subitems && Array.isArray(item.subitems)) {
                flatten(item.subitems);
              }
            }
          };
          flatten(view.book.toc);
          setTocList(flatToc);
        }

        // Relocate listener for reading position & progress
        view.addEventListener("relocate", ((e: CustomEvent) => {
          const detail = e.detail;
          if (!detail) return;

          if (typeof detail.fraction === "number") {
            setProgressFraction(detail.fraction);
            const activeBook = bookRef.current;
            const updateProgress = onUpdateProgressRef.current;
            if (activeBook && updateProgress) {
              const pct = Math.round(detail.fraction * 100);
              if (lastReportedPctRef.current !== pct) {
                lastReportedPctRef.current = pct;
                updateProgress(activeBook.id, pct);
              }
            }
          }

          if (detail.tocItem?.label) {
            setCurrentChapter(detail.tocItem.label);
          }
          if (detail.tocItem?.href) {
            setActiveTocHref(detail.tocItem.href);
          }

          if (detail.pageItem?.label) {
            setLocationLabel(`Page ${detail.pageItem.label}`);
          } else if (detail.location?.current) {
            setLocationLabel(`Loc ${detail.location.current}`);
          }
        }) as EventListener);

        setIsBookLoaded(true);
      } catch (err: any) {
        console.error("Failed to render EPUB with foliate-js:", err);
        setLoadError(
          err?.message || "Failed to parse and display the EPUB file.",
        );
      } finally {
        setIsLoading(false);
      }
    },
    [generateReaderStyles],
  );

  // Load initial file or resourceLink if provided
  useEffect(() => {
    let cancelled = false;
    lastReportedPctRef.current = null;
    if (initialFile) {
      loadEpub(initialFile);
    } else if (book?.id) {
      getBookFile(book.id).then((storedFile) => {
        if (cancelled) return;
        if (storedFile) {
          loadEpub(storedFile);
        } else if (book.resourceLink && book.resourceLink.trim()) {
          loadEpub(book.resourceLink.trim());
        }
      });
    } else if (book?.resourceLink && book.resourceLink.trim()) {
      loadEpub(book.resourceLink.trim());
    }
    return () => {
      cancelled = true;
      if (viewRef.current) {
        viewRef.current.close();
        viewRef.current.remove();
        viewRef.current = null;
      }
    };
  }, [initialFile, book?.id, book?.resourceLink, loadEpub]);

  // Handle keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!viewRef.current || !isBookLoaded) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }

      if (e.key === "ArrowLeft" || e.key === "h") {
        e.preventDefault();
        viewRef.current.goLeft();
      } else if (e.key === "ArrowRight" || e.key === "l" || e.key === " ") {
        e.preventDefault();
        viewRef.current.goRight();
      } else if (e.key === "PageUp") {
        e.preventDefault();
        viewRef.current.prev();
      } else if (e.key === "PageDown") {
        e.preventDefault();
        viewRef.current.next();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isBookLoaded]);

  // Add / toggle bookmark at current CFI
  const handleToggleBookmark = async () => {
    if (!viewRef.current || !viewRef.current.lastLocation) return;
    const loc = viewRef.current.lastLocation;
    const cfi = loc.cfi;
    if (!cfi) return;

    const existing = bookmarks.find((b) => b.cfi === cfi);
    if (existing) {
      if (book?.id) {
        try {
          await BookshelfService.DeleteBookmark(existing.id);
        } catch (err) {
          console.warn("Could not delete bookmark:", err);
          return;
        }
      }
      setBookmarks((prev) => prev.filter((b) => b.id !== existing.id));
      return;
    }

    const percentage = Math.round(progressFraction * 100);
    const chapterTitle = currentChapter || bookTitle;

    if (book?.id) {
      try {
        const saved = await BookshelfService.AddBookmark({
          id: "",
          bookId: book.id,
          cfi,
          chapterTitle,
          percentage,
          createdAt: Date.now(),
        });
        if (saved) {
          setBookmarks((prev) => [saved, ...prev]);
        }
      } catch (err) {
        console.warn("Could not save bookmark:", err);
      }
      return;
    }

    const newBm: Bookmark = {
      id: `bm-${Date.now()}`,
      cfi,
      chapterTitle,
      percentage,
      createdAt: Date.now(),
    };
    setBookmarks((prev) => [newBm, ...prev]);
  };

  // Jump to Table of Contents section
  const handleJumpToHref = (href: string) => {
    if (!viewRef.current) return;
    viewRef.current.goTo(href).catch((err) => {
      console.warn("Navigation failed:", err);
    });
  };

  // Jump to Bookmark CFI
  const handleJumpToBookmark = (bm: Bookmark) => {
    if (!viewRef.current) return;
    viewRef.current.goTo(bm.cfi).catch((err) => {
      console.warn("Navigation failed:", err);
    });
  };

  // Handle local file selection
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      loadEpub(file);
    }
  };

  // Drag and drop handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(true);
  };

  const handleDragLeave = () => {
    setIsDraggingOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);
    const item = Array.from(e.dataTransfer.items).find(
      (item) => item.kind === "file",
    );
    if (item) {
      const file = item.getAsFile();
      if (file) loadEpub(file);
    }
  };

  // Filtered TOC list
  const filteredToc = tocList.filter((item) =>
    item.label.toLowerCase().includes(tocSearchQuery.toLowerCase().trim()),
  );

  const themeClass =
    theme === "crisp"
      ? styles.ThemeCrisp
      : theme === "sepia"
        ? styles.ThemeSepia
        : theme === "night"
          ? styles.ThemeNight
          : styles.ThemeParchment;

  return (
    <div className={`${styles.ReaderRoot} ${themeClass}`}>
      {/* ── Top Header Navigation Bar ── */}
      <header
        className={`${styles.Header} ${isZenMode ? styles.HeaderHidden : ""}`}
      >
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
            className={`${styles.IconButton} ${
              isSidebarOpen ? styles.IconButtonActive : ""
            }`}
            onClick={() => setIsSidebarOpen((v) => !v)}
            title={isSidebarOpen ? "Hide Contents" : "Show Contents"}
            aria-label="Toggle contents panel"
          >
            <MenuIcon size={18} />
          </button>

          <div className={styles.Divider} />

          <div className={styles.BookTitleGroup}>
            <span className={styles.BrandLabel} title={bookTitle}>{bookTitle}</span>
            {bookAuthor && (
              <>
                <span style={{ opacity: 0.4, flexShrink: 0 }}>/</span>
                <span className={styles.BookTitleText} title={bookAuthor}>{bookAuthor}</span>
              </>
            )}
            {currentChapter && (
              <>
                <span style={{ opacity: 0.4, flexShrink: 0 }}>•</span>
                <span className={styles.ChapterText} title={currentChapter}>{currentChapter}</span>
              </>
            )}
          </div>
        </div>

        <div className={styles.HeaderRight}>
          {/* Typography & Appearance Popover */}
          <Popover.Root open={isAppearanceOpen} onOpenChange={setIsAppearanceOpen}>
            <Popover.Trigger
              className={`${styles.IconButton} ${
                isAppearanceOpen ? styles.IconButtonActive : ""
              }`}
              title="Appearance & Typography"
              aria-label="Appearance & Typography"
            >
              <TypeIcon size={18} />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner
                className={styles.PopoverPositioner}
                sideOffset={8}
                align="end"
              >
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

          {/* Bookmark toggle */}
          <button
            type="button"
            className={styles.IconButton}
            onClick={handleToggleBookmark}
            title="Bookmark Current Page"
            aria-label="Bookmark Current Page"
          >
            <BookmarkIcon size={18} />
          </button>

          {/* Zen Fullscreen mode */}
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

      {/* ── Main Reader Body ── */}
      <div className={styles.ReaderBody}>
        {/* ── Collapsible Left Sidebar ── */}
        <aside
          className={`${styles.Sidebar} ${
            !isSidebarOpen || isZenMode ? styles.SidebarClosed : ""
          }`}
        >
          <div className={styles.SidebarHeader}>
            <h3
              style={{
                fontSize: "0.95rem",
                fontWeight: 600,
                margin: 0,
                color: "var(--reader-text)",
              }}
            >
              {bookTitle}
            </h3>
            {bookAuthor && (
              <p
                style={{
                  fontSize: "0.78rem",
                  margin: "0.2rem 0 0",
                  opacity: 0.7,
                }}
              >
                {bookAuthor}
              </p>
            )}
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
                <span>Contents</span>
              </Tabs.Tab>
              <Tabs.Tab value="bookmarks" className={styles.SidebarTabBtn}>
                <span>Marks ({bookmarks.length})</span>
              </Tabs.Tab>
              <Tabs.Tab value="details" className={styles.SidebarTabBtn}>
                <span>Details</span>
              </Tabs.Tab>
            </Tabs.List>

            <Tabs.Panel value="contents" className={styles.SidebarTabPanel}>
              <div className={styles.SidebarFilter}>
                <input
                  type="search"
                  className={styles.SidebarFilterInput}
                  placeholder="Filter table of contents…"
                  value={tocSearchQuery}
                  onChange={(e) => setTocSearchQuery(e.target.value)}
                />
              </div>

              <div className={styles.SidebarContent}>
                {filteredToc.length > 0 ? (
                  filteredToc.map((item, idx) => {
                    const isActive = activeTocHref === item.href;
                    return (
                      <div
                        key={`${item.href}-${idx}`}
                        className={`${styles.TocItem} ${
                          isActive ? styles.TocItemActive : ""
                        }`}
                        onClick={() => handleJumpToHref(item.href)}
                      >
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                          {item.label}
                        </span>
                      </div>
                    );
                  })
                ) : (
                  <p
                    style={{
                      padding: "1rem",
                      fontSize: "0.8rem",
                      opacity: 0.6,
                      textAlign: "center",
                    }}
                  >
                    {tocSearchQuery
                      ? "No chapters match your search."
                      : "No table of contents found."}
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
                      onClick={() => handleJumpToBookmark(bm)}
                    >
                      <div>
                        <div style={{ fontWeight: 600, fontSize: "0.82rem" }}>
                          {bm.chapterTitle}
                        </div>
                        <div
                          style={{
                            fontSize: "0.72rem",
                            opacity: 0.65,
                            marginTop: "0.2rem",
                          }}
                        >
                          {bm.percentage}% read •{" "}
                          {new Date(bm.createdAt).toLocaleDateString()}
                        </div>
                      </div>
                      <BookMarkedIcon size={14} color="var(--reader-primary)" />
                    </div>
                  ))
                ) : (
                  <p
                    style={{
                      padding: "1.5rem 1rem",
                      fontSize: "0.8rem",
                      opacity: 0.6,
                      textAlign: "center",
                    }}
                  >
                    No bookmarks yet. Click the bookmark icon in the top bar to save
                    your current spot.
                  </p>
                )}
              </div>
            </Tabs.Panel>

            <Tabs.Panel value="details" className={styles.SidebarTabPanel}>
              <div className={styles.SidebarContent} style={{ padding: "1rem" }}>
                <div style={{ fontSize: "0.8rem", lineHeight: 1.6 }}>
                  <p>
                    <strong>Title:</strong> {bookTitle}
                  </p>
                  <p>
                    <strong>Author:</strong> {bookAuthor || "Unknown"}
                  </p>
                  {viewRef.current?.book?.metadata?.language && (
                    <p>
                      <strong>Language:</strong>{" "}
                      {viewRef.current.book.metadata.language}
                    </p>
                  )}
                  {viewRef.current?.book?.metadata?.publisher && (
                    <p>
                      <strong>Publisher:</strong>{" "}
                      {viewRef.current.book.metadata.publisher}
                    </p>
                  )}
                  {viewRef.current?.book?.sections && (
                    <p>
                      <strong>Total Sections:</strong>{" "}
                      {viewRef.current.book.sections.length}
                    </p>
                  )}
                </div>
              </div>
            </Tabs.Panel>
          </Tabs.Root>
        </aside>

        {/* ── Reading Stage / Canvas ── */}
        <main className={styles.ReadingStage}>
          {isLoading && (
            <div className={styles.LoadingSpinner}>
              <Loader2Icon size={36} className="animate-spin" />
              <span style={{ fontSize: "0.9rem", fontWeight: 500 }}>
                Loading EPUB with foliate-js…
              </span>
            </div>
          )}

          {loadError && (
            <div className={styles.DropzoneCard}>
              <div className={styles.DropzoneTitle}>Could not open EPUB</div>
              <p className={styles.DropzoneSubtitle}>{loadError}</p>
              <button
                type="button"
                className={styles.PrimaryActionBtn}
                onClick={() => fileInputRef.current?.click()}
              >
                <FileUpIcon size={16} />
                <span>Choose Another EPUB File</span>
              </button>
            </div>
          )}

          {!isLoading && !loadError && !isBookLoaded && (
            /* Empty / Dropzone state when no book is loaded */
            <div
              className={`${styles.DropzoneRoot} ${
                isDraggingOver ? styles.DropzoneActive : ""
              }`}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
            >
              <div className={styles.DropzoneCard}>
                <div className={styles.DropzoneIconWrapper}>
                  <FileUpIcon size={32} />
                </div>
                <h2 className={styles.DropzoneTitle}>Open EPUB Book</h2>
                <p className={styles.DropzoneSubtitle}>
                  Drag and drop any EPUB ebook file here, or choose a file from
                  your computer.
                </p>
                <div className={styles.DropzoneActions}>
                  <button
                    type="button"
                    className={styles.PrimaryActionBtn}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <FileUpIcon size={16} />
                    <span>Choose EPUB File</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Foliate-view container */}
          <div
            className={styles.BookPaperContainer}
            style={{
              display: isBookLoaded && !isLoading ? "flex" : "none",
            }}
          >
            {/* Left page turn button */}
            <button
              type="button"
              className={styles.NavButtonLeft}
              onClick={() => viewRef.current?.goLeft()}
              title="Previous Page (Left Arrow)"
              aria-label="Previous page"
            >
              <ChevronLeftIcon size={24} />
            </button>

            {/* Right page turn button */}
            <button
              type="button"
              className={styles.NavButtonRight}
              onClick={() => viewRef.current?.goRight()}
              title="Next Page (Right Arrow)"
              aria-label="Next page"
            >
              <ChevronRightIcon size={24} />
            </button>

            {/* Spine crease texture (only in 2-column paginated spread) */}
            {layoutFlow === "paginated" && isTwoColumnSpread && (
              <div className={styles.BookSpineCrease} />
            )}

            {/* Target container where <foliate-view> is appended */}
            <div
              ref={containerRef}
              style={{ width: "100%", height: "100%", overflow: "hidden" }}
            />
          </div>
        </main>
      </div>

      {/* ── Bottom Reading HUD / Scrubber ── */}
      <footer
        className={`${styles.Footer} ${isZenMode ? styles.FooterHidden : ""}`}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
          <button
            type="button"
            className={styles.IconButton}
            onClick={() => viewRef.current?.goLeft()}
            title="Previous Page"
            aria-label="Previous Page"
          >
            <ChevronLeftIcon size={18} />
          </button>
          <button
            type="button"
            className={styles.IconButton}
            onClick={() => viewRef.current?.goRight()}
            title="Next Page"
            aria-label="Next Page"
          >
            <ChevronRightIcon size={18} />
          </button>
        </div>

        {/* Scrubber slider */}
        <div className={styles.FooterSliderGroup}>
          <Slider.Root
            className={styles.ScrubberRoot}
            min={0}
            max={1}
            step={0.001}
            value={progressFraction}
            onValueChange={(nextVal) => {
              const val = Array.isArray(nextVal) ? nextVal[0] : nextVal;
              if (typeof val === "number") {
                setProgressFraction(val);
                viewRef.current?.goToFraction(val);
              }
            }}
          >
            <Slider.Control className={styles.ScrubberControl}>
              <Slider.Track className={styles.ScrubberTrack}>
                <Slider.Indicator className={styles.ScrubberIndicator} />
                <Slider.Thumb
                  className={styles.ScrubberThumb}
                  aria-label="Reading progress scrubber"
                />
              </Slider.Track>
            </Slider.Control>
          </Slider.Root>
          <span className={styles.ProgressPercent}>
            {Math.round(progressFraction * 100)}%
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
          {locationLabel && (
            <span className={styles.LocationLabel}>{locationLabel}</span>
          )}
        </div>
      </footer>

      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".epub,application/epub+zip"
        style={{ display: "none" }}
        onChange={handleFileChange}
      />
    </div>
  );
}
