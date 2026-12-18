import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  MAX_STORED_BYTES_PER_ROOM,
  MAX_STORED_FILES_PER_ROOM,
  MAX_UPLOAD_FILE_BYTES,
} from "../../src/types/event.schema";
import {
  buildFileDownloadHeaders,
  buildFileKey,
  buildRoomFilePrefix,
  buildUploadCustomMetadata,
  computeRoomHash,
  createStoredFileRef,
  deleteAllKeysUnderPrefix,
  evaluateRoomFileQuota,
  isValidFileId,
  parseContentLength,
  parseNonNegativeNumberHeader,
  parseUploadMetadataHeaders,
  sha256Hex,
  validateStoredFileRefHead,
} from "../../src/worker/file-store";

const makeRef = (overrides: Record<string, unknown> = {}) => ({
  id: "file-1",
  mimeType: "image/png",
  created: 1000,
  version: 2,
  size: 1234,
  storage: "r2" as const,
  ...overrides,
});

describe("file id validation and R2 keys", () => {
  test("validates safe file ids and lengths", () => {
    for (const valid of ["a", "file_1.png", "A-b~c.d", "0", "a".repeat(256)]) {
      expect(isValidFileId(valid)).toBe(true);
    }
    for (const invalid of [
      "",
      ".",
      "..",
      "../escape",
      "a/b",
      "a b",
      "café",
      "a?b",
      "%2e%2e",
      "a".repeat(257),
      null,
      123,
    ]) {
      expect(isValidFileId(invalid)).toBe(false);
    }
  });

  test("derives roomHash from SHA-256 hex and encodes file ids in keys", async () => {
    const roomId = "special room/room?id=1#café";
    const expectedHash = createHash("sha256").update(roomId).digest("hex");
    const roomHash = await computeRoomHash(roomId);
    expect(roomHash).toBe(expectedHash);
    expect(await sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    expect(buildRoomFilePrefix(roomHash)).toBe(`rooms/${roomHash}/files/`);
    expect(buildFileKey(roomHash, "a.b_c-d~e")).toBe(
      `rooms/${roomHash}/files/a.b_c-d~e`
    );
    expect(buildFileKey(roomHash, "file id")).toBe(
      `rooms/${roomHash}/files/file%20id`
    );
  });
});

describe("room file quotas", () => {
  test("allows new uploads under count and byte limits", () => {
    const result = evaluateRoomFileQuota(
      [{ key: "k1", size: 100 }],
      "k2",
      200
    );
    expect(result).toMatchObject({
      allowed: true,
      currentCount: 1,
      currentBytes: 100,
      nextCount: 2,
      nextBytes: 300,
      replacedExisting: false,
    });
  });

  test("subtracts existing object size on overwrite and keeps count", () => {
    const result = evaluateRoomFileQuota(
      [
        { key: "k1", size: 100 },
        { key: "k2", size: 500 },
      ],
      "k2",
      700
    );
    expect(result).toMatchObject({
      allowed: true,
      currentCount: 2,
      currentBytes: 600,
      nextCount: 2,
      nextBytes: 800,
      replacedExisting: true,
    });
  });

  test("enforces max files and max bytes including defaults", () => {
    expect(MAX_STORED_FILES_PER_ROOM).toBe(200);
    expect(MAX_STORED_BYTES_PER_ROOM).toBe(100 * 1024 * 1024);
    const atCount = Array.from({ length: 200 }, (_, index) => ({
      key: `k${index}`,
      size: 1,
    }));
    expect(evaluateRoomFileQuota(atCount, "new", 1).allowed).toBe(false);
    expect(evaluateRoomFileQuota(atCount, "k0", 1).allowed).toBe(true);

    const nearBytes = [
      { key: "big", size: MAX_STORED_BYTES_PER_ROOM - 10 },
    ];
    expect(evaluateRoomFileQuota(nearBytes, "new", 10).allowed).toBe(true);
    expect(evaluateRoomFileQuota(nearBytes, "new", 11).allowed).toBe(false);
    // Replacing the large object barely grows total bytes.
    expect(
      evaluateRoomFileQuota(nearBytes, "big", MAX_STORED_BYTES_PER_ROOM).allowed
    ).toBe(true);
  });
});

describe("upload metadata parsing and headers", () => {
  test("parses Content-Length strictly", () => {
    expect(parseContentLength("0")).toBe(0);
    expect(parseContentLength(" 123 ")).toBe(123);
    expect(parseContentLength(String(MAX_UPLOAD_FILE_BYTES))).toBe(
      MAX_UPLOAD_FILE_BYTES
    );
    for (const invalid of [null, undefined, "", "  ", "-1", "1.5", "abc", "1e3", "0x10"]) {
      expect(parseContentLength(invalid)).toBeNull();
    }
  });

  test("parses finite nonnegative created/version headers", () => {
    expect(parseNonNegativeNumberHeader("0")).toBe(0);
    expect(parseNonNegativeNumberHeader("1700000000000")).toBe(1700000000000);
    expect(parseNonNegativeNumberHeader("1.5")).toBe(1.5);
    for (const invalid of [null, undefined, "", " ", "-1", "NaN", "Infinity", "abc"]) {
      expect(parseNonNegativeNumberHeader(invalid)).toBeNull();
    }
    expect(parseUploadMetadataHeaders("100", undefined)).toEqual({
      created: 100,
    });
    expect(parseUploadMetadataHeaders("100", "2")).toEqual({
      created: 100,
      version: 2,
    });
    expect(parseUploadMetadataHeaders("bad", "2")).toBeNull();
    expect(parseUploadMetadataHeaders("100", "bad")).toBeNull();
    expect(parseUploadMetadataHeaders("100", "")).toBeNull();
  });

  test("builds upload custom metadata and stored file refs", () => {
    const metadata = buildUploadCustomMetadata({
      roomHash: "hash",
      fileId: "file-1",
      mimeType: "image/png",
      created: 1234,
      version: 3,
    });
    expect(metadata).toEqual({
      roomHash: "hash",
      fileId: "file-1",
      created: "1234",
      version: "3",
      mimeType: "image/png",
    });
    expect(
      buildUploadCustomMetadata({
        roomHash: "hash",
        fileId: "f",
        mimeType: "image/png",
        created: 1,
      })
    ).toEqual({
      roomHash: "hash",
      fileId: "f",
      created: "1",
      mimeType: "image/png",
    });

    expect(
      createStoredFileRef({
        id: "file-1",
        mimeType: "image/png",
        created: 1234,
        version: 3,
        size: 99,
      })
    ).toEqual(makeRef({ created: 1234, version: 3, size: 99 }));
    expect(
      createStoredFileRef({
        id: "file-1",
        mimeType: "image/png",
        created: 1234,
        size: 99,
      })
    ).toEqual({
      id: "file-1",
      mimeType: "image/png",
      created: 1234,
      size: 99,
      storage: "r2",
    });
  });

  test("builds download headers with required security headers", () => {
    const headers = buildFileDownloadHeaders({
      fileId: "file-1.png",
      contentType: "image/png",
      size: 42,
      etag: '"abc"',
    });
    expect(headers).toEqual({
      "Content-Type": "image/png",
      "Content-Length": "42",
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Disposition": 'attachment; filename="file-1.png"',
      ETag: '"abc"',
    });
    const fallback = buildFileDownloadHeaders({ fileId: "f", size: 0 });
    expect(fallback["Content-Type"]).toBe("application/octet-stream");
    expect(fallback.ETag).toBeUndefined();
  });
});

describe("stored file ref head validation", () => {
  test("accepts matching R2 head metadata", () => {
    const ref = makeRef();
    expect(
      validateStoredFileRefHead(ref, {
        size: 1234,
        httpMetadata: { contentType: "image/png" },
        customMetadata: { fileId: "file-1" },
      })
    ).toEqual({ valid: true });
    // Custom metadata fileId is optional if not present.
    expect(
      validateStoredFileRefHead(ref, {
        size: 1234,
        httpMetadata: { contentType: "image/png" },
      })
    ).toEqual({ valid: true });
  });

  test("rejects missing objects and mismatched size/mime/fileId", () => {
    const ref = makeRef();
    expect(validateStoredFileRefHead(ref, null)).toEqual({
      valid: false,
      reason: "missing",
    });
    expect(
      validateStoredFileRefHead(ref, {
        size: 999,
        httpMetadata: { contentType: "image/png" },
      })
    ).toEqual({ valid: false, reason: "size_mismatch" });
    expect(
      validateStoredFileRefHead(ref, {
        size: 1234,
        httpMetadata: { contentType: "image/jpeg" },
      })
    ).toEqual({ valid: false, reason: "mime_mismatch" });
    expect(
      validateStoredFileRefHead(ref, {
        size: 1234,
        httpMetadata: { contentType: "image/png" },
        customMetadata: { fileId: "other" },
      })
    ).toEqual({ valid: false, reason: "file_id_mismatch" });
  });
});

describe("cleanup paging helper", () => {
  test("pages through R2 list and deletes every key in <=1000 batches", async () => {
    const pages = [
      {
        objects: [
          { key: "rooms/h/files/a" },
          { key: "rooms/h/files/b" },
        ],
        truncated: true as const,
        cursor: "cursor-1",
      },
      {
        objects: [{ key: "rooms/h/files/c" }],
        truncated: true as const,
        cursor: "cursor-2",
      },
      {
        objects: [],
        truncated: false as const,
      },
    ];
    const listCalls: Array<Record<string, unknown>> = [];
    const deletedBatches: string[][] = [];
    const bucket = {
      list: async (options: {
        prefix: string;
        limit: number;
        cursor?: string;
      }) => {
        listCalls.push(options);
        return pages[listCalls.length - 1];
      },
      delete: async (keys: string | string[]) => {
        deletedBatches.push(Array.isArray(keys) ? keys : [keys]);
      },
    };
    const deleted = await deleteAllKeysUnderPrefix(bucket, "rooms/h/files/");
    expect(deleted).toBe(3);
    expect(listCalls).toEqual([
      { prefix: "rooms/h/files/", limit: 1000 },
      { prefix: "rooms/h/files/", limit: 1000, cursor: "cursor-1" },
      { prefix: "rooms/h/files/", limit: 1000, cursor: "cursor-2" },
    ]);
    expect(deletedBatches).toEqual([
      ["rooms/h/files/a", "rooms/h/files/b"],
      ["rooms/h/files/c"],
    ]);
  });

  test("splits delete calls into 1000-key batches and guards repeated cursors", async () => {
    const objects = Array.from({ length: 1005 }, (_, index) => ({
      key: `k${index}`,
    }));
    let listCount = 0;
    const batches: number[] = [];
    const bucket = {
      list: async () => {
        listCount += 1;
        if (listCount === 1) {
          return { objects, truncated: true, cursor: "same" };
        }
        return { objects: [], truncated: true, cursor: "same" };
      },
      delete: async (keys: string | string[]) => {
        batches.push(Array.isArray(keys) ? keys.length : 1);
      },
    };
    const deleted = await deleteAllKeysUnderPrefix(bucket, "p/", 5000);
    expect(deleted).toBe(1005);
    expect(batches).toEqual([1000, 5]);
    expect(listCount).toBe(2);
  });

  test("handles empty prefix", async () => {
    let deletedCalls = 0;
    const bucket = {
      list: async () => ({ objects: [], truncated: false as const }),
      delete: async () => {
        deletedCalls += 1;
      },
    };
    expect(await deleteAllKeysUnderPrefix(bucket, "none/")).toBe(0);
    expect(deletedCalls).toBe(0);
  });
});
