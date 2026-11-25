import {
  ChevronLeftIcon,
  ChevronRightIcon,
  FileUpIcon,
  Loader2Icon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FoliateView } from "foliate-js";
import type { Book } from "./bookshelf.types";
import { getBookFile } from "../utils/book-file-store";
import { BookshelfService } from "../../bindings/theia/internal/service";
import type {
  FontFamily,
  LayoutFlow,
  ReaderTheme,
} from "./reading-appearance-controls.component";
import { getFontStack, useReadingAppearance } from "../hooks/use-reading-appearance";
import { Button } from "./button.component";
import { ReaderShell } from "./reader-shell.component";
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
  const fileInputRef = useRef<HTMLInputElement>(null);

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

  // Shared appearance settings (per-book SQLite or global config.json)
  const { appearance, setAppearance } = useReadingAppearance(book?.id, "paginated");
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;

  // EPUB-specific UI state
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [isTwoColumnSpread, setIsTwoColumnSpread] = useState(false);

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
      const bodyBg = "transparent";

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
      const resolvedFontFamily = getFontStack(currentFont);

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
        appearance.theme,
        appearance.fontFamily,
        appearance.fontSize,
        appearance.lineHeight,
        appearance.isJustified,
      );
      viewRef.current.renderer.setStyles?.(css);
      viewRef.current.renderer.setAttribute("flow", appearance.layoutFlow);
    } catch (err) {
      console.warn("Could not apply styles to foliate renderer:", err);
    }

    const updateSpread = () => {
      const cols = (viewRef.current?.renderer as { columnCount?: number } | undefined)?.columnCount;
      setIsTwoColumnSpread(appearance.layoutFlow === "paginated" && (cols ?? 0) >= 2);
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
  }, [appearance, generateReaderStyles, isBookLoaded]);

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

  return (
    <ReaderShell
      title={bookTitle}
      author={bookAuthor || undefined}
      chapterLabel={currentChapter || undefined}
      onBack={onBack}
      appearance={appearance}
      onAppearanceChange={setAppearance}
      sidebarWidth={300}
      bookmarkTitle="Bookmark Current Page"
      onToggleBookmark={handleToggleBookmark}
      contentsTabLabel="Contents"
      contentsPanel={
        <>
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
                    className={`${styles.TocItem} ${isActive ? styles.TocItemActive : ""}`}
                    onClick={() => handleJumpToHref(item.href)}
                  >
                    <span className={styles.TocLabel}>{item.label}</span>
                  </div>
                );
              })
            ) : (
              <p className={styles.EmptyTocText}>
                {tocSearchQuery
                  ? "No chapters match your search."
                  : "No table of contents found."}
              </p>
            )}
          </div>
        </>
      }
      bookmarks={bookmarks}
      bookmarksEmptyText="No bookmarks yet. Click the bookmark icon in the top bar to save your current spot."
      bookmarkPercentSuffix="% read"
      onSelectBookmark={(bm) => {
        const full = bookmarks.find((b) => b.id === bm.id);
        if (full) handleJumpToBookmark(full);
      }}
      detailsPanel={
        <div className={styles.DetailsList}>
          <p>
            <strong>Title:</strong> {bookTitle}
          </p>
          <p>
            <strong>Author:</strong> {bookAuthor || "Unknown"}
          </p>
          {viewRef.current?.book?.metadata?.language && (
            <p>
              <strong>Language:</strong> {viewRef.current.book.metadata.language}
            </p>
          )}
          {viewRef.current?.book?.metadata?.publisher && (
            <p>
              <strong>Publisher:</strong> {viewRef.current.book.metadata.publisher}
            </p>
          )}
          {viewRef.current?.book?.sections && (
            <p>
              <strong>Total Sections:</strong> {viewRef.current.book.sections.length}
            </p>
          )}
        </div>
      }
      onPrev={() => viewRef.current?.goLeft()}
      onNext={() => viewRef.current?.goRight()}
      prevTitle="Previous Page"
      nextTitle="Next Page"
      scrubberMin={0}
      scrubberMax={1}
      scrubberStep={0.001}
      scrubberValue={progressFraction}
      onScrubberChange={(val) => {
        setProgressFraction(val);
        viewRef.current?.goToFraction(val);
      }}
      progressPercent={Math.round(progressFraction * 100)}
      locationLabel={locationLabel || undefined}
      afterShell={
        <input
          ref={fileInputRef}
          type="file"
          accept=".epub,application/epub+zip"
          style={{ display: "none" }}
          onChange={handleFileChange}
        />
      }
    >
      {isLoading && (
        <div className={styles.LoadingSpinner}>
          <Loader2Icon size={36} className="theia-spin" />
          <span className={styles.LoadingLabel}>
            Loading EPUB with foliate-js…
          </span>
        </div>
      )}

      {loadError && (
        <div className={styles.DropzoneCard}>
          <div className={styles.DropzoneTitle}>Could not open EPUB</div>
          <p className={styles.DropzoneSubtitle}>{loadError}</p>
          <Button
            variant="primary"
            size="lg"
            onClick={() => fileInputRef.current?.click()}
          >
            <FileUpIcon size={16} />
            <span>Choose Another EPUB File</span>
          </Button>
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
              <Button
                variant="primary"
                size="lg"
                onClick={() => fileInputRef.current?.click()}
              >
                <FileUpIcon size={16} />
                <span>Choose EPUB File</span>
              </Button>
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
        {appearance.layoutFlow === "paginated" && isTwoColumnSpread && (
          <div className={styles.BookSpineCrease} />
        )}

        {/* Target container where <foliate-view> is appended */}
        <div
          ref={containerRef}
          style={{ width: "100%", height: "100%", overflow: "hidden" }}
        />
      </div>
    </ReaderShell>
  );
}
