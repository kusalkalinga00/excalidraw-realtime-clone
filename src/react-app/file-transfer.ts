import {
  MAX_UPLOAD_FILE_BYTES,
  PROTOCOL_LIMITS,
  StoredFileRefSchema,
  isAllowedImageMimeType,
  normalizeMimeType,
  type StoredFileRef,
  type SyncFile,
} from "../types/event.schema";
import { isSameFileRef } from "../types/scene";
import type { BlockedFileReason } from "./client-feedback";

export const FILE_ID_PATTERN = /^[A-Za-z0-9._~-]+$/;

/** Total upload/download attempts including the first try. */
export const MAX_FILE_TRANSFER_ATTEMPTS = 5;
export const MAX_DOWNLOAD_NOT_FOUND_ATTEMPTS = 2;
export const FILE_TRANSFER_CONCURRENCY = 3;
export const FILE_TRANSFER_RETRY_BASE_DELAY_MS = 500;
export const FILE_TRANSFER_RETRY_MAX_DELAY_MS = 15_000;
export const FILE_TRANSFER_RETRY_MAX_RETRY_AFTER_MS = 60_000;

const BASE64_DECODE_CHUNK_CHARS = 0x8000; // multiple of 4
const BASE64_ENCODE_CHUNK_BYTES = 0x6000; // multiple of 3

