import type { ReaderTheme } from "../components/reading-appearance-controls.component";

export type HighlightColorId = "amber" | "sage" | "rose" | "sky" | "lavender";

export interface HighlightColorOption {
  id: HighlightColorId;
  label: string;
  lightFill: string;
  nightFill: string;
  swatch: string;
}

export const HIGHLIGHT_COLORS: ReadonlyArray<HighlightColorOption> = [
  {
    id: "amber",
    label: "Amber",
    lightFill: "#f2c94c",
    nightFill: "#e0b03b",
    swatch: "#e8b931",
  },
  {
    id: "sage",
    label: "Sage",
    lightFill: "#7fb08a",
    nightFill: "#6ca37a",
    swatch: "#6b9e78",
  },
  {
    id: "rose",
    label: "Rose",
    lightFill: "#e0826c",
    nightFill: "#d9755f",
    swatch: "#d8735b",
  },
  {
    id: "sky",
    label: "Sky",
    lightFill: "#74a9d8",
    nightFill: "#6398c9",
    swatch: "#6699cc",
  },
  {
    id: "lavender",
    label: "Lavender",
    lightFill: "#b392d6",
    nightFill: "#a481cc",
    swatch: "#9f7ec7",
  },
];

export function normalizeHighlightColor(raw: string | null | undefined): HighlightColorId {
  switch ((raw ?? "").trim().toLowerCase()) {
    case "sage":
      return "sage";
    case "rose":
      return "rose";
    case "sky":
      return "sky";
    case "lavender":
      return "lavender";
    default:
      return "amber";
  }
}

export function getHighlightColorOption(color: string | null | undefined): HighlightColorOption {
  const id = normalizeHighlightColor(color);
  return HIGHLIGHT_COLORS.find((c) => c.id === id) ?? HIGHLIGHT_COLORS[0];
}

export function getHighlightFillColor(
  color: string | null | undefined,
  theme: ReaderTheme,
): string {
  const opt = getHighlightColorOption(color);
  return theme === "night" ? opt.nightFill : opt.lightFill;
}

export function getHighlightSwatchColor(color: string | null | undefined): string {
  return getHighlightColorOption(color).swatch;
}

export interface MarkdownHighlightInput {
  chapterTitle: string;
  quote: string;
  note?: string;
  color: string;
  createdAt: number;
}

/**
 * Formats book highlights and plain-text margin notes into clean Markdown grouped by chapter.
 */
export function formatHighlightsMarkdown(
  bookTitle: string,
  bookAuthor: string | undefined,
  highlights: ReadonlyArray<MarkdownHighlightInput>,
): string {
  const lines: string[] = [];
  const title = bookTitle.trim() || "Untitled Book";
  lines.push(`# ${title}`);
  if (bookAuthor?.trim()) {
    lines.push(`*by ${bookAuthor.trim()}*`);
  }
  lines.push("");

  // Preserve chronological reading/creation order when exporting
  const ordered = [...highlights].sort((a, b) => a.createdAt - b.createdAt);

  // Group by chapter title while preserving first-seen chapter order
  const groups = new Map<string, MarkdownHighlightInput[]>();
  for (const item of ordered) {
    const chapter = item.chapterTitle.trim() || "Highlights";
    const list = groups.get(chapter) ?? [];
    list.push(item);
    groups.set(chapter, list);
  }

  for (const [chapter, items] of groups) {
    lines.push(`## ${chapter}`);
    lines.push("");
    for (const item of items) {
      const quoteLines = (item.quote || "").trim().split(/\r?\n/);
      for (const qLine of quoteLines) {
        lines.push(qLine ? `> ${qLine}` : ">");
      }
      const noteText = (item.note ?? "").trim();
      if (noteText) {
        lines.push("");
        const noteLines = noteText.split(/\r?\n/);
        lines.push(`- **Note:** ${noteLines[0]}`);
        for (let i = 1; i < noteLines.length; i++) {
          lines.push(`  ${noteLines[i]}`);
        }
      }
      lines.push("");
    }
  }

  return lines.join("\n").trimEnd() + "\n";
}

/**
 * Produces a filesystem-safe default filename for Markdown export.
 */
export function buildHighlightsExportFilename(bookTitle: string): string {
  const cleaned = bookTitle
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 64)
    .replace(/^-+|-+$/g, "");
  return `${cleaned || "book"}-highlights.md`;
}
