/**
 * Per-browser anonymous comment identity. The 32-byte random secret is kept in
 * `localStorage` under `excalidraw-comment-key` and sent as `X-Comment-Key` on
 * comment requests; the server only stores its SHA-256 hash.
 */
export const COMMENT_KEY_STORAGE_KEY = "excalidraw-comment-key";
export const COMMENT_KEY_BYTES = 32;
export const COMMENT_KEY_LENGTH = 43;
export const COMMENT_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface CommentKeyStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type RandomBytesFiller = (bytes: Uint8Array) => Uint8Array;

export interface GetCommentKeyOptions {
  storage?: CommentKeyStorageLike | null;
  randomBytes?: RandomBytesFiller;
}

const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const defaultLocalStorage = (): CommentKeyStorageLike | null => {
  try {
    const storage = (globalThis as { localStorage?: CommentKeyStorageLike })
      .localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
};

const resolveStorage = (
  storage: CommentKeyStorageLike | null | undefined
): CommentKeyStorageLike | null =>
  storage === undefined ? defaultLocalStorage() : storage;

/** Encode bytes as unpadded base64url (43 characters for 32 bytes). */
export const encodeBase64Url = (bytes: Uint8Array): string => {
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const hasSecond = index + 1 < bytes.length;
    const hasThird = index + 2 < bytes.length;
    const second = hasSecond ? (bytes[index + 1] ?? 0) : 0;
    const third = hasThird ? (bytes[index + 2] ?? 0) : 0;
    output += BASE64URL_ALPHABET[first >> 2];
    output += BASE64URL_ALPHABET[((first & 0x03) << 4) | (second >> 4)];
    if (hasSecond) {
      output += BASE64URL_ALPHABET[((second & 0x0f) << 2) | (third >> 6)];
    }
    if (hasThird) {
      output += BASE64URL_ALPHABET[third & 0x3f];
    }
  }
  return output;
};

const fillRandomBytes: RandomBytesFiller = (bytes) => {
  const cryptoObject = globalThis.crypto;
  if (!cryptoObject || typeof cryptoObject.getRandomValues !== "function") {
    throw new Error("Secure random generator unavailable");
  }
  return cryptoObject.getRandomValues(bytes);
};

export const isValidCommentKey = (value: unknown): value is string =>
  typeof value === "string" && COMMENT_KEY_PATTERN.test(value);

/** Generate a fresh 43-character base64url comment key (32 random bytes). */
export const generateCommentKey = (
  randomBytes: RandomBytesFiller = fillRandomBytes
): string => {
  const bytes = randomBytes(new Uint8Array(COMMENT_KEY_BYTES));
  return encodeBase64Url(bytes);
};

const readStoredCommentKey = (
  storage: CommentKeyStorageLike | null
): string | null => {
  if (!storage) {
    return null;
  }
  try {
    const stored = storage.getItem(COMMENT_KEY_STORAGE_KEY);
    return isValidCommentKey(stored) ? stored : null;
  } catch {
    return null;
  }
};

const writeStoredCommentKey = (
  key: string,
  storage: CommentKeyStorageLike | null
): boolean => {
  if (!storage || !isValidCommentKey(key)) {
    return false;
  }
  try {
    storage.setItem(COMMENT_KEY_STORAGE_KEY, key);
    return true;
  } catch {
    return false;
  }
};

// Used only when localStorage is unavailable or cannot persist the key, so
// every mutation in this page still presents the same identity.
let memoryCommentKey: string | null = null;

/**
 * Read the browser's comment key, generating and storing one on first use.
 * Falls back to an in-memory key when storage is blocked or unwritable.
 */
export const getCommentKey = (options: GetCommentKeyOptions = {}): string => {
  const storage = resolveStorage(options.storage);
  const stored = readStoredCommentKey(storage);
  if (stored) {
    return stored;
  }
  if (memoryCommentKey) {
    writeStoredCommentKey(memoryCommentKey, storage);
    return memoryCommentKey;
  }
  const created = generateCommentKey(options.randomBytes);
  if (writeStoredCommentKey(created, storage)) {
    return created;
  }
  memoryCommentKey = created;
  return created;
};
