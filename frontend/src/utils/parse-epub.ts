export interface ParsedEpubMetadata {
  title: string;
  author: string;
  tags: string[];
  coverBlob: Blob | null;
  coverBg: string;
}

const COVER_PALETTES = [
  "#72351f",
  "#374b41",
  "#5a4000",
  "#5e2235",
  "#2b3a42",
  "#1c3b47",
  "#6b2424",
  "#4a3832",
];

function getCoverBgForTitle(title: string): string {
  let hash = 0;
  for (let i = 0; i < title.length; i++) {
    hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  }
  return COVER_PALETTES[hash % COVER_PALETTES.length];
}

function extractStringValue(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (obj.name) {
      return extractStringValue(obj.name);
    }
    const values = Object.values(obj);
    if (values.length > 0) {
      return extractStringValue(values[0]);
    }
  }
  return "";
}

/**
 * Parses EPUB metadata (title, author, tags, cover) from an EPUB File or Blob.
 * Falls back gracefully to the filename if metadata is missing or if parsing fails.
 */
export async function parseEpubMetadata(
  file: File | Blob,
  fallbackFilename?: string,
): Promise<ParsedEpubMetadata> {
  const fileName =
    file instanceof File
      ? file.name
      : fallbackFilename || "Untitled Book.epub";

  const cleanFallbackTitle = fileName
    .replace(/\.epub$/i, "")
    .replace(/[_-]+/g, " ")
    .trim() || "Untitled Book";

  // Ensure file has a name property as expected by foliate-js file type checkers
  const fileObj =
    file instanceof File
      ? file
      : new File([file], fileName, {
          type: file.type || "application/epub+zip",
        });

  try {
    const { makeBook } = await import("foliate-js/view.js");
    const book = await makeBook(fileObj);
    const meta = book?.metadata;

    // Parse title
    let title = extractStringValue(meta?.title);
    if (!title) {
      title = cleanFallbackTitle;
    }

    // Parse author(s)
    let author = "";
    const rawAuthor = meta?.author ?? meta?.creator;
    if (Array.isArray(rawAuthor)) {
      author = rawAuthor
        .map(extractStringValue)
        .filter(Boolean)
        .join(", ");
    } else if (rawAuthor) {
      author = extractStringValue(rawAuthor);
    }
    if (!author) {
      author = "Unknown Author";
    }

    // Parse subjects/tags
    const tagsSet = new Set<string>();
    const rawSubject = meta?.subject;
    if (Array.isArray(rawSubject)) {
      for (const item of rawSubject) {
        const str = extractStringValue(item);
        if (str) {
          for (const part of str.split(/[,;/]+/)) {
            const trimmed = part.trim();
            if (trimmed && trimmed.length < 40) {
              tagsSet.add(trimmed);
            }
          }
        }
      }
    } else if (rawSubject) {
      const str = extractStringValue(rawSubject);
      if (str) {
        for (const part of str.split(/[,;/]+/)) {
          const trimmed = part.trim();
          if (trimmed && trimmed.length < 40) {
            tagsSet.add(trimmed);
          }
        }
      }
    }

    const tags = tagsSet.size > 0 ? Array.from(tagsSet) : ["EPUB"];

    // Try extracting cover blob
    let coverBlob: Blob | null = null;
    if (typeof book?.getCover === "function") {
      try {
        coverBlob = await book.getCover();
      } catch (coverErr) {
        console.warn("Could not extract cover blob from EPUB:", coverErr);
      }
    }

    // Free resources if destroy method is available on book
    try {
      book?.destroy?.();
    } catch {
      // ignore
    }

    const coverBg = getCoverBgForTitle(title);

    return {
      title,
      author,
      tags,
      coverBlob,
      coverBg,
    };
  } catch (err) {
    console.warn("Failed to parse EPUB metadata with foliate-js, falling back to defaults:", err);
    return {
      title: cleanFallbackTitle,
      author: "Unknown Author",
      tags: ["EPUB"],
      coverBlob: null,
      coverBg: getCoverBgForTitle(cleanFallbackTitle),
    };
  }
}
