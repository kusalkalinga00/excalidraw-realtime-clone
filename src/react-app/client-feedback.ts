import { MAX_UPLOAD_FILE_BYTES, PROTOCOL_LIMITS } from "../types/event.schema";

export type ConnectionStatus = "connecting" | "connected" | "reconnecting";

export type ConnectionStatusTone = "success" | "pending" | "danger";

export interface ConnectionStatusMeta {
  label: string;
  tone: ConnectionStatusTone;
  description: string;
}

const CONNECTION_STATUS_META: Record<
  ConnectionStatus,
  ConnectionStatusMeta
> = {
  connecting: {
    label: "Connecting",
    tone: "pending",
    description: "Connecting to the collaboration room",
  },
  connected: {
    label: "Connected",
    tone: "success",
    description: "Connected to the collaboration room",
  },
  reconnecting: {
    label: "Reconnecting",
    tone: "danger",
    description: "Connection lost, reconnecting to the collaboration room",
  },
};

/** Presentation metadata for the passive connection status badge. */
export const getConnectionStatusMeta = (
  status: ConnectionStatus
): ConnectionStatusMeta => CONNECTION_STATUS_META[status];

export type NoticeTone = "warning" | "error" | "success";

export interface ClientNotice {
  id: string;
  tone: NoticeTone;
  message: string;
  /** When set, the toast dismisses itself after this many milliseconds. */
  autoDismissMs?: number;
}

export const NOTICE_LIMITS = {
  maxVisible: 3,
  oversizedFileAutoDismissMs: 8000,
  rejectedChangeAutoDismissMs: 10000,
  accessNoticeAutoDismissMs: 10000,
  accessSuccessAutoDismissMs: 5000,
  shareLinkAutoDismissMs: 3000,
  historyRestoredAutoDismissMs: 6000,
  commentAutoDismissMs: 4000,
} as const;

export const noticeRole = (tone: NoticeTone): "status" | "alert" =>
  tone === "error" ? "alert" : "status";

export const MAX_UPLOAD_LIMIT_LABEL = `${
  MAX_UPLOAD_FILE_BYTES / (1024 * 1024)
} MiB`;

export type BlockedFileReason =
  | "too_large"
  | "unsupported_mime"
  | "invalid_id"
  | "malformed"
  | "empty";

/**
 * Friendly size label for the maximum embedded-file dataURL length. Uses KiB
 * when the limit is an exact multiple so the default 380 * 1024 reads
 * "380 KiB"; otherwise falls back to an exact character count.
 */
export const formatCharacterLimit = (maxChars: number): string => {
  if (!Number.isFinite(maxChars) || maxChars <= 0) {
    return `${Math.max(0, Math.round(maxChars || 0))} characters`;
  }
  const kib = maxChars / 1024;
  if (Number.isInteger(kib)) {
    return `${kib} KiB`;
  }
  return `${Math.round(maxChars)} characters`;
};

/** Largest image that still syncs inline when no R2 bucket is configured. */
export const INLINE_LIMIT_LABEL = formatCharacterLimit(
  PROTOCOL_LIMITS.maxFileDataUrlChars
);

/**
 * Notice shown when an embedded image/file exceeds the sync dataURL limit and
 * is kept local only. The id is stable per file so repeated onChange flushes
 * do not stack duplicate notices.
 */
export const createOversizedFileNotice = (
  fileId: string,
  maxDataUrlChars: number
): ClientNotice => ({
  id: `file-too-large:${fileId}`,
  tone: "warning",
  message: `Image too large to sync (over the ${formatCharacterLimit(
    maxDataUrlChars
  )} limit). It stays local to this device.`,
  autoDismissMs: NOTICE_LIMITS.oversizedFileAutoDismissMs,
});

/**
 * Notice for a local image that cannot be synced (oversized >10 MiB or
 * malformed/unsupported). Stable per-file id avoids duplicate toasts.
 */
