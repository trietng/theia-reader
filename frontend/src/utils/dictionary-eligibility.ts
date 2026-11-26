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

/**
 * TTS eligibility mirrors Dictionary for the English-only managed Kokoro-82M model,
 * while also allowing English-translated chapters and lifting the gate for custom multilingual models.
 */
export function canUseTTS(
  englishOnly: boolean,
  translationMode: TranslationDisplayMode,
  hasTranslation: boolean,
  targetLang: string,
  language?: string | null,
): boolean {
  if (!englishOnly) return true;
  if (hasTranslation && (translationMode === "translated" || translationMode === "bilingual")) {
    return isEnglishLanguage(targetLang);
  }
  return isEnglishLanguage(language);
}

/**
 * Formats Kokoro-style voice IDs (e.g. "af_heart", "bm_george") into readable UI labels
 * while leaving custom model voice names unchanged.
 */
export function formatTTSVoiceLabel(voice: string): string {
  const match = /^([ab])([fm])_(.+)$/.exec(voice.trim());
  if (!match) return voice;
  const accent = match[1] === "a" ? "US" : "UK";
  const gender = match[2] === "f" ? "Female" : "Male";
  const rawName = match[3];
  const name = rawName.charAt(0).toUpperCase() + rawName.slice(1);
  return `${name} (${accent} ${gender})`;
}
