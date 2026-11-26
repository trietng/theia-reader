import {
  BookOpenTextIcon,
  CopyIcon,
  GlobeIcon,
  SearchIcon,
  StickyNoteIcon,
  Volume2Icon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HIGHLIGHT_COLORS, type HighlightColorId } from "../utils/highlights";
import {
  copyTextToClipboard,
  getWebSearchEngineOption,
  openWebSearch,
  type WebSearchEngine,
} from "../utils/web-search";
import { getReaderThemeClass } from "./reader-shell.component";
import type { ReaderTheme } from "./reading-appearance-controls.component";
import { Tooltip } from "./shared/tooltip.component";
import styles from "./reader-context-menu.module.css";

export interface ReaderContextMenuState {
  x: number;
  y: number;
  selectedText: string;
  canDefine: boolean;
  canHighlight?: boolean;
}

export interface ReaderContextMenuProps {
  menu: ReaderContextMenuState | null;
  theme: ReaderTheme;
  findLabel: string;
  searchEngine: WebSearchEngine;
  onFind: (text: string) => void;
  onDefine?: (text: string) => void;
  onReadFromHere?: (text: string) => void;
  onHighlight?: (color: HighlightColorId, openNote?: boolean) => void;
  highlightDisabledReason?: string;
  onClose: () => void;
  extraDocuments?: Array<Document | null | undefined>;
}

const VIEWPORT_PADDING = 8;

export function ReaderContextMenu({
  menu,
  theme,
  findLabel,
  searchEngine,
  onFind,
  onDefine,
  onReadFromHere,
  onHighlight,
  highlightDisabledReason = "Switch to original text to highlight",
  onClose,
  extraDocuments = [],
}: ReaderContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: menu?.x ?? 0,
    top: menu?.y ?? 0,
  });

  useLayoutEffect(() => {
    if (!menu) return;
    let left = menu.x;
    let top = menu.y;
    const el = menuRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      if (left + rect.width > window.innerWidth - VIEWPORT_PADDING) {
        left = Math.max(VIEWPORT_PADDING, window.innerWidth - rect.width - VIEWPORT_PADDING);
      }
      if (top + rect.height > window.innerHeight - VIEWPORT_PADDING) {
        top = Math.max(VIEWPORT_PADDING, window.innerHeight - rect.height - VIEWPORT_PADDING);
      }
    }
    setPos({ left, top });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;

    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      onClose();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    const handleDismiss = () => onClose();

    window.addEventListener("mousedown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleDismiss);
    window.addEventListener("blur", handleDismiss);

    const attachedDocs: Document[] = [];
    for (const doc of extraDocuments) {
      if (doc && doc !== document) {
        doc.addEventListener("mousedown", handleDismiss, true);
        doc.addEventListener("keydown", handleKeyDown, true);
        attachedDocs.push(doc);
      }
    }

    return () => {
      window.removeEventListener("mousedown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleDismiss);
      window.removeEventListener("blur", handleDismiss);
      for (const doc of attachedDocs) {
        doc.removeEventListener("mousedown", handleDismiss, true);
        doc.removeEventListener("keydown", handleKeyDown, true);
      }
    };
  }, [menu, onClose, extraDocuments]);

  if (!menu) return null;

  const themeClass = getReaderThemeClass(theme);
  const engineOpt = getWebSearchEngineOption(searchEngine);
  const selectedText = menu.selectedText;
  const canHighlight = menu.canHighlight !== false;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="Text selection actions"
      className={`${styles.Menu} ${themeClass}`}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {onHighlight && (
        <>
          <div className={styles.HighlightSwatchRow} role="group" aria-label="Highlight colors">
            {HIGHLIGHT_COLORS.map((opt) => (
              <Tooltip
                key={opt.id}
                side="top"
                content={canHighlight ? `Highlight (${opt.label})` : highlightDisabledReason}
              >
                <button
                  type="button"
                  className={styles.HighlightSwatchBtn}
                  style={{ backgroundColor: opt.swatch }}
                  disabled={!canHighlight}
                  aria-label={`Highlight ${opt.label}`}
                  onClick={() => {
                    if (!canHighlight) return;
                    onClose();
                    onHighlight(opt.id, false);
                  }}
                />
              </Tooltip>
            ))}
          </div>

          <Tooltip
            side="right"
            content={
              canHighlight ? "Highlight passage and attach a margin note" : highlightDisabledReason
            }
          >
            <button
              type="button"
              role="menuitem"
              className={styles.Item}
              disabled={!canHighlight}
              onClick={() => {
                if (!canHighlight) return;
                onClose();
                onHighlight("amber", true);
              }}
            >
              <StickyNoteIcon size={14} className={styles.ItemIcon} />
              <span>Highlight & Add Note…</span>
            </button>
          </Tooltip>

          <div className={styles.Separator} role="separator" />
        </>
      )}

      <button
        type="button"
        role="menuitem"
        className={styles.Item}
        onClick={() => {
          void copyTextToClipboard(selectedText);
          onClose();
        }}
      >
        <CopyIcon size={14} className={styles.ItemIcon} />
        <span>Copy</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className={styles.Item}
        onClick={() => {
          onClose();
          onFind(selectedText);
        }}
      >
        <SearchIcon size={14} className={styles.ItemIcon} />
        <span>{findLabel}</span>
      </button>

      {onDefine && (
        <Tooltip
          side="right"
          content={
            menu.canDefine
              ? "Look up English definitions on Wiktionary"
              : "Available for original English text only"
          }
        >
          <button
            type="button"
            role="menuitem"
            className={styles.Item}
            disabled={!menu.canDefine}
            onClick={() => {
              if (!menu.canDefine) return;
              onClose();
              onDefine(selectedText);
            }}
          >
            <BookOpenTextIcon size={14} className={styles.ItemIcon} />
            <span>Dictionary</span>
          </button>
        </Tooltip>
      )}

      {onReadFromHere && (
        <button
          type="button"
          role="menuitem"
          className={styles.Item}
          onClick={() => {
            onClose();
            onReadFromHere(selectedText);
          }}
        >
          <Volume2Icon size={14} className={styles.ItemIcon} />
          <span>Read from Here</span>
        </button>
      )}

      <div className={styles.Separator} role="separator" />

      <button
        type="button"
        role="menuitem"
        className={styles.Item}
        onClick={() => {
          void openWebSearch(engineOpt.id, selectedText);
          onClose();
        }}
      >
        <GlobeIcon size={14} className={styles.ItemIcon} />
        <span>Search {engineOpt.label}</span>
      </button>
    </div>,
    document.body,
  );
}