export const createBlockedFileNotice = (
  fileId: string,
  reason: BlockedFileReason
): ClientNotice => {
  const safeId = fileId.trim().slice(0, 64) || "unknown";
  if (reason === "too_large") {
    return {
      id: `file-too-large:${safeId}`,
      tone: "warning",
      message: `Image too large to sync (over the ${MAX_UPLOAD_LIMIT_LABEL} limit). It stays local to this device.`,
      autoDismissMs: NOTICE_LIMITS.oversizedFileAutoDismissMs,
    };
  }
  const message =
    reason === "unsupported_mime"
      ? "Unsupported image type. It stays local to this device."
      : "This image can't be synced and stays local to this device.";
  return {
    id: `file-unsupported:${safeId}`,
    tone: "warning",
    message,
    autoDismissMs: NOTICE_LIMITS.oversizedFileAutoDismissMs,
  };
};

export const createSavedPassphraseInvalidNotice = (): ClientNotice => ({
  id: "room-access:saved-invalid",
  tone: "warning",
  message: "Saved passphrase is no longer valid. You are viewing only.",
  autoDismissMs: NOTICE_LIMITS.accessNoticeAutoDismissMs,
});

export const createSavedLinkInvalidNotice = (): ClientNotice => ({
  id: "room-access:saved-link-invalid",
  tone: "warning",
  message: "Saved link is no longer valid. You are viewing as a guest.",
  autoDismissMs: NOTICE_LIMITS.accessNoticeAutoDismissMs,
});

export const createViewOnlyNotice = (): ClientNotice => ({
  id: "room-access:view-only",
  tone: "warning",
  message: "You now have view-only access.",
  autoDismissMs: NOTICE_LIMITS.accessNoticeAutoDismissMs,
});

export const createAccessSuccessNotice = (message: string): ClientNotice => ({
  id: "room-access:success",
  tone: "success",
  message,
  autoDismissMs: NOTICE_LIMITS.accessSuccessAutoDismissMs,
});

/** Toast confirming the room share link was copied to the clipboard. */
export const createShareLinkCopiedNotice = (): ClientNotice => ({
  id: "share:link-copied",
  tone: "success",
  message: "Link copied",
  autoDismissMs: NOTICE_LIMITS.shareLinkAutoDismissMs,
});

/** Toast shown to everyone when someone in the room restores a version. */
export const createVersionRestoredNotice = (message: string): ClientNotice => ({
  id: "history:restored",
  tone: "warning",
  message,
  autoDismissMs: NOTICE_LIMITS.historyRestoredAutoDismissMs,
});

/** Toast shown to others when a new comment thread is created in the room. */
export const createCommentNotice = (
  authorName: string,
  threadId: string
): ClientNotice => {
  const trimmed = typeof authorName === "string" ? authorName.trim() : "";
  const safeName = (trimmed || "Someone").slice(0, 64);
  const safeThreadId =
    (typeof threadId === "string" ? threadId.trim().slice(0, 64) : "") ||
    "unknown";
  return {
    id: `comments:created:${safeThreadId}`,
    tone: "success",
    message: `${safeName} commented`,
    autoDismissMs: NOTICE_LIMITS.commentAutoDismissMs,
  };
};

export const createDownloadFailedNotice = (fileId?: string): ClientNotice => ({
  id: fileId ? `file-download:${fileId}` : "file-download",
  tone: "warning",
  message:
    "Couldn't load an image from the room. It will retry when the room updates.",
  autoDismissMs: NOTICE_LIMITS.rejectedChangeAutoDismissMs,
});

/**
 * Concise user-facing notice for a server error frame. Transient persistence
 * failures share one stable id (so retry errors don't spam), and validation
 * rejections get a bounded per-code id.
 */
