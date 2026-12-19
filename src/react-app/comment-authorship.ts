/**
 * Remembers comment ids this browser authored (for anonymous authors whose
 * server-side identity is the per-browser comment key). Used only to decide
 * which inline edit/delete controls to show; the server remains authoritative.
 */
import { COMMENT_ID_MAX_LENGTH } from "../types/comment.schema";

export const AUTHORED_COMMENTS_STORAGE_KEY = "excalidraw-comment-authored";
export const MAX_TRACKED_AUTHORED_COMMENTS = 2000;

export interface AuthorshipStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const defaultLocalStorage = (): AuthorshipStorageLike | null => {
  try {
    const storage = (globalThis as { localStorage?: AuthorshipStorageLike })
      .localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
};

const resolveStorage = (
  storage: AuthorshipStorageLike | null | undefined
): AuthorshipStorageLike | null =>
  storage === undefined ? defaultLocalStorage() : storage;

const isStoredCommentId = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= COMMENT_ID_MAX_LENGTH;

/** Parse the persisted id list, dropping corrupt entries and bounding its size. */
export const parseAuthoredCommentIds = (raw: string | null): string[] => {
  if (typeof raw !== "string" || raw.length === 0) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const value of parsed) {
    if (!isStoredCommentId(value) || seen.has(value)) {
      continue;
    }
    seen.add(value);
    ordered.push(value);
  }
  return ordered.slice(-MAX_TRACKED_AUTHORED_COMMENTS);
};

let memoryAuthoredIds: string[] = [];

/** Read the comment ids this browser authored. */
export const readAuthoredCommentIds = (
  storage?: AuthorshipStorageLike | null
): Set<string> => {
  const target = resolveStorage(storage);
  if (!target) {
    return new Set(memoryAuthoredIds);
  }
  try {
    const stored = parseAuthoredCommentIds(
      target.getItem(AUTHORED_COMMENTS_STORAGE_KEY)
    );
    if (stored.length > 0) {
      return new Set(stored);
    }
  } catch {
    // Fall through to memory when storage cannot be read.
  }
  return new Set(memoryAuthoredIds);
};

/**
 * Merge newly authored comment ids into the persisted list and return the
 * updated set. Falls back to an in-memory list when storage is unavailable.
 */
export const addAuthoredCommentIds = (
  ids: readonly string[],
  storage?: AuthorshipStorageLike | null
): Set<string> => {
  const target = resolveStorage(storage);
  let existing: string[] = [];
  if (target) {
    try {
      existing = parseAuthoredCommentIds(
        target.getItem(AUTHORED_COMMENTS_STORAGE_KEY)
      );
    } catch {
      existing = [];
    }
  } else {
    existing = memoryAuthoredIds.slice();
  }
  const merged = new Set(existing);
  for (const id of ids) {
    if (isStoredCommentId(id)) {
      merged.add(id);
    }
  }
  const ordered = Array.from(merged).slice(-MAX_TRACKED_AUTHORED_COMMENTS);
  let wrote = false;
  if (target) {
    try {
      target.setItem(AUTHORED_COMMENTS_STORAGE_KEY, JSON.stringify(ordered));
      wrote = true;
    } catch {
      wrote = false;
    }
  }
  if (!wrote) {
    memoryAuthoredIds = ordered;
  }
  return new Set(ordered);
};
