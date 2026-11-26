import { BookshelfService } from "../../bindings/theia/internal/service";
import { getBookMimeType } from "./book-formats";

const memoryCache = new Map<string, File | Blob>();
const coverUrlCache = new Map<string, string>();
const coverListeners = new Map<string, Set<() => void>>();

export function subscribeBookCover(
  bookId: string,
  listener: () => void,
): () => void {
  let set = coverListeners.get(bookId);
  if (!set) {
    set = new Set();
    coverListeners.set(bookId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      coverListeners.delete(bookId);
    }
  };
}

/**
 * Invalidates the cached cover data URL for a book and notifies active cover listeners.
 */
export function invalidateBookCover(bookId: string): void {
  if (!bookId) return;
  coverUrlCache.delete(bookId);
  coverListeners.get(bookId)?.forEach((fn) => fn());
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(""));
}

function base64ToFile(
  base64: string,
  filename: string,
  mimeType = "application/epub+zip",
): File {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], filename, { type: mimeType });
}

/**
 * Persists a book file (File or Blob) to the app-data books directory via BookshelfService
 * and caches it in memory for the current session. Returns the stored file path if successful.
 */
export async function storeBookFile(
  bookId: string,
  file: File | Blob,
): Promise<string | undefined> {
  if (!bookId) return undefined;
  memoryCache.set(bookId, file);
  try {
    const buffer = await file.arrayBuffer();
    const base64 = arrayBufferToBase64(buffer);
    const filename = file instanceof File && file.name ? file.name : `${bookId}.epub`;
    return await BookshelfService.SaveBookFileWithName(bookId, filename, base64);
  } catch (err) {
    console.warn("Failed to persist book file to app data:", err);
    return undefined;
  }
}

/**
 * Retrieves a book file (File or Blob) from the in-memory cache or the app-data books directory.
 */
export async function getBookFile(
  bookId: string,
): Promise<File | Blob | undefined> {
  if (!bookId) return undefined;
  const cached = memoryCache.get(bookId);
  if (cached) return cached;

  try {
    const stored = await BookshelfService.GetBookFileWithName(bookId);
    if (!stored || !stored.data) return undefined;
    const filename = stored.filename || `${bookId}.epub`;
    const file = base64ToFile(stored.data, filename, getBookMimeType(filename));
    memoryCache.set(bookId, file);
    return file;
  } catch (err) {
    console.warn("Failed to retrieve book file from app data:", err);
    return undefined;
  }
}

/**
 * Persists an extracted cover thumbnail to ~/.theia-reader/covers/ via BookshelfService.
 * Returns the stored file path if successful.
 */
export async function storeBookCover(
  bookId: string,
  coverBlob: Blob,
): Promise<string | undefined> {
  if (!bookId || !coverBlob) return undefined;
  try {
    const buffer = await coverBlob.arrayBuffer();
    const base64 = arrayBufferToBase64(buffer);
    const storedPath = await BookshelfService.SaveBookCover(bookId, base64);
    coverUrlCache.delete(bookId);
    coverListeners.get(bookId)?.forEach((fn) => fn());
    return storedPath || undefined;
  } catch (err) {
    console.warn("Failed to persist book cover to app data:", err);
    return undefined;
  }
}

/**
 * Retrieves a cover thumbnail data URL for a book, caching it in memory for the session.
 */
export async function getBookCoverUrl(
  bookId: string,
): Promise<string | undefined> {
  if (!bookId) return undefined;
  const cached = coverUrlCache.get(bookId);
  if (cached !== undefined) {
    return cached || undefined;
  }

  try {
    const dataUrl = await BookshelfService.GetBookCover(bookId);
    coverUrlCache.set(bookId, dataUrl || "");
    return dataUrl || undefined;
  } catch (err) {
    console.warn("Failed to retrieve book cover from app data:", err);
    return undefined;
  }
}
