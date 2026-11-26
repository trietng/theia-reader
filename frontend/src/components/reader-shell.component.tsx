import { Popover } from "@base-ui/react/popover";
import { Slider } from "@base-ui/react/slider";
import { Tabs } from "@base-ui/react/tabs";
import {
  ArrowLeftIcon,
  BookMarkedIcon,
  BookmarkIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FocusIcon,
  MenuIcon,
  PencilIcon,
  Trash2Icon,
  TypeIcon,
  XIcon,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import {
  type LayoutFlow,
  type ReaderTheme,
  ReadingAppearanceControls,
  type ReadingAppearanceValue,
} from "./reading-appearance-controls.component";
import { Tooltip } from "./shared/tooltip.component";
import styles from "./reader-shell.module.css";

export function getReaderThemeClass(theme: ReaderTheme): string {
  switch (theme) {
    case "crisp":
      return styles.ThemeCrisp;
    case "sepia":
      return styles.ThemeSepia;
    case "night":
      return styles.ThemeNight;
    default:
      return styles.ThemeParchment;
  }
}

export const readerShellIconButtonClass = styles.IconButton;

export type ReaderSidebarTab = "contents" | "bookmarks" | "details" | "search";

export interface ReaderBookmarkItem {
  id: string;
  chapterTitle: string;
  note?: string;
  percentage: number;
  createdAt: number;
}

export interface ReaderShellProps {
  title: string;
  author?: string;
  chapterLabel?: string;
  onBack?: () => void;
  appearance: ReadingAppearanceValue;
  onAppearanceChange: (next: ReadingAppearanceValue) => void;
  lockedLayoutFlow?: LayoutFlow;
  headerExtraActions?: ReactNode;
  isBookmarked?: boolean;
  bookmarkDisabled?: boolean;
  bookmarkTitle?: string;
  onToggleBookmark?: () => void;
  contentsTabLabel: ReactNode;
  contentsPanel: ReactNode;
  searchTabLabel?: ReactNode;
  searchPanel?: ReactNode;
  sidebarOpenRequest?: { tab: ReaderSidebarTab; seq: number } | null;
  sidebarToggleSeq?: number;
  focusMode?: boolean;
  onFocusModeChange?: (focused: boolean) => void;
  bookmarks?: ReaderBookmarkItem[];
  bookmarksEmptyText?: string;
  bookmarkPercentSuffix?: string;
  onSelectBookmark?: (bookmark: ReaderBookmarkItem) => void;
  onDeleteBookmark?: (bookmark: ReaderBookmarkItem) => void;
  onEditBookmarkNote?: (bookmark: ReaderBookmarkItem, note: string) => void;
  detailsPanel: ReactNode;
  children: ReactNode;
  onPrev: () => void;
  onNext: () => void;
  prevDisabled?: boolean;
  nextDisabled?: boolean;
  prevTitle?: string;
  nextTitle?: string;
  scrubberMin: number;
  scrubberMax: number;
  scrubberStep: number;
  scrubberValue: number;
  scrubberDisabled?: boolean;
  onScrubberChange: (value: number) => void;
  progressPercent: number;
  locationLabel?: string;
  sidebarWidth?: number;
  selectableStage?: boolean;
  afterShell?: ReactNode;
}

export function ReaderShell({
  title,
  author,
  chapterLabel,
  onBack,
  appearance,
  onAppearanceChange,
  lockedLayoutFlow,
  headerExtraActions,
  isBookmarked = false,
  bookmarkDisabled = false,
  bookmarkTitle = "Bookmark Current Position",
  onToggleBookmark,
  contentsTabLabel,
  contentsPanel,
  searchTabLabel = "Search",
  searchPanel,
  sidebarOpenRequest,
  sidebarToggleSeq,
  focusMode,
  onFocusModeChange,
  bookmarks = [],
  bookmarksEmptyText = "No bookmarks yet.",
  bookmarkPercentSuffix = "%",
  onSelectBookmark,
  onDeleteBookmark,
  onEditBookmarkNote,
  detailsPanel,
  children,
  onPrev,
  onNext,
  prevDisabled = false,
  nextDisabled = false,
  prevTitle = "Previous",
  nextTitle = "Next",
  scrubberMin,
  scrubberMax,
  scrubberStep,
  scrubberValue,
  scrubberDisabled = false,
  onScrubberChange,
  progressPercent,
  locationLabel,
  sidebarWidth = 310,
  selectableStage = false,
  afterShell,
}: ReaderShellProps) {
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<ReaderSidebarTab>("contents");
  const [isAppearanceOpen, setIsAppearanceOpen] = useState(false);
  const [editingBookmarkId, setEditingBookmarkId] = useState<string | null>(null);
  const [editingBookmarkNote, setEditingBookmarkNote] = useState("");
  const [internalFocusMode, setInternalFocusMode] = useState(false);
  const isFocusMode = focusMode !== undefined ? focusMode : internalFocusMode;
  const bookmarksEnabled = Boolean(onToggleBookmark);

  const setIsFocusMode = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === "function" ? next(isFocusMode) : next;
    if (onFocusModeChange) {
      onFocusModeChange(resolved);
    } else {
      setInternalFocusMode(resolved);
    }
  };

  useEffect(() => {
    if (!sidebarOpenRequest || sidebarOpenRequest.seq <= 0) return;
    if (onFocusModeChange) {
      onFocusModeChange(false);
    } else {
      setInternalFocusMode(false);
    }
    setIsSidebarOpen(true);
    setSidebarTab(sidebarOpenRequest.tab);
  }, [sidebarOpenRequest, onFocusModeChange]);

  useEffect(() => {
    if (!sidebarToggleSeq || sidebarToggleSeq <= 0) return;
    if (onFocusModeChange) {
      onFocusModeChange(false);
    } else {
      setInternalFocusMode(false);
    }
    setIsSidebarOpen((prev) => !prev);
  }, [sidebarToggleSeq, onFocusModeChange]);

  useEffect(() => {
    if (!isFocusMode) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        if (onFocusModeChange) {
          onFocusModeChange(false);
        } else {
          setInternalFocusMode(false);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isFocusMode, onFocusModeChange]);

  const themeClass = getReaderThemeClass(appearance.theme);

  return (
    <div
      className={`${styles.ReaderRoot} ${selectableStage ? styles.Selectable : ""} ${themeClass}`}
      style={{ "--reader-sidebar-width": `${sidebarWidth}px` } as CSSProperties}
    >
      {/* ── Floating Exit Focus Mode Button ── */}
      {isFocusMode && (
        <Tooltip content="Exit Focus Mode (Esc)">
          <button
            type="button"
            className={styles.ExitFocusButton}
            onClick={() => setIsFocusMode(false)}
            aria-label="Exit Focus Mode"
          >
            <XIcon size={15} />
            <span>Exit Focus Mode</span>
          </button>
        </Tooltip>
      )}

      {/* ── Top Header Bar ── */}
      <header className={`${styles.Header} ${isFocusMode ? styles.HeaderHidden : ""}`}>
        <div className={styles.HeaderLeft}>
          {onBack && (
            <Tooltip content="Return to Bookshelf">
              <button
                type="button"
                className={styles.IconButton}
                onClick={onBack}
                aria-label="Return to Bookshelf"
              >
                <ArrowLeftIcon size={18} />
              </button>
            </Tooltip>
          )}

          <Tooltip content={isSidebarOpen ? "Hide Contents" : "Show Contents"}>
            <button
              type="button"
              className={`${styles.IconButton} ${isSidebarOpen ? styles.IconButtonActive : ""}`}
              onClick={() => setIsSidebarOpen((v) => !v)}
              aria-label="Toggle contents panel"
            >
              <MenuIcon size={18} />
            </button>
          </Tooltip>

          <div className={styles.Divider} />

          <div className={styles.BookTitleGroup}>
            <Tooltip content={title}>
              <span className={styles.BrandLabel}>{title}</span>
            </Tooltip>
            {author && (
              <>
                <span className={styles.BreadcrumbSep}>/</span>
                <Tooltip content={author}>
                  <span className={styles.BookTitleText}>{author}</span>
                </Tooltip>
              </>
            )}
            {chapterLabel && (
              <>
                <span className={styles.BreadcrumbSep}>•</span>
                <Tooltip content={chapterLabel}>
                  <span className={styles.ChapterText}>{chapterLabel}</span>
                </Tooltip>
              </>
            )}
          </div>
        </div>

        <div className={styles.HeaderRight}>
          {headerExtraActions}

          <Popover.Root open={isAppearanceOpen} onOpenChange={setIsAppearanceOpen}>
            <Tooltip content="Appearance & Typography">
              <Popover.Trigger
                className={`${styles.IconButton} ${isAppearanceOpen ? styles.IconButtonActive : ""}`}
                aria-label="Appearance & Typography"
              >
                <TypeIcon size={18} />
              </Popover.Trigger>
            </Tooltip>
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
                    value={appearance}
                    onChange={onAppearanceChange}
                    lockedLayoutFlow={lockedLayoutFlow}
                  />
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>

          {bookmarksEnabled && (
            <Tooltip content={bookmarkTitle}>
              <button
                type="button"
                className={`${styles.IconButton} ${isBookmarked ? styles.IconButtonActive : ""}`}
                onClick={onToggleBookmark}
                disabled={bookmarkDisabled}
                aria-label={bookmarkTitle}
              >
                <BookmarkIcon size={18} />
              </button>
            </Tooltip>
          )}

          <Tooltip content={isFocusMode ? "Exit Focus Mode" : "Focus Mode"}>
            <button
              type="button"
              className={`${styles.IconButton} ${isFocusMode ? styles.IconButtonActive : ""}`}
              onClick={() => setIsFocusMode((v) => !v)}
              aria-label="Toggle focus mode"
            >
              <FocusIcon size={18} />
            </button>
          </Tooltip>
        </div>
      </header>

      {/* ── Main Body ── */}
      <div className={styles.ReaderBody}>
        <aside
          className={`${styles.Sidebar} ${
            !isSidebarOpen || isFocusMode ? styles.SidebarClosed : ""
          }`}
        >
          <div className={styles.SidebarHeader}>
            <h3 className={styles.SidebarBookTitle}>{title}</h3>
            {author && <p className={styles.SidebarBookAuthor}>{author}</p>}
          </div>

          <Tabs.Root
            value={sidebarTab}
            onValueChange={(val) => {
              if (
                val === "contents" ||
                val === "bookmarks" ||
                val === "details" ||
                val === "search"
              ) {
                setSidebarTab(val);
              }
            }}
            className={styles.SidebarTabsRoot}
          >
            <Tabs.List className={styles.SidebarTabs} aria-label="Reader panels">
              <Tabs.Tab value="contents" className={styles.SidebarTabBtn}>
                {contentsTabLabel}
              </Tabs.Tab>
              {searchPanel && (
                <Tabs.Tab value="search" className={styles.SidebarTabBtn}>
                  {searchTabLabel}
                </Tabs.Tab>
              )}
              {bookmarksEnabled && (
                <Tabs.Tab value="bookmarks" className={styles.SidebarTabBtn}>
                  Marks ({bookmarks.length})
                </Tabs.Tab>
              )}
              <Tabs.Tab value="details" className={styles.SidebarTabBtn}>
                Details
              </Tabs.Tab>
            </Tabs.List>

            <Tabs.Panel value="contents" className={styles.SidebarTabPanel}>
              {contentsPanel}
            </Tabs.Panel>

            {searchPanel && (
              <Tabs.Panel value="search" className={styles.SidebarTabPanel}>
                {searchPanel}
              </Tabs.Panel>
            )}

            {bookmarksEnabled && (
              <Tabs.Panel value="bookmarks" className={styles.SidebarTabPanel}>
                <div className={styles.SidebarContent}>
                  {bookmarks.length > 0 ? (
                    bookmarks.map((bm) => {
                      const isEditing = editingBookmarkId === bm.id;
                      return (
                        <div
                          key={bm.id}
                          className={styles.BookmarkItem}
                          onClick={() => {
                            if (!isEditing) onSelectBookmark?.(bm);
                          }}
                        >
                          <div className={styles.BookmarkRowTop}>
                            <div className={styles.BookmarkInfo}>
                              <div className={styles.BookmarkTitle}>{bm.chapterTitle}</div>
                              <div className={styles.BookmarkMeta}>
                                {bm.percentage}
                                {bookmarkPercentSuffix} •{" "}
                                {new Date(bm.createdAt).toLocaleDateString()}
                              </div>
                            </div>
                            <div className={styles.BookmarkActions}>
                              {onEditBookmarkNote && (
                                <Tooltip content={bm.note ? "Edit bookmark note" : "Add bookmark note"}>
                                  <button
                                    type="button"
                                    className={styles.BookmarkActionBtn}
                                    aria-label={bm.note ? "Edit bookmark note" : "Add bookmark note"}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setEditingBookmarkId(bm.id);
                                      setEditingBookmarkNote(bm.note ?? "");
                                    }}
                                  >
                                    <PencilIcon size={13} />
                                  </button>
                                </Tooltip>
                              )}
                              {onDeleteBookmark && (
                                <Tooltip content="Delete bookmark">
                                  <button
                                    type="button"
                                    className={`${styles.BookmarkActionBtn} ${styles.BookmarkActionBtnDanger}`}
                                    aria-label="Delete bookmark"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (editingBookmarkId === bm.id) {
                                        setEditingBookmarkId(null);
                                      }
                                      onDeleteBookmark(bm);
                                    }}
                                  >
                                    <Trash2Icon size={13} />
                                  </button>
                                </Tooltip>
                              )}
                              {!onEditBookmarkNote && !onDeleteBookmark && (
                                <BookMarkedIcon size={14} color="var(--reader-primary)" />
                              )}
                            </div>
                          </div>

                          {isEditing ? (
                            <form
                              className={styles.BookmarkNoteForm}
                              onClick={(e) => e.stopPropagation()}
                              onSubmit={(e) => {
                                e.preventDefault();
                                onEditBookmarkNote?.(bm, editingBookmarkNote);
                                setEditingBookmarkId(null);
                              }}
                            >
                              <input
                                type="text"
                                autoFocus
                                className={styles.BookmarkNoteInput}
                                placeholder="Add a short note…"
                                aria-label="Bookmark note"
                                value={editingBookmarkNote}
                                onChange={(e) => setEditingBookmarkNote(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Escape") {
                                    e.stopPropagation();
                                    setEditingBookmarkId(null);
                                  }
                                }}
                              />
                              <Tooltip content="Save note">
                                <button
                                  type="submit"
                                  className={styles.BookmarkActionBtn}
                                  aria-label="Save note"
                                >
                                  <CheckIcon size={13} />
                                </button>
                              </Tooltip>
                              <Tooltip content="Cancel">
                                <button
                                  type="button"
                                  className={styles.BookmarkActionBtn}
                                  aria-label="Cancel editing note"
                                  onClick={() => setEditingBookmarkId(null)}
                                >
                                  <XIcon size={13} />
                                </button>
                              </Tooltip>
                            </form>
                          ) : (
                            bm.note && <p className={styles.BookmarkNote}>{bm.note}</p>
                          )}
                        </div>
                      );
                    })
                  ) : (
                    <p className={styles.SidebarEmptyText}>{bookmarksEmptyText}</p>
                  )}
                </div>
              </Tabs.Panel>
            )}

            <Tabs.Panel value="details" className={styles.SidebarTabPanel}>
              <div className={styles.DetailsPanel}>{detailsPanel}</div>
            </Tabs.Panel>
          </Tabs.Root>
        </aside>

        {/* ── Reading Stage ── */}
        <main className={styles.ReadingStage}>{children}</main>
      </div>

      {/* ── Footer Scrubber ── */}
      <footer className={`${styles.Footer} ${isFocusMode ? styles.FooterHidden : ""}`}>
        <div className={styles.FooterNavGroup}>
          <Tooltip content={prevTitle} side="top">
            <button
              type="button"
              className={styles.IconButton}
              disabled={prevDisabled}
              onClick={onPrev}
              aria-label={prevTitle}
            >
              <ChevronLeftIcon size={18} />
            </button>
          </Tooltip>
          <Tooltip content={nextTitle} side="top">
            <button
              type="button"
              className={styles.IconButton}
              disabled={nextDisabled}
              onClick={onNext}
              aria-label={nextTitle}
            >
              <ChevronRightIcon size={18} />
            </button>
          </Tooltip>
        </div>

        <div className={styles.FooterSliderGroup}>
          <Slider.Root
            className={styles.ScrubberRoot}
            min={scrubberMin}
            max={scrubberMax}
            step={scrubberStep}
            value={scrubberValue}
            disabled={scrubberDisabled}
            onValueChange={(nextVal) => {
              const val = Array.isArray(nextVal) ? nextVal[0] : nextVal;
              if (typeof val === "number") {
                onScrubberChange(val);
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
          <span className={styles.ProgressPercent}>{progressPercent}%</span>
        </div>

        <div className={styles.FooterLocationGroup}>
          {locationLabel && <span className={styles.LocationLabel}>{locationLabel}</span>}
        </div>
      </footer>

      {afterShell}
    </div>
  );
}
