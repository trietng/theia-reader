import { Events } from "@wailsio/runtime";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  FileUpIcon,
  Loader2Icon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FoliateView } from "foliate-js";
import { Overlayer, type OverlayerRect } from "foliate-js/overlayer.js";
import type { Book } from "./bookshelf.types";
import { getBookFile } from "../utils/book-file-store";
import {
  BOOK_FILE_ACCEPT,
  SUPPORTED_BOOK_FORMATS_LABEL,
  getBookExtension,
  getBookMimeType,
  stripBookExtension,
} from "../utils/book-formats";
import { canUseDictionary, canUseTTS } from "../utils/dictionary-eligibility";
import {
  buildHighlightsExportFilename,
  formatHighlightsMarkdown,
  getHighlightFillColor,
  normalizeHighlightColor,
  type HighlightColorId,
} from "../utils/highlights";
import { isForwardedAppShortcut } from "../utils/shortcuts";
import { copyTextToClipboard, useWebSearchEngine } from "../utils/web-search";
import {
  BookshelfService,
  ConfigService,
  TranslationService,
} from "../../bindings/theia/internal/service";
import type {
  FontFamily,
  LayoutFlow,
  ReaderTheme,
} from "./reading-appearance-controls.component";
import {
  DEFAULT_READING_APPEARANCE,
  getFontStack,
  useReadingAppearance,
} from "../hooks/use-reading-appearance";
import { buildCustomFontFaceCSS, useCustomFonts } from "../hooks/use-custom-fonts";
import { splitBlocksToTTSSegments, useReaderTTS, type TTSSegment } from "../hooks/use-reader-tts";
import { useTranslationStatus } from "../hooks/use-translation-status";
import { useTTSStatus } from "../hooks/use-tts-status";
import { Button } from "./shared/button.component";
import type { ActiveReaderCommands } from "./reader-commands.types";
import {
  ReaderContextMenu,
  type ReaderContextMenuState,
} from "./reader-context-menu.component";
import { ReaderDictionaryModal } from "./reader-dictionary-modal.component";
import {
  ReaderHighlightPopover,
  type HighlightPopoverState,
} from "./reader-highlight-popover.component";
import {
  ReaderShell,
  readerShellIconButtonClass,
  type ReaderHighlightItem,
  type ReaderSidebarTab,
} from "./reader-shell.component";
import {
  ReaderTranslationControl,
  type TranslationDisplayMode,
} from "./reader-translation-control.component";
import { ReaderTTSControl, ReaderTTSMiniPlayer } from "./reader-tts-control.component";
import { Tooltip } from "./shared/tooltip.component";
import styles from "./epub-reader.module.css";

interface EpubSearchHit {
  cfi: string;
  excerpt: { pre: string; match: string; post: string };
  chapterLabel: string;
  flatIndex: number;
}

interface EpubSearchGroup {
  label: string;
  hits: EpubSearchHit[];
}

interface PendingHighlightSelection {
  cfi: string;
  quote: string;
  doc: Document;
  anchorX: number;
  anchorY: number;
}

function drawHighlightAnnotation(
  rects: OverlayerRect[],
  options: { color: string; hasNote: boolean; opacity: number; blendMode: string },
): SVGGElement {
  const svgNS = "http://www.w3.org/2000/svg";
  const group = document.createElementNS(svgNS, "g");
  const hl = Overlayer.highlight(rects, { color: options.color, padding: 1 });
  hl.style.opacity = String(options.opacity);
  hl.style.mixBlendMode = options.blendMode;
  group.append(hl);
  if (options.hasNote) {
    const ul = Overlayer.underline(rects, { color: options.color, width: 2, padding: 1 });
    ul.style.opacity = "0.85";
    group.append(ul);
  }
  return group;
}

export type { FontFamily, LayoutFlow, ReaderTheme };

const EPUB_BLOCK_SELECTOR = "p, h1, h2, h3, h4, h5, h6, li, blockquote, dd, dt";
const epubOrigHtmlCache = new WeakMap<Element, string>();

function extractEpubSectionBlocks(doc: Document): {
  elements: HTMLElement[];
  paragraphs: string[];
} {
  const candidates = Array.from(doc.querySelectorAll<HTMLElement>(EPUB_BLOCK_SELECTOR));
  const elements: HTMLElement[] = [];
  const paragraphs: string[] = [];

  for (const el of candidates) {
    if (el.classList.contains("theia-bilingual-tr")) continue;
    // Skip wrapper blocks that contain nested block descendants to avoid double-translating
    if (el.querySelector(EPUB_BLOCK_SELECTOR)) continue;
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (!epubOrigHtmlCache.has(el)) {
      epubOrigHtmlCache.set(el, el.innerHTML);
    }
    elements.push(el);
    paragraphs.push(text);
  }
  return { elements, paragraphs };
}

function applyEpubTranslationDOM(
  doc: Document,
  elements: HTMLElement[],
  translations: Map<number, string>,
  mode: TranslationDisplayMode,
) {
  // Remove previously injected bilingual siblings
  for (const node of Array.from(doc.querySelectorAll(".theia-bilingual-tr"))) {
    node.remove();
  }

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    const orig = epubOrigHtmlCache.get(el);
    el.classList.remove("theia-bilingual-orig");

    if (mode === "original") {
      if (orig !== undefined) el.innerHTML = orig;
      continue;
    }

    const translated = translations.get(i);
    if (!translated) {
      if (orig !== undefined) el.innerHTML = orig;
      continue;
    }

    if (mode === "translated") {
      el.textContent = translated;
    } else if (mode === "bilingual") {
      if (orig !== undefined) el.innerHTML = orig;
      el.classList.add("theia-bilingual-orig");
      const trNode = doc.createElement("div");
      trNode.className = "theia-bilingual-tr";
      trNode.textContent = translated;
      el.insertAdjacentElement("afterend", trNode);
    }
  }
}

export interface Bookmark {
  id: string;
  cfi: string;
  chapterTitle: string;
  note?: string;
  percentage: number;
  createdAt: number;
}

export interface EpubReaderProps {
  book?: Book;
  initialFile?: File | Blob;
  onBack?: () => void;
  onUpdateProgress?: (bookId: string, progress: number) => void;
  translationRefreshKey?: number;
  onOpenTranslationSettings?: () => void;
  onRegisterReaderCommands?: (commands: ActiveReaderCommands | null) => void;
}

