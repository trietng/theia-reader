import { CheckIcon, CopyIcon, Trash2Icon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  HIGHLIGHT_COLORS,
  getHighlightSwatchColor,
  type HighlightColorId,
} from "../utils/highlights";
import { copyTextToClipboard } from "../utils/web-search";
import { getReaderThemeClass, type ReaderHighlightItem } from "./reader-shell.component";
import type { ReaderTheme } from "./reading-appearance-controls.component";
import { Tooltip } from "./shared/tooltip.component";
import styles from "./reader-highlight-popover.module.css";

export interface HighlightPopoverState {
  highlight: ReaderHighlightItem;
  x: number;
  y: number;
  focusNote?: boolean;
}

export interface ReaderHighlightPopoverProps {
  popover: HighlightPopoverState | null;
  theme: ReaderTheme;
  onChangeColor: (highlight: ReaderHighlightItem, color: HighlightColorId) => void;
  onSaveNote: (highlight: ReaderHighlightItem, note: string) => void;
  onDelete: (highlight: ReaderHighlightItem) => void;
  onClose: () => void;
  extraDocuments?: Array<Document | null | undefined>;
}

const VIEWPORT_PADDING = 10;

export function ReaderHighlightPopover({
  popover,
  theme,
  onChangeColor,
  onSaveNote,
  onDelete,
  onClose,
  extraDocuments = [],
}: ReaderHighlightPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: popover?.x ?? 0,
    top: popover?.y ?? 0,
  });

  useEffect(() => {
    if (!popover) return;
    setNoteDraft(popover.highlight.note ?? "");
    setCopied(false);
    if (popover.focusNote) {
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  }, [popover?.highlight.id, popover?.focusNote]);

  useLayoutEffect(() => {
    if (!popover) return;
    let left = popover.x;
    let top = popover.y;
    const el = popoverRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      left = Math.max(
        VIEWPORT_PADDING,
        Math.min(left - rect.width / 2, window.innerWidth - rect.width - VIEWPORT_PADDING),
      );
      if (top + rect.height > window.innerHeight - VIEWPORT_PADDING) {
        top = Math.max(VIEWPORT_PADDING, popover.y - rect.height - 28);
      } else {
        top = Math.max(VIEWPORT_PADDING, top);
      }
    }
    setPos({ left, top });
  }, [popover]);

  useEffect(() => {
    if (!popover) return;

    const handlePointerDown = (e: MouseEvent) => {
      if (popoverRef.current && e.target instanceof Node && popoverRef.current.contains(e.target)) {
        return;
      }
      onClose();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const handleDismiss = () => onClose();

    window.addEventListener("mousedown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleDismiss);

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
      for (const doc of attachedDocs) {
        doc.removeEventListener("mousedown", handleDismiss, true);
        doc.removeEventListener("keydown", handleKeyDown, true);
      }
    };
  }, [popover, onClose, extraDocuments]);

  if (!popover) return null;

  const { highlight } = popover;
  const themeClass = getReaderThemeClass(theme);
  const swatchColor = getHighlightSwatchColor(highlight.color);
  const isDirty = noteDraft.trim() !== (highlight.note ?? "").trim();

  const handleSave = () => {
    onSaveNote(highlight, noteDraft);
    onClose();
  };

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Highlight and margin note"
      className={`${styles.Popover} ${themeClass}`}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className={styles.Header}>
        <div className={styles.SwatchRow} role="radiogroup" aria-label="Highlight color">
          {HIGHLIGHT_COLORS.map((opt) => {
            const active = highlight.color === opt.id;
            return (
              <Tooltip key={opt.id} content={opt.label} side="top">
                <button
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={`Highlight ${opt.label}`}
                  className={`${styles.SwatchBtn} ${active ? styles.SwatchBtnActive : ""}`}
                  style={{ backgroundColor: opt.swatch }}
                  onClick={() => onChangeColor(highlight, opt.id)}
                >
                  {active && <CheckIcon size={11} strokeWidth={3} />}
                </button>
              </Tooltip>
            );
          })}
        </div>

        <Tooltip content="Close (Esc)" side="top">
          <button
            type="button"
            className={styles.IconBtn}
            onClick={onClose}
            aria-label="Close highlight popover"
          >
            <XIcon size={14} />
          </button>
        </Tooltip>
      </div>

      {highlight.quote && (
        <div
          className={styles.QuotePreview}
          style={{ borderLeftColor: swatchColor }}
        >
          {highlight.quote}
        </div>
      )}

      <textarea
        ref={textareaRef}
        className={styles.NoteTextarea}
        rows={3}
        placeholder="Add a margin note…"
        aria-label="Margin note"
        value={noteDraft}
        onChange={(e) => setNoteDraft(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            handleSave();
          }
        }}
      />

      <div className={styles.Footer}>
        <div className={styles.FooterLeft}>
          <Tooltip content={copied ? "Copied!" : "Copy quote"} side="bottom">
            <button
              type="button"
              className={styles.IconBtn}
              aria-label="Copy highlighted quote"
              onClick={() => {
                void copyTextToClipboard(highlight.quote).then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1400);
                });
              }}
            >
              {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
            </button>
          </Tooltip>

          <Tooltip content="Delete highlight" side="bottom">
            <button
              type="button"
              className={`${styles.IconBtn} ${styles.IconBtnDanger}`}
              aria-label="Delete highlight"
              onClick={() => {
                onDelete(highlight);
                onClose();
              }}
            >
              <Trash2Icon size={14} />
            </button>
          </Tooltip>
        </div>

        <button
          type="button"
          className={styles.SaveBtn}
          onClick={handleSave}
          disabled={!isDirty && !popover.focusNote}
        >
          Save Note
        </button>
      </div>
    </div>,
    document.body,
  );
}
