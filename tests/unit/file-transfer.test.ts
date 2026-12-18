import { describe, expect, test } from "bun:test";
import {
  FILE_TRANSFER_CONCURRENCY,
  FILE_TRANSFER_RETRY_MAX_DELAY_MS,
  MAX_DOWNLOAD_NOT_FOUND_ATTEMPTS,
  MAX_FILE_TRANSFER_ATTEMPTS,
  base64ToBytes,
  buildUploadHeaders,
  buildUploadMetadata,
  bytesToBase64,
  bytesToDataUrl,
  classifyDownloadFailure,
  classifySyncFile,
  dataUrlToBytes,
  FILE_STORAGE_UNAVAILABLE_CODE,
  isRetryableFileTransferFailure,
  isValidClientFileId,
  nextFileTransferRetryDelayMs,
  parseDataUrl,
  parseRetryAfterMs,
  parseUploadedFileRef,
  partitionFilesForSync,
  pruneConfirmedFileRefs,
  selectFileRefsToSend,
} from "../../src/react-app/file-transfer";
import {
  MAX_UPLOAD_FILE_BYTES,
  PROTOCOL_LIMITS,
  type StoredFileRef,
  type SyncFile,
} from "../../src/types/event.schema";
import { omitElementsReferencingFiles } from "../../src/types/scene";

const makeFile = (
  id: string,
  dataURL: string,
  overrides: Partial<SyncFile> & { version?: number } = {}
): SyncFile => ({
  id,
  mimeType: "image/png",
  dataURL,
  created: 1234,
  ...overrides,
});

describe("file id and metadata helpers", () => {
  test("validates file ids matching the server pattern and limits", () => {
    expect(isValidClientFileId("abc-123_x.png~1")).toBe(true);
    expect(isValidClientFileId("a".repeat(256))).toBe(true);
    for (const bad of [
      "",
      ".",
      "..",
      "a".repeat(257),
      "has space",
      "slash/id",
      "colon:id",
      "hash#id",
      123,
      null,
    ]) {
      expect(isValidClientFileId(bad)).toBe(false);
    }
  });

  test("converts upload metadata and headers without Content-Length", () => {
    expect(buildUploadMetadata({ created: 42, version: 7 })).toEqual({
      created: 42,
      version: 7,
    });
    expect(
      buildUploadMetadata({ created: Number.NaN, version: -1 })
    ).toEqual({ created: 0 });
    expect(
      buildUploadMetadata({ created: Infinity, version: "3" as unknown as number })
    ).toEqual({ created: 0 });

    const headers = buildUploadHeaders(
      { created: 99, version: 2 },
      "IMAGE/PNG; charset=binary",
      "room-pass"
    );
    expect(headers).toEqual({
      "Content-Type": "image/png",
      "X-File-Created": "99",
      "X-File-Version": "2",
      Authorization: "Bearer room-pass",
    });
    expect(headers["Content-Length"]).toBeUndefined();
    const openHeaders = buildUploadHeaders({ created: 0 }, "image/webp", null);
    expect(openHeaders).toEqual({
      "Content-Type": "image/webp",
      "X-File-Created": "0",
    });
  });

  test("parses uploaded file ref responses safely", () => {
    const ref: StoredFileRef = {
      id: "file-1",
      mimeType: "image/png",
      created: 10,
      size: 3,
      storage: "r2",
    };
    expect(parseUploadedFileRef({ fileRef: ref }, "file-1")).toEqual(ref);
    expect(parseUploadedFileRef({ fileRef: ref }, "other-file")).toBeNull();
    expect(
      parseUploadedFileRef(
        { fileRef: { ...ref, id: "file-1", dataURL: "data:image/png;base64,AA" } },
        "file-1"
      )
    ).toBeNull();
    expect(parseUploadedFileRef({ fileRef: { ...ref, mimeType: "text/html" } }, "file-1")).toBeNull();
    expect(parseUploadedFileRef(null, "file-1")).toBeNull();
    expect(parseUploadedFileRef(ref, "file-1")).toBeNull();
  });
});

