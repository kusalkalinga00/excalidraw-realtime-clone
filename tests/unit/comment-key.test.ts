import { describe, expect, test } from "bun:test";
import {
  COMMENT_KEY_LENGTH,
  COMMENT_KEY_STORAGE_KEY,
  encodeBase64Url,
  generateCommentKey,
  getCommentKey,
  isValidCommentKey,
  type CommentKeyStorageLike,
} from "../../src/react-app/comment-key";

const makeStorage = (
  initial: Record<string, string> = {}
): CommentKeyStorageLike & { data: Record<string, string> } => {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? (data[key] ?? null) : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
};

const deterministicBytes = (...values: number[]) => (bytes: Uint8Array) => {
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = values[index % values.length] ?? 0;
  }
  return bytes;
};

describe("comment key encoding", () => {
  test("encodes base64url without padding", () => {
    expect(encodeBase64Url(new Uint8Array([]))).toBe("");
    expect(encodeBase64Url(new Uint8Array([0]))).toBe("AA");
    expect(encodeBase64Url(new Uint8Array([0, 0]))).toBe("AAA");
    expect(encodeBase64Url(new Uint8Array([255, 255, 255]))).toBe("____");
    expect(encodeBase64Url(new Uint8Array([251, 255, 191]))).toBe("-_-_");
    expect(
      encodeBase64Url(new Uint8Array([0x66, 0x6f, 0x6f, 0x62, 0x61, 0x72]))
    ).toBe("Zm9vYmFy");
  });

  test("generates 32 random bytes as a 43-character base64url key", () => {
    let seenLength = 0;
    const key = generateCommentKey((bytes) => {
      seenLength = bytes.length;
      return deterministicBytes(0xfb, 0xff, 0xbf)(bytes);
    });
    expect(seenLength).toBe(32);
    expect(key.length).toBe(COMMENT_KEY_LENGTH);
    expect(key).toBe(`${"-_-_".repeat(10)}-_8`);
    expect(isValidCommentKey(key)).toBe(true);
    expect(isValidCommentKey("")).toBe(false);
    expect(isValidCommentKey("short")).toBe(false);
    expect(isValidCommentKey(`${key}A`)).toBe(false);
    expect(isValidCommentKey(`${key.slice(0, 42)}+`)).toBe(false);
    expect(isValidCommentKey(null)).toBe(false);

    const random = generateCommentKey();
    expect(random.length).toBe(43);
    expect(isValidCommentKey(random)).toBe(true);
    expect(generateCommentKey()).not.toBe(random);
  });
});

describe("getCommentKey", () => {
  test("stores a new key in localStorage and reuses it", () => {
    const storage = makeStorage();
    const first = getCommentKey({
      storage,
      randomBytes: deterministicBytes(1, 2, 3),
    });
    expect(isValidCommentKey(first)).toBe(true);
    expect(storage.data[COMMENT_KEY_STORAGE_KEY]).toBe(first);

    const second = getCommentKey({
      storage,
      randomBytes: deterministicBytes(9, 9, 9),
    });
    expect(second).toBe(first);
  });

  test("replaces corrupt stored values with a valid key", () => {
    const storage = makeStorage({ [COMMENT_KEY_STORAGE_KEY]: "not-a-key" });
    const key = getCommentKey({
      storage,
      randomBytes: deterministicBytes(7),
    });
    expect(isValidCommentKey(key)).toBe(true);
    expect(storage.data[COMMENT_KEY_STORAGE_KEY]).toBe(key);
  });

  test("falls back to an in-memory key when storage is unavailable", () => {
    const first = getCommentKey({ storage: null });
    const second = getCommentKey({ storage: null });
    expect(isValidCommentKey(first)).toBe(true);
    expect(second).toBe(first);
  });

  test("falls back to memory when storage writes fail", () => {
    const failing: CommentKeyStorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    };
    const first = getCommentKey({ storage: failing });
    const second = getCommentKey({ storage: failing });
    expect(isValidCommentKey(first)).toBe(true);
    expect(second).toBe(first);
  });
});