export function EpubReader({
  book,
  initialFile,
  onBack,
  onUpdateProgress,
  translationRefreshKey = 0,
  onOpenTranslationSettings,
  onRegisterReaderCommands,
}: EpubReaderProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<FoliateView | null>(null);
  const bookRef = useRef(book);
  bookRef.current = book;
  const onUpdateProgressRef = useRef(onUpdateProgress);
  onUpdateProgressRef.current = onUpdateProgress;
  const lastReportedPctRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Loading and error states
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isBookLoaded, setIsBookLoaded] = useState(false);

  // Book metadata & reading state
  const [bookTitle, setBookTitle] = useState(book?.title || "Folio Reader");
  const [bookAuthor, setBookAuthor] = useState(book?.author || "");
  const [currentChapter, setCurrentChapter] = useState("");
  const [currentCfi, setCurrentCfi] = useState("");
  const [progressFraction, setProgressFraction] = useState(
    book ? book.progress / 100 : 0,
  );
  const [locationLabel, setLocationLabel] = useState("");
  const [tocList, setTocList] = useState<
    Array<{ label: string; href: string }>
  >([]);
  const [activeTocHref, setActiveTocHref] = useState("");
  const [tocSearchQuery, setTocSearchQuery] = useState("");

  // Shared appearance settings (per-book SQLite or global config.json)
  const { appearance, setAppearance } = useReadingAppearance(book?.id, "paginated");
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  const { customFonts } = useCustomFonts();
  const customFontsRef = useRef(customFonts);
  customFontsRef.current = customFonts;

  // EPUB-specific UI state
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [isTwoColumnSpread, setIsTwoColumnSpread] = useState(false);
  const webSearchEngine = useWebSearchEngine(translationRefreshKey);
  const [contextMenu, setContextMenu] = useState<ReaderContextMenuState | null>(null);
  const [dictionaryText, setDictionaryText] = useState<string | null>(null);
  const [sidebarOpenRequest, setSidebarOpenRequest] = useState<{
    tab: ReaderSidebarTab;
    seq: number;
  } | null>(null);
  const [sidebarToggleSeq, setSidebarToggleSeq] = useState(0);
  const [isFocusMode, setIsFocusMode] = useState(false);
  const onRegisterReaderCommandsRef = useRef(onRegisterReaderCommands);
  onRegisterReaderCommandsRef.current = onRegisterReaderCommands;
  const toggleBookmarkRef = useRef<() => void>(() => {});

  useEffect(() => {
    return () => {
      onRegisterReaderCommandsRef.current?.(null);
    };
  }, []);

  // Full-book search state (powered by foliate-js view.search())
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatchCase, setSearchMatchCase] = useState(false);
  const [isSearchingBook, setIsSearchingBook] = useState(false);
  const [searchProgress, setSearchProgress] = useState(0);
  const [searchGroups, setSearchGroups] = useState<EpubSearchGroup[]>([]);
  const [activeSearchHitIndex, setActiveSearchHitIndex] = useState(-1);
  const searchSeqRef = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const activeIframeDocsRef = useRef<Set<Document>>(new Set());
  const openSearchSidebarRef = useRef<(initialQuery?: string) => void>(() => {});

  // Local section translation state
  const {
    status: translationStatus,
    languages: translationLanguages,
    isChecking: isCheckingTranslation,
    recheck: recheckTranslation,
  } = useTranslationStatus(translationRefreshKey);
  const [targetLang, setTargetLang] = useState("English");
  const targetLangInitRef = useRef(false);
  const [translationMode, setTranslationMode] = useState<TranslationDisplayMode>("original");
  const translationModeRef = useRef<TranslationDisplayMode>("original");
  translationModeRef.current = translationMode;
  const [currentSectionKey, setCurrentSectionKey] = useState("epub-section-0");
  const activeSectionKeyRef = useRef("epub-section-0");
  const [isTranslating, setIsTranslating] = useState(false);
  const [translationProgress, setTranslationProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [hasSectionTranslation, setHasSectionTranslation] = useState(false);
  const hasSectionTranslationRef = useRef(false);
  hasSectionTranslationRef.current = hasSectionTranslation;
  const [isSectionTranslationCached, setIsSectionTranslationCached] = useState(false);
  const [translationError, setTranslationError] = useState<string | null>(null);
  const [bookTranslationCount, setBookTranslationCount] = useState(0);
  const [isClearingTranslation, setIsClearingTranslation] = useState(false);
  const sectionTranslationsRef = useRef<Map<number, string>>(new Map());
  const sectionElementsRef = useRef<HTMLElement[]>([]);
  const sectionDocRef = useRef<Document | null>(null);

  const refreshBookTranslationCount = useCallback(async () => {
    if (!book?.id) {
      setBookTranslationCount(0);
      return;
    }
    try {
      const count = await TranslationService.CountBookTranslations(book.id);
      setBookTranslationCount(count ?? 0);
    } catch {
      // ignore count errors
    }
  }, [book?.id]);

  useEffect(() => {
    void refreshBookTranslationCount();
  }, [refreshBookTranslationCount]);

  useEffect(() => {
    if (!targetLangInitRef.current && translationStatus?.config.targetLanguage) {
      targetLangInitRef.current = true;
      setTargetLang(translationStatus.config.targetLanguage);
    }
  }, [translationStatus]);

  const getActiveSectionContent = useCallback(() => {
    const contents = viewRef.current?.renderer?.getContents?.() ?? [];
    const active = contents[0];
    if (!active?.doc) return null;
    const { elements, paragraphs } = extractEpubSectionBlocks(active.doc);
    sectionDocRef.current = active.doc;
    sectionElementsRef.current = elements;
    return { index: active.index ?? 0, doc: active.doc, elements, paragraphs };
  }, []);

  // Re-apply display mode when user switches Original / Translated / Bilingual
  useEffect(() => {
    const doc = sectionDocRef.current;
    const elements = sectionElementsRef.current;
    if (!doc || elements.length === 0) return;
    applyEpubTranslationDOM(doc, elements, sectionTranslationsRef.current, translationMode);
  }, [translationMode]);

  // Listen for streaming paragraph translation progress
  useEffect(() => {
    let unsub: (() => void) | undefined;
    try {
      unsub = Events.On("translation:chapter-progress", (ev) => {
        const raw = Array.isArray(ev?.data) ? ev.data[0] : ev?.data;
        if (!raw || typeof raw !== "object") return;
        const p = raw as {
          bookId: string;
          sectionKey: string;
          index: number;
          completed: number;
          total: number;
          translatedText: string;
          error: string;
        };
        const expectedBookId = book?.id ?? "";
        if (p.bookId !== expectedBookId || p.sectionKey !== activeSectionKeyRef.current) return;
        setTranslationProgress({ completed: p.completed, total: p.total });
        if (p.error) {
          setTranslationError(p.error);
        }
      });
    } catch {
      // ignore outside Wails runtime
    }
    return () => {
      unsub?.();
    };
  }, [book?.id]);

  // Reset & check disk cache whenever the EPUB section or target language changes
  useEffect(() => {
    const prevKey = activeSectionKeyRef.current;
    const bookId = book?.id ?? "";
    if (prevKey && prevKey !== currentSectionKey) {
      void TranslationService.CancelChapterTranslation(bookId, prevKey).catch(() => {});
    }
    activeSectionKeyRef.current = currentSectionKey;
    sectionTranslationsRef.current = new Map();
    setIsTranslating(false);
    setTranslationProgress(null);
    setTranslationError(null);
    setHasSectionTranslation(false);
    setIsSectionTranslationCached(false);

    if (!isBookLoaded) return;
    let cancelled = false;
    const rafId = window.requestAnimationFrame(() => {
      const content = getActiveSectionContent();
      if (!content || cancelled) return;
      applyEpubTranslationDOM(content.doc, content.elements, new Map(), "original");
      if (!bookId || content.paragraphs.length === 0) return;

      TranslationService.GetCachedSectionTranslation(
        bookId,
        currentSectionKey,
        targetLang,
        content.paragraphs,
      )
        .then((cached) => {
          if (cancelled || activeSectionKeyRef.current !== currentSectionKey) return;
          if (cached && cached.cached && cached.blocks && cached.blocks.length > 0) {
            const map = new Map<number, string>();
            for (const blk of cached.blocks) {
              if (blk.translatedText) map.set(blk.index, blk.translatedText);
            }
            if (map.size > 0) {
              sectionTranslationsRef.current = map;
              setHasSectionTranslation(true);
              setIsSectionTranslationCached(true);
              if (translationModeRef.current !== "original") {
                applyEpubTranslationDOM(
                  content.doc,
                  content.elements,
                  map,
                  translationModeRef.current,
                );
              }
            }
          }
        })
        .catch(() => {});
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [book?.id, currentSectionKey, targetLang, isBookLoaded, getActiveSectionContent]);

  useEffect(() => {
    const bookId = book?.id ?? "";
    return () => {
      if (activeSectionKeyRef.current) {
        void TranslationService.CancelChapterTranslation(
          bookId,
          activeSectionKeyRef.current,
        ).catch(() => {});
      }
    };
  }, [book?.id]);

  const handleTranslateSection = useCallback(
    async (force: boolean) => {
      const content = getActiveSectionContent();
      if (!content || content.paragraphs.length === 0) {
        setTranslationError("No translatable text found in the current section.");
        return;
      }

      if (!force && hasSectionTranslation && sectionTranslationsRef.current.size > 0) {
        const nextMode: TranslationDisplayMode =
          translationMode === "original" ? "translated" : translationMode;
        setTranslationMode(nextMode);
        applyEpubTranslationDOM(
          content.doc,
          content.elements,
          sectionTranslationsRef.current,
          nextMode,
        );
        return;
      }

      const bookId = book?.id ?? "";
      const startedKey = activeSectionKeyRef.current;
      setIsTranslating(true);
      setTranslationError(null);
      setTranslationProgress({ completed: 0, total: content.paragraphs.length });
      if (force) {
        sectionTranslationsRef.current = new Map();
        setHasSectionTranslation(false);
        setIsSectionTranslationCached(false);
      }

      try {
        const res = await TranslationService.TranslateSectionParagraphs(
          bookId,
          startedKey,
          targetLang,
          content.paragraphs,
          force,
        );
        if (activeSectionKeyRef.current !== startedKey) return;
        if (res.errorCode || res.error) {
          setTranslationError(res.error || "Translation failed.");
          if (res.errorCode === "TRANSLATION_NOT_READY") {
            void recheckTranslation();
          }
          return;
        }
        if (res.cancelled) {
          return;
        }
        const map = new Map<number, string>();
        for (const blk of res.blocks ?? []) {
          if (blk.translatedText) map.set(blk.index, blk.translatedText);
        }
        if (map.size > 0) {
          sectionTranslationsRef.current = map;
          setHasSectionTranslation(true);
          setIsSectionTranslationCached(Boolean(res.cached));
          const resolvedMode: TranslationDisplayMode =
            translationModeRef.current === "original" ? "translated" : translationModeRef.current;
          setTranslationMode(resolvedMode);
          applyEpubTranslationDOM(content.doc, content.elements, map, resolvedMode);
          void refreshBookTranslationCount();
        }
      } catch (err) {
        if (activeSectionKeyRef.current !== startedKey) return;
        setTranslationError(err instanceof Error ? err.message : String(err));
      } finally {
        if (activeSectionKeyRef.current === startedKey) {
          setIsTranslating(false);
          setTranslationProgress(null);
        }
      }
    },
    [
      book?.id,
      getActiveSectionContent,
      hasSectionTranslation,
      recheckTranslation,
      refreshBookTranslationCount,
      targetLang,
      translationMode,
    ],
  );

  const handleCancelTranslation = useCallback(() => {
    void TranslationService.CancelChapterTranslation(
      book?.id ?? "",
      activeSectionKeyRef.current,
    ).catch(() => {});
  }, [book?.id]);

  const handleClearCurrentTranslation = useCallback(async () => {
    if (isTranslating || isClearingTranslation) return;
    setIsClearingTranslation(true);
    setTranslationError(null);
    try {
      if (book?.id) {
        await TranslationService.DeleteChapterTranslation(
          book.id,
          activeSectionKeyRef.current,
          targetLang,
        );
      }
      sectionTranslationsRef.current = new Map();
      setHasSectionTranslation(false);
      setIsSectionTranslationCached(false);
      setTranslationMode("original");
      const doc = sectionDocRef.current;
      const elements = sectionElementsRef.current;
      if (doc && elements.length > 0) {
        applyEpubTranslationDOM(doc, elements, new Map(), "original");
      }
      await refreshBookTranslationCount();
    } catch (err) {
      setTranslationError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsClearingTranslation(false);
    }
  }, [book?.id, isClearingTranslation, isTranslating, refreshBookTranslationCount, targetLang]);

  const handleClearAllTranslations = useCallback(async () => {
    if (!book?.id || isTranslating || isClearingTranslation) return;
    setIsClearingTranslation(true);
    setTranslationError(null);
    try {
      await TranslationService.DeleteAllBookTranslations(book.id);
      sectionTranslationsRef.current = new Map();
      setHasSectionTranslation(false);
      setIsSectionTranslationCached(false);
      setTranslationMode("original");
      const doc = sectionDocRef.current;
      const elements = sectionElementsRef.current;
      if (doc && elements.length > 0) {
        applyEpubTranslationDOM(doc, elements, new Map(), "original");
      }
      setBookTranslationCount(0);
    } catch (err) {
      setTranslationError(err instanceof Error ? err.message : String(err));
      await refreshBookTranslationCount();
    } finally {
      setIsClearingTranslation(false);
    }
  }, [book?.id, isClearingTranslation, isTranslating, refreshBookTranslationCount]);

  // Local Read Aloud (TTS) state
  const {
    status: ttsStatus,
    isChecking: isCheckingTTS,
    recheck: recheckTTS,
  } = useTTSStatus(translationRefreshKey);
  const ttsHighlightElRef = useRef<HTMLElement | null>(null);
  const ttsAutoAdvanceRef = useRef(false);

  const clearTTSHighlight = useCallback(() => {
    if (ttsHighlightElRef.current) {
      ttsHighlightElRef.current.classList.remove("theia-tts-active");
      ttsHighlightElRef.current = null;
    }
  }, []);

  const highlightTTSSegment = useCallback((seg: TTSSegment) => {
    if (ttsHighlightElRef.current && ttsHighlightElRef.current !== seg.element) {
      ttsHighlightElRef.current.classList.remove("theia-tts-active");
    }
    if (seg.element) {
      seg.element.classList.add("theia-tts-active");
      ttsHighlightElRef.current = seg.element;
      try {
        seg.element.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
      } catch {
        // ignore iframe scroll errors
      }
    }
  }, []);

  const getTTSSegments = useCallback(() => {
    const contents = viewRef.current?.renderer?.getContents?.() ?? [];
    const active = contents[0];
    if (!active?.doc) return [];
    const doc = active.doc;
    if (hasSectionTranslationRef.current && translationModeRef.current === "bilingual") {
      const trNodes = Array.from(doc.querySelectorAll<HTMLElement>(".theia-bilingual-tr"));
      if (trNodes.length > 0) {
        return splitBlocksToTTSSegments(
          trNodes.map((el) => ({ text: el.textContent ?? "", element: el })),
        );
      }
    }
    const { elements } = extractEpubSectionBlocks(doc);
    return splitBlocksToTTSSegments(
      elements.map((el) => ({ text: el.textContent ?? "", element: el })),
    );
  }, []);

  const readerTTS = useReaderTTS({
    jobKey: `epub::${book?.id ?? "local"}`,
    getSegments: getTTSSegments,
    onHighlightSegment: highlightTTSSegment,
    onClearHighlight: clearTTSHighlight,
    onSectionEnd: () => {
      const view = viewRef.current;
      if (!view) return;
      const sections = view.book?.sections;
      const curIdx = view.renderer?.getContents?.()?.[0]?.index;
      if (typeof curIdx === "number" && sections && curIdx + 1 < sections.length) {
        ttsAutoAdvanceRef.current = true;
        void view.goTo(curIdx + 1).catch(() => {
          ttsAutoAdvanceRef.current = false;
        });
      }
    },
    initialSpeed: ttsStatus?.config.speed || 1.0,
    initialVoice: ttsStatus?.config.voice || "",
    autoAdvance: ttsStatus?.config.autoAdvance ?? true,
  });
  const readerTTSStopRef = useRef(readerTTS.stop);
  readerTTSStopRef.current = readerTTS.stop;
  const readerTTSStartRef = useRef(readerTTS.start);
  readerTTSStartRef.current = readerTTS.start;

  useEffect(() => {
    if (!isBookLoaded) {
      ttsAutoAdvanceRef.current = false;
      readerTTSStopRef.current();
      return;
    }
    if (ttsAutoAdvanceRef.current) {
      ttsAutoAdvanceRef.current = false;
      const timerId = window.setTimeout(() => {
        readerTTSStartRef.current(0);
      }, 220);
      return () => window.clearTimeout(timerId);
    }
    readerTTSStopRef.current();
  }, [book?.id, currentSectionKey, isBookLoaded]);

  const isFixedLayoutBook = Boolean(isBookLoaded && viewRef.current?.isFixedLayout);
  const bookLanguage = isBookLoaded ? viewRef.current?.book?.metadata?.language : undefined;
  const ttsIneligibleReason = useMemo(() => {
    if (isFixedLayoutBook) {
      return "Read Aloud is unavailable for fixed-layout comics";
    }
    if (
      ttsStatus?.ready &&
      !canUseTTS(
        ttsStatus.englishOnly,
        translationMode,
        hasSectionTranslation,
        targetLang,
        bookLanguage,
      )
    ) {
      return "Managed Kokoro-82M supports English text only (translate to English or set a custom model)";
    }
    return null;
  }, [
    bookLanguage,
    hasSectionTranslation,
    isFixedLayoutBook,
    targetLang,
    translationMode,
    ttsStatus?.englishOnly,
    ttsStatus?.ready,
  ]);

  const handleTTSSpeedChange = useCallback(
    (nextSpeed: number) => {
      readerTTS.setSpeed(nextSpeed);
      if (ttsStatus?.config) {
        void ConfigService.SetTTSConfig({ ...ttsStatus.config, speed: nextSpeed }).catch(() => {});
      }
    },
    [readerTTS, ttsStatus?.config],
  );

  const handleTTSVoiceChange = useCallback(
    (nextVoice: string) => {
      readerTTS.setVoice(nextVoice);
      if (ttsStatus?.config) {
        void ConfigService.SetTTSConfig({ ...ttsStatus.config, voice: nextVoice }).catch(() => {});
      }
    },
    [readerTTS, ttsStatus?.config],
  );

  // Bookmarks & Highlights
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [highlights, setHighlights] = useState<ReaderHighlightItem[]>([]);
  const highlightsRef = useRef<ReaderHighlightItem[]>([]);
  highlightsRef.current = highlights;
  const renderedHighlightCfisRef = useRef<Set<string>>(new Set());
  const pendingSelectionRef = useRef<PendingHighlightSelection | null>(null);
  const [highlightPopover, setHighlightPopover] = useState<HighlightPopoverState | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!book?.id) {
      setBookmarks([]);
      setHighlights([]);
      return;
    }
    BookshelfService.GetBookmarks(book.id)
      .then((list) => {
        if (!cancelled) {
          setBookmarks(list ?? []);
        }
      })
      .catch((err) => {
        console.warn("Could not load bookmarks:", err);
      });
    BookshelfService.GetHighlights(book.id)
      .then((list) => {
        if (!cancelled) {
          setHighlights(
            (list ?? []).map((h) => ({
              id: h.id,
              cfi: h.cfi,
              quote: h.quote,
              note: h.note,
              color: normalizeHighlightColor(h.color),
              chapterTitle: h.chapterTitle,
              createdAt: h.createdAt,
            })),
          );
        }
      })
      .catch((err) => {
        console.warn("Could not load highlights:", err);
      });
    return () => {
      cancelled = true;
    };
  }, [book?.id]);

  // Sync saved highlights onto active Foliate overlays whenever highlights or theme change
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !isBookLoaded) return;

    const nextCfis = new Set(highlights.map((h) => h.cfi));
    for (const prevCfi of renderedHighlightCfisRef.current) {
      if (!nextCfis.has(prevCfi)) {
        void view.deleteAnnotation({ value: prevCfi }).catch(() => {});
      }
    }
    for (const hl of highlights) {
      void view.addAnnotation({ value: hl.cfi, color: hl.color, note: hl.note }).catch(() => {});
    }
    renderedHighlightCfisRef.current = nextCfis;
  }, [highlights, isBookLoaded, appearance.theme]);

  // Generate CSS to inject into foliate-js renderer
  const generateReaderStyles = useCallback(
    (
      currentTheme: ReaderTheme,
      currentFont: FontFamily,
      currentSize: number,
      currentLineHeight: number,
      justify: boolean,
      layoutFlow: LayoutFlow,
    ) => {
      let textColor = "#24272a";
      let linkColor = "#8c4a32";
      let paperBg = "#fbf8f1";

      if (currentTheme === "crisp") {
        textColor = "#191c1f";
        linkColor = "#6f331d";
        paperBg = "#ffffff";
      } else if (currentTheme === "sepia") {
        textColor = "#382e2b";
        linkColor = "#785600";
        paperBg = "#f4ebd9";
      } else if (currentTheme === "night") {
        textColor = "#dcd7ce";
        linkColor = "#ffb59c";
        paperBg = "#1a1c1e";
      }

      const origin = window.location.origin;
      const activeCustomFonts = customFontsRef.current;
      const resolvedFontFamily = getFontStack(currentFont, activeCustomFonts);
      const customFontFaceCSS = buildCustomFontFaceCSS(currentFont, activeCustomFonts, origin);
      const bodyPadding = layoutFlow === "scrolled" ? "2.5rem 0" : "0";

      return `
      @namespace epub "http://www.idpf.org/2007/ops";
      @font-face {
        font-family: 'Hanken Grotesk';
        font-style: normal;
        font-weight: 100 900;
        font-display: swap;
        src: url('${origin}/fonts/HankenGrotesk-VariableFont_wght.ttf') format('truetype');
      }
      @font-face {
        font-family: 'Hanken Grotesk';
        font-style: italic;
        font-weight: 100 900;
        font-display: swap;
        src: url('${origin}/fonts/HankenGrotesk-Italic-VariableFont_wght.ttf') format('truetype');
      }
      @font-face {
        font-family: 'Literata';
        font-style: normal;
        font-weight: 200 900;
        font-display: swap;
        src: url('${origin}/fonts/Literata-VariableFont_opsz,wght.ttf') format('truetype');
      }
      @font-face {
        font-family: 'Literata';
        font-style: italic;
        font-weight: 200 900;
        font-display: swap;
        src: url('${origin}/fonts/Literata-Italic-VariableFont_opsz,wght.ttf') format('truetype');
      }
      ${customFontFaceCSS}
      html {
        color-scheme: ${currentTheme === "night" ? "dark" : "light"};
        --theme-bg-color: ${paperBg};
        background-color: ${paperBg} !important;
      }
      body {
        background-color: ${paperBg} !important;
        color: ${textColor} !important;
        font-family: ${resolvedFontFamily} !important;
        font-size: ${currentSize}px !important;
        padding: ${bodyPadding} !important;
      }
      body *:not(code):not(pre):not(kbd):not(samp):not(tt) {
        font-family: ${resolvedFontFamily} !important;
      }
      p, li, blockquote, dd, div {
        line-height: ${currentLineHeight} !important;
        text-align: ${justify ? "justify" : "start"} !important;
        -webkit-hyphens: auto;
        hyphens: auto;
      }
      h1, h2, h3, h4 {
        color: ${textColor} !important;
        font-family: ${resolvedFontFamily} !important;
      }
      a:link, a:visited {
        color: ${linkColor} !important;
      }
      .theia-bilingual-orig {
        opacity: 0.62 !important;
        font-size: 0.9em !important;
        margin-bottom: 0.25em !important;
      }
      .theia-bilingual-tr {
        color: ${textColor} !important;
        border-left: 2px solid ${linkColor};
        padding-left: 0.65rem;
        margin-top: 0.15em;
        margin-bottom: 1em;
      }
      .theia-tts-active {
        background-color: ${currentTheme === "night" ? "rgba(255, 181, 156, 0.18)" : "rgba(140, 74, 50, 0.14)"} !important;
        border-radius: 3px;
        box-shadow: 0 0 0 3px ${currentTheme === "night" ? "rgba(255, 181, 156, 0.18)" : "rgba(140, 74, 50, 0.14)"};
      }
    `;
    },
    [],
  );

  // Apply appearance styles to the renderer whenever settings change
  useEffect(() => {
    const view = viewRef.current;
    const renderer = view?.renderer;
    if (!view || !renderer) return;
    try {
      if (view.isFixedLayout) {
        if (renderer.getAttribute("zoom") !== "fit-page") {
          renderer.setAttribute("zoom", "fit-page");
        }
      } else {
        const css = generateReaderStyles(
          appearance.theme,
          appearance.fontFamily,
          appearance.fontSize,
          appearance.lineHeight,
          appearance.isJustified,
          appearance.layoutFlow,
        );
        renderer.setStyles?.(css);
        if (renderer.getAttribute("margin") !== "52px") {
          renderer.setAttribute("margin", "52px");
        }
        if (renderer.getAttribute("gap") !== "8%") {
          renderer.setAttribute("gap", "8%");
        }
        if (renderer.getAttribute("flow") !== appearance.layoutFlow) {
          renderer.setAttribute("flow", appearance.layoutFlow);
        }
      }
    } catch (err) {
      console.warn("Could not apply styles to foliate renderer:", err);
    }

    const updateSpread = () => {
      if (viewRef.current?.isFixedLayout) {
        setIsTwoColumnSpread(false);
        return;
      }
      const cols = (viewRef.current?.renderer as { columnCount?: number } | undefined)?.columnCount;
      setIsTwoColumnSpread(appearance.layoutFlow === "paginated" && (cols ?? 0) >= 2);
    };

    const rafId = window.requestAnimationFrame(updateSpread);
    const el = containerRef.current;
    let observer: ResizeObserver | undefined;
    if (el && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        window.requestAnimationFrame(updateSpread);
      });
      observer.observe(el);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [appearance, customFonts, generateReaderStyles, isBookLoaded]);

  // Open an EPUB file (File, Blob, or URL)
  const loadEpub = useCallback(
    async (source: File | Blob | string) => {
      setIsLoading(true);
      setLoadError(null);
      searchSeqRef.current += 1;
      setSearchQuery("");
      setSearchGroups([]);
      setSearchProgress(0);
      setActiveSearchHitIndex(-1);
      setIsSearchingBook(false);
      setContextMenu(null);
      setCurrentCfi("");
      activeIframeDocsRef.current.clear();

      try {
        if (!containerRef.current) return;

        // Clean up previous view if exists
        if (viewRef.current) {
          viewRef.current.close();
          viewRef.current.remove();
          viewRef.current = null;
        }

        // Lazily register <foliate-view> custom element on first EPUB load
        await import("foliate-js/view.js");
        if (!containerRef.current) return;

        // Create new foliate-view custom element
        const view = document.createElement("foliate-view") as FoliateView;
        containerRef.current.replaceChildren(view);
        viewRef.current = view;

        // Open book (foliate-js expects a File with a .name extension so CBZ/FB2/MOBI detection works)
        const fallbackExt = getBookExtension(bookRef.current?.resourceLink);
        const fallbackFilename = `${bookRef.current?.id || "book"}${fallbackExt}`;
        const openTarget =
          source instanceof Blob && !(source instanceof File)
            ? new File([source], fallbackFilename, {
                type: source.type || getBookMimeType(fallbackFilename),
              })
            : source;
        await view.open(openTarget);

        // Guard upstream foliate-js Paginator.render() against null iframe documents:
        // Paginator's ResizeObserver calls render() -> #scrollToAnchor() -> getVisibleRange(doc)
        // even while a section iframe is still loading or being torn down.
        const openedRenderer = view.renderer;
        if (!view.isFixedLayout && openedRenderer && typeof openedRenderer.render === "function") {
          const origRender = openedRenderer.render.bind(openedRenderer);
          openedRenderer.render = () => {
            const activeDoc = openedRenderer.getContents?.()?.[0]?.doc;
            if (!activeDoc || !activeDoc.body) return;
            origRender();
          };
        }

        // Attach Foliate annotation listeners BEFORE view.init() so the first section renders highlights
        renderedHighlightCfisRef.current = new Set();
        setHighlightPopover(null);

        view.addEventListener("draw-annotation", ((e: CustomEvent<{
          draw: (fn: (rects: OverlayerRect[]) => SVGGElement) => void;
          annotation: { value: string; color?: string; note?: string };
        }>) => {
          const detail = e.detail;
          if (!detail?.draw || !detail?.annotation?.value) return;
          const match = highlightsRef.current.find((h) => h.cfi === detail.annotation.value);
          const colorId = match?.color ?? normalizeHighlightColor(detail.annotation.color);
          const hasNote = Boolean((match?.note ?? detail.annotation.note ?? "").trim());
          const theme = appearanceRef.current.theme;
          const fill = getHighlightFillColor(colorId, theme);
          const opacity = theme === "night" ? 0.28 : 0.34;
          const blendMode = theme === "night" ? "normal" : "multiply";
          detail.draw((rects) =>
            drawHighlightAnnotation(rects, { color: fill, hasNote, opacity, blendMode }),
          );
        }) as EventListener);

        view.addEventListener("create-overlay", (() => {
          for (const hl of highlightsRef.current) {
            void view
              .addAnnotation({ value: hl.cfi, color: hl.color, note: hl.note })
              .catch(() => {});
          }
          renderedHighlightCfisRef.current = new Set(highlightsRef.current.map((h) => h.cfi));
        }) as EventListener);

        view.addEventListener("show-annotation", ((e: CustomEvent<{
          value?: string;
          range?: Range;
        }>) => {
          const value = e.detail?.value;
          const range = e.detail?.range;
          if (!value) return;
          const rangeDoc = range?.startContainer?.ownerDocument;
          const sel = rangeDoc?.defaultView?.getSelection();
          if (sel && !sel.isCollapsed) return;

          const hl = highlightsRef.current.find((h) => h.cfi === value);
          if (!hl) return;

          const frameRect = rangeDoc?.defaultView?.frameElement?.getBoundingClientRect();
          const rect = range?.getBoundingClientRect();
          const x =
            rect && frameRect
              ? frameRect.left + rect.left + rect.width / 2
              : window.innerWidth / 2;
          const y =
            rect && frameRect
              ? frameRect.top + rect.bottom + 8
              : window.innerHeight / 3;

          setContextMenu(null);
          setHighlightPopover({ highlight: hl, x, y, focusNote: false });
        }) as EventListener);

        // Attach iframe load listener BEFORE view.init() so the first section is captured too
        view.addEventListener("load", ((e: CustomEvent<{ doc?: Document; index?: number }>) => {
          const doc = e.detail?.doc;
          const sectionIndex = e.detail?.index;
          if (!doc) return;
          activeIframeDocsRef.current.add(doc);

          doc.addEventListener("contextmenu", (ev: MouseEvent) => {
            ev.preventDefault();
            const sel = doc.defaultView?.getSelection();
            const selected = sel?.toString().trim() ?? "";
            if (!selected) {
              pendingSelectionRef.current = null;
              setContextMenu(null);
              return;
            }
            const frameRect = doc.defaultView?.frameElement?.getBoundingClientRect();
            const canDefine = canUseDictionary(
              translationModeRef.current,
              hasSectionTranslationRef.current,
              view.book?.metadata?.language,
            );

            let canHighlight = false;
            pendingSelectionRef.current = null;
            if (
              translationModeRef.current === "original" &&
              typeof sectionIndex === "number" &&
              sel &&
              sel.rangeCount > 0 &&
              !sel.isCollapsed
            ) {
              try {
                const range = sel.getRangeAt(0).cloneRange();
                const cfi = view.getCFI(sectionIndex, range);
                if (cfi) {
                  const rangeRect = range.getBoundingClientRect();
                  pendingSelectionRef.current = {
                    cfi,
                    quote: selected,
                    doc,
                    anchorX: (frameRect?.left ?? 0) + rangeRect.left + rangeRect.width / 2,
                    anchorY: (frameRect?.top ?? 0) + rangeRect.bottom + 8,
                  };
                  canHighlight = true;
                }
              } catch {
                pendingSelectionRef.current = null;
              }
            }

            setHighlightPopover(null);
            setContextMenu({
              x: (frameRect?.left ?? 0) + ev.clientX,
              y: (frameRect?.top ?? 0) + ev.clientY,
              selectedText: selected,
              canDefine,
              canHighlight,
            });
          });

          doc.addEventListener("keydown", (ev: KeyboardEvent) => {
            if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "f") {
              ev.preventDefault();
              const sel = doc.defaultView?.getSelection()?.toString().trim() ?? "";
              const prefill = sel && sel.length <= 120 && !sel.includes("\n") ? sel : undefined;
              openSearchSidebarRef.current(prefill);
              return;
            }
            if (isForwardedAppShortcut(ev)) {
              ev.preventDefault();
              window.dispatchEvent(
                new KeyboardEvent("keydown", {
                  key: ev.key,
                  code: ev.code,
                  ctrlKey: ev.ctrlKey,
                  metaKey: ev.metaKey,
                  shiftKey: ev.shiftKey,
                  altKey: ev.altKey,
                  bubbles: true,
                  cancelable: true,
                }),
              );
            }
          });
        }) as EventListener);

        // Apply initial styles (fixed-layout books like CBZ use zoom instead of paginator flow/CSS)
        if (view.isFixedLayout) {
          view.renderer?.setAttribute("zoom", "fit-page");
        } else {
          const currentAppearance = appearanceRef.current;
          const initialCss = generateReaderStyles(
            currentAppearance.theme,
            currentAppearance.fontFamily,
            currentAppearance.fontSize,
            currentAppearance.lineHeight,
            currentAppearance.isJustified,
            currentAppearance.layoutFlow,
          );
          view.renderer?.setStyles?.(initialCss);
          view.renderer?.setAttribute("margin", "52px");
          view.renderer?.setAttribute("gap", "8%");
          view.renderer?.setAttribute("flow", currentAppearance.layoutFlow);
        }

        // Initialize view location
        await view.init({ showTextStart: true });

        // Retrieve book metadata
        const metadata = view.book?.metadata;
        if (metadata?.title) {
          const rawTitle =
            typeof metadata.title === "string"
              ? metadata.title
              : Object.values(metadata.title)[0];
          const cleaned = rawTitle ? stripBookExtension(rawTitle) : "";
          if (cleaned) setBookTitle(cleaned);
        }
        if (metadata?.author) {
          const a =
            typeof metadata.author === "string"
              ? metadata.author
              : Array.isArray(metadata.author)
                ? metadata.author.join(", ")
                : Object.values(metadata.author)[0];
          if (a) setBookAuthor(a);
        }

        // Retrieve table of contents
        if (view.book?.toc && Array.isArray(view.book.toc)) {
          const flatToc: Array<{ label: string; href: string }> = [];
          const flatten = (items: any[]) => {
            for (const item of items) {
              if (item.label && item.href) {
                flatToc.push({ label: item.label.trim(), href: item.href });
              }
              if (item.subitems && Array.isArray(item.subitems)) {
                flatten(item.subitems);
              }
            }
          };
          flatten(view.book.toc);
          setTocList(flatToc);
        }

        // Relocate listener for reading position & progress
        view.addEventListener("relocate", ((e: CustomEvent) => {
          const detail = e.detail;
          if (!detail) return;

          if (typeof detail.cfi === "string") {
            setCurrentCfi(detail.cfi);
          }

          if (typeof detail.fraction === "number") {
            setProgressFraction(detail.fraction);
            const activeBook = bookRef.current;
            const updateProgress = onUpdateProgressRef.current;
            if (activeBook && updateProgress) {
              const pct = Math.round(detail.fraction * 100);
              if (lastReportedPctRef.current !== pct) {
                lastReportedPctRef.current = pct;
                updateProgress(activeBook.id, pct);
              }
            }
          }

          if (detail.tocItem?.label) {
            setCurrentChapter(detail.tocItem.label);
          }
          if (detail.tocItem?.href) {
            setActiveTocHref(detail.tocItem.href);
          }

          if (detail.pageItem?.label) {
            setLocationLabel(`Page ${detail.pageItem.label}`);
          } else if (detail.location?.current) {
            setLocationLabel(`Loc ${detail.location.current}`);
          }

          const secIdx =
            typeof detail.index === "number"
              ? detail.index
              : view.renderer?.getContents?.()?.[0]?.index;
          if (typeof secIdx === "number") {
            setCurrentSectionKey(`epub-section-${secIdx}`);
          }
        }) as EventListener);

        setIsBookLoaded(true);
      } catch (err: any) {
        console.error("Failed to render EPUB with foliate-js:", err);
        setLoadError(
          err?.message || "Failed to parse and display the EPUB file.",
        );
      } finally {
        setIsLoading(false);
      }
    },
    [generateReaderStyles],
  );

  // Load initial file or resourceLink if provided
  useEffect(() => {
    let cancelled = false;
    lastReportedPctRef.current = null;
    if (initialFile) {
      loadEpub(initialFile);
    } else if (book?.id) {
      getBookFile(book.id).then((storedFile) => {
        if (cancelled) return;
        if (storedFile) {
          loadEpub(storedFile);
        } else if (book.resourceLink && book.resourceLink.trim()) {
          loadEpub(book.resourceLink.trim());
        }
      });
    } else if (book?.resourceLink && book.resourceLink.trim()) {
      loadEpub(book.resourceLink.trim());
    }
    return () => {
      cancelled = true;
      if (viewRef.current) {
        viewRef.current.close();
        viewRef.current.remove();
        viewRef.current = null;
      }
    };
  }, [initialFile, book?.id, book?.resourceLink, loadEpub]);

  // Full-book search callbacks (foliate-js view.search)
  const flatSearchHits = useMemo(
    () => searchGroups.flatMap((group) => group.hits),
    [searchGroups],
  );

  const clearBookSearch = useCallback(() => {
    searchSeqRef.current += 1;
    viewRef.current?.clearSearch?.();
    setSearchQuery("");
    setSearchGroups([]);
    setSearchProgress(0);
    setActiveSearchHitIndex(-1);
    setIsSearchingBook(false);
  }, []);

  const runBookSearch = useCallback(async (rawQuery: string, matchCase: boolean) => {
    const view = viewRef.current;
    const trimmed = rawQuery.trim();
    const seq = ++searchSeqRef.current;

    if (!view || !trimmed) {
      view?.clearSearch?.();
      setSearchGroups([]);
      setSearchProgress(0);
      setActiveSearchHitIndex(-1);
      setIsSearchingBook(false);
      return;
    }

    setIsSearchingBook(true);
    setSearchProgress(0);
    setSearchGroups([]);
    setActiveSearchHitIndex(-1);

    const groups: EpubSearchGroup[] = [];
    let runningIndex = 0;

    try {
      for await (const result of view.search({ query: trimmed, matchCase })) {
        if (searchSeqRef.current !== seq) return;
        if (result === "done") break;
        if ("progress" in result) {
          setSearchProgress(result.progress);
        } else if ("subitems" in result && result.subitems.length > 0) {
          const chapterLabel = (result.label || "Untitled Section").trim();
          const hits: EpubSearchHit[] = result.subitems.map((sub) => ({
            cfi: sub.cfi,
            excerpt: sub.excerpt,
            chapterLabel,
            flatIndex: runningIndex++,
          }));
          groups.push({ label: chapterLabel, hits });
          setSearchGroups([...groups]);
        }
      }
    } catch (err) {
      if (searchSeqRef.current === seq) {
        console.warn("EPUB search failed:", err);
      }
    } finally {
      if (searchSeqRef.current === seq) {
        setIsSearchingBook(false);
        setSearchProgress(1);
      }
    }
  }, []);

  const jumpToSearchHit = useCallback(
    (hit: EpubSearchHit) => {
      setActiveSearchHitIndex(hit.flatIndex);
      void viewRef.current?.goTo(hit.cfi);
    },
    [],
  );

  const stepSearchHit = useCallback(
    (delta: number) => {
      if (flatSearchHits.length === 0) return;
      const base = activeSearchHitIndex < 0 ? (delta > 0 ? -1 : 0) : activeSearchHitIndex;
      const nextIdx = (base + delta + flatSearchHits.length) % flatSearchHits.length;
      const target = flatSearchHits[nextIdx];
      if (target) {
        jumpToSearchHit(target);
      }
    },
    [activeSearchHitIndex, flatSearchHits, jumpToSearchHit],
  );

  const openSearchSidebar = useCallback(
    (initialQuery?: string) => {
      setSidebarOpenRequest((prev) => ({ tab: "search", seq: (prev?.seq ?? 0) + 1 }));
      if (initialQuery !== undefined) {
        setSearchQuery(initialQuery);
        void runBookSearch(initialQuery, searchMatchCase);
      }
      window.requestAnimationFrame(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      });
    },
    [runBookSearch, searchMatchCase],
  );

  openSearchSidebarRef.current = openSearchSidebar;

  // Debounce search as user types in the Search sidebar tab
  useEffect(() => {
    if (!isBookLoaded) return;
    if (!searchQuery.trim()) {
      searchSeqRef.current += 1;
      viewRef.current?.clearSearch?.();
      setSearchGroups([]);
      setSearchProgress(0);
      setActiveSearchHitIndex(-1);
      setIsSearchingBook(false);
      return;
    }
    const timer = window.setTimeout(() => {
      void runBookSearch(searchQuery, searchMatchCase);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [isBookLoaded, runBookSearch, searchMatchCase, searchQuery]);

  const contextMenuExtraDocs = useMemo(
    () => (contextMenu ? Array.from(activeIframeDocsRef.current) : []),
    [contextMenu],
  );

  // Handle keyboard navigation & Ctrl+F
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!viewRef.current || !isBookLoaded) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        openSearchSidebar();
        return;
      }
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }

      if (e.key === "ArrowLeft" || e.key === "h") {
        e.preventDefault();
        viewRef.current.goLeft();
      } else if (e.key === "ArrowRight" || e.key === "l" || e.key === " ") {
        e.preventDefault();
        viewRef.current.goRight();
      } else if (e.key === "PageUp") {
        e.preventDefault();
        viewRef.current.prev();
      } else if (e.key === "PageDown") {
        e.preventDefault();
        viewRef.current.next();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isBookLoaded, openSearchSidebar]);

  const activeBookmark = currentCfi
    ? (bookmarks.find((b) => b.cfi === currentCfi) ?? null)
    : null;
  const isCurrentPageBookmarked = Boolean(activeBookmark);

  useEffect(() => {
    onRegisterReaderCommandsRef.current?.({
      isFocusMode,
      toggleFocusMode: () => setIsFocusMode((v) => !v),
      toggleContentsSidebar: () => setSidebarToggleSeq((s) => s + 1),
      openFind: () => openSearchSidebarRef.current(),
      increaseFontSize: () => {
        const cur = appearanceRef.current;
        setAppearance({ ...cur, fontSize: Math.min(28, cur.fontSize + 1) });
      },
      decreaseFontSize: () => {
        const cur = appearanceRef.current;
        setAppearance({ ...cur, fontSize: Math.max(13, cur.fontSize - 1) });
      },
      resetFontSize: () => {
        const cur = appearanceRef.current;
        setAppearance({ ...cur, fontSize: DEFAULT_READING_APPEARANCE.fontSize });
      },
      isBookmarked: isCurrentPageBookmarked,
      toggleBookmark: () => toggleBookmarkRef.current(),
    });
  }, [isFocusMode, isCurrentPageBookmarked, setAppearance]);

  // Add / toggle bookmark at current CFI
  const handleToggleBookmark = async () => {
    if (!viewRef.current || !viewRef.current.lastLocation) return;
    const loc = viewRef.current.lastLocation;
    const cfi = loc.cfi;
    if (!cfi) return;

    const existing = bookmarks.find((b) => b.cfi === cfi);
    if (existing) {
      await handleDeleteBookmark(existing);
      return;
    }

    const percentage = Math.round(progressFraction * 100);
    const chapterTitle = currentChapter || bookTitle;

    if (book?.id) {
      try {
        const saved = await BookshelfService.AddBookmark({
          id: "",
          bookId: book.id,
          cfi,
          chapterTitle,
          note: "",
          percentage,
          createdAt: Date.now(),
        });
        if (saved) {
          setBookmarks((prev) => [saved, ...prev]);
        }
      } catch (err) {
        console.warn("Could not save bookmark:", err);
      }
      return;
    }

    const newBm: Bookmark = {
      id: `bm-${Date.now()}`,
      cfi,
      chapterTitle,
      note: "",
      percentage,
      createdAt: Date.now(),
    };
    setBookmarks((prev) => [newBm, ...prev]);
  };
  toggleBookmarkRef.current = () => {
    void handleToggleBookmark();
  };

  const handleDeleteBookmark = async (target: { id: string }) => {
    if (book?.id) {
      try {
        await BookshelfService.DeleteBookmark(target.id);
      } catch (err) {
        console.warn("Could not delete bookmark:", err);
        return;
      }
    }
    setBookmarks((prev) => prev.filter((b) => b.id !== target.id));
  };

  const handleEditBookmarkNote = async (target: { id: string }, rawNote: string) => {
    const trimmed = rawNote.trim();
    if (book?.id) {
      try {
        await BookshelfService.UpdateBookmarkNote(target.id, trimmed);
      } catch (err) {
        console.warn("Could not update bookmark note:", err);
        return;
      }
    }
    setBookmarks((prev) =>
      prev.map((b) => (b.id === target.id ? { ...b, note: trimmed } : b)),
    );
  };

  // Jump to Table of Contents section
  const handleJumpToHref = (href: string) => {
    if (!viewRef.current) return;
    viewRef.current.goTo(href).catch((err) => {
      console.warn("Navigation failed:", err);
    });
  };

  // Jump to Bookmark CFI
  const handleJumpToBookmark = (bm: Bookmark) => {
    if (!viewRef.current) return;
    viewRef.current.goTo(bm.cfi).catch((err) => {
      console.warn("Navigation failed:", err);
    });
  };

  // Highlight CRUD & Markdown export
  const handleCreateHighlight = async (color: HighlightColorId, openNote = false) => {
    const pending = pendingSelectionRef.current;
    pendingSelectionRef.current = null;
    if (!pending) return;

    pending.doc.defaultView?.getSelection()?.removeAllRanges();
    const chapterTitle = currentChapter || bookTitle;
    const now = Date.now();

    let savedItem: ReaderHighlightItem | null = null;
    if (book?.id) {
      try {
        const res = await BookshelfService.AddHighlight({
          id: "",
          bookId: book.id,
          cfi: pending.cfi,
          quote: pending.quote,
          note: "",
          color,
          chapterTitle,
          createdAt: now,
          updatedAt: now,
        });
        if (res) {
          savedItem = {
            id: res.id,
            cfi: res.cfi,
            quote: res.quote,
            note: res.note,
            color: normalizeHighlightColor(res.color),
            chapterTitle: res.chapterTitle,
            createdAt: res.createdAt,
          };
        }
      } catch (err) {
        console.warn("Could not save highlight:", err);
        return;
      }
    } else {
      const existing = highlightsRef.current.find((h) => h.cfi === pending.cfi);
      savedItem = existing
        ? { ...existing, color, quote: pending.quote, chapterTitle }
        : {
            id: `hl-${now}`,
            cfi: pending.cfi,
            quote: pending.quote,
            note: "",
            color,
            chapterTitle,
            createdAt: now,
          };
    }

    if (!savedItem) return;
    const item = savedItem;
    setHighlights((prev) => {
      const filtered = prev.filter((h) => h.id !== item.id && h.cfi !== item.cfi);
      return [item, ...filtered];
    });

    if (openNote) {
      setHighlightPopover({
        highlight: item,
        x: pending.anchorX,
        y: pending.anchorY,
        focusNote: true,
      });
    }
  };

  const handleUpdateHighlight = async (
    target: ReaderHighlightItem,
    color: HighlightColorId,
    rawNote: string,
  ) => {
    const trimmedNote = rawNote.trim();
    if (book?.id) {
      try {
        await BookshelfService.UpdateHighlight(target.id, color, trimmedNote);
      } catch (err) {
        console.warn("Could not update highlight:", err);
        return;
      }
    }
    const updated: ReaderHighlightItem = { ...target, color, note: trimmedNote };
    setHighlights((prev) => prev.map((h) => (h.id === target.id ? updated : h)));
    setHighlightPopover((prev) =>
      prev && prev.highlight.id === target.id ? { ...prev, highlight: updated } : prev,
    );
  };

  const handleDeleteHighlight = async (target: ReaderHighlightItem) => {
    if (book?.id) {
      try {
        await BookshelfService.DeleteHighlight(target.id);
      } catch (err) {
        console.warn("Could not delete highlight:", err);
        return;
      }
    }
    void viewRef.current?.deleteAnnotation({ value: target.cfi }).catch(() => {});
    setHighlights((prev) => prev.filter((h) => h.id !== target.id));
    setHighlightPopover((prev) => (prev && prev.highlight.id === target.id ? null : prev));
  };

  const handleJumpToHighlight = (hl: ReaderHighlightItem) => {
    if (!viewRef.current) return;
    viewRef.current.goTo(hl.cfi).catch((err) => {
      console.warn("Highlight navigation failed:", err);
    });
  };

  const handleCopyHighlightsMarkdown = () => {
    if (highlights.length === 0) return;
    const md = formatHighlightsMarkdown(bookTitle, bookAuthor || undefined, highlights);
    void copyTextToClipboard(md);
  };

  const handleExportHighlightsMarkdown = () => {
    if (highlights.length === 0) return;
    const md = formatHighlightsMarkdown(bookTitle, bookAuthor || undefined, highlights);
    const filename = buildHighlightsExportFilename(bookTitle);
    void BookshelfService.SaveHighlightsMarkdownFile(filename, md).catch((err) => {
      console.warn("Could not export highlights markdown:", err);
    });
  };

  // Handle local file selection
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      loadEpub(file);
    }
  };

  // Drag and drop handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(true);
  };

  const handleDragLeave = () => {
    setIsDraggingOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);
    const item = Array.from(e.dataTransfer.items).find(
      (item) => item.kind === "file",
    );
    if (item) {
      const file = item.getAsFile();
      if (file) loadEpub(file);
    }
  };

  // Filtered TOC list
  const filteredToc = tocList.filter((item) =>
    item.label.toLowerCase().includes(tocSearchQuery.toLowerCase().trim()),
  );

  return (
    <ReaderShell
      title={bookTitle}
      author={bookAuthor || undefined}
      chapterLabel={currentChapter || undefined}
      onBack={onBack}
      appearance={appearance}
      onAppearanceChange={setAppearance}
      headerExtraActions={
        <>
          <Tooltip content="Search in Book (Ctrl+F)">
            <button
              type="button"
              className={readerShellIconButtonClass}
              disabled={!isBookLoaded || isLoading}
              onClick={() => openSearchSidebar()}
              aria-label="Search in book"
            >
              <SearchIcon size={17} />
            </button>
          </Tooltip>
          <ReaderTranslationControl
            theme={appearance.theme}
            status={translationStatus}
            isCheckingStatus={isCheckingTranslation}
            languages={translationLanguages}
            targetLang={targetLang}
            onTargetLangChange={setTargetLang}
            displayMode={translationMode}
            onDisplayModeChange={setTranslationMode}
            isTranslating={isTranslating}
            progress={translationProgress}
            hasTranslation={hasSectionTranslation}
            isCached={isSectionTranslationCached}
            bookTranslationCount={bookTranslationCount}
            isClearing={isClearingTranslation}
            error={translationError}
            disabled={!isBookLoaded || isLoading}
            actionLabel="Translate Section"
            onTranslate={(force) => void handleTranslateSection(force)}
            onCancel={handleCancelTranslation}
            onClearCurrent={handleClearCurrentTranslation}
            onClearAll={book?.id ? handleClearAllTranslations : undefined}
            onRecheck={() => void recheckTranslation()}
            onOpenSettings={onOpenTranslationSettings}
          />
          <ReaderTTSControl
            theme={appearance.theme}
            status={ttsStatus}
            isCheckingStatus={isCheckingTTS}
            isActive={readerTTS.isActive}
            isPlaying={readerTTS.isPlaying}
            isPaused={readerTTS.isPaused}
            isSynthesizing={readerTTS.isSynthesizing}
            activeIndex={readerTTS.activeIndex}
            totalSegments={readerTTS.totalSegments}
            speed={readerTTS.speed}
            voice={readerTTS.voice}
            error={readerTTS.error}
            disabled={!isBookLoaded || isLoading}
            ineligibleReason={ttsIneligibleReason}
            onTogglePlayPause={readerTTS.togglePlayPause}
            onStop={readerTTS.stop}
            onPrev={readerTTS.prev}
            onNext={readerTTS.next}
            onSpeedChange={handleTTSSpeedChange}
            onVoiceChange={handleTTSVoiceChange}
            onRecheck={() => void recheckTTS()}
            onOpenSettings={onOpenTranslationSettings}
          />
        </>
      }
      sidebarWidth={310}
      sidebarOpenRequest={sidebarOpenRequest}
      sidebarToggleSeq={sidebarToggleSeq}
      focusMode={isFocusMode}
      onFocusModeChange={setIsFocusMode}
      isBookmarked={isCurrentPageBookmarked}
      bookmarkDisabled={!isBookLoaded || !currentCfi}
      bookmarkTitle={isCurrentPageBookmarked ? "Remove Page Bookmark" : "Bookmark Current Page"}
      onToggleBookmark={() => void handleToggleBookmark()}
      contentsTabLabel="Contents"
      searchTabLabel={
        flatSearchHits.length > 0 ? `Search (${flatSearchHits.length})` : "Search"
      }
      searchPanel={
        <>
          <div className={styles.SearchControls}>
            <div className={styles.SearchInputRow}>
              <input
                ref={searchInputRef}
                type="text"
                className={styles.SidebarFilterInput}
                placeholder="Search in book…"
                value={searchQuery}
                disabled={!isBookLoaded}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (flatSearchHits.length > 0) {
                      stepSearchHit(e.shiftKey ? -1 : 1);
                    } else if (searchQuery.trim()) {
                      void runBookSearch(searchQuery, searchMatchCase);
                    }
                  } else if (e.key === "Escape" && searchQuery) {
                    e.preventDefault();
                    clearBookSearch();
                  }
                }}
              />
              <Tooltip content="Match Case">
                <button
                  type="button"
                  className={`${styles.SearchOptionBtn} ${
                    searchMatchCase ? styles.SearchOptionBtnActive : ""
                  }`}
                  onClick={() => setSearchMatchCase((v) => !v)}
                  aria-label="Match case"
                  aria-pressed={searchMatchCase}
                >
                  Aa
                </button>
              </Tooltip>
              {searchQuery && (
                <Tooltip content="Clear Search">
                  <button
                    type="button"
                    className={styles.SearchOptionBtn}
                    onClick={clearBookSearch}
                    aria-label="Clear search"
                  >
                    <XIcon size={13} />
                  </button>
                </Tooltip>
              )}
            </div>

            {isSearchingBook && (
              <div className={styles.SearchProgressTrack}>
                <div
                  className={styles.SearchProgressFill}
                  style={{ width: `${Math.max(5, Math.round(searchProgress * 100))}%` }}
                />
              </div>
            )}

            {searchQuery.trim() && (
              <div className={styles.SearchMetaRow}>
                <span>
                  {isSearchingBook
                    ? `Searching… (${flatSearchHits.length} found)`
                    : flatSearchHits.length > 0
                      ? activeSearchHitIndex >= 0
                        ? `${activeSearchHitIndex + 1} / ${flatSearchHits.length} matches`
                        : `${flatSearchHits.length} ${
                            flatSearchHits.length === 1 ? "match" : "matches"
                          }`
                      : "No matches"}
                </span>
                <div className={styles.SearchStepGroup}>
                  <Tooltip content="Previous Match (Shift+Enter)">
                    <button
                      type="button"
                      className={styles.SearchOptionBtn}
                      disabled={flatSearchHits.length === 0}
                      onClick={() => stepSearchHit(-1)}
                      aria-label="Previous match"
                    >
                      <ChevronUpIcon size={14} />
                    </button>
                  </Tooltip>
                  <Tooltip content="Next Match (Enter)">
                    <button
                      type="button"
                      className={styles.SearchOptionBtn}
                      disabled={flatSearchHits.length === 0}
                      onClick={() => stepSearchHit(1)}
                      aria-label="Next match"
                    >
                      <ChevronDownIcon size={14} />
                    </button>
                  </Tooltip>
                </div>
              </div>
            )}
          </div>

          <div className={styles.SidebarContent}>
            {!searchQuery.trim() ? (
              <p className={styles.EmptyTocText}>
                Type a word or phrase to search across the entire book.
              </p>
            ) : searchGroups.length > 0 ? (
              searchGroups.map((group, gIdx) => (
                <div key={`${group.label}-${gIdx}`} className={styles.SearchGroup}>
                  <div className={styles.SearchGroupLabel}>{group.label}</div>
                  {group.hits.map((hit) => (
                    <button
                      key={`${hit.cfi}-${hit.flatIndex}`}
                      type="button"
                      className={`${styles.SearchHitItem} ${
                        activeSearchHitIndex === hit.flatIndex ? styles.SearchHitItemActive : ""
                      }`}
                      onClick={() => jumpToSearchHit(hit)}
                    >
                      <span className={styles.SearchExcerpt}>
                        {hit.excerpt.pre}
                        <mark className={styles.SearchExcerptMatch}>{hit.excerpt.match}</mark>
                        {hit.excerpt.post}
                      </span>
                    </button>
                  ))}
                </div>
              ))
            ) : !isSearchingBook ? (
              <p className={styles.EmptyTocText}>No matches found for &ldquo;{searchQuery}&rdquo;.</p>
            ) : null}
          </div>
        </>
      }
      contentsPanel={
        <>
          <div className={styles.SidebarFilter}>
            <input
              type="search"
              className={styles.SidebarFilterInput}
              placeholder="Filter table of contents…"
              value={tocSearchQuery}
              onChange={(e) => setTocSearchQuery(e.target.value)}
            />
          </div>

          <div className={styles.SidebarContent}>
            {filteredToc.length > 0 ? (
              filteredToc.map((item, idx) => {
                const isActive = activeTocHref === item.href;
                return (
                  <div
                    key={`${item.href}-${idx}`}
                    className={`${styles.TocItem} ${isActive ? styles.TocItemActive : ""}`}
                    onClick={() => handleJumpToHref(item.href)}
                  >
                    <span className={styles.TocLabel}>{item.label}</span>
                  </div>
                );
              })
            ) : (
              <p className={styles.EmptyTocText}>
                {tocSearchQuery
                  ? "No chapters match your search."
                  : "No table of contents found."}
              </p>
            )}
          </div>
        </>
      }
      bookmarks={bookmarks}
      bookmarksEmptyText="No bookmarks yet. Click the bookmark icon in the top bar to save your current spot."
      bookmarkPercentSuffix="% read"
      onSelectBookmark={(bm) => {
        const full = bookmarks.find((b) => b.id === bm.id);
        if (full) handleJumpToBookmark(full);
      }}
      onDeleteBookmark={(bm) => void handleDeleteBookmark(bm)}
      onEditBookmarkNote={(bm, note) => void handleEditBookmarkNote(bm, note)}
      highlightsEnabled
      highlights={highlights}
      onSelectHighlight={handleJumpToHighlight}
      onUpdateHighlight={(hl, color, note) => void handleUpdateHighlight(hl, color, note)}
      onDeleteHighlight={(hl) => void handleDeleteHighlight(hl)}
      onCopyHighlightsMarkdown={handleCopyHighlightsMarkdown}
      onExportHighlightsMarkdown={handleExportHighlightsMarkdown}
      detailsPanel={
        <div className={styles.DetailsList}>
          <p>
            <strong>Title:</strong> {bookTitle}
          </p>
          <p>
            <strong>Author:</strong> {bookAuthor || "Unknown"}
          </p>
          {viewRef.current?.book?.metadata?.language && (
            <p>
              <strong>Language:</strong> {viewRef.current.book.metadata.language}
            </p>
          )}
          {viewRef.current?.book?.metadata?.publisher && (
            <p>
              <strong>Publisher:</strong> {viewRef.current.book.metadata.publisher}
            </p>
          )}
          {viewRef.current?.book?.sections && (
            <p>
              <strong>Total Sections:</strong> {viewRef.current.book.sections.length}
            </p>
          )}
        </div>
      }
      onPrev={() => viewRef.current?.goLeft()}
      onNext={() => viewRef.current?.goRight()}
      prevTitle="Previous Page"
      nextTitle="Next Page"
      scrubberMin={0}
      scrubberMax={1}
      scrubberStep={0.001}
      scrubberValue={progressFraction}
      onScrubberChange={(val) => {
        setProgressFraction(val);
        viewRef.current?.goToFraction(val);
      }}
      progressPercent={Math.round(progressFraction * 100)}
      locationLabel={locationLabel || undefined}
      afterShell={
        <>
          <input
            ref={fileInputRef}
            type="file"
            accept={BOOK_FILE_ACCEPT}
            style={{ display: "none" }}
            onChange={handleFileChange}
          />
          <ReaderContextMenu
            menu={contextMenu}
            theme={appearance.theme}
            findLabel="Find in Book"
            searchEngine={webSearchEngine}
            onFind={(text) => openSearchSidebar(text)}
            onDefine={(text) => setDictionaryText(text)}
            onHighlight={(color, openNote) => void handleCreateHighlight(color, openNote)}
            onReadFromHere={
              ttsStatus?.ready && !ttsIneligibleReason
                ? (text) => readerTTS.startFromSnippet(text)
                : undefined
            }
            onClose={() => setContextMenu(null)}
            extraDocuments={contextMenuExtraDocs}
          />
          <ReaderTTSMiniPlayer
            theme={appearance.theme}
            isActive={readerTTS.isActive}
            isPlaying={readerTTS.isPlaying}
            isSynthesizing={readerTTS.isSynthesizing}
            activeIndex={readerTTS.activeIndex}
            totalSegments={readerTTS.totalSegments}
            speed={readerTTS.speed}
            onTogglePlayPause={readerTTS.togglePlayPause}
            onPrev={readerTTS.prev}
            onNext={readerTTS.next}
            onStop={readerTTS.stop}
            onSpeedChange={handleTTSSpeedChange}
          />
          <ReaderHighlightPopover
            popover={highlightPopover}
            theme={appearance.theme}
            onChangeColor={(hl, color) => void handleUpdateHighlight(hl, color, hl.note ?? "")}
            onSaveNote={(hl, note) => void handleUpdateHighlight(hl, hl.color, note)}
            onDelete={(hl) => void handleDeleteHighlight(hl)}
            onClose={() => setHighlightPopover(null)}
            extraDocuments={contextMenuExtraDocs}
          />
          <ReaderDictionaryModal
            text={dictionaryText}
            theme={appearance.theme}
            searchEngine={webSearchEngine}
            onClose={() => setDictionaryText(null)}
          />
        </>
      }
    >
      {isLoading && (
        <div className={styles.LoadingSpinner}>
          <Loader2Icon size={36} className="theia-spin" />
          <span className={styles.LoadingLabel}>
            Loading book with foliate-js…
          </span>
        </div>
      )}

      {loadError && (
        <div className={styles.DropzoneCard}>
          <div className={styles.DropzoneTitle}>Could not open book</div>
          <p className={styles.DropzoneSubtitle}>{loadError}</p>
          <Button
            variant="primary"
            size="lg"
            onClick={() => fileInputRef.current?.click()}
          >
            <FileUpIcon size={16} />
            <span>Choose Another Book File</span>
          </Button>
        </div>
      )}

      {!isLoading && !loadError && !isBookLoaded && (
        /* Empty / Dropzone state when no book is loaded */
        <div
          className={`${styles.DropzoneRoot} ${
            isDraggingOver ? styles.DropzoneActive : ""
          }`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <div className={styles.DropzoneCard}>
            <div className={styles.DropzoneIconWrapper}>
              <FileUpIcon size={32} />
            </div>
            <h2 className={styles.DropzoneTitle}>Open E-book or Comic</h2>
            <p className={styles.DropzoneSubtitle}>
              Drag and drop a supported file ({SUPPORTED_BOOK_FORMATS_LABEL}) here,
              or choose a file from your computer.
            </p>
            <div className={styles.DropzoneActions}>
              <Button
                variant="primary"
                size="lg"
                onClick={() => fileInputRef.current?.click()}
              >
                <FileUpIcon size={16} />
                <span>Choose Book File</span>
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Foliate-view container */}
      <div
        className={styles.BookPaperContainer}
        style={{
          display: isBookLoaded && !isLoading ? "flex" : "none",
        }}
      >
        {isTranslating && (
          <div className={styles.TranslatingBanner}>
            <Loader2Icon size={14} className="theia-spin" />
            <span>
              {translationProgress && translationProgress.total > 0
                ? `Translating ${translationProgress.completed} / ${translationProgress.total}…`
                : "Translating section…"}
            </span>
            <button
              type="button"
              className={styles.BannerStopBtn}
              onClick={handleCancelTranslation}
            >
              Stop
            </button>
          </div>
        )}

        {/* Left page turn button */}
        <Tooltip content="Previous Page (Left Arrow)" side="right">
          <button
            type="button"
            className={styles.NavButtonLeft}
            onClick={() => viewRef.current?.goLeft()}
            aria-label="Previous page"
          >
            <ChevronLeftIcon size={24} />
          </button>
        </Tooltip>

        {/* Right page turn button */}
        <Tooltip content="Next Page (Right Arrow)" side="left">
          <button
            type="button"
            className={styles.NavButtonRight}
            onClick={() => viewRef.current?.goRight()}
            aria-label="Next page"
          >
            <ChevronRightIcon size={24} />
          </button>
        </Tooltip>

        {/* Spine crease texture (only in 2-column paginated spread) */}
        {appearance.layoutFlow === "paginated" && isTwoColumnSpread && (
          <div className={styles.BookSpineCrease} />
        )}

        {/* Target container where <foliate-view> is appended */}
        <div
          ref={containerRef}
          style={{ width: "100%", height: "100%", overflow: "hidden" }}
        />
      </div>
    </ReaderShell>
  );
}
