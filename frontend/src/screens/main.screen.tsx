import { Field } from "@base-ui/react/field";
import { AppBar } from "@/components/app-bar.component";
import { BookshelfContent } from "@/components/bookshelf-content.component";
import { Button } from "@/components/shared/button.component";
import { EmptyState } from "@/components/shared/empty-state.component";
import { EpubReader } from "@/components/epub-reader.component";
import { KeyboardShortcutsModal } from "@/components/keyboard-shortcuts-modal.component";
import { Modal } from "@/components/shared/modal.component";
import type { ActiveReaderCommands } from "@/components/reader-commands.types";
import { ReaderDictionaryModal } from "@/components/reader-dictionary-modal.component";
import { SettingsDialog, type SettingsTab } from "@/components/settings-dialog.component";
import { Sidebar } from "@/components/sidebar.component";
import type {
  Book,
  Bookshelf,
  OnlineSourceBook,
  TabItem,
} from "@/components/bookshelf.types";
import { DEFAULT_COVER_BG, isValidHexColor } from "@/components/bookshelf.types";
import { BrowseOnline } from "@/components/browse-online.component";
import { OnlineNovelReader } from "@/components/online-novel-reader.component";
import { TabBar } from "@/components/tab-bar.component";
import { useTranslationStatus } from "@/hooks/use-translation-status";
import {
  getBookFile,
  invalidateBookCover,
  storeBookCover,
  storeBookFile,
} from "@/utils/book-file-store";
import { logger } from "@/utils/logger";
import { BOOK_FILE_ACCEPT, stripBookExtension } from "@/utils/book-formats";
import { parseEpubMetadata } from "@/utils/parse-epub";
import { useWebSearchEngine } from "@/utils/web-search";
import { BookMarkedIcon, BookOpenIcon, CheckIcon, GlobeIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookshelfService,
  ConfigService,
  OnlineSourcesService,
  TranslationService,
} from "../../bindings/theia/internal/service";
import type { Book as ServiceBook, Bookshelf as ServiceBookshelf } from "../../bindings/theia/internal/service";
import styles from "./main.screen.module.css";

/**
 * normalizeBook converts a service book (which may have null arrays) to the UI Book type.
 */
function normalizeBook(b: ServiceBook): Book {
  return {
    id: b.id,
    title: b.title,
    author: b.author,
    progress: b.progress ?? 0,
    lastRead: b.lastRead ?? 0,
    tags: b.tags ?? [],
    coverBg: b.coverBg || DEFAULT_COVER_BG,
    coverLink: b.coverLink ?? "",
    resourceLink: b.resourceLink ?? "",
    isOnline: Boolean(b.isOnline),
  };
}

/**
 * normalizeShelf converts a service bookshelf to the UI Bookshelf type.
 */
function normalizeShelf(s: ServiceBookshelf): Bookshelf {
  return {
    id: s.id,
    name: s.name,
    books: (s.books ?? []).map(normalizeBook),
  };
}

