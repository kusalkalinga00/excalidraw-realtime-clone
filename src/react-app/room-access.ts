import {
  PASSPHRASE_MAX_LENGTH,
  PASSPHRASE_MIN_LENGTH,
  type SocketGrantName,
} from "../types/event.schema";

export const ROOM_ACCESS_STORAGE_PREFIX = "excalidraw-room-access:";

export type AccessRole = "editor" | "viewer";

export interface RoomAccessState {
  /** False until the first snapshot/auth frame tells us the socket role. */
  ready: boolean;
  protected: boolean;
  role: AccessRole;
  /** True when the signed-in account owns this room (server owner grant). */
  owner?: boolean;
}

/**
 * Conservative initial state: treat the room as view-only until the server
 * reports the socket's actual role so editing can never race a downgrade.
 */
export const INITIAL_ROOM_ACCESS: RoomAccessState = {
  ready: false,
  protected: true,
  role: "viewer",
};

export type RoomCredential = {
  kind: "passphrase" | "link";
  token: string;
};

/**
 * Single credential resolver shared by WS auth and HTTP Bearer calls. A
 * stored passphrase takes precedence over a stored share-link token.
 */
export const getRoomCredential = (
  passphrase: string | null | undefined,
  linkToken: string | null | undefined
): RoomCredential | null => {
  if (typeof passphrase === "string" && passphrase.length > 0) {
    return { kind: "passphrase", token: passphrase };
  }
  if (typeof linkToken === "string" && linkToken.length > 0) {
    return { kind: "link", token: linkToken };
  }
  return null;
};

export const canEditRoom = (state: RoomAccessState): boolean =>
  state.ready && state.role === "editor";

export type AccessMode = "viewer" | "editor-locked" | "editor-open";

export const getAccessMode = (state: RoomAccessState): AccessMode => {
  if (!state.ready || state.role !== "editor") {
    return "viewer";
  }
  return state.protected ? "editor-locked" : "editor-open";
};

export interface AccessStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const getRoomAccessStorageKey = (roomId: string): string =>
  `${ROOM_ACCESS_STORAGE_PREFIX}${roomId}`;

const defaultSessionStorage = (): AccessStorageLike | null => {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Storage can be blocked by privacy settings; access still works for
    // the current tab in memory.
  }
  return null;
};

const resolveStorage = (
  storage: AccessStorageLike | null | undefined
): AccessStorageLike | null =>
  storage === undefined ? defaultSessionStorage() : storage;

const hasControlChar = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

export const isUsableAccessToken = (value: unknown): value is string => {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= PASSPHRASE_MAX_LENGTH &&
    !hasControlChar(trimmed)
  );
};

export const readStoredAccessToken = (
  roomId: string,
  storage?: AccessStorageLike | null
): string | null => {
  const target = resolveStorage(storage);
  if (!target) {
    return null;
  }
  try {
    const stored = target.getItem(getRoomAccessStorageKey(roomId));
    return isUsableAccessToken(stored) ? stored.trim() : null;
  } catch {
    return null;
  }
};

export const writeStoredAccessToken = (
  roomId: string,
  token: string,
  storage?: AccessStorageLike | null
): boolean => {
  if (!isUsableAccessToken(token)) {
    return false;
  }
  const target = resolveStorage(storage);
  if (!target) {
    return false;
  }
  try {
    target.setItem(getRoomAccessStorageKey(roomId), token.trim());
    return true;
  } catch {
    return false;
  }
};

export const clearStoredAccessToken = (
  roomId: string,
  storage?: AccessStorageLike | null
): void => {
  const target = resolveStorage(storage);
  if (!target) {
    return;
  }
  try {
    target.removeItem(getRoomAccessStorageKey(roomId));
  } catch {
    // Ignore storage failures; the in-memory token is cleared separately.
  }
};

export type PassphraseValidation =
  | { ok: true; value: string }
  | { ok: false; message: string };

/** Validate a new/changed room passphrase before calling the HTTP API. */
export const validateNewPassphraseInput = (
  value: unknown
): PassphraseValidation => {
  if (typeof value !== "string") {
    return { ok: false, message: "Passphrase must be a string" };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: "Passphrase must not be empty" };
  }
  if (hasControlChar(trimmed)) {
    return {
      ok: false,
      message: "Passphrase must not contain control characters",
    };
  }
  if (trimmed.length < PASSPHRASE_MIN_LENGTH) {
    return {
      ok: false,
      message: `Passphrase must be at least ${PASSPHRASE_MIN_LENGTH} characters`,
    };
  }
  if (trimmed.length > PASSPHRASE_MAX_LENGTH) {
    return {
      ok: false,
      message: `Passphrase must be at most ${PASSPHRASE_MAX_LENGTH} characters`,
    };
  }
  return { ok: true, value: trimmed };
};

