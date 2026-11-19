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
import styles from "./bookshelf-content.module.css";
import { type Book, type Bookshelf, formatRelativeTime } from "./bookshelf.types";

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

  if (book.coverLink && coverUrl === undefined && !hasError) {
    return <div className={styles.BookCoverImageFrame} />;
  }

  if (coverUrl && !hasError) {
    return (
      <div className={styles.BookCoverImageFrame}>
        <img
          src={coverUrl}
          alt={book.title}
          className={styles.BookCoverImage}
          onError={() => setHasError(true)}
        />
      </div>
    );
  }

  return (
    <div
      className={styles.BookCover}
      style={{ background: book.coverBg }}
    >
      <div className={styles.BookSpine} />
      <div className={styles.BookCoverContent}>
        {book.tags && book.tags.length > 0 && (
          <div className={styles.BookCoverTagList}>
            {book.tags.map((tag) => (
              <span key={tag} className={styles.BookCoverTag}>
                {tag}
              </span>
            ))}
          </div>
        )}
        <h3 className={styles.BookCoverTitle}>{book.title}</h3>
        <p className={styles.BookCoverAuthor}>{book.author}</p>
      </div>
    </div>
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
        <div className={styles.EmptyContainer}>
          <div className={styles.EmptyIconWrapper}>
            <LibraryIcon size={32} />
          </div>
          <h3 className={styles.EmptyTitle}>No bookshelves found</h3>
          <p className={styles.EmptyDescription}>
            Create a custom bookshelf to organize and categorize your library.
          </p>
          <button
            type="button"
            className={styles.PrimaryBtn}
            onClick={onCreateFirstShelf}
          >
            <FolderPlusIcon size={14} />
            <span>Create Bookshelf</span>
          </button>
        </div>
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
          <button
            type="button"
            className={styles.SecondaryBtn}
            onClick={() => onStartRename(shelf)}
            title="Rename this bookshelf"
          >
            <PencilIcon size={13} />
            <span>Rename</span>
          </button>

          <button
            type="button"
            className={`${styles.SecondaryBtn} ${styles.DeleteBtn}`}
            onClick={() => onRequestDelete(shelf)}
            title="Remove this bookshelf"
          >
            <Trash2Icon size={13} />
            <span>Remove</span>
          </button>

          {onOpenReader && (
            <button
              type="button"
              className={styles.SecondaryBtn}
              onClick={onOpenReader}
              title="Open EPUB in reader"
            >
              <BookMarkedIcon size={14} />
              <span>Open Reader</span>
            </button>
          )}

          <button
            type="button"
            className={styles.PrimaryBtn}
            onClick={handleImport}
          >
            <PlusIcon size={14} />
            <span>Import Book</span>
          </button>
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
                            title={`Read "${book.title}"`}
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
            <div className={styles.EmptyContainer}>
              <div className={styles.EmptyIconWrapper}>
                <BookOpenIcon size={28} />
              </div>
              <h3 className={styles.EmptyTitle}>
                {searchQuery
                  ? "No books match your query"
                  : "This bookshelf is empty"}
              </h3>
              <p className={styles.EmptyDescription}>
                {searchQuery
                  ? `No books found for "${searchQuery}". Try a different keyword.`
                  : "Begin assembling your collection on this shelf by adding your first book."}
              </p>
              {searchQuery ? (
                <button
                  type="button"
                  className={styles.SecondaryBtn}
                  onClick={() => setSearchQuery("")}
                >
                  Clear Search
                </button>
              ) : (
                <button
                  type="button"
                  className={styles.EmptyActionBtn}
                  onClick={handleImport}
                >
                  <PlusIcon size={14} />
                  <span>Import Book</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