describe("dataURL conversion", () => {
  test("round-trips base64 bytes across multiple MB without chunk overflow", () => {
    const size = 2 * 1024 * 1024 + 3;
    const bytes = new Uint8Array(size);
    for (let index = 0; index < size; index += 1) {
      bytes[index] = (index * 31 + 7) & 0xff;
    }
    const base64 = bytesToBase64(bytes);
    const decoded = base64ToBytes(base64);
    expect(decoded).not.toBeNull();
    expect(decoded?.byteLength).toBe(size);
    expect(decoded?.every((value, index) => value === bytes[index])).toBe(true);

    const dataUrl = bytesToDataUrl(bytes, "IMAGE/PNG; charset=x");
    expect(dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(dataUrl.length).toBeGreaterThan(
      PROTOCOL_LIMITS.maxFileDataUrlChars
    );
    const parsed = dataUrlToBytes(dataUrl);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.mimeType).toBe("image/png");
      expect(parsed.bytes.byteLength).toBe(size);
      expect(parsed.bytes[0]).toBe(bytes[0]);
      expect(parsed.bytes[size - 1]).toBe(bytes[size - 1]);
    }
  });

  test("parses percent-encoded SVGs and rejects malformed payloads", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>';
    const percent = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    const parsed = parseDataUrl(percent);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.mimeType).toBe("image/svg+xml");
      expect(new TextDecoder().decode(parsed.bytes)).toBe(svg);
    }

    expect(parseDataUrl("not-a-data-url")).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(parseDataUrl("data:image/png;base64")).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(parseDataUrl("data:image/png;base64,@@@")).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(parseDataUrl("data:image/svg+xml,%E0%A4%A")).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(base64ToBytes("!!!!")).toBeNull();
    expect(bytesToBase64(new Uint8Array(0))).toBe("");
    expect(base64ToBytes("")).toEqual(new Uint8Array(0));
  });
});

describe("file sync classification", () => {
  test("inline threshold is exactly maxFileDataUrlChars characters", () => {
    const maxChars = PROTOCOL_LIMITS.maxFileDataUrlChars;
    const exact = makeFile(
      "inline-exact",
      `data:image/png;base64,${"A".repeat(maxChars - "data:image/png;base64,".length)}`
    );
    expect(exact.dataURL.length).toBe(maxChars);
    expect(classifySyncFile(exact).kind).toBe("inline");

    const bytes = new Uint8Array(300 * 1024);
    bytes[0] = 1;
    const largerUrl = bytesToDataUrl(bytes, "image/png");
    expect(largerUrl.length).toBeGreaterThan(maxChars);
    const large = makeFile("large-1", largerUrl);
    const classification = classifySyncFile(large);
    expect(classification.kind).toBe("upload");
    if (classification.kind === "upload") {
      expect(classification.fileId).toBe("large-1");
      expect(classification.bytes.byteLength).toBe(bytes.byteLength);
      expect(classification.mimeType).toBe("image/png");
      expect(classification.bytes[0]).toBe(1);
    }
  });

  test("enforces the exact 10 MiB upload byte limit", () => {
    const maxBytes = MAX_UPLOAD_FILE_BYTES;
    const exactBytes = new Uint8Array(maxBytes);
    exactBytes[0] = 9;
    exactBytes[maxBytes - 1] = 3;
    const exact = classifySyncFile(
      makeFile("max-bytes", bytesToDataUrl(exactBytes, "image/png"))
    );
    expect(exact.kind).toBe("upload");
    if (exact.kind === "upload") {
      expect(exact.bytes.byteLength).toBe(maxBytes);
    }

    const overBytes = new Uint8Array(maxBytes + 1);
    overBytes[0] = 1;
    expect(
      classifySyncFile(
        makeFile("over-bytes", bytesToDataUrl(overBytes, "image/png"))
      )
    ).toEqual({
      kind: "blocked",
      fileId: "over-bytes",
      reason: "too_large",
    });
  });

  test("blocks invalid ids, unsupported MIME, malformed data, and empty payloads", () => {
    const largeBytes = new Uint8Array(300 * 1024);
    largeBytes[0] = 2;
    const largeUrl = bytesToDataUrl(largeBytes, "image/png");
    expect(
      classifySyncFile(makeFile("bad id", largeUrl))
    ).toEqual({ kind: "blocked", fileId: "bad id", reason: "invalid_id" });
    expect(
      classifySyncFile(makeFile("file-1", largeUrl, { mimeType: "text/html" }))
    ).toEqual({
      kind: "blocked",
      fileId: "file-1",
      reason: "unsupported_mime",
    });
    expect(
      classifySyncFile(
        makeFile("file-1", `data:image/svg+xml,${"x".repeat(400 * 1024)}`, {
          mimeType: "image/svg+xml",
        })
      ).kind
    ).toBe("upload");
    expect(
      classifySyncFile(
        makeFile("file-1", `data:image/png;base64,${"A".repeat(400 * 1024)}`, {
          mimeType: "image/png",
        })
      ).kind
    ).toBe("upload");
    expect(
      classifySyncFile(
        makeFile("file-1", `data:image/png;base64,${"?".repeat(400 * 1024)}`)
      )
    ).toEqual({ kind: "blocked", fileId: "file-1", reason: "malformed" });
    expect(
      classifySyncFile(
        makeFile("file-1", `data:image/png;base64,${" ".repeat(400 * 1024)}`)
      )
    ).toEqual({ kind: "blocked", fileId: "file-1", reason: "empty" });
    expect(
      classifySyncFile(
        makeFile(
          "file-1",
          `data:image/png;base64,${"A".repeat(400 * 1024)}`,
          { mimeType: "text/html" }
        )
      ).reason
    ).toBe("unsupported_mime");
    expect(
      classifySyncFile(
        makeFile(
          "file-1",
          `data:text/html,${encodeURIComponent("<b>".repeat(150 * 1024))}`,
          { mimeType: "image/png" }
        )
      ).reason
    ).toBe("unsupported_mime");
  });

  test("partitions files into inline, upload, and blocked lists", () => {
    const inline = makeFile("inline-1", "data:image/png;base64,AAAA");
    const largeBytes = new Uint8Array(300 * 1024);
    largeBytes[0] = 5;
    const upload = makeFile("upload-1", bytesToDataUrl(largeBytes, "image/jpeg"), {
      mimeType: "image/jpeg",
    });
    const oversized = new Uint8Array(MAX_UPLOAD_FILE_BYTES + 1);
    const blocked = makeFile("blocked-1", bytesToDataUrl(oversized, "image/png"));
    const partition = partitionFilesForSync({
      inline,
      upload,
      blocked,
    });
    expect(Object.keys(partition.inline)).toEqual(["inline-1"]);
    expect(partition.uploads.map((entry) => entry.fileId)).toEqual(["upload-1"]);
    expect(partition.uploads[0].mimeType).toBe("image/jpeg");
    expect(partition.blocked).toEqual([
      { fileId: "blocked-1", reason: "too_large" },
    ]);

    const password = makeFile("blocked-id", bytesToDataUrl(largeBytes, "image/png"));
    const list = partitionFilesForSync([
      makeFile("bad id", bytesToDataUrl(largeBytes, "image/png")),
      password,
    ]);
    expect(list.blocked).toEqual([{ fileId: "bad id", reason: "invalid_id" }]);
    expect(list.uploads).toHaveLength(1);
  });
});

