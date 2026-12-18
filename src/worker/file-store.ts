import {
  MAX_STORED_BYTES_PER_ROOM,
  MAX_STORED_FILES_PER_ROOM,
  PROTOCOL_LIMITS,
  type StoredFileRef,
} from "../types/event.schema";

export const FILE_ID_PATTERN = /^[A-Za-z0-9._~-]+$/;
export const ROOM_FILE_LIST_PAGE_LIMIT = 1000;
export const ROOM_HASH_STORAGE_KEY = "roomHash";

export interface R2ListObjectLike {
  key: string;
  size?: number;
}

export interface R2ListResultLike {
  objects: R2ListObjectLike[];
  truncated?: boolean;
  cursor?: string;
}

export interface R2CleanupBucketLike {
  list(options: {
    prefix: string;
    limit: number;
    cursor?: string;
  }): Promise<R2ListResultLike>;
  delete(keys: string | string[]): Promise<void>;
}

export interface R2FileHeadLike {
  size?: number;
  etag?: string;
  httpMetadata?: {
    contentType?: string;
  };
  customMetadata?: Record<string, string>;
}

export const isValidFileId = (value: unknown): value is string => {
  if (typeof value !== "string") {
    return false;
  }
  if (
    value.length < 1 ||
    value.length > PROTOCOL_LIMITS.maxIdLength ||
    value === "." ||
    value === ".."
  ) {
    return false;
  }
  return FILE_ID_PATTERN.test(value);
};

const bytesToHex = (bytes: Uint8Array): string => {
  let hex = "";
  for (let index = 0; index < bytes.length; index += 1) {
    hex += bytes[index].toString(16).padStart(2, "0");
  }
  return hex;
};

export const sha256Hex = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value) as BufferSource
  );
  return bytesToHex(new Uint8Array(digest));
};

export const computeRoomHash = (roomId: string): Promise<string> =>
  sha256Hex(roomId);

export const buildRoomFilePrefix = (roomHash: string): string =>
  `rooms/${roomHash}/files/`;

/** R2 key: `rooms/<sha256(roomId)>/files/<encodeURIComponent(fileId)>`. */
export const buildFileKey = (roomHash: string, fileId: string): string =>
  `${buildRoomFilePrefix(roomHash)}${encodeURIComponent(fileId)}`;

export interface RoomFileQuotaLimits {
  maxFiles: number;
  maxBytes: number;
}

export interface RoomFileQuotaResult {
  allowed: boolean;
  currentCount: number;
  currentBytes: number;
  nextCount: number;
  nextBytes: number;
  replacedExisting: boolean;
}

/**
 * Evaluate per-room R2 file count/byte quotas before an upload. Overwriting
 * the same file key replaces its existing size and does not add a file count.
 */
export const evaluateRoomFileQuota = (
  existingObjects: readonly R2ListObjectLike[],
  fileKey: string,
  incomingSize: number,
  limits: RoomFileQuotaLimits = {
    maxFiles: MAX_STORED_FILES_PER_ROOM,
    maxBytes: MAX_STORED_BYTES_PER_ROOM,
  }
): RoomFileQuotaResult => {
  let currentCount = 0;
  let currentBytes = 0;
  let existingSize: number | null = null;
  for (const object of existingObjects) {
    const size =
      typeof object.size === "number" &&
      Number.isFinite(object.size) &&
      object.size > 0
        ? object.size
        : 0;
    currentCount += 1;
    currentBytes += size;
    if (object.key === fileKey) {
      existingSize = size;
    }
  }
  const replacedExisting = existingSize !== null;
  const nextCount = currentCount + (replacedExisting ? 0 : 1);
  const nextBytes = currentBytes - (existingSize ?? 0) + incomingSize;
  return {
    allowed: nextCount <= limits.maxFiles && nextBytes <= limits.maxBytes,
    currentCount,
    currentBytes,
    nextCount,
    nextBytes,
    replacedExisting,
  };
};

export const listRoomFileObjects = async (
  bucket: R2CleanupBucketLike,
  roomHash: string
): Promise<R2ListObjectLike[]> => {
  const result = await bucket.list({
    prefix: buildRoomFilePrefix(roomHash),
    limit: ROOM_FILE_LIST_PAGE_LIMIT,
  });
  return result.objects;
};