export const createServerErrorNotice = (
  code: string,
  options: { retryAfterMs?: number } = {}
): ClientNotice => {
  if (code === "PERSISTENCE_FAILED") {
    return {
      id: "server:persistence",
      tone: "warning",
      message: "Couldn't save your latest changes. Retrying automatically…",
    };
  }
  if (code === "SCENE_TOO_LARGE") {
    return {
      id: "server:SCENE_TOO_LARGE",
      tone: "warning",
      message:
        "This room is full (scene too large). Remove images or elements to keep syncing — your latest changes aren't saved.",
    };
  }
  if (code === "READ_ONLY") {
    return {
      id: "server:READ_ONLY",
      tone: "warning",
      message:
        "You're viewing only. Unlock editing with the room passphrase to make changes.",
      autoDismissMs: NOTICE_LIMITS.rejectedChangeAutoDismissMs,
    };
  }
  if (code === "RATE_LIMITED") {
    const retry = options.retryAfterMs;
    const delay =
      typeof retry === "number" && Number.isFinite(retry) && retry > 0
        ? ` Try again in ${Math.max(1, Math.ceil(retry / 1000))}s.`
        : "";
    return {
      id: "server:RATE_LIMITED",
      tone: "warning",
      message: `The server is receiving updates too quickly.${delay}`,
      autoDismissMs: NOTICE_LIMITS.rejectedChangeAutoDismissMs,
    };
  }
  if (code === "INVALID_FILE_REF") {
    return {
      id: "server:INVALID_FILE_REF",
      tone: "warning",
      message:
        "An image reference was rejected by the room. Recent edits may be re-sent.",
      autoDismissMs: NOTICE_LIMITS.rejectedChangeAutoDismissMs,
    };
  }
  if (code === "FILE_NOT_FOUND") {
    return {
      id: "server:FILE_NOT_FOUND",
      tone: "warning",
      message: "An image file wasn't found in the room.",
      autoDismissMs: NOTICE_LIMITS.rejectedChangeAutoDismissMs,
    };
  }
  if (code === "ROOM_STORAGE_LIMIT") {
    return {
      id: "server:ROOM_STORAGE_LIMIT",
      tone: "warning",
      message:
        "Room image storage is full. The image stays local to this device.",
      autoDismissMs: NOTICE_LIMITS.rejectedChangeAutoDismissMs,
    };
  }
  if (code === "FILE_TOO_LARGE") {
    return {
      id: "server:FILE_TOO_LARGE",
      tone: "warning",
      message: `Image too large to sync (over the ${MAX_UPLOAD_LIMIT_LABEL} limit). It stays local to this device.`,
      autoDismissMs: NOTICE_LIMITS.rejectedChangeAutoDismissMs,
    };
  }
  if (code === "INVALID_TOKEN" || code === "INVALID_PASSPHRASE") {
    return {
      id: `server:${code}`,
      tone: "warning",
      message: "The room passphrase was not accepted. You may be viewing only.",
      autoDismissMs: NOTICE_LIMITS.rejectedChangeAutoDismissMs,
    };
  }
  const safeCode = code.trim().slice(0, 64) || "UNKNOWN";
  return {
    id: `server:${safeCode}`,
    tone: "error",
    message: `A change was rejected by the server (${safeCode}). Recent edits may not be saved.`,
    autoDismissMs: NOTICE_LIMITS.rejectedChangeAutoDismissMs,
  };
};

/** Add a notice, replacing an existing one with the same id and bounding the list. */
export const upsertNotice = (
  notices: readonly ClientNotice[],
  notice: ClientNotice,
  maxVisible: number = NOTICE_LIMITS.maxVisible
): ClientNotice[] => {
  const limit = Math.max(1, maxVisible);
  const existingIndex = notices.findIndex(
    (existing) => existing.id === notice.id
  );
  if (existingIndex !== -1) {
    const next = notices.slice();
    next[existingIndex] = notice;
    return next;
  }
  return [...notices, notice].slice(-limit);
};

export const dismissNotice = (
  notices: readonly ClientNotice[],
  id: string
): ClientNotice[] => notices.filter((notice) => notice.id !== id);

/** Server notices clear once a snapshot arrives or the socket reconnects. */
export const clearServerNotices = (
  notices: readonly ClientNotice[]
): ClientNotice[] => notices.filter((notice) => !notice.id.startsWith("server:"));
