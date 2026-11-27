import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookshelfService,
  ConfigService,
  type CustomFontFamily,
} from "../../bindings/theia/internal/service";
import type {
  BuiltInFontFamily,
  FontFamily,
  LayoutFlow,
  ReaderTheme,
  ReadingAppearanceValue,
} from "../components/reading-appearance-controls.component";
import {
  findCustomFontFamily,
  getCustomFontStack,
  isCustomFontFamily,
} from "./use-custom-fonts";

export const DEFAULT_READING_APPEARANCE: ReadingAppearanceValue = {
  theme: "parchment",
  fontFamily: "Literata",
  fontSize: 18,
  lineHeight: 1.65,
  isJustified: true,
  layoutFlow: "paginated",
};

const FONT_STACK_MAP: Record<BuiltInFontFamily, string> = {
  Literata: `'Literata', Georgia, serif`,
  "Hanken Grotesk": `'Hanken Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`,
  Georgia: `Georgia, 'Times New Roman', serif`,
  serif: `serif`,
};

export function getFontStack(
  fontFamily: FontFamily,
  customFonts: CustomFontFamily[] = [],
): string {
  if (isCustomFontFamily(fontFamily)) {
    const customFam = findCustomFontFamily(fontFamily, customFonts);
    if (customFam) {
      return getCustomFontStack(customFam);
    }
    return FONT_STACK_MAP.Literata;
  }
  return FONT_STACK_MAP[fontFamily] ?? FONT_STACK_MAP.Literata;
}

export function normalizeReadingAppearance(
  raw: Partial<{
    theme: string;
    fontFamily: string;
    fontSize: number;
    lineHeight: number;
    isJustified: boolean;
    layoutFlow: string;
  }> | null | undefined,
  defaultFlow: LayoutFlow = "paginated",
): ReadingAppearanceValue {
  const theme: ReaderTheme =
    raw?.theme === "parchment" ||
    raw?.theme === "crisp" ||
    raw?.theme === "sepia" ||
    raw?.theme === "night"
      ? raw.theme
      : "parchment";

  const fontFamily: FontFamily =
    raw?.fontFamily === "Literata" ||
    raw?.fontFamily === "Hanken Grotesk" ||
    raw?.fontFamily === "Georgia" ||
    raw?.fontFamily === "serif" ||
    isCustomFontFamily(raw?.fontFamily)
      ? raw.fontFamily
      : "Literata";

  const fontSize =
    typeof raw?.fontSize === "number" && raw.fontSize >= 13 && raw.fontSize <= 28
      ? raw.fontSize
      : 18;

  const lineHeight =
    typeof raw?.lineHeight === "number" && raw.lineHeight > 0 ? raw.lineHeight : 1.65;

  const isJustified = typeof raw?.isJustified === "boolean" ? raw.isJustified : true;

  const layoutFlow: LayoutFlow =
    raw?.layoutFlow === "paginated" || raw?.layoutFlow === "scrolled"
      ? raw.layoutFlow
      : defaultFlow;

  return { theme, fontFamily, fontSize, lineHeight, isJustified, layoutFlow };
}

/**
 * Loads and persists per-book (SQLite) or global (config.json) reading appearance settings
 * with a 200ms debounced write. When lockedFlow is provided, layoutFlow is forced to that value
 * even if the persisted or inherited appearance specifies another flow.
 */
export function useReadingAppearance(
  bookId: string | undefined,
  defaultFlow: LayoutFlow = "paginated",
  lockedFlow?: LayoutFlow,
) {
  const initialFlow = lockedFlow ?? defaultFlow;
  const [appearance, setAppearanceState] = useState<ReadingAppearanceValue>({
    ...DEFAULT_READING_APPEARANCE,
    layoutFlow: initialFlow,
  });
  const [isReady, setIsReady] = useState(false);
  const lastSavedRef = useRef<string>("");

  useEffect(() => {
    let cancelled = false;
    setIsReady(false);

    const load = async () => {
      try {
        const loaded = bookId
          ? await BookshelfService.GetBookReadingAppearance(bookId)
          : (await ConfigService.GetConfigData()).readingAppearance;
        if (cancelled || !loaded) return;

        const normalized = normalizeReadingAppearance(loaded, initialFlow);
        const effective = lockedFlow
          ? { ...normalized, layoutFlow: lockedFlow }
          : normalized;
        // Keep lastSavedRef at the raw normalized value so forcing a lockedFlow
        // over an inherited "paginated" value persists the corrected flow back to storage.
        lastSavedRef.current = JSON.stringify(normalized);
        setAppearanceState(effective);
      } catch (err) {
        console.warn("Could not load reading appearance:", err);
      } finally {
        if (!cancelled) {
          setIsReady(true);
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [bookId, initialFlow, lockedFlow]);

  useEffect(() => {
    if (!isReady) return;
    const serialized = JSON.stringify(appearance);
    if (serialized === lastSavedRef.current) return;

    const timer = window.setTimeout(() => {
      lastSavedRef.current = serialized;
      if (bookId) {
        BookshelfService.UpdateBookReadingAppearance(bookId, appearance).catch((err) => {
          console.warn("Could not save book reading appearance:", err);
        });
      } else {
        ConfigService.SetReadingAppearance(appearance).catch((err) => {
          console.warn("Could not save reading appearance to config.json:", err);
        });
      }
    }, 200);

    return () => window.clearTimeout(timer);
  }, [isReady, bookId, appearance]);

  const setAppearance = useCallback(
    (next: ReadingAppearanceValue) => {
      setAppearanceState(lockedFlow ? { ...next, layoutFlow: lockedFlow } : next);
    },
    [lockedFlow],
  );

  return { appearance, setAppearance, isReady };
}