describe("transfer retry helpers", () => {
  test("bounded retry counts and concurrency constants", () => {
    expect(MAX_FILE_TRANSFER_ATTEMPTS).toBe(5);
    expect(FILE_TRANSFER_CONCURRENCY).toBeGreaterThanOrEqual(2);
    expect(FILE_TRANSFER_CONCURRENCY).toBeLessThanOrEqual(3);
    expect(MAX_DOWNLOAD_NOT_FOUND_ATTEMPTS).toBe(2);
  });

  test("parses Retry-After seconds and HTTP dates", () => {
    expect(parseRetryAfterMs("3")).toBe(3000);
    expect(parseRetryAfterMs("0")).toBe(0);
    expect(parseRetryAfterMs("1.5")).toBe(1500);
    expect(parseRetryAfterMs("", 1000)).toBeUndefined();
    expect(parseRetryAfterMs("soon", 1000)).toBeUndefined();
    const now = Date.UTC(2026, 0, 1, 0, 0, 0);
    expect(
      parseRetryAfterMs("Thu, 01 Jan 2026 00:00:05 GMT", now)
    ).toBe(5000);
    expect(parseRetryAfterMs("Wed, 31 Dec 2025 23:59:59 GMT", now)).toBe(0);
  });

  test("computes bounded exponential jitter and honors Retry-After", () => {
    expect(nextFileTransferRetryDelayMs(0, undefined, () => 0)).toBe(250);
    expect(nextFileTransferRetryDelayMs(0, undefined, () => 1)).toBe(500);
    expect(nextFileTransferRetryDelayMs(1, undefined, () => 1)).toBe(1000);
    expect(nextFileTransferRetryDelayMs(2, undefined, () => 0)).toBe(1000);
    expect(nextFileTransferRetryDelayMs(10, undefined, () => 1)).toBe(
      FILE_TRANSFER_RETRY_MAX_DELAY_MS
    );
    expect(nextFileTransferRetryDelayMs(0, 4000, () => 0)).toBe(4000);
    expect(nextFileTransferRetryDelayMs(0, 120_000, () => 0)).toBe(60_000);
    expect(nextFileTransferRetryDelayMs(0, 50, () => 1)).toBe(500);
  });

  test("classifies retryable upload statuses vs terminal/auth failures", () => {
    for (const failure of [
      { network: true },
      { status: 408 },
      { status: 429 },
      { status: 500 },
      { status: 503 },
      {},
    ]) {
      expect(isRetryableFileTransferFailure(failure)).toBe(true);
    }
    for (const status of [400, 401, 403, 404, 411, 413, 415]) {
      expect(isRetryableFileTransferFailure({ status })).toBe(false);
    }
  });

  test("never retries uploads when the server has no file storage", () => {
    expect(
      isRetryableFileTransferFailure({
        status: 501,
        code: FILE_STORAGE_UNAVAILABLE_CODE,
      })
    ).toBe(false);
    expect(
      isRetryableFileTransferFailure({
        network: true,
        code: FILE_STORAGE_UNAVAILABLE_CODE,
      })
    ).toBe(false);
  });

  test("classifies download failures with limited 404 retries", () => {
    expect(classifyDownloadFailure({ attempt: 0, status: 404 })).toBe("retry");
    expect(classifyDownloadFailure({ attempt: 1, status: 404 })).toBe("terminal");
    expect(classifyDownloadFailure({ attempt: 0, network: true })).toBe("retry");
    expect(classifyDownloadFailure({ attempt: 4, network: true })).toBe("terminal");
    expect(classifyDownloadFailure({ attempt: 0, status: 503 })).toBe("retry");
    expect(classifyDownloadFailure({ attempt: 4, status: 503 })).toBe("terminal");
    expect(classifyDownloadFailure({ attempt: 0, status: 403 })).toBe("terminal");
    expect(classifyDownloadFailure({ attempt: 0, status: 400 })).toBe("terminal");
  });
});