export interface ParsedUploadMetadata {
  created: number;
  version?: number;
}

export const parseContentLength = (
  value: string | null | undefined
): number | null => {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) {
    return null;
  }
  return parsed;
};

export const parseNonNegativeNumberHeader = (
  value: string | null | undefined
): number | null => {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
};

export const parseUploadMetadataHeaders = (
  createdHeader: string | null | undefined,
  versionHeader: string | null | undefined
): ParsedUploadMetadata | null => {
  const created = parseNonNegativeNumberHeader(createdHeader);
  if (created === null) {
    return null;
  }
  if (versionHeader === null || versionHeader === undefined) {
    return { created };
  }
  const version = parseNonNegativeNumberHeader(versionHeader);
  if (version === null) {
    return null;
  }
  return { created, version };
};

export const buildUploadCustomMetadata = (input: {
  roomHash: string;
  fileId: string;
  mimeType: string;
  created: number;
  version?: number;
}): Record<string, string> => ({
  roomHash: input.roomHash,
  fileId: input.fileId,
  created: String(input.created),
  ...(input.version !== undefined
    ? { version: String(input.version) }
    : {}),
  mimeType: input.mimeType,
});

export const createStoredFileRef = (input: {
  id: string;
  mimeType: string;
  created: number;
  version?: number;
  size: number;
}): StoredFileRef => ({
  id: input.id,
  mimeType: input.mimeType,
  created: input.created,
  ...(input.version !== undefined ? { version: input.version } : {}),
  size: input.size,
  storage: "r2",
});

export const buildFileDownloadHeaders = (input: {
  fileId: string;
  contentType?: string;
  size: number;
  etag?: string;
}): Record<string, string> => {
  const headers: Record<string, string> = {
    "Content-Type": input.contentType || "application/octet-stream",
    "Content-Length": String(input.size),
    "Cache-Control": "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition": `attachment; filename="${input.fileId}"`,
  };
  if (input.etag) {
    headers.ETag = input.etag;
  }
  return headers;
};

export const validateStoredFileRefHead = (
  ref: StoredFileRef,
  head: R2FileHeadLike | null
):
  | { valid: true }
  | {
      valid: false;
      reason: "missing" | "size_mismatch" | "mime_mismatch" | "file_id_mismatch";
    } => {
  if (!head) {
    return { valid: false, reason: "missing" };
  }
  if (typeof head.size !== "number" || head.size !== ref.size) {
    return { valid: false, reason: "size_mismatch" };
  }
  if (head.httpMetadata?.contentType !== ref.mimeType) {
    return { valid: false, reason: "mime_mismatch" };
  }
  const customFileId = head.customMetadata?.fileId;
  if (customFileId !== undefined && customFileId !== ref.id) {
    return { valid: false, reason: "file_id_mismatch" };
  }
  return { valid: true };
};

/**
 * Page through all R2 keys under `prefix` (<=1000 keys per list/delete batch)
 * and delete them. Returns the number of deleted keys.
 */
export const deleteAllKeysUnderPrefix = async (
  bucket: R2CleanupBucketLike,
  prefix: string,
  pageSize = ROOM_FILE_LIST_PAGE_LIMIT
): Promise<number> => {
  const limit = Math.min(
    ROOM_FILE_LIST_PAGE_LIMIT,
    Math.max(1, Math.trunc(pageSize))
  );
  let cursor: string | undefined;
  let deleted = 0;
  const seenCursors = new Set<string>();
  do {
    const page = await bucket.list({
      prefix,
      limit,
      ...(cursor !== undefined ? { cursor } : {}),
    });
    const keys = page.objects.map((object) => object.key);
    for (let index = 0; index < keys.length; index += ROOM_FILE_LIST_PAGE_LIMIT) {
      const batch = keys.slice(index, index + ROOM_FILE_LIST_PAGE_LIMIT);
      if (batch.length > 0) {
        await bucket.delete(batch);
        deleted += batch.length;
      }
    }
    if (
      page.truncated === true &&
      typeof page.cursor === "string" &&
      page.cursor.length > 0 &&
      !seenCursors.has(page.cursor)
    ) {
      seenCursors.add(page.cursor);
      cursor = page.cursor;
    } else {
      cursor = undefined;
    }
  } while (cursor !== undefined);
  return deleted;
};
