import { ContextMenu } from "@base-ui/react/context-menu";
import {
  BookMarkedIcon,
  BookOpenIcon,
  ChevronRightIcon,
  FolderInputIcon,
  FolderPlusIcon,
  ImagePlusIcon,
  LibraryIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import { getBookCoverUrl, subscribeBookCover } from "@/utils/book-file-store";
import { BookCoverFrame } from "./shared/book-cover-frame.component";
import styles from "./bookshelf-content.module.css";
import { type Book, type Bookshelf, formatRelativeTime } from "./bookshelf.types";
import { Button } from "./shared/button.component";
import { EmptyState } from "./shared/empty-state.component";
import { Tooltip } from "./shared/tooltip.component";

function BookCoverArt({ book }: { book: Book }) {
  const [coverUrl, setCoverUrl] = useState<string | null | undefined>(
    book.coverLink ? undefined : null,
  );
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const loadCover = () => {
      setHasError(false);
      if (!book.coverLink) {
        setCoverUrl(null);
        return;
      }
      getBookCoverUrl(book.id).then((url) => {
        if (!cancelled) {
          setCoverUrl(url ?? null);
        }
      });
    };

    loadCover();
    const unsub = subscribeBookCover(book.id, loadCover);
    return () => {
      cancelled = true;
      unsub();
    };
  }, [book.id, book.coverLink]);

  return (
    <BookCoverFrame
      src={!hasError ? coverUrl : null}
      alt={book.title}
      title={book.title}
      subtitle={book.author}
      tags={book.tags}
      fallbackBg={book.coverBg}
      fit="contain"
      loadingPlaceholder={Boolean(book.coverLink) && coverUrl === undefined && !hasError}
      onImageError={() => setHasError(true)}
    />
  );
}

export interface BookshelfContentProps {
  shelf: Bookshelf | null;
  allShelves?: Bookshelf[];
  onStartRename: (shelf: Bookshelf) => void;
  onRequestDelete: (shelf: Bookshelf) => void;
  onImportBook?: () => void;
  onOpenAddBook?: () => void;
  onCreateFirstShelf: () => void;
  onOpenBook?: (book: Book) => void;
  onOpenReader?: () => void;
  onEditBookRequest?: (book: Book) => void;
  onSetCustomCoverRequest?: (book: Book) => void;
  onRefreshCoverRequest?: (book: Book) => void;
  onMoveBook?: (bookId: string, fromShelfId: string, toShelfId: string) => void;
  onRemoveBookRequest?: (shelf: Bookshelf, book: Book) => void;
}