/** Validate an unlock attempt (existing passphrases may predate min length). */
export const validateUnlockPassphraseInput = (
  value: unknown
): PassphraseValidation => {
  if (typeof value !== "string") {
    return { ok: false, message: "Enter the room passphrase." };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: "Enter the room passphrase." };
  }
  if (hasControlChar(trimmed)) {
    return {
      ok: false,
      message: "Passphrase must not contain control characters",
    };
  }
  if (trimmed.length > PASSPHRASE_MAX_LENGTH) {
    return {
      ok: false,
      message: `Passphrase must be at most ${PASSPHRASE_MAX_LENGTH} characters`,
    };
  }
  return { ok: true, value: trimmed };
};

export interface AccessFailureLike {
  code?: string;
  message?: string;
  status?: number;
  retryAfterMs?: number;
  network?: boolean;
  aborted?: boolean;
}

export type AccessActionContext = "unlock" | "set" | "remove";

export const formatRetryDelay = (retryAfterMs: number): string => {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return `${seconds} second${seconds === 1 ? "" : "s"}`;
};

/**
 * Map HTTP/WS auth failures to concise inline copy. Never includes the
 * passphrase or raw token.
 */
export const mapAccessErrorMessage = (
  failure: AccessFailureLike,
  context: AccessActionContext = "unlock"
): string => {
  const code = failure.code?.trim().toUpperCase() ?? "";
  if (failure.network) {
    return context === "unlock"
      ? "Couldn't reach the room. Check your connection and try again."
      : "Couldn't reach the room. Your passphrase was not changed.";
  }
  if (code === "RATE_LIMITED" || failure.status === 429) {
    const retry = failure.retryAfterMs;
    return typeof retry === "number" && Number.isFinite(retry) && retry > 0
      ? `Too many attempts. Try again in ${formatRetryDelay(retry)}.`
      : "Too many attempts. Try again in a minute.";
  }
  if (
    code === "INVALID_TOKEN" ||
    code === "INVALID_PASSPHRASE" ||
    failure.status === 401
  ) {
    if (context === "unlock") {
      return "That passphrase is incorrect.";
    }
    return "Your current passphrase is no longer valid. Unlock editing again.";
  }
  if (code === "INVALID_FILE_METADATA" || failure.status === 400) {
    return context === "unlock"
      ? "That passphrase is not valid."
      : "That passphrase couldn't be used. Check the length and characters.";
  }
  if (context === "set") {
    return "Couldn't set the passphrase. Try again.";
  }
  if (context === "remove") {
    return "Couldn't remove the passphrase. Try again.";
  }
  return "Couldn't unlock editing. Try again.";
};

export interface ServerAccessInput {
  protected: boolean;
  role: AccessRole;
  /** Owner grant from an auth/snapshot frame, or explicit owner boolean. */
  grant?: SocketGrantName;
  owner?: boolean;
}

export type AccessTransition =
  | "open"
  | "editor"
  | "viewer"
  | "downgrade";

export interface ServerAccessResolution {
  next: RoomAccessState;
  transition: AccessTransition;
  clearStoredToken: boolean;
}

/**
 * Resolve an incoming snapshot/broadcast auth state. A protected room that
 * goes from editor to viewer is an external downgrade (passphrase changed or
 * removed elsewhere) and must clear the saved token and refresh the scene.
 * Open rooms always become editor for everyone and clear any saved token.
 */
export const resolveServerAccess = (
  current: RoomAccessState,
  incoming: ServerAccessInput
): ServerAccessResolution => {
  const owner =
    incoming.grant === "owner" ||
    incoming.owner === true ||
    (incoming.grant === undefined &&
      incoming.owner === undefined &&
      current.owner === true);
  const ownerField = owner ? { owner: true } : {};
  if (!incoming.protected) {
    return {
      next: { ready: true, protected: false, role: "editor", ...ownerField },
      transition: "open",
      clearStoredToken: true,
    };
  }
  if (incoming.role === "editor") {
    return {
      next: { ready: true, protected: true, role: "editor", ...ownerField },
      transition: "editor",
      clearStoredToken: false,
    };
  }
  const wasEditor = current.ready && current.role === "editor";
  if (wasEditor) {
    return {
      next: { ready: true, protected: true, role: "viewer", ...ownerField },
      transition: "downgrade",
      clearStoredToken: true,
    };
  }
  return {
    next: { ready: true, protected: true, role: "viewer", ...ownerField },
    transition: "viewer",
    clearStoredToken: false,
  };
};
