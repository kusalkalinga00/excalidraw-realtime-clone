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

export type NoticeTone = "warning" | "error";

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
} as const;

export const noticeRole = (tone: NoticeTone): "status" | "alert" =>
  tone === "error" ? "alert" : "status";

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
 * Concise user-facing notice for a server error frame. Transient persistence
 * failures share one stable id (so retry errors don't spam), and validation
 * rejections get a bounded per-code id.
 */
export const createServerErrorNotice = (code: string): ClientNotice => {
  if (code === "PERSISTENCE_FAILED") {
    return {
      id: "server:persistence",
      tone: "warning",
      message: "Couldn't save your latest changes. Retrying automatically…",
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