/** Matches the server's file id rule (`isValidFileId`). */
export const isValidClientFileId = (value: unknown): value is string => {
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

/**
 * Decode base64 in bounded chunks so large data URLs (multi-MB) never exceed
 * engine argument/stack limits. Returns null for malformed input.
 */
export const base64ToBytes = (value: string): Uint8Array | null => {
  if (typeof value !== "string") {
    return null;
  }
  const cleaned = value.replace(/\s+/g, "");
  if (cleaned.length === 0) {
    return new Uint8Array(0);
  }
  const padding = cleaned.endsWith("==")
    ? 2
    : cleaned.endsWith("=")
      ? 1
      : 0;
  const byteLength = Math.floor((cleaned.length * 3) / 4) - padding;
  if (byteLength < 0) {
    return null;
  }
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  try {
    for (
      let index = 0;
      index < cleaned.length;
      index += BASE64_DECODE_CHUNK_CHARS
    ) {
      const chunk = cleaned.slice(index, index + BASE64_DECODE_CHUNK_CHARS);
      const binary = atob(chunk);
      for (let inner = 0; inner < binary.length; inner += 1) {
        if (offset < bytes.length) {
          bytes[offset] = binary.charCodeAt(inner);
          offset += 1;
        }
      }
    }
  } catch {
    return null;
  }
  return offset === bytes.length ? bytes : bytes.subarray(0, offset);
};

/** Encode bytes to base64 in bounded chunks (no spread/argument overflow). */
export const bytesToBase64 = (bytes: Uint8Array): string => {
  const parts: string[] = [];
  for (
    let index = 0;
    index < bytes.length;
    index += BASE64_ENCODE_CHUNK_BYTES
  ) {
    const slice = bytes.subarray(
      index,
      Math.min(index + BASE64_ENCODE_CHUNK_BYTES, bytes.length)
    );
    let binary = "";
    for (let inner = 0; inner < slice.length; inner += 1) {
      binary += String.fromCharCode(slice[inner]);
    }
    parts.push(btoa(binary));
  }
  return parts.join("");
};

export type DataUrlParseFailureReason = "malformed" | "unsupported_mime";

export type DataUrlParseResult =
  | { ok: true; mimeType: string; bytes: Uint8Array; base64: boolean }
  | { ok: false; reason: DataUrlParseFailureReason };

/**
 * Parse an inline data URL (`data:<mime>[;params][;base64],<payload>`).
 * Supports base64 payloads and percent-encoded text (for example SVG).
 */
export const parseDataUrl = (dataURL: string): DataUrlParseResult => {
  if (typeof dataURL !== "string" || !dataURL.startsWith("data:")) {
    return { ok: false, reason: "malformed" };
  }
  const commaIndex = dataURL.indexOf(",");
  if (commaIndex === -1) {
    return { ok: false, reason: "malformed" };
  }
  const metadata = dataURL.slice(5, commaIndex);
  const payload = dataURL.slice(commaIndex + 1);
  const parts = metadata.split(";").map((part) => part.trim());
  const rawMime = parts[0] ?? "";
  const mimeType = normalizeMimeType(rawMime);
  const base64 = parts
    .slice(1)
    .some((part) => part.toLowerCase() === "base64");

  if (base64) {
    let encodedPayload = payload;
    if (encodedPayload.includes("%")) {
      try {
        encodedPayload = decodeURIComponent(encodedPayload);
      } catch {
        // Fall through to decoding the raw payload.
      }
    }
    const bytes = base64ToBytes(encodedPayload);
    if (!bytes) {
      return { ok: false, reason: "malformed" };
    }
    return { ok: true, mimeType, bytes, base64: true };
  }

  try {
    const text = decodeURIComponent(payload);
    return {
      ok: true,
      mimeType,
      bytes: new TextEncoder().encode(text),
      base64: false,
    };
  } catch {
    return { ok: false, reason: "malformed" };
  }
};

export const dataUrlToBytes = parseDataUrl;

export const bytesToDataUrl = (bytes: Uint8Array, mimeType: string): string =>
  `data:${normalizeMimeType(mimeType)};base64,${bytesToBase64(bytes)}`;

export type FileSyncClassification =
  | { kind: "inline"; file: SyncFile }
  | {
      kind: "upload";
      fileId: string;
      file: SyncFile;
      bytes: Uint8Array;
      mimeType: string;
    }
  | { kind: "blocked"; fileId: string; reason: BlockedFileReason };

/**
 * Decide how a local Excalidraw file should be synced:
 * - inline dataURL at or below the protocol limit,
 * - R2 upload for larger, valid allowed images up to 10 MiB,
 * - local-only blocked otherwise (oversized, unsupported, malformed, bad id).
 */
export const classifySyncFile = (file: SyncFile): FileSyncClassification => {
  const fileId = typeof file?.id === "string" ? file.id : "";
  if (
    typeof file?.dataURL === "string" &&
    file.dataURL.length <= PROTOCOL_LIMITS.maxFileDataUrlChars
  ) {
    return { kind: "inline", file };
  }

  if (!isValidClientFileId(fileId)) {
    return { kind: "blocked", fileId, reason: "invalid_id" };
  }

  const mimeType = normalizeMimeType(
    typeof file.mimeType === "string" ? file.mimeType : ""
  );
  if (!isAllowedImageMimeType(mimeType)) {
    return { kind: "blocked", fileId, reason: "unsupported_mime" };
  }

  if (typeof file.dataURL !== "string" || file.dataURL.length === 0) {
    return { kind: "blocked", fileId, reason: "malformed" };
  }

  const parsed = parseDataUrl(file.dataURL);
  if (!parsed.ok) {
    return {
      kind: "blocked",
      fileId,
      reason:
        parsed.reason === "unsupported_mime" ? "unsupported_mime" : "malformed",
    };
  }
  if (parsed.mimeType && !isAllowedImageMimeType(parsed.mimeType)) {
    return { kind: "blocked", fileId, reason: "unsupported_mime" };
  }
  if (parsed.bytes.byteLength === 0) {
    return { kind: "blocked", fileId, reason: "empty" };
  }
  if (parsed.bytes.byteLength > MAX_UPLOAD_FILE_BYTES) {
    return { kind: "blocked", fileId, reason: "too_large" };
  }
  return {
    kind: "upload",
    fileId,
    file,
    bytes: parsed.bytes,
    mimeType,
  };
};

export interface UploadCandidate {
  fileId: string;
  file: SyncFile;
  bytes: Uint8Array;
  mimeType: string;
}

export interface PartitionedSyncFiles {
  inline: Record<string, SyncFile>;
  uploads: UploadCandidate[];
  blocked: Array<{ fileId: string; reason: BlockedFileReason }>;
}

export const partitionFilesForSync = (
  files: Record<string, SyncFile> | readonly SyncFile[]
): PartitionedSyncFiles => {
  const result: PartitionedSyncFiles = { inline: {}, uploads: [], blocked: [] };
  const list = Array.isArray(files) ? files : Object.values(files);
  for (const file of list) {
    const classification = classifySyncFile(file);
    if (classification.kind === "inline") {
      result.inline[file.id] = file;
    } else if (classification.kind === "upload") {
      result.uploads.push({
        fileId: classification.file.id,
        file: classification.file,
        bytes: classification.bytes,
        mimeType: classification.mimeType,
      });
    } else {
      result.blocked.push({
        fileId: classification.fileId,
        reason: classification.reason,
      });
    }
  }
  return result;
};

export interface UploadFileMetadata {
  created: number;
  version?: number;
}

export const buildUploadMetadata = (
  file: Pick<SyncFile, "created"> & { version?: unknown }
): UploadFileMetadata => {
  const created =
    typeof file.created === "number" &&
    Number.isFinite(file.created) &&
    file.created >= 0
      ? file.created
      : 0;
  const rawVersion = file.version;
  const version =
    typeof rawVersion === "number" &&
    Number.isFinite(rawVersion) &&
    rawVersion >= 0
      ? rawVersion
      : undefined;
  return { created, ...(version !== undefined ? { version } : {}) };
};

/**
 * Headers for `PUT /api/rooms/:roomId/files/:fileId`. Content-Length is left
 * to the browser/fetch runtime for the raw Uint8Array body.
 */
export const buildUploadHeaders = (
  file: Pick<SyncFile, "created"> & { version?: unknown },
  mimeType: string,
  authToken?: string | null
): Record<string, string> => {
  const metadata = buildUploadMetadata(file);
  return {
    "Content-Type": normalizeMimeType(mimeType),
    "X-File-Created": String(metadata.created),
    ...(metadata.version !== undefined
      ? { "X-File-Version": String(metadata.version) }
      : {}),
    ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
  };
};

export const parseUploadedFileRef = (
  payload: unknown,
  expectedFileId: string
): StoredFileRef | null => {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const raw = (payload as { fileRef?: unknown }).fileRef;
  const parsed = StoredFileRefSchema.safeParse(raw);
  if (!parsed.success || parsed.data.id !== expectedFileId) {
    return null;
  }
  return parsed.data;
};

export const parseRetryAfterMs = (
  header: string | null | undefined,
  now: number = Date.now()
): number | undefined => {
  if (typeof header !== "string") {
    return undefined;
  }
  const trimmed = header.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) {
      return undefined;
    }
    return Math.ceil(seconds * 1000);
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isNaN(timestamp)) {
    return undefined;
  }
  return Math.max(0, timestamp - now);
};

