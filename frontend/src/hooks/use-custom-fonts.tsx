import { Dialogs, Events } from "@wailsio/runtime";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  FontService,
  type CustomFontFamily,
  type FontImportResult,
} from "../../bindings/theia/internal/service";
import type { FontFamily } from "../components/reading-appearance-controls.component";

export const CUSTOM_FONT_PREFIX = "custom:";
export const CUSTOM_FONT_ID_REGEX = /^custom:[a-zA-Z0-9_-]{1,64}$/;
export const EVENT_FONTS_CHANGED = "fonts:changed";

const STYLE_ELEMENT_ID = "theia-custom-fonts";

export function isCustomFontFamily(fontFamily: string | null | undefined): fontFamily is `custom:${string}` {
  return typeof fontFamily === "string" && CUSTOM_FONT_ID_REGEX.test(fontFamily);
}

export function getCustomFontId(fontFamily: string): string | null {
  if (!isCustomFontFamily(fontFamily)) return null;
  return fontFamily.slice(CUSTOM_FONT_PREFIX.length);
}

export function toCustomFontValue(familyId: string): `custom:${string}` {
  return `${CUSTOM_FONT_PREFIX}${familyId}`;
}

export function findCustomFontFamily(
  fontFamily: string,
  customFonts: CustomFontFamily[],
): CustomFontFamily | undefined {
  const id = getCustomFontId(fontFamily);
  if (!id) return undefined;
  return customFonts.find((f) => f.id === id);
}

function getCategoryFallbackStack(category: string | undefined): string {
  switch (category) {
    case "sans-serif":
      return "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    case "monospace":
      return "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    default:
      return "Georgia, 'Times New Roman', serif";
  }
}

export function getCustomFontStack(family: CustomFontFamily): string {
  return `'${family.cssFamily}', ${getCategoryFallbackStack(family.category)}`;
}

export function buildFontFacesCSSForFamily(family: CustomFontFamily, origin: string): string {
  if (!family.faces || family.faces.length === 0) return "";
  const safeOrigin = origin.replace(/\/+$/, "");
  return family.faces
    .map((face) => {
      const format = face.format === "opentype" ? "opentype" : "truetype";
      const weight = face.weight || "400";
      const style = face.style === "italic" ? "italic" : "normal";
      const url = `${safeOrigin}${face.url}`;
      return `@font-face {
  font-family: '${family.cssFamily}';
  font-style: ${style};
  font-weight: ${weight};
  font-display: swap;
  src: url('${url}') format('${format}');
}`;
    })
    .join("\n");
}

/**
 * Generates @font-face CSS rules for the active custom font so Foliate.js blob: iframes
 * can render it via the Wails AssetServer origin. Returns "" for built-in fonts.
 */
export function buildCustomFontFaceCSS(
  fontFamily: FontFamily,
  customFonts: CustomFontFamily[],
  origin: string,
): string {
  const fam = findCustomFontFamily(fontFamily, customFonts);
  if (!fam) return "";
  return buildFontFacesCSSForFamily(fam, origin);
}

export function formatFontFaceBadge(weight: string, style: string): string {
  const isItalic = style === "italic";
  if (weight.includes(" ")) {
    return isItalic ? "Variable Italic" : "Variable";
  }
  const weightMap: Record<string, string> = {
    "100": "Thin",
    "200": "ExtraLight",
    "300": "Light",
    "400": "Regular",
    "500": "Medium",
    "600": "SemiBold",
    "700": "Bold",
    "800": "ExtraBold",
    "900": "Black",
  };
  const label = weightMap[weight] ?? `W${weight}`;
  if (isItalic) {
    return label === "Regular" ? "Italic" : `${label} Italic`;
  }
  return label;
}

interface CustomFontsContextValue {
  customFonts: CustomFontFamily[];
  isLoading: boolean;
  isImporting: boolean;
  refreshFonts: () => Promise<void>;
  importFonts: () => Promise<FontImportResult | null>;
  renameFontFamily: (familyId: string, newName: string) => Promise<CustomFontFamily>;
  deleteFontFamily: (familyId: string) => Promise<void>;
  deleteFontFace: (familyId: string, faceId: string) => Promise<void>;
}

const CustomFontsContext = createContext<CustomFontsContextValue | null>(null);

