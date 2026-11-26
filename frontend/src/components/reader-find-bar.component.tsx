import { ChevronDownIcon, ChevronUpIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { Tooltip } from "./shared/tooltip.component";
import styles from "./reader-find-bar.module.css";

export interface ReaderFindBarProps {
  open: boolean;
  query: string;
  onQueryChange: (next: string) => void;
  matchCase: boolean;
  onMatchCaseChange: (next: boolean) => void;
  matchCount: number;
  activeIndex: number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  focusSeq?: number;
  placeholder?: string;
}

export function ReaderFindBar({
  open,
  query,
  onQueryChange,
  matchCase,
  onMatchCaseChange,
  matchCount,
  activeIndex,
  onPrev,
  onNext,
  onClose,
  focusSeq = 0,
  placeholder = "Find in chapter…",
}: ReaderFindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const rafId = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [open, focusSeq]);

  if (!open) return null;

  const hasQuery = query.trim().length > 0;
  const counterLabel = !hasQuery
    ? ""
    : matchCount > 0
      ? `${activeIndex + 1} / ${matchCount}`
      : "0 / 0";

  return (
    <div
      className={styles.FindBar}
      role="search"
      aria-label="Find in chapter"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <SearchIcon size={14} className={styles.SearchIcon} />
      <input
        ref={inputRef}
        type="text"
        className={styles.Input}
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) {
              onPrev();
            } else {
              onNext();
            }
          }
        }}
      />

      {counterLabel && (
        <span
          className={`${styles.Counter} ${matchCount === 0 ? styles.CounterEmpty : ""}`}
          aria-live="polite"
        >
          {counterLabel}
        </span>
      )}

      <Tooltip content="Match Case">
        <button
          type="button"
          className={`${styles.ToggleBtn} ${matchCase ? styles.ToggleBtnActive : ""}`}
          onClick={() => onMatchCaseChange(!matchCase)}
          aria-label="Match case"
          aria-pressed={matchCase}
        >
          Aa
        </button>
      </Tooltip>

      <div className={styles.Divider} />

      <Tooltip content="Previous Match (Shift+Enter)">
        <button
          type="button"
          className={styles.NavBtn}
          disabled={matchCount === 0}
          onClick={onPrev}
          aria-label="Previous match"
        >
          <ChevronUpIcon size={15} />
        </button>
      </Tooltip>
      <Tooltip content="Next Match (Enter)">
        <button
          type="button"
          className={styles.NavBtn}
          disabled={matchCount === 0}
          onClick={onNext}
          aria-label="Next match"
        >
          <ChevronDownIcon size={15} />
        </button>
      </Tooltip>
      <Tooltip content="Close Find Bar (Esc)">
        <button
          type="button"
          className={styles.NavBtn}
          onClick={onClose}
          aria-label="Close find bar"
        >
          <XIcon size={14} />
        </button>
      </Tooltip>
    </div>
  );
}