describe("fileRef send/reconcile helpers", () => {
  const ref = (id: string, size = 100, version?: number): StoredFileRef => ({
    id,
    mimeType: "image/png",
    created: 1,
    size,
    storage: "r2",
    ...(version !== undefined ? { version } : {}),
  });

  test("selects refs not already confirmed or sent", () => {
    const base = new Map<string, StoredFileRef>([
      ["confirmed", ref("confirmed", 10)],
      ["changed", ref("changed", 10)],
    ]);
    const sent = new Map<string, StoredFileRef>([["pending-send", ref("pending-send", 20)]]);
    const selected = selectFileRefsToSend(
      [
        ref("confirmed", 10),
        ref("changed", 11),
        ref("pending-send", 20),
        ref("new", 30),
      ],
      base,
      sent
    );
    expect(Object.keys(selected).sort()).toEqual(["changed", "new"]);
    expect(selected.changed.size).toBe(11);
  });

  test("prunes uploaded and sent refs once the snapshot confirms them", () => {
    const base = new Map<string, StoredFileRef>([
      ["confirmed", ref("confirmed", 10)],
      ["other-version", ref("other-version", 10)],
    ]);
    const uploaded = new Map<string, StoredFileRef>([
      ["confirmed", ref("confirmed", 10)],
      ["other-version", ref("other-version", 11)],
      ["pending", ref("pending", 5)],
    ]);
    const sent = new Map<string, StoredFileRef>([
      ["confirmed", ref("confirmed", 10)],
      ["pending", ref("pending", 5)],
    ]);
    pruneConfirmedFileRefs(uploaded, sent, base);
    expect([...uploaded.keys()].sort()).toEqual(["other-version", "pending"]);
    expect([...sent.keys()]).toEqual(["pending"]);
  });

  test("omits elements that reference blocked or pending-upload file ids", () => {
    const image = (id: string, fileId: string) => ({
      id,
      type: "image",
      fileId,
      version: 1,
      versionNonce: 1,
      isDeleted: false,
    });
    const rectangle = {
      id: "r1",
      type: "rectangle",
      version: 1,
      versionNonce: 1,
      isDeleted: false,
    };
    const kept = omitElementsReferencingFiles(
      [image("i-pending", "pending"), image("i-ok", "uploaded"), rectangle],
      new Set(["pending", "blocked"])
    );
    expect(kept.map((element) => element.id)).toEqual(["i-ok", "r1"]);
  });
});
