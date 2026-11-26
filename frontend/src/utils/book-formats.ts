/**
 * Shared registry for local e-book and comic formats supported by foliate-js.
 * Order matters: multi-part extensions like `.fb2.zip` must be matched before `.zip`.
 */
export const SUPPORTED_BOOK_EXTENSIONS = [
  ".fb2.zip",
  ".epub",
  ".cbz",
  ".mobi",
  ".azw3",
  ".azw",
  ".fb2",
  ".fbz",
] as const;

export type SupportedBookExtension = (typeof SUPPORTED_BOOK_EXTENSIONS)[number];

export const BOOK_FILE_ACCEPT = [
  ".epub",
  ".cbz",
  ".mobi",
  ".azw",
  ".azw3",
  ".fb2",
  ".fbz",
  ".fb2.zip",
  "application/epub+zip",
  "application/vnd.comicbook+zip",
  "application/x-mobipocket-ebook",
  "application/x-fictionbook+xml",
  "application/x-zip-compressed-fb2",
].join(",");

export const SUPPORTED_BOOK_FORMATS_LABEL = "EPUB, CBZ, MOBI, AZW3, FB2";

export function getBookExtension(filenameOrPath: string | null | undefined): SupportedBookExtension {
  const lower = (filenameOrPath ?? "").trim().toLowerCase();
  for (const ext of SUPPORTED_BOOK_EXTENSIONS) {
    if (lower.endsWith(ext)) {
      return ext;
    }
  }
  return ".epub";
}

export function isSupportedBookFile(filename: string | null | undefined): boolean {
  const lower = (filename ?? "").trim().toLowerCase();
  return SUPPORTED_BOOK_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function stripBookExtension(filename: string): string {
  const trimmed = filename.trim();
  const lower = trimmed.toLowerCase();
  for (const ext of SUPPORTED_BOOK_EXTENSIONS) {
    if (lower.endsWith(ext)) {
      return trimmed.slice(0, trimmed.length - ext.length);
    }
  }
  return trimmed;
}

export function detectBookFormatLabel(filenameOrPath: string | null | undefined): string {
  switch (getBookExtension(filenameOrPath)) {
    case ".cbz":
      return "CBZ";
    case ".mobi":
      return "MOBI";
    case ".azw3":
      return "AZW3";
    case ".azw":
      return "AZW";
    case ".fb2":
    case ".fb2.zip":
    case ".fbz":
      return "FB2";
    default:
      return "EPUB";
  }
}

export function getBookMimeType(filenameOrPath: string | null | undefined): string {
  switch (getBookExtension(filenameOrPath)) {
    case ".cbz":
      return "application/vnd.comicbook+zip";
    case ".mobi":
    case ".azw":
    case ".azw3":
      return "application/x-mobipocket-ebook";
    case ".fb2":
      return "application/x-fictionbook+xml";
    case ".fb2.zip":
    case ".fbz":
      return "application/x-zip-compressed-fb2";
    default:
      return "application/epub+zip";
  }
}