export const nextFileTransferRetryDelayMs = (
  attempt: number,
  retryAfterMs?: number,
  random: () => number = Math.random
): number => {
  const exponential = Math.min(
    FILE_TRANSFER_RETRY_MAX_DELAY_MS,
    FILE_TRANSFER_RETRY_BASE_DELAY_MS * 2 ** Math.min(Math.max(attempt, 0), 6)
  );
  const jitter = 0.5 + Math.min(1, Math.max(0, random())) * 0.5;
  const jittered = Math.max(250, Math.round(exponential * jitter));
  if (
    typeof retryAfterMs === "number" &&
    Number.isFinite(retryAfterMs) &&
    retryAfterMs > 0
  ) {
    return Math.max(
      jittered,
      Math.min(
        FILE_TRANSFER_RETRY_MAX_RETRY_AFTER_MS,
        Math.ceil(retryAfterMs)
      )
    );
  }
  return jittered;
};

export interface FileTransferFailureLike {
  status?: number;
  network?: boolean;
  code?: string;
}

/** Server code returned when the deployment has no R2 bucket bound. */
export const FILE_STORAGE_UNAVAILABLE_CODE = "FILE_STORAGE_UNAVAILABLE";

export const isAuthStopStatus = (status?: number): boolean =>
  status === 401 || status === 403;

export const isRetryableFileTransferFailure = (
  failure: FileTransferFailureLike
): boolean => {
  if (failure.code === FILE_STORAGE_UNAVAILABLE_CODE) {
    return false;
  }
  if (failure.network) {
    return true;
  }
  const status = failure.status;
  if (typeof status !== "number") {
    return true;
  }
  return (
    status === 408 ||
    status === 429 ||
    (status >= 500 && status <= 599)
  );
};

export type DownloadFailureDisposition = "retry" | "terminal";

/**
 * Decide whether a failed download attempt should retry. 404 retries only a
 * limited number of times so missing objects don't spin; the next snapshot or
 * reconnect starts a fresh attempt. Network/408/429/5xx use bounded backoff.
 */
export const classifyDownloadFailure = (input: {
  attempt: number;
  status?: number;
  network?: boolean;
  maxAttempts?: number;
  maxNotFoundAttempts?: number;
}): DownloadFailureDisposition => {
  const maxAttempts = input.maxAttempts ?? MAX_FILE_TRANSFER_ATTEMPTS;
  const maxNotFound =
    input.maxNotFoundAttempts ?? MAX_DOWNLOAD_NOT_FOUND_ATTEMPTS;
  if (input.status === 404) {
    return input.attempt + 1 < maxNotFound ? "retry" : "terminal";
  }
  if (isRetryableFileTransferFailure(input)) {
    return input.attempt + 1 < maxAttempts ? "retry" : "terminal";
  }
  return "terminal";
};

export const selectFileRefsToSend = (
  uploadedRefs: Iterable<StoredFileRef>,
  baseFileRefs: ReadonlyMap<string, StoredFileRef>,
  sentFileRefs: ReadonlyMap<string, StoredFileRef>
): Record<string, StoredFileRef> => {
  const result: Record<string, StoredFileRef> = {};
  for (const ref of uploadedRefs) {
    const base = baseFileRefs.get(ref.id);
    if (base && isSameFileRef(base, ref)) {
      continue;
    }
    const sent = sentFileRefs.get(ref.id);
    if (sent && isSameFileRef(sent, ref)) {
      continue;
    }
    result[ref.id] = ref;
  }
  return result;
};

/**
 * Remove local pending/sent file refs once the server snapshot confirms the
 * same ref id/content in its canonical `baseFileRefs` map.
 */
export const pruneConfirmedFileRefs = (
  uploadedRefs: Map<string, StoredFileRef>,
  sentFileRefs: Map<string, StoredFileRef>,
  baseFileRefs: ReadonlyMap<string, StoredFileRef>
): void => {
  const confirmed = (ref: StoredFileRef): boolean => {
    const base = baseFileRefs.get(ref.id);
    return Boolean(base && isSameFileRef(base, ref));
  };
  for (const [id, ref] of uploadedRefs) {
    if (confirmed(ref)) {
      uploadedRefs.delete(id);
    }
  }
  for (const [id, ref] of sentFileRefs) {
    if (confirmed(ref)) {
      sentFileRefs.delete(id);
    }
  }
};
