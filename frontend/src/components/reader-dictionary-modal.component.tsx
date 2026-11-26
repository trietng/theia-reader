import { Browser } from "@wailsio/runtime";
import {
  AlertCircleIcon,
  ExternalLinkIcon,
  GlobeIcon,
  LoaderCircleIcon,
  SearchIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  DictionaryService,
  type DictionaryLookupResponse,
} from "../../bindings/theia/internal/service";
import { openWebSearch, type WebSearchEngine } from "../utils/web-search";
import { Button } from "./shared/button.component";
import { Modal } from "./shared/modal.component";
import { getReaderThemeClass } from "./reader-shell.component";
import type { ReaderTheme } from "./reading-appearance-controls.component";
import { Tooltip } from "./shared/tooltip.component";
import styles from "./reader-dictionary-modal.module.css";

export interface ReaderDictionaryModalProps {
  text: string | null;
  open?: boolean;
  allowManualSearch?: boolean;
  theme: ReaderTheme;
  searchEngine: WebSearchEngine;
  onClose: () => void;
}

export function ReaderDictionaryModal({
  text,
  open: controlledOpen,
  allowManualSearch = false,
  theme,
  searchEngine,
  onClose,
}: ReaderDictionaryModalProps) {
  const open = controlledOpen !== undefined ? controlledOpen : Boolean(text && text.trim());
  const [inputValue, setInputValue] = useState("");
  const [manualQuery, setManualQuery] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<DictionaryLookupResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setInputValue("");
      setManualQuery("");
      return;
    }
    const initial = text?.trim() ?? "";
    if (allowManualSearch) {
      setInputValue(initial);
      setManualQuery(initial);
      window.requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
    }
  }, [open, text, allowManualSearch]);

  const effectiveQuery = allowManualSearch ? manualQuery.trim() : (text?.trim() ?? "");

  useEffect(() => {
    if (!open || !effectiveQuery) {
      reqSeqRef.current += 1;
      setIsLoading(false);
      setResult(null);
      setError(null);
      return;
    }

    const seq = ++reqSeqRef.current;
    setIsLoading(true);
    setResult(null);
    setError(null);

    DictionaryService.LookupEnglishText(effectiveQuery)
      .then((res) => {
        if (reqSeqRef.current !== seq) return;
        setResult(res);
      })
      .catch((err) => {
        if (reqSeqRef.current !== seq) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (reqSeqRef.current === seq) {
          setIsLoading(false);
        }
      });
  }, [open, effectiveQuery]);

  const themeClass = getReaderThemeClass(theme);

  const openExternal = async (url: string) => {
    if (!url) return;
    try {
      await Browser.OpenURL(url);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  const handleManualSubmit = (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = inputValue.trim();
    if (!trimmed) return;
    setManualQuery(trimmed);
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Dictionary"
      closeLabel="Close dictionary"
      size="md"
      popupClassName={`${styles.DictionaryModalPopup} ${themeClass}`}
      footerStart={<span className={styles.Attribution}>Definitions from English Wiktionary</span>}
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className={styles.Body}>
        {allowManualSearch ? (
          <form className={styles.SearchForm} onSubmit={handleManualSubmit}>
            <div className={styles.SearchInputWrap}>
              <SearchIcon size={14} className={styles.SearchIcon} />
              <input
                ref={searchInputRef}
                type="search"
                className={styles.SearchInput}
                placeholder="Enter an English word or phrase…"
                aria-label="Dictionary search query"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
              />
            </div>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={!inputValue.trim() || isLoading}
            >
              Look Up
            </Button>
          </form>
        ) : (
          text && <div className={styles.SelectionQuote}>&ldquo;{text.trim()}&rdquo;</div>
        )}

        {allowManualSearch && !effectiveQuery ? (
          <div className={styles.EmptyState}>
            Type an English word or phrase above to look up definitions on Wiktionary.
          </div>
        ) : isLoading ? (
          <div className={styles.LoadingState}>
            <LoaderCircleIcon size={18} className="theia-spin" />
            <span>Looking up words on Wiktionary…</span>
          </div>
        ) : error ? (
          <div className={styles.ErrorState}>
            <AlertCircleIcon size={18} />
            <span>{error}</span>
          </div>
        ) : result && result.words && result.words.length > 0 ? (
          <>
            {result.truncated && (
              <p className={styles.TruncateNotice}>
                Showing definitions for the first {result.words.length} of {result.totalWords}{" "}
                unique words in your selection.
              </p>
            )}

            <div className={styles.WordList}>
              {result.words.map((wordRes, wIdx) => (
                <section key={`${wordRes.word}-${wIdx}`} className={styles.WordCard}>
                  <div className={styles.WordHeader}>
                    <div className={styles.WordTitleGroup}>
                      <h4 className={styles.WordHeading}>{wordRes.word}</h4>
                      {wordRes.lookupTerm &&
                        wordRes.lookupTerm.toLowerCase() !== wordRes.word.toLowerCase() && (
                          <span className={styles.LookupTermNote}>({wordRes.lookupTerm})</span>
                        )}
                      {wordRes.posLabel && (
                        <span className={styles.PosBadge}>{wordRes.posLabel}</span>
                      )}
                      {wordRes.cached && <span className={styles.CachedBadge}>CACHED</span>}
                    </div>

                    <div className={styles.WordHeaderActions}>
                      {wordRes.wiktionaryUrl && (
                        <Tooltip content="Open entry on Wiktionary">
                          <button
                            type="button"
                            className={styles.WikiLinkBtn}
                            onClick={() => void openExternal(wordRes.wiktionaryUrl)}
                          >
                            <span>Wiktionary</span>
                            <ExternalLinkIcon size={11} />
                          </button>
                        </Tooltip>
                      )}
                    </div>
                  </div>

                  {wordRes.found && wordRes.entries && wordRes.entries.length > 0 ? (
                    wordRes.entries.map((entry, eIdx) => (
                      <div key={`${entry.partOfSpeech}-${eIdx}`} className={styles.PosSection}>
                        {entry.partOfSpeech && (
                          <h5 className={styles.PosSectionHeading}>{entry.partOfSpeech}</h5>
                        )}
                        <ol className={styles.DefList}>
                          {(entry.definitions ?? []).map((def, dIdx) => (
                            <li key={dIdx} className={styles.DefItem}>
                              <span>{def.definition}</span>
                              {(def.examples ?? []).map((ex, exIdx) => (
                                <p key={exIdx} className={styles.ExampleLine}>
                                  &ldquo;{ex}&rdquo;
                                </p>
                              ))}
                            </li>
                          ))}
                        </ol>
                      </div>
                    ))
                  ) : (
                    <div className={styles.NotFoundRow}>
                      <span>
                        {wordRes.error
                          ? wordRes.error
                          : "No English Wiktionary definition found."}
                      </span>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void openWebSearch(searchEngine, wordRes.word)}
                      >
                        <GlobeIcon size={12} />
                        <span>Search Web</span>
                      </Button>
                    </div>
                  )}
                </section>
              ))}
            </div>
          </>
        ) : (
          <div className={styles.EmptyState}>
            No English words could be extracted from this selection.
          </div>
        )}
      </div>
    </Modal>
  );
}
