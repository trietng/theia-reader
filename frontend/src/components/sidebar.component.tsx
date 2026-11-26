import {
  BookOpenIcon,
  CheckIcon,
  GlobeIcon,
  GripVerticalIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { type DragEvent, useId, useState } from "react";
import styles from "./sidebar.module.css";
import type { Bookshelf, ViewMode } from "./bookshelf.types";
import { Tooltip } from "./shared/tooltip.component";

export interface SidebarProps {
  isOpen?: boolean;
  shelves: Bookshelf[];
  selectedShelfId: string;
  viewMode: ViewMode;
  onSelectShelf: (shelfId: string) => void;
  onAddShelf: (name: string) => void;
  onRenameShelf: (shelfId: string, newName: string) => void;
  onRenameShelfRequest?: (shelf: Bookshelf) => void;
  onDeleteShelfRequest: (shelf: Bookshelf) => void;
  onSelectBrowse: () => void;
  onReorderShelves?: (newShelves: Bookshelf[]) => void;
}

export function Sidebar({
  isOpen = true,
  shelves,
  selectedShelfId,
  viewMode,
  onSelectShelf,
  onAddShelf,
  onRenameShelf,
  onRenameShelfRequest,
  onDeleteShelfRequest,
  onSelectBrowse,
  onReorderShelves,
}: SidebarProps) {
  const [isCreatingShelf, setIsCreatingShelf] = useState(false);
  const [newShelfName, setNewShelfName] = useState("");

  const [editingShelfId, setEditingShelfId] = useState<string | null>(null);
  const [editingShelfName, setEditingShelfName] = useState("");

  // Drag-and-drop state to swap positions
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  const newShelfInputId = useId();

  const handleCreateSubmit = () => {
    const trimmed = newShelfName.trim();
    if (!trimmed) return;
    onAddShelf(trimmed);
    setNewShelfName("");
    setIsCreatingShelf(false);
  };

  const handleStartRename = (shelf: Bookshelf) => {
    if (onRenameShelfRequest) {
      onRenameShelfRequest(shelf);
      return;
    }
    setEditingShelfId(shelf.id);
    setEditingShelfName(shelf.name);
  };

  const handleSaveRename = (shelfId: string) => {
    const trimmed = editingShelfName.trim();
    if (trimmed) {
      onRenameShelf(shelfId, trimmed);
    }
    setEditingShelfId(null);
  };

  const handleCancelRename = () => {
    setEditingShelfId(null);
    setEditingShelfName("");
  };

  // Drag handlers for swapping shelf positions
  const handleDragStart = (e: DragEvent<HTMLLIElement>, index: number) => {
    setDraggedIndex(index);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(index));
  };

  const handleDragOver = (e: DragEvent<HTMLLIElement>, index: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverIndex !== index) {
      setDragOverIndex(index);
    }
  };

  const handleDrop = (e: DragEvent<HTMLLIElement>, targetIndex: number) => {
    e.preventDefault();
    if (draggedIndex === null || draggedIndex === targetIndex) {
      setDraggedIndex(null);
      setDragOverIndex(null);
      return;
    }

    const updated = [...shelves];
    const [draggedItem] = updated.splice(draggedIndex, 1);
    updated.splice(targetIndex, 0, draggedItem);
    onReorderShelves?.(updated);

    setDraggedIndex(null);
    setDragOverIndex(null);
  };

  const handleDragEnd = () => {
    setDraggedIndex(null);
    setDragOverIndex(null);
  };

  return (
    <aside
      className={`${styles.SidebarRoot} ${
        !isOpen ? styles.SidebarCollapsed : ""
      }`}
      aria-hidden={!isOpen}
    >
      {/* ── Top Header ── */}
      <div className={styles.Header}>
        <div className={styles.TitleGroup}>
          <h2 className={styles.Title}>Bookshelves</h2>
          <span className={styles.CountBadge}>{shelves.length}</span>
        </div>

        <Tooltip content="Create a new bookshelf">
          <button
            type="button"
            className={styles.NewShelfBtn}
            onClick={() => setIsCreatingShelf(true)}
          >
            <PlusIcon size={14} />
            <span>New Shelf</span>
          </button>
        </Tooltip>
      </div>

      {/* ── Inline Creation Row ── */}
      {isCreatingShelf && (
        <div className={styles.InlineCreateContainer}>
          <input
            id={newShelfInputId}
            type="text"
            autoFocus
            className={styles.InlineCreateInput}
            placeholder="Bookshelf name…"
            value={newShelfName}
            onChange={(e) => setNewShelfName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreateSubmit();
              if (e.key === "Escape") {
                setIsCreatingShelf(false);
                setNewShelfName("");
              }
            }}
          />
          <div className={styles.InlineCreateActions}>
            <button
              type="button"
              className={styles.InlineCancelBtn}
              onClick={() => {
                setIsCreatingShelf(false);
                setNewShelfName("");
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className={styles.InlineConfirmBtn}
              onClick={handleCreateSubmit}
              disabled={!newShelfName.trim()}
            >
              <CheckIcon size={13} />
              <span>Add</span>
            </button>
          </div>
        </div>
      )}

      {/* ── Shelves Navigation List (Draggable entries) ── */}
      <nav className={styles.NavListArea}>
        <ul className={styles.ShelfList}>
          {shelves.map((shelf, index) => {
            const isActive =
              viewMode === "shelf" && shelf.id === selectedShelfId;
            const isEditing = shelf.id === editingShelfId;
            const isDragging = draggedIndex === index;
            const isDragOver = dragOverIndex === index;

            if (isEditing) {
              return (
                <li
                  key={shelf.id}
                  className={`${styles.ShelfItem} ${styles.ShelfItemEditing}`}
                >
                  <input
                    type="text"
                    autoFocus
                    className={styles.InlineEditInput}
                    value={editingShelfName}
                    onChange={(e) => setEditingShelfName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleSaveRename(shelf.id);
                      if (e.key === "Escape") handleCancelRename();
                    }}
                  />
                  <div className={styles.InlineEditActions}>
                    <Tooltip content="Save rename">
                      <button
                        type="button"
                        className={styles.ShelfActionBtn}
                        onClick={() => handleSaveRename(shelf.id)}
                        aria-label="Save rename"
                      >
                        <CheckIcon size={14} />
                      </button>
                    </Tooltip>
                    <Tooltip content="Cancel">
                      <button
                        type="button"
                        className={styles.ShelfActionBtn}
                        onClick={handleCancelRename}
                        aria-label="Cancel"
                      >
                        <XIcon size={14} />
                      </button>
                    </Tooltip>
                  </div>
                </li>
              );
            }

            return (
              <li
                key={shelf.id}
                draggable={!isEditing}
                onDragStart={(e) => handleDragStart(e, index)}
                onDragOver={(e) => handleDragOver(e, index)}
                onDrop={(e) => handleDrop(e, index)}
                onDragEnd={handleDragEnd}
                className={`${styles.ShelfItem} ${
                  isActive ? styles.ShelfItemActive : ""
                } ${isDragging ? styles.ShelfItemDragging : ""} ${
                  isDragOver ? styles.ShelfItemDragOver : ""
                }`}
              >
                {/* Drag Handle Indicator */}
                <Tooltip content="Drag to swap bookshelf position">
                  <span className={styles.DragHandle}>
                    <GripVerticalIcon size={13} />
                  </span>
                </Tooltip>

                <button
                  type="button"
                  className={styles.ShelfButton}
                  onClick={() => onSelectShelf(shelf.id)}
                >
                  <span className={styles.ShelfIcon}>
                    <BookOpenIcon size={15} />
                  </span>
                  <span className={styles.ShelfLabel}>{shelf.name}</span>
                  <span className={styles.ShelfCountBadge}>
                    {shelf.books.length}
                  </span>
                </button>

                <div className={styles.ShelfActions}>
                  <Tooltip content={`Rename "${shelf.name}"`}>
                    <button
                      type="button"
                      className={styles.ShelfActionBtn}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleStartRename(shelf);
                      }}
                      aria-label={`Rename "${shelf.name}"`}
                    >
                      <PencilIcon size={13} />
                    </button>
                  </Tooltip>
                  <Tooltip content={`Delete "${shelf.name}"`}>
                    <button
                      type="button"
                      className={`${styles.ShelfActionBtn} ${styles.ShelfActionBtnDanger}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteShelfRequest(shelf);
                      }}
                      aria-label={`Delete "${shelf.name}"`}
                    >
                      <Trash2Icon size={13} />
                    </button>
                  </Tooltip>
                </div>
              </li>
            );
          })}
        </ul>
      </nav>

      {/* ── Left Bottom Button: Browse (Strictly excluded from drag) ── */}
      <div className={styles.BottomSection}>
        <Tooltip content="Browse online sources" side="top">
          <button
            type="button"
            className={`${styles.BrowseButton} ${
              viewMode === "browse" ? styles.BrowseButtonActive : ""
            }`}
            onClick={onSelectBrowse}
          >
            <div className={styles.BrowseIconWrapper}>
              <GlobeIcon size={18} />
            </div>
            <div className={styles.BrowseTextGroup}>
              <span className={styles.BrowseTitle}>Browse</span>
              <span className={styles.BrowseSubtitle}>Online Sources</span>
            </div>
            <span className={styles.BrowseBadge}>Web</span>
          </button>
        </Tooltip>
      </div>
    </aside>
  );
}