export function BookshelfContent({
  shelf,
  allShelves = [],
  onStartRename,
  onRequestDelete,
  onImportBook,
  onOpenAddBook,
  onCreateFirstShelf,
  onOpenBook,
  onOpenReader,
  onEditBookRequest,
  onSetCustomCoverRequest,
  onRefreshCoverRequest,
  onMoveBook,
  onRemoveBookRequest,
}: BookshelfContentProps) {
  const handleImport = onImportBook ?? onOpenAddBook;
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputId = useId();

  if (!shelf) {
    return (
      <main className={styles.ContentRoot}>
        <EmptyState
          icon={<LibraryIcon size={32} />}
          title="No bookshelves found"
          description="Create a custom bookshelf to organize and categorize your library."
          actions={
            <Button variant="primary" onClick={onCreateFirstShelf}>
              <FolderPlusIcon size={14} />
              <span>Create Bookshelf</span>
            </Button>
          }
        />
      </main>
    );
  }

  const filteredBooks = shelf.books.filter((b) => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return true;
    return (
      b.title.toLowerCase().includes(q) ||
      b.author.toLowerCase().includes(q) ||
      (b.tags && b.tags.some((t) => t.toLowerCase().includes(q)))
    );
  });

  return (
    <main className={styles.ContentRoot}>
      {/* ── Shelf Top Header ── */}
      <header className={styles.Header}>
        <div className={styles.HeaderLeft}>
          <div className={styles.HeaderTitleGroup}>
            <h1 className={styles.ShelfHeading}>{shelf.name}</h1>
          </div>
          <p className={styles.ShelfSubtitle}>
            <span>
              {shelf.books.length}{" "}
              {shelf.books.length === 1 ? "volume" : "volumes"} on shelf
            </span>
            <span>•</span>
            <span>
              {shelf.books.filter((b) => b.progress === 100).length} completed
            </span>
          </p>
        </div>

        <div className={styles.HeaderActions}>
          {/* Search in shelf */}
          <div className={styles.SearchBar}>
            <SearchIcon size={14} className={styles.SearchIcon} />
            <input
              id={searchInputId}
              type="search"
              className={styles.SearchInput}
              placeholder="Search in shelf…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          {/* Shelf Actions */}
          <Tooltip content="Rename this bookshelf">
            <Button variant="secondary" onClick={() => onStartRename(shelf)}>
              <PencilIcon size={13} />
              <span>Rename</span>
            </Button>
          </Tooltip>

          <Tooltip content="Remove this bookshelf">
            <Button variant="danger-outline" onClick={() => onRequestDelete(shelf)}>
              <Trash2Icon size={13} />
              <span>Remove</span>
            </Button>
          </Tooltip>

          {onOpenReader && (
            <Tooltip content="Open EPUB in reader">
              <Button variant="secondary" onClick={onOpenReader}>
                <BookMarkedIcon size={14} />
                <span>Open Reader</span>
              </Button>
            </Tooltip>
          )}

          <Button variant="primary" onClick={handleImport}>
            <PlusIcon size={14} />
            <span>Import Book</span>
          </Button>
        </div>
      </header>

      {/* ── Shelf Scroll Area & Book Grid ── */}
      <div className={styles.ScrollArea}>
        <div className={styles.Surface}>
          {filteredBooks.length > 0 ? (
            <div>
              <div className={styles.BookGrid}>
                {filteredBooks.map((book) => {
                  const otherShelves = allShelves.filter((s) => s.id !== shelf.id);
                  return (
                    <ContextMenu.Root key={book.id}>
                      <Tooltip content={`Read "${book.title}"`}>
                        <ContextMenu.Trigger
                          render={
                            <article
                              className={styles.BookCard}
                              tabIndex={0}
                              onClick={() => onOpenBook?.(book)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  onOpenBook?.(book);
                                }
                              }}
                              style={{ cursor: "pointer" }}
                            />
                          }
                        >
                          <div
                            className={`${styles.BookCoverWrapper} ${
                              book.coverLink ? styles.BookCoverWrapperHasImage : ""
                            }`}
                          >
                            <BookCoverArt book={book} />
                          </div>

                          <div className={styles.BookCardInfo}>
                            <h4 className={styles.BookTitle}>{book.title}</h4>
                            <p className={styles.BookAuthor}>{book.author}</p>
                            <div className={styles.BookMetaRow}>
                              <span className={styles.ProgressBadge}>
                                {book.progress}%
                              </span>
                              <span className={styles.LastRead}>{formatRelativeTime(book.lastRead)}</span>
                            </div>
                          </div>
                        </ContextMenu.Trigger>
                      </Tooltip>

                      <ContextMenu.Portal>
                        <ContextMenu.Positioner className={styles.ContextMenuPositioner}>
                          <ContextMenu.Popup className={styles.ContextMenuPopup}>
                            <ContextMenu.Item
                              className={styles.ContextMenuItem}
                              onClick={() => onOpenBook?.(book)}
                            >
                              <span className={styles.ContextMenuItemLabel}>
                                <BookOpenIcon size={14} />
                                <span>Open Book</span>
                              </span>
                            </ContextMenu.Item>

                            <ContextMenu.Item
                              className={styles.ContextMenuItem}
                              onClick={() => onEditBookRequest?.(book)}
                            >
                              <span className={styles.ContextMenuItemLabel}>
                                <PencilIcon size={14} />
                                <span>Edit Details…</span>
                              </span>
                            </ContextMenu.Item>

                            <ContextMenu.Item
                              className={styles.ContextMenuItem}
                              onClick={() => onSetCustomCoverRequest?.(book)}
                            >
                              <span className={styles.ContextMenuItemLabel}>
                                <ImagePlusIcon size={14} />
                                <span>Set Custom Cover…</span>
                              </span>
                            </ContextMenu.Item>

                            {book.isOnline && onRefreshCoverRequest && (
                              <ContextMenu.Item
                                className={styles.ContextMenuItem}
                                onClick={() => onRefreshCoverRequest(book)}
                              >
                                <span className={styles.ContextMenuItemLabel}>
                                  <RefreshCwIcon size={14} />
                                  <span>Refresh Cover from Source</span>
                                </span>
                              </ContextMenu.Item>
                            )}

                            <ContextMenu.SubmenuRoot>
                              <ContextMenu.SubmenuTrigger
                                className={styles.ContextMenuItem}
                                disabled={otherShelves.length === 0}
                              >
                                <span className={styles.ContextMenuItemLabel}>
                                  <FolderInputIcon size={14} />
                                  <span>Move to Shelf</span>
                                </span>
                                <ChevronRightIcon size={13} />
                              </ContextMenu.SubmenuTrigger>
                              <ContextMenu.Portal>
                                <ContextMenu.Positioner
                                  className={styles.ContextMenuPositioner}
                                  sideOffset={4}
                                >
                                  <ContextMenu.Popup className={styles.ContextMenuPopup}>
                                    {otherShelves.map((target) => (
                                      <ContextMenu.Item
                                        key={target.id}
                                        className={styles.ContextMenuItem}
                                        onClick={() =>
                                          onMoveBook?.(book.id, shelf.id, target.id)
                                        }
                                      >
                                        <span>{target.name}</span>
                                      </ContextMenu.Item>
                                    ))}
                                  </ContextMenu.Popup>
                                </ContextMenu.Positioner>
                              </ContextMenu.Portal>
                            </ContextMenu.SubmenuRoot>

                            <ContextMenu.Separator className={styles.ContextMenuSeparator} />

                            <ContextMenu.Item
                              className={`${styles.ContextMenuItem} ${styles.ContextMenuItemDanger}`}
                              onClick={() => onRemoveBookRequest?.(shelf, book)}
                            >
                              <span className={styles.ContextMenuItemLabel}>
                                <Trash2Icon size={14} />
                                <span>Remove from Shelf</span>
                              </span>
                            </ContextMenu.Item>
                          </ContextMenu.Popup>
                        </ContextMenu.Positioner>
                      </ContextMenu.Portal>
                    </ContextMenu.Root>
                  );
                })}
              </div>
              <div className={styles.PlankLedge} />
            </div>
          ) : (
            <EmptyState
              icon={<BookOpenIcon size={28} />}
              title={
                searchQuery
                  ? "No books match your query"
                  : "This bookshelf is empty"
              }
              description={
                searchQuery
                  ? `No books found for "${searchQuery}". Try a different keyword.`
                  : "Begin assembling your collection on this shelf by adding your first book."
              }
              actions={
                searchQuery ? (
                  <Button variant="secondary" onClick={() => setSearchQuery("")}>
                    Clear Search
                  </Button>
                ) : (
                  <Button variant="primary" onClick={handleImport}>
                    <PlusIcon size={14} />
                    <span>Import Book</span>
                  </Button>
                )
              }
            />
          )}
        </div>
      </div>
    </main>
  );
}