export function CustomFontsProvider({ children }: { children: ReactNode }) {
  const [customFonts, setCustomFonts] = useState<CustomFontFamily[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isImporting, setIsImporting] = useState(false);

  const refreshFonts = useCallback(async () => {
    try {
      const list = await FontService.ListCustomFonts();
      setCustomFonts(Array.isArray(list) ? list : []);
    } catch (err) {
      console.warn("Could not load custom fonts:", err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshFonts();
  }, [refreshFonts]);

  useEffect(() => {
    let unsub: (() => void) | undefined;
    try {
      unsub = Events.On(EVENT_FONTS_CHANGED, (event: { data?: unknown }) => {
        const raw = Array.isArray(event?.data) && Array.isArray(event.data[0])
          ? event.data[0]
          : event?.data;
        if (Array.isArray(raw)) {
          setCustomFonts(raw as CustomFontFamily[]);
        } else {
          void refreshFonts();
        }
      });
    } catch {
      // Ignore outside Wails runtime
    }
    return () => {
      unsub?.();
    };
  }, [refreshFonts]);

  // Keep a single <style id="theia-custom-fonts"> tag synced in document.head
  // so main-document views (OnlineNovelReader, SettingsDialog, AppearanceControls) can render all custom fonts.
  useEffect(() => {
    const origin = window.location.origin;
    const css = customFonts
      .map((fam) => buildFontFacesCSSForFamily(fam, origin))
      .filter(Boolean)
      .join("\n");

    let styleEl = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null;
    if (!css) {
      styleEl?.remove();
      return;
    }
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = STYLE_ELEMENT_ID;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = css;
  }, [customFonts]);

  const importFonts = useCallback(async (): Promise<FontImportResult | null> => {
    setIsImporting(true);
    try {
      const selected: unknown = await Dialogs.OpenFile({
        Title: "Import Custom Font Files (.ttf, .otf)",
        CanChooseFiles: true,
        AllowsMultipleSelection: true,
        Filters: [{ DisplayName: "TrueType / OpenType Fonts", Pattern: "*.ttf;*.otf" }],
      });

      const paths = Array.isArray(selected)
        ? selected.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
        : typeof selected === "string" && selected.trim().length > 0
          ? [selected]
          : [];

      if (paths.length === 0) {
        return null;
      }

      const result = await FontService.ImportCustomFonts(paths);
      if (result && Array.isArray(result.families)) {
        setCustomFonts(result.families);
      }
      return result;
    } finally {
      setIsImporting(false);
    }
  }, []);

  const renameFontFamily = useCallback(async (familyId: string, newName: string) => {
    const updated = await FontService.RenameCustomFontFamily(familyId, newName);
    await refreshFonts();
    return updated;
  }, [refreshFonts]);

  const deleteFontFamily = useCallback(async (familyId: string) => {
    await FontService.DeleteCustomFontFamily(familyId);
    await refreshFonts();
  }, [refreshFonts]);

  const deleteFontFace = useCallback(async (familyId: string, faceId: string) => {
    await FontService.DeleteCustomFontFace(familyId, faceId);
    await refreshFonts();
  }, [refreshFonts]);

  const value = useMemo<CustomFontsContextValue>(
    () => ({
      customFonts,
      isLoading,
      isImporting,
      refreshFonts,
      importFonts,
      renameFontFamily,
      deleteFontFamily,
      deleteFontFace,
    }),
    [
      customFonts,
      isLoading,
      isImporting,
      refreshFonts,
      importFonts,
      renameFontFamily,
      deleteFontFamily,
      deleteFontFace,
    ],
  );

  return <CustomFontsContext.Provider value={value}>{children}</CustomFontsContext.Provider>;
}

const FALLBACK_CONTEXT: CustomFontsContextValue = {
  customFonts: [],
  isLoading: false,
  isImporting: false,
  refreshFonts: async () => {},
  importFonts: async () => null,
  renameFontFamily: async () => {
    throw new Error("CustomFontsProvider not mounted");
  },
  deleteFontFamily: async () => {},
  deleteFontFace: async () => {},
};

export function useCustomFonts(): CustomFontsContextValue {
  return useContext(CustomFontsContext) ?? FALLBACK_CONTEXT;
}