export function MainScreen() {
  const [shelves, setShelves] = useState<Bookshelf[]>([]);
  const [tabs, setTabs] = useState<TabItem[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>("");

  // Sidebar visibility & app theme / settings
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isTopChromeVisible, setIsTopChromeVisible] = useState(true);
  const [isDarkMode, setIsDarkMode] = useState<boolean>(false);
  const [isThemeLoaded, setIsThemeLoaded] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>("general");
  const [onlineRuntimeRefreshKey, setOnlineRuntimeRefreshKey] = useState(0);

  // Modals state
  const [isCreatingShelfModalOpen, setIsCreatingShelfModalOpen] = useState(false);
  const [newShelfModalName, setNewShelfModalName] = useState("");
  const [deletingShelf, setDeletingShelf] = useState<Bookshelf | null>(null);
  const [renamingShelf, setRenamingShelf] = useState<Bookshelf | null>(null);
  const [renameShelfName, setRenameShelfName] = useState("");
  const [editingBook, setEditingBook] = useState<Book | null>(null);
  const [editBookTitle, setEditBookTitle] = useState("");
  const [editBookAuthor, setEditBookAuthor] = useState("");
  const [editBookTags, setEditBookTags] = useState("");
  const [editBookCoverBg, setEditBookCoverBg] = useState(DEFAULT_COVER_BG);
  const [removingBook, setRemovingBook] = useState<{ shelf: Bookshelf; book: Book } | null>(null);
  const [isDictionaryOpen, setIsDictionaryOpen] = useState(false);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [recentBooks, setRecentBooks] = useState<Book[]>([]);
  const [activeReaderCommands, setActiveReaderCommands] = useState<ActiveReaderCommands | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const coverFileInputRef = useRef<HTMLInputElement>(null);
  const coverTargetBookIdRef = useRef<string | null>(null);

  const webSearchEngine = useWebSearchEngine(onlineRuntimeRefreshKey);
  const {
    status: translationStatus,
    recheck: recheckTranslationStatus,
  } = useTranslationStatus(onlineRuntimeRefreshKey);

  // Track online books imported
  const [importedBookIds, setImportedBookIds] = useState<Set<string>>(new Set());

  // Load recently read books from BookshelfService (backed by recently_read SQLite table)
  const loadRecentBooks = useCallback(async () => {
    try {
      const data = await BookshelfService.GetRecentlyReadBooks();
      setRecentBooks((data ?? []).map(normalizeBook));
    } catch (err) {
      logger.warn("main.screen", "Failed to load recently read books", err);
    }
  }, []);

  // Load bookshelves from the service on mount
  const loadShelves = async () => {
    try {
      const data = await BookshelfService.GetBookshelves();
      const loaded = (data ?? []).map(normalizeShelf);
      setShelves(loaded);

      // Open the first shelf in a tab if tabs are currently empty
      setTabs((prevTabs) => {
        if (prevTabs.length > 0) return prevTabs;
        if (loaded.length > 0) {
          const first = loaded[0];
          const initialTab: TabItem = {
            id: `tab-shelf-${first.id}`,
            type: "shelf",
            title: first.name,
            shelfId: first.id,
          };
          setActiveTabId(initialTab.id);
          return [initialTab];
        }
        return [];
      });
    } catch (err) {
      logger.error("main.screen", "Failed to load bookshelves from service", err);
    }
  };

  const refreshImportedOnlineKeys = useCallback(async () => {
    try {
      const keys = await OnlineSourcesService.GetImportedOnlineNovelKeys();
      setImportedBookIds(new Set(keys ?? []));
    } catch (err) {
      console.warn("Failed to load imported online novel keys:", err);
    }
  }, []);

  useEffect(() => {
    void loadShelves();
    void loadRecentBooks();
    void refreshImportedOnlineKeys();
    ConfigService.GetConfigData()
      .then((cfg) => {
        setIsDarkMode(Boolean(cfg.darkMode));
        setIsThemeLoaded(true);
      })
      .catch((err) => {
        console.warn("Failed to load config:", err);
        setIsThemeLoaded(true);
      });
  }, [loadRecentBooks, refreshImportedOnlineKeys]);

  useEffect(() => {
    if (!isThemeLoaded) return;
    const root = document.documentElement;
    if (isDarkMode) {
      root.setAttribute("data-theme", "dark");
      root.classList.add("dark");
    } else {
      root.setAttribute("data-theme", "light");
      root.classList.remove("dark");
    }
    ConfigService.SetDarkMode(isDarkMode).catch((err) => {
      console.warn("Failed to persist darkMode:", err);
    });
  }, [isDarkMode, isThemeLoaded]);

  // Determine current active tab
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;

  useEffect(() => {
    if (activeTab?.type !== "reader") {
      setActiveReaderCommands(null);
    }
  }, [activeTab?.type]);

  // Determine active bookshelf for content / target
  const activeShelfId = activeTab?.type === "shelf" ? activeTab.shelfId : shelves[0]?.id;
  const activeShelf = shelves.find((s) => s.id === activeShelfId) ?? shelves[0] ?? null;

  // Hide app side menu when entering reader Focus Mode and restore on exit
  const isReaderFocusMode = Boolean(activeReaderCommands?.isFocusMode);
  const isSidebarOpenRef = useRef(isSidebarOpen);
  isSidebarOpenRef.current = isSidebarOpen;
  const sidebarBeforeFocusRef = useRef<boolean | null>(null);
  const prevFocusModeRef = useRef(false);

  useEffect(() => {
    const wasFocused = prevFocusModeRef.current;
    prevFocusModeRef.current = isReaderFocusMode;
    if (isReaderFocusMode && !wasFocused) {
      sidebarBeforeFocusRef.current = isSidebarOpenRef.current;
      setIsSidebarOpen(false);
    } else if (!isReaderFocusMode && wasFocused) {
      if (sidebarBeforeFocusRef.current !== null) {
        setIsSidebarOpen(sidebarBeforeFocusRef.current);
        sidebarBeforeFocusRef.current = null;
      }
    }
  }, [isReaderFocusMode]);

  // Toggle sidebar
  const handleToggleSidebar = () => {
    sidebarBeforeFocusRef.current = null;
    setIsSidebarOpen((prev) => !prev);
  };

  // Toggle AppBar & TabBar visibility together
  const handleToggleTopChrome = useCallback(() => {
    setIsTopChromeVisible((prev) => !prev);
  }, []);

  // Open / focus a bookshelf tab
  const handleSelectShelf = (shelfId: string) => {
    const targetShelf = shelves.find((s) => s.id === shelfId);
    if (!targetShelf) return;

    const existingTab = tabs.find((t) => t.type === "shelf" && t.shelfId === shelfId);
    if (existingTab) {
      setActiveTabId(existingTab.id);
    } else {
      const newTab: TabItem = {
        id: `tab-shelf-${shelfId}`,
        type: "shelf",
        title: targetShelf.name,
        shelfId: targetShelf.id,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
    }
  };

  // Open / focus the browse tab
  const handleSelectBrowse = () => {
    const existingTab = tabs.find((t) => t.type === "browse");
    if (existingTab) {
      setActiveTabId(existingTab.id);
    } else {
      const newTab: TabItem = {
        id: "tab-browse",
        type: "browse",
        title: "Browse Online",
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
    }
  };

  // Close a tab
  const handleCloseTab = (tabIdToClose: string) => {
    const tabIndex = tabs.findIndex((t) => t.id === tabIdToClose);
    if (tabIndex === -1) return;

    const nextTabs = tabs.filter((t) => t.id !== tabIdToClose);
    setTabs(nextTabs);

    // If the closed tab was active, switch to adjacent tab
    if (activeTabId === tabIdToClose) {
      const nextActiveTab = nextTabs[tabIndex] ?? nextTabs[tabIndex - 1] ?? nextTabs[0] ?? null;
      setActiveTabId(nextActiveTab?.id ?? "");
    }
  };

  const handleCloseOtherTabs = () => {
    if (!activeTabId) return;
    setTabs((prev) => prev.filter((t) => t.id === activeTabId));
  };

  const handleCloseAllTabs = () => {
    setTabs([]);
    setActiveTabId("");
  };

  const handleClearRecentBooks = async () => {
    try {
      await BookshelfService.ClearRecentlyRead();
      setRecentBooks([]);
    } catch (err) {
      console.warn("Failed to clear recently read books:", err);
    }
  };

  const handleReloadLibrary = async () => {
    await Promise.all([loadShelves(), loadRecentBooks(), refreshImportedOnlineKeys()]);
  };

  const handleUnloadTranslationModel = async () => {
    try {
      await TranslationService.UnloadTranslationModel();
      setOnlineRuntimeRefreshKey((k) => k + 1);
      await recheckTranslationStatus();
    } catch (err) {
      console.warn("Failed to unload translation model:", err);
    }
  };

  const handleConfirmCreateShelfModal = async () => {
    const trimmed = newShelfModalName.trim();
    if (!trimmed) return;
    await handleAddShelf(trimmed);
    setIsCreatingShelfModalOpen(false);
    setNewShelfModalName("");
  };

  // Open reader tab for a specific book (EPUB or Online Novel Playlist)
  const handleOpenReaderForBook = async (
    targetBook: Book,
    initialChapterPath?: string,
  ) => {
    if (targetBook.id) {
      void BookshelfService.RecordRecentlyRead(targetBook.id)
        .then(() => loadRecentBooks())
        .catch((err) => {
          console.warn("Failed to record recently read book:", err);
        });
    }

    const existingTab = tabs.find(
      (t) => t.type === "reader" && t.book?.id === targetBook.id,
    );
    if (existingTab) {
      if (initialChapterPath) {
        setTabs((prev) =>
          prev.map((t) =>
            t.id === existingTab.id
              ? { ...t, book: targetBook, initialChapterPath }
              : t,
          ),
        );
      }
      setActiveTabId(existingTab.id);
      return;
    }

    const isOnlineBook =
      Boolean(targetBook.isOnline) ||
      Boolean(targetBook.resourceLink?.toLowerCase().endsWith(".json"));
    const file = isOnlineBook ? undefined : await getBookFile(targetBook.id);
    const newTab: TabItem = {
      id: `tab-reader-${targetBook.id}`,
      type: "reader",
      title: targetBook.title,
      book: targetBook,
      file,
      initialChapterPath,
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  };

  // Open general reader tab
  const handleOpenGeneralReader = (file?: File | Blob) => {
    const newTab: TabItem = {
      id: `tab-reader-${Date.now()}`,
      type: "reader",
      title: file instanceof File ? stripBookExtension(file.name) : "Book Reader",
      file,
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  };

  // Update book reading progress and lastRead in BookshelfService
  const handleUpdateBookProgress = useCallback(async (bookId: string, progress: number) => {
    try {
      const now = Date.now();
      await BookshelfService.UpdateBookProgress(bookId, progress, now);
      setShelves((prev) =>
        prev.map((s) => ({
          ...s,
          books: s.books.map((b) =>
            b.id === bookId ? { ...b, progress, lastRead: now } : b,
          ),
        })),
      );
      setRecentBooks((prev) =>
        prev.map((b) => (b.id === bookId ? { ...b, progress, lastRead: now } : b)),
      );
    } catch (err) {
      console.warn("Failed to persist book progress:", err);
    }
  }, []);

  // Add shelf via BookshelfService
  const handleAddShelf = async (name: string) => {
    try {
      const created = await BookshelfService.CreateBookshelf(name);
      if (!created) return;

      const newShelf = normalizeShelf(created);
      setShelves((prev) => [...prev, newShelf]);

      // Open a new tab for the newly created shelf
      const newTab: TabItem = {
        id: `tab-shelf-${newShelf.id}`,
        type: "shelf",
        title: newShelf.name,
        shelfId: newShelf.id,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
    } catch (err) {
      console.error("Failed to create bookshelf:", err);
    }
  };

  // Rename shelf via BookshelfService
  const handleRenameShelf = async (shelfId: string, newName: string) => {
    try {
      await BookshelfService.RenameBookshelf(shelfId, newName);
      setShelves((prev) =>
        prev.map((s) => (s.id === shelfId ? { ...s, name: newName } : s))
      );
      // Update matching tab title
      setTabs((prev) =>
        prev.map((t) =>
          t.type === "shelf" && t.shelfId === shelfId ? { ...t, title: newName } : t
        )
      );
    } catch (err) {
      console.error("Failed to rename bookshelf:", err);
    }
  };

  // Open modal popup to rename shelf
  const handleOpenRename = (shelf: Bookshelf) => {
    setRenamingShelf(shelf);
    setRenameShelfName(shelf.name);
  };

  // Confirm rename from modal popup
  const handleConfirmRename = async () => {
    if (!renamingShelf) return;
    const trimmed = renameShelfName.trim();
    if (!trimmed) return;

    if (trimmed !== renamingShelf.name) {
      await handleRenameShelf(renamingShelf.id, trimmed);
    }
    setRenamingShelf(null);
    setRenameShelfName("");
  };

  // Reorder shelves via drag and drop and persist to BookshelfService
  const handleReorderShelves = async (newShelves: Bookshelf[]) => {
    setShelves(newShelves);
    try {
      await BookshelfService.ReorderBookshelves(newShelves.map((s) => s.id));
    } catch (err) {
      console.error("Failed to persist reordered bookshelves:", err);
      // Refresh to restore accurate backend state
      const data = await BookshelfService.GetBookshelves();
      if (data) {
        setShelves(data.map(normalizeShelf));
      }
    }
  };

  // Confirm delete shelf via BookshelfService
  const handleConfirmDelete = async () => {
    if (!deletingShelf) return;

    const shelfToDeleteId = deletingShelf.id;
    try {
      await BookshelfService.DeleteBookshelf(shelfToDeleteId);
      const nextShelves = shelves.filter((s) => s.id !== shelfToDeleteId);
      setShelves(nextShelves);

      // Close any tabs related to this shelf
      const nextTabs = tabs.filter((t) => t.shelfId !== shelfToDeleteId);
      setTabs(nextTabs);

      if (activeTab?.shelfId === shelfToDeleteId) {
        setActiveTabId(nextTabs[0]?.id ?? "");
      }
      void refreshImportedOnlineKeys();
      void loadRecentBooks();
    } catch (err) {
      console.error("Failed to delete bookshelf:", err);
    } finally {
      setDeletingShelf(null);
    }
  };

  // Trigger file selection for importing an EPUB
  const handleTriggerImportBook = () => {
    fileInputRef.current?.click();
  };

  // Open Edit Book modal
  const handleOpenEditBook = (book: Book) => {
    setEditingBook(book);
    setEditBookTitle(book.title);
    setEditBookAuthor(book.author);
    setEditBookTags((book.tags ?? []).join(", "));
    setEditBookCoverBg(book.coverBg || DEFAULT_COVER_BG);
  };

  // Confirm Edit Book details via BookshelfService
  const handleConfirmEditBook = async () => {
    if (!editingBook) return;
    const trimmedTitle = editBookTitle.trim();
    if (!trimmedTitle) return;

    const trimmedAuthor = editBookAuthor.trim() || "Unknown";
    const parsedTags = editBookTags
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const trimmedBg = editBookCoverBg.trim();
    const coverBg = isValidHexColor(trimmedBg) ? trimmedBg : editingBook.coverBg || DEFAULT_COVER_BG;

    const updatedBook: Book = {
      ...editingBook,
      title: trimmedTitle,
      author: trimmedAuthor,
      tags: parsedTags,
      coverBg,
    };

    try {
      await BookshelfService.UpdateBook({
        id: updatedBook.id,
        title: updatedBook.title,
        author: updatedBook.author,
        progress: updatedBook.progress,
        lastRead: updatedBook.lastRead,
        tags: updatedBook.tags,
        coverBg: updatedBook.coverBg,
        coverLink: updatedBook.coverLink ?? "",
        resourceLink: updatedBook.resourceLink ?? "",
        isOnline: Boolean(updatedBook.isOnline),
      });

      setShelves((prev) =>
        prev.map((s) => ({
          ...s,
          books: s.books.map((b) => (b.id === updatedBook.id ? updatedBook : b)),
        })),
      );
      setTabs((prev) =>
        prev.map((t) =>
          t.type === "reader" && t.book?.id === updatedBook.id
            ? { ...t, title: updatedBook.title, book: updatedBook }
            : t,
        ),
      );
      setRecentBooks((prev) =>
        prev.map((b) => (b.id === updatedBook.id ? updatedBook : b)),
      );
      setEditingBook(null);
    } catch (err) {
      console.error("Failed to update book:", err);
    }
  };

  // Trigger file selection for setting a custom book cover
  const handleSetCustomCoverRequest = (book: Book) => {
    coverTargetBookIdRef.current = book.id;
    coverFileInputRef.current?.click();
  };

  // Save selected custom cover image (resized & converted to WebP by backend)
  const handleCoverFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    const targetBookId = coverTargetBookIdRef.current;
    coverTargetBookIdRef.current = null;
    if (!file || !targetBookId) return;

    const coverPath = await storeBookCover(targetBookId, file);
    if (coverPath) {
      setShelves((prev) =>
        prev.map((s) => ({
          ...s,
          books: s.books.map((b) =>
            b.id === targetBookId ? { ...b, coverLink: coverPath } : b,
          ),
        })),
      );
    }
  };

  // Move book between shelves via BookshelfService
  const handleMoveBook = async (
    bookId: string,
    fromShelfId: string,
    toShelfId: string,
  ) => {
    if (fromShelfId === toShelfId) return;
    try {
      await BookshelfService.MoveBook(bookId, fromShelfId, toShelfId);
      setShelves((prev) => {
        const sourceShelf = prev.find((s) => s.id === fromShelfId);
        const movingBook = sourceShelf?.books.find((b) => b.id === bookId);
        if (!movingBook) return prev;
        return prev.map((s) => {
          if (s.id === fromShelfId) {
            return { ...s, books: s.books.filter((b) => b.id !== bookId) };
          }
          if (s.id === toShelfId) {
            return {
              ...s,
              books: [movingBook, ...s.books.filter((b) => b.id !== bookId)],
            };
          }
          return s;
        });
      });
    } catch (err) {
      console.error("Failed to move book:", err);
    }
  };

  // Confirm removing a book from a shelf
  const handleConfirmRemoveBook = async () => {
    if (!removingBook) return;
    const { shelf: targetShelf, book: targetBook } = removingBook;
    try {
      await BookshelfService.RemoveBookFromShelf(targetShelf.id, targetBook.id);
      const nextShelves = shelves.map((s) =>
        s.id === targetShelf.id
          ? { ...s, books: s.books.filter((b) => b.id !== targetBook.id) }
          : s,
      );
      setShelves(nextShelves);

      const stillExists = nextShelves.some((s) =>
        s.books.some((b) => b.id === targetBook.id),
      );
      if (!stillExists) {
        const readerTabId = `tab-reader-${targetBook.id}`;
        const nextTabs = tabs.filter((t) => t.id !== readerTabId);
        setTabs(nextTabs);
        if (activeTabId === readerTabId) {
          setActiveTabId(nextTabs[0]?.id ?? "");
        }
        void refreshImportedOnlineKeys();
        void loadRecentBooks();
      }
    } catch (err) {
      console.error("Failed to remove book from shelf:", err);
    } finally {
      setRemovingBook(null);
    }
  };

  // Import EPUB file directly to active shelf after parsing metadata
  const handleImportEpubFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    let targetShelf = activeShelf;
    if (!targetShelf) {
      if (shelves.length > 0) {
        targetShelf = shelves[0];
      } else {
        try {
          const created = await BookshelfService.CreateBookshelf("My Bookshelf");
          if (created) {
            targetShelf = normalizeShelf(created);
            setShelves([targetShelf]);
          }
        } catch (err) {
          console.error("Failed to create initial bookshelf for import:", err);
          return;
        }
      }
    }

    if (!targetShelf) return;

    try {
      const meta = await parseEpubMetadata(file);

      const bookPayload: ServiceBook = {
        id: "",
        title: meta.title,
        author: meta.author,
        progress: 0,
        lastRead: Date.now(),
        tags: meta.tags,
        coverBg: meta.coverBg,
        coverLink: "",
        resourceLink: "",
        isOnline: false,
      };

      const savedBook = await BookshelfService.AddBookToShelf(targetShelf.id, bookPayload);
      if (savedBook) {
        const storedPath = await storeBookFile(savedBook.id, file);
        const coverPath = meta.coverBlob
          ? await storeBookCover(savedBook.id, meta.coverBlob)
          : undefined;
        const normalized = normalizeBook(savedBook);
        if (storedPath) {
          normalized.resourceLink = storedPath;
        }
        if (coverPath) {
          normalized.coverLink = coverPath;
        }
        setShelves((prev) =>
          prev.map((s) =>
            s.id === targetShelf!.id
              ? { ...s, books: [normalized, ...s.books.filter((b) => b.id !== normalized.id)] }
              : s
          )
        );
      }
    } catch (err) {
      logger.error("main.screen", "Failed to import EPUB book", err);
    }
  };

  // Refresh cover thumbnail from online source for an imported online book
  const handleRefreshBookCover = async (targetBook: Book) => {
    const res = await OnlineSourcesService.RefreshOnlineNovelCover(targetBook.id);
    if (res.errorCode || res.error) {
      throw new Error(res.error || "Failed to refresh cover from source.");
    }
    if (res.coverLink) {
      setShelves((prev) =>
        prev.map((s) => ({
          ...s,
          books: s.books.map((b) =>
            b.id === targetBook.id ? { ...b, coverLink: res.coverLink } : b,
          ),
        })),
      );
      setTabs((prev) =>
        prev.map((t) =>
          t.type === "reader" && t.book?.id === targetBook.id
            ? { ...t, book: { ...t.book, coverLink: res.coverLink } }
            : t,
        ),
      );
      invalidateBookCover(targetBook.id);
    }
  };

  // Import online book to active shelf via OnlineSourcesService (saves cover & playlist.json)
  const handleImportOnlineBook = async (onlineBook: OnlineSourceBook): Promise<Book | null> => {
    let targetShelf = activeShelf;

    // If no shelf currently exists or is selected, create a default one
    if (!targetShelf) {
      if (shelves.length > 0) {
        targetShelf = shelves[0];
      } else {
        try {
          const created = await BookshelfService.CreateBookshelf("My Bookshelf");
          if (created) {
            targetShelf = normalizeShelf(created);
            setShelves([targetShelf]);
          }
        } catch (err) {
          console.error("Failed to create initial bookshelf for import:", err);
          return null;
        }
      }
    }

    if (!targetShelf) return null;

    try {
      const savedBook = await OnlineSourcesService.ImportOnlineNovel({
        shelfId: targetShelf.id,
        pluginId: onlineBook.pluginId,
        pluginLang: onlineBook.pluginLang ?? "",
        novelPath: onlineBook.novelPath,
        sourceUrl: onlineBook.sourceUrl ?? "",
        title: onlineBook.title,
        author: onlineBook.author,
        coverUrl: onlineBook.coverUrl ?? "",
        coverBg: onlineBook.coverBg,
        tags: onlineBook.tags,
        chapters: onlineBook.chapters ?? [],
      });
      if (savedBook) {
        const normalized = normalizeBook(savedBook);
        if (normalized.coverLink) {
          invalidateBookCover(normalized.id);
        }
        setShelves((prev) =>
          prev.map((s) =>
            s.id === targetShelf!.id
              ? { ...s, books: [normalized, ...s.books.filter((b) => b.id !== normalized.id)] }
              : s
          )
        );
        setImportedBookIds((prev) => new Set(prev).add(onlineBook.id));
        return normalized;
      }
    } catch (err) {
      logger.error("main.screen", "Failed to import online book", err);
    }
    return null;
  };

  // Import (if needed) and open an online novel directly at a selected chapter
  const handleOpenOnlineChapter = async (
    onlineBook: OnlineSourceBook,
    chapterPath: string,
  ) => {
    const saved = await handleImportOnlineBook(onlineBook);
    if (saved) {
      await handleOpenReaderForBook(saved, chapterPath);
    }
  };

  return (
    <>
      <AppBar
        isDarkMode={isDarkMode}
        onDarkModeChange={setIsDarkMode}
        onOpenSettings={(tab) => {
          setSettingsInitialTab(tab ?? "general");
          setIsSettingsOpen(true);
        }}
        onImportEpub={handleTriggerImportBook}
        onOpenGeneralReader={() => handleOpenGeneralReader()}
        onNewShelf={() => {
          setNewShelfModalName("");
          setIsCreatingShelfModalOpen(true);
        }}
        recentBooks={recentBooks}
        onOpenBook={(book) => void handleOpenReaderForBook(book)}
        onClearRecentBooks={() => void handleClearRecentBooks()}
        hasActiveTab={Boolean(activeTab)}
        tabCount={tabs.length}
        onCloseActiveTab={() => {
          if (activeTabId) handleCloseTab(activeTabId);
        }}
        onCloseOtherTabs={handleCloseOtherTabs}
        onCloseAllTabs={handleCloseAllTabs}
        isSidebarOpen={isSidebarOpen}
        onToggleSidebar={handleToggleSidebar}
        isTopChromeVisible={isTopChromeVisible}
        onToggleTopChrome={handleToggleTopChrome}
        onSelectBrowse={handleSelectBrowse}
        activeReaderCommands={activeReaderCommands}
        onOpenDictionary={() => setIsDictionaryOpen(true)}
        isTranslationModelLoaded={Boolean(translationStatus?.modelLoaded)}
        onUnloadTranslationModel={() => void handleUnloadTranslationModel()}
        onToolsMenuOpen={() => void recheckTranslationStatus()}
        onReloadLibrary={() => void handleReloadLibrary()}
        onOpenShortcuts={() => setIsShortcutsOpen(true)}
      />

      <div className={styles.WorkspaceRoot}>
        {/* ── Left Sidebar (Hidable & Reorderable) ── */}
        <Sidebar
          isOpen={isSidebarOpen}
          shelves={shelves}
          selectedShelfId={activeShelf?.id ?? ""}
          viewMode={activeTab?.type === "browse" ? "browse" : "shelf"}
          onSelectShelf={handleSelectShelf}
          onAddShelf={handleAddShelf}
          onRenameShelf={handleRenameShelf}
          onRenameShelfRequest={handleOpenRename}
          onDeleteShelfRequest={(shelf) => setDeletingShelf(shelf)}
          onSelectBrowse={handleSelectBrowse}
          onReorderShelves={handleReorderShelves}
        />

        {/* ── Right Content Container with Tabs Atop ── */}
        <div className={styles.ContentWrapper}>
          {isTopChromeVisible && (
            <TabBar
              isSidebarOpen={isSidebarOpen}
              onToggleSidebar={handleToggleSidebar}
              tabs={tabs}
              activeTabId={activeTabId}
              onSelectTab={(tabId) => setActiveTabId(tabId)}
              onCloseTab={handleCloseTab}
            />
          )}

          {/* Active Tab View */}
          {activeTab ? (
            activeTab.type === "browse" ? (
              <BrowseOnline
                activeShelf={activeShelf}
                onImportBook={async (b) => {
                  await handleImportOnlineBook(b);
                }}
                onOpenChapter={handleOpenOnlineChapter}
                importedBookIds={importedBookIds}
                runtimeRefreshKey={onlineRuntimeRefreshKey}
                onOpenOnlineSettings={() => {
                  setSettingsInitialTab("online");
                  setIsSettingsOpen(true);
                }}
              />
            ) : activeTab.type === "reader" ? (
              activeTab.book &&
              (activeTab.book.isOnline ||
                activeTab.book.resourceLink?.toLowerCase().endsWith(".json")) ? (
                <OnlineNovelReader
                  book={activeTab.book}
                  initialChapterPath={activeTab.initialChapterPath}
                  onBack={() => handleCloseTab(activeTab.id)}
                  onUpdateProgress={handleUpdateBookProgress}
                  onRefreshCover={handleRefreshBookCover}
                  translationRefreshKey={onlineRuntimeRefreshKey}
                  onOpenTranslationSettings={() => {
                    setSettingsInitialTab("translation");
                    setIsSettingsOpen(true);
                  }}
                  onRegisterReaderCommands={setActiveReaderCommands}
                />
              ) : (
                <EpubReader
                  book={activeTab.book}
                  initialFile={activeTab.file}
                  onBack={() => handleCloseTab(activeTab.id)}
                  onUpdateProgress={handleUpdateBookProgress}
                  translationRefreshKey={onlineRuntimeRefreshKey}
                  onOpenTranslationSettings={() => {
                    setSettingsInitialTab("translation");
                    setIsSettingsOpen(true);
                  }}
                  onRegisterReaderCommands={setActiveReaderCommands}
                />
              )
            ) : (
              <BookshelfContent
                shelf={activeShelf}
                allShelves={shelves}
                onStartRename={handleOpenRename}
                onRequestDelete={(shelf) => setDeletingShelf(shelf)}
                onImportBook={handleTriggerImportBook}
                onCreateFirstShelf={() => handleAddShelf("New Bookshelf")}
                onOpenBook={handleOpenReaderForBook}
                onOpenReader={() => handleOpenGeneralReader()}
                onEditBookRequest={handleOpenEditBook}
                onSetCustomCoverRequest={handleSetCustomCoverRequest}
                onRefreshCoverRequest={(book) => {
                  void handleRefreshBookCover(book).catch((err) => {
                    console.warn("Failed to refresh online cover:", err);
                  });
                }}
                onMoveBook={handleMoveBook}
                onRemoveBookRequest={(shelf, book) => setRemovingBook({ shelf, book })}
              />
            )
          ) : (
            /* No Tabs Open Empty State */
            <EmptyState
              variant="plain"
              icon={<BookOpenIcon size={28} />}
              title="No Tabs Open"
              description="Select any bookshelf from the sidebar or browse online public domain sources to open a new tab."
              actions={
                <>
                  {shelves.length === 0 && (
                    <Button
                      variant="primary"
                      size="lg"
                      onClick={() => handleAddShelf("New Bookshelf")}
                    >
                      <PlusIcon size={14} />
                      <span>Create Bookshelf</span>
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="lg"
                    onClick={() => handleOpenGeneralReader()}
                  >
                    <BookMarkedIcon size={14} />
                    <span>Open Book Reader</span>
                  </Button>

                  <Button
                    variant="secondary"
                    size="lg"
                    onClick={handleSelectBrowse}
                  >
                    <GlobeIcon size={14} />
                    <span>Browse Online</span>
                  </Button>
                </>
              }
            />
          )}
        </div>
      </div>

      {/* ── Delete Bookshelf Confirmation ── */}
      <Modal
        variant="alert"
        size="sm"
        open={Boolean(deletingShelf)}
        onOpenChange={(open) => {
          if (!open) setDeletingShelf(null);
        }}
        title="Remove Bookshelf"
        description={
          <>
            Are you sure you want to remove the bookshelf{" "}
            <strong>"{deletingShelf?.name}"</strong>?
          </>
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeletingShelf(null)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={handleConfirmDelete}>
              <Trash2Icon size={14} />
              <span>Delete Bookshelf</span>
            </Button>
          </>
        }
      >
        <p className={styles.ModalMessage}>
          {(deletingShelf?.books.length ?? 0) > 0
            ? `This shelf contains ${deletingShelf?.books.length} volume(s). The shelf and its open tabs will be closed.`
            : "This shelf is currently empty."}
        </p>
      </Modal>

      {/* ── Rename Bookshelf Dialog ── */}
      <Modal
        size="sm"
        open={Boolean(renamingShelf)}
        onOpenChange={(open) => {
          if (!open) setRenamingShelf(null);
        }}
        title="Rename Bookshelf"
        onSubmit={(e) => {
          e.preventDefault();
          void handleConfirmRename();
        }}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRenamingShelf(null)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={!renameShelfName.trim()}
            >
              <CheckIcon size={14} />
              <span>Save</span>
            </Button>
          </>
        }
      >
        <Field.Root className={styles.FormGroup}>
          <Field.Label className={styles.FormLabel}>Bookshelf Name</Field.Label>
          <Field.Control
            type="text"
            autoFocus
            className={styles.FormInput}
            placeholder="e.g. Currently Reading"
            value={renameShelfName}
            onChange={(e) => setRenameShelfName(e.target.value)}
          />
        </Field.Root>
      </Modal>

      {/* ── Edit Book Dialog ── */}
      <Modal
        size="sm"
        open={Boolean(editingBook)}
        onOpenChange={(open) => {
          if (!open) setEditingBook(null);
        }}
        title="Edit Book Details"
        onSubmit={(e) => {
          e.preventDefault();
          void handleConfirmEditBook();
        }}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditingBook(null)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={!editBookTitle.trim()}
            >
              <CheckIcon size={14} />
              <span>Save</span>
            </Button>
          </>
        }
      >
        <Field.Root className={styles.FormGroup}>
          <Field.Label className={styles.FormLabel}>Title</Field.Label>
          <Field.Control
            type="text"
            autoFocus
            className={styles.FormInput}
            value={editBookTitle}
            onChange={(e) => setEditBookTitle(e.target.value)}
          />
        </Field.Root>
        <Field.Root className={styles.FormGroup}>
          <Field.Label className={styles.FormLabel}>Author</Field.Label>
          <Field.Control
            type="text"
            className={styles.FormInput}
            value={editBookAuthor}
            onChange={(e) => setEditBookAuthor(e.target.value)}
          />
        </Field.Root>
        <Field.Root className={styles.FormGroup}>
          <Field.Label className={styles.FormLabel}>Tags (comma-separated)</Field.Label>
          <Field.Control
            type="text"
            className={styles.FormInput}
            placeholder="e.g. Fantasy, LitRPG"
            value={editBookTags}
            onChange={(e) => setEditBookTags(e.target.value)}
          />
        </Field.Root>
        <Field.Root className={styles.FormGroup}>
          <Field.Label className={styles.FormLabel}>Fallback Cover Color (Hex)</Field.Label>
          <Field.Control
            type="text"
            className={styles.FormInput}
            placeholder="#2b3a42"
            value={editBookCoverBg}
            onChange={(e) => setEditBookCoverBg(e.target.value)}
          />
        </Field.Root>
      </Modal>

      {/* ── Remove Book Confirmation ── */}
      <Modal
        variant="alert"
        size="sm"
        open={Boolean(removingBook)}
        onOpenChange={(open) => {
          if (!open) setRemovingBook(null);
        }}
        title="Remove Book"
        description={
          <>
            Remove <strong>"{removingBook?.book.title}"</strong> from{" "}
            <strong>"{removingBook?.shelf.name}"</strong>?
          </>
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setRemovingBook(null)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={handleConfirmRemoveBook}>
              <Trash2Icon size={14} />
              <span>Remove</span>
            </Button>
          </>
        }
      />

      {/* ── Create Bookshelf Dialog (from File → New Bookshelf) ── */}
      <Modal
        size="sm"
        open={isCreatingShelfModalOpen}
        onOpenChange={(open) => {
          setIsCreatingShelfModalOpen(open);
          if (!open) setNewShelfModalName("");
        }}
        title="New Bookshelf"
        onSubmit={(e) => {
          e.preventDefault();
          void handleConfirmCreateShelfModal();
        }}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setIsCreatingShelfModalOpen(false);
                setNewShelfModalName("");
              }}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={!newShelfModalName.trim()}
            >
              <CheckIcon size={14} />
              <span>Create</span>
            </Button>
          </>
        }
      >
        <Field.Root className={styles.FormGroup}>
          <Field.Label className={styles.FormLabel}>Bookshelf Name</Field.Label>
          <Field.Control
            type="text"
            autoFocus
            className={styles.FormInput}
            placeholder="e.g. Currently Reading"
            value={newShelfModalName}
            onChange={(e) => setNewShelfModalName(e.target.value)}
          />
        </Field.Root>
      </Modal>

      {/* ── Standalone Dictionary Lookup Dialog (Tools → Dictionary Lookup) ── */}
      <ReaderDictionaryModal
        text={null}
        open={isDictionaryOpen}
        allowManualSearch
        theme={isDarkMode ? "night" : "parchment"}
        searchEngine={webSearchEngine}
        onClose={() => setIsDictionaryOpen(false)}
      />

      {/* ── Keyboard Shortcuts Dialog (Help → Keyboard Shortcuts) ── */}
      <KeyboardShortcutsModal
        open={isShortcutsOpen}
        onOpenChange={setIsShortcutsOpen}
      />

      {/* ── Settings Dialog ── */}
      <SettingsDialog
        open={isSettingsOpen}
        onOpenChange={(nextOpen) => {
          setIsSettingsOpen(nextOpen);
          if (!nextOpen) {
            setOnlineRuntimeRefreshKey((k) => k + 1);
          }
        }}
        initialTab={settingsInitialTab}
        isDarkMode={isDarkMode}
        onDarkModeChange={setIsDarkMode}
      />

      {/* Hidden file input for importing local books (EPUB, CBZ, MOBI, AZW3, FB2) */}
      <input
        ref={fileInputRef}
        type="file"
        accept={BOOK_FILE_ACCEPT}
        style={{ display: "none" }}
        onChange={handleImportEpubFile}
      />

      {/* Hidden file input for selecting a custom cover image */}
      <input
        ref={coverFileInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
        style={{ display: "none" }}
        onChange={handleCoverFileChange}
      />
    </>
  );
}
