import type { TranslationDisplayMode } from "../components/reader-translation-control.component";

/**
 * Checks whether a book/plugin language metadata value represents English.
 * Handles both EPUB BCP-47 tags (e.g. "en", "en-US", "eng") and LNReader plugin
 * language names (e.g. "English"). Defaults to true (English) when metadata is missing.
 */
export function isEnglishLanguage(language?: string | null): boolean {
  const trimmed = (language ?? "").trim().toLowerCase();
  if (!trimmed) return true;

  const normalized = trimmed.replace(/_/g, "-");
  return (
    normalized === "en" ||
    normalized === "eng" ||
    normalized === "english" ||
    normalized === "und" ||
    normalized.startsWith("en-") ||
    normalized.startsWith("english")
  );
}

/**
 * Dictionary is enabled only when viewing untranslated original text in an English book/source.
 */
export function canUseDictionary(
  translationMode: TranslationDisplayMode,
  hasTranslation: boolean,
  language?: string | null,
): boolean {
  const isOriginal = !hasTranslation || translationMode === "original";
  return isOriginal && isEnglishLanguage(language);
}
