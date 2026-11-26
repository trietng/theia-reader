import type { OnlineChapter } from "../../bindings/theia/internal/service";

export const DEFAULT_COVER_BG = "#2b3a42";

export const COVER_PALETTE = [
  "#2b3a42",
  "#72351f",
  "#5a4000",
  "#5e2235",
  "#1c3b47",
  "#6b2424",
  "#374b41",
  "#4a3832",
  "#8c4a32",
  "#36443c",
] as const;

export function coverBgFromKey(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) | 0;
  }
  return COVER_PALETTE[Math.abs(hash) % COVER_PALETTE.length];
}

const HEX_COLOR_REGEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * isValidHexColor checks if a string is a valid HTML hex color (#RGB, #RGBA, #RRGGBB, #RRGGBBAA).
 */
export function isValidHexColor(color: string): boolean {
  return HEX_COLOR_REGEX.test(color.trim());
}

export interface Book {
  id: string;
  title: string;
  author: string;
  progress: number;
  lastRead: number;
  tags: string[];
  coverBg: string;
  coverLink?: string;
  resourceLink?: string;
  isOnline?: boolean;
}

/**
 * formatRelativeTime converts a Unix timestamp in milliseconds to a human-readable
 * relative time string (e.g., "Just now", "2h ago", "Yesterday", "3d ago", "Oct 12", "Unread").
 */
export function formatRelativeTime(timestampMs?: number): string {
  if (!timestampMs || timestampMs <= 0) {
    return "Unread";
  }
  const now = Date.now();
  const diffMs = now - timestampMs;
  if (diffMs < 0) {
    return "Just now";
  }
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) {
    return "Just now";
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) {
    return "Yesterday";
  }
  if (diffDays < 7) {
    return `${diffDays}d ago`;
  }
  if (diffDays < 30) {
    const weeks = Math.floor(diffDays / 7);
    return weeks === 1 ? "Last week" : `${weeks}w ago`;
  }
  const date = new Date(timestampMs);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export interface Bookshelf {
  id: string;
  name: string;
  books: Book[];
}

export type ViewMode = "shelf" | "browse";
export type TabType = "shelf" | "browse" | "reader";

export interface TabItem {
  id: string;
  type: TabType;
  title: string;
  shelfId?: string;
  book?: Book;
  file?: File | Blob;
  initialChapterPath?: string;
}

export interface OnlineSourceBook {
  id: string;
  pluginId: string;
  pluginLang?: string;
  novelPath: string;
  sourceUrl?: string;
  title: string;
  author: string;
  source: string;
  tags: string[];
  coverBg: string;
  coverUrl?: string;
  chapters?: OnlineChapter[];
}
