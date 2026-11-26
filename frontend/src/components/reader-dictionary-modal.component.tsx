import { Browser } from "@wailsio/runtime";
import { AlertCircleIcon, ExternalLinkIcon, GlobeIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  DictionaryService,
  type DictionaryLookupResponse,
} from "../../bindings/theia/internal/service";
import { openWebSearch, type WebSearchEngine } from "../utils/web-search";
import { Button } from "./button.component";
import { Modal } from "./modal.component";
import { getReaderThemeClass } from "./reader-shell.component";
import type { ReaderTheme } from "./reading-appearance-controls.component";
import styles from "./reader-dictionary-modal.module.css";

export interface ReaderDictionaryModalProps {
  text: string | null;
  theme: ReaderTheme;
  searchEngine: WebSearchEngine;
  onClose: () => void;
}

export function ReaderDictionaryModal({
  text,
  theme,
  searchEngine,
  onClose,
}: ReaderDictionaryModalProps) {
  const open = Boolean(text && text.trim());
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<DictionaryLookupResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    const query = text?.trim() ?? "";
    if (!query) {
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

    DictionaryService.LookupEnglishText(query)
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
  }, [text]);

  const themeClass = getReaderThemeClass(theme);

  const openExternal = async (url: string) => {
    if (!url) return;
    try {
      await Browser.OpenURL(url);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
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
        {text && (
          <div className={styles.SelectionQuote}>&ldquo;{text.trim()}&rdquo;</div>
        )}

        {isLoading ? (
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
                        <button
                          type="button"
                          className={styles.WikiLinkBtn}
                          onClick={() => void openExternal(wordRes.wiktionaryUrl)}
                          title="Open entry on Wiktionary"
                        >
                          <span>Wiktionary</span>
                          <ExternalLinkIcon size={11} />
                        </button>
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
