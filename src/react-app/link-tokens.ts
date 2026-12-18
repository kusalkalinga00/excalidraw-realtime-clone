import { z } from "zod";

export const LINK_TOKEN_LENGTH = 43;
export const LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const LINK_TOKENS_STORAGE_KEY = "excalidraw-room-links";
export const CREATED_LINK_TOKENS_STORAGE_KEY =
  "excalidraw-room-created-links";
export const LINK_TOKEN_KINDS_STORAGE_KEY = "excalidraw-room-link-kinds";
export const MAX_STORED_LINK_TOKENS = 100;
const ROOM_ID_MAX_LENGTH = 256;

const roomIdSchema = z.string().min(1).max(ROOM_ID_MAX_LENGTH);
const linkTokenSchema = z.string().regex(LINK_TOKEN_PATTERN);
const linkTokenEntrySchema = z.tuple([roomIdSchema, linkTokenSchema]);
export const storedLinkKindSchema = z.enum(["view", "edit"]);
export type StoredLinkKind = z.infer<typeof storedLinkKindSchema>;
const linkKindEntrySchema = z.tuple([roomIdSchema, storedLinkKindSchema]);

export const createdRoomLinksSchema = z.object({
  view: linkTokenSchema.optional(),
  edit: linkTokenSchema.optional(),
});

export type CreatedRoomLinks = z.infer<typeof createdRoomLinksSchema>;

export interface LinkTokenStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const defaultLocalStorage = (): LinkTokenStorageLike | null => {
  try {
    const storage = (globalThis as { localStorage?: LinkTokenStorageLike })
      .localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
};

const resolveStorage = (
  storage: LinkTokenStorageLike | null | undefined
): LinkTokenStorageLike | null =>
  storage === undefined ? defaultLocalStorage() : storage;

export const isLinkTokenFormat = (value: unknown): value is string =>
  typeof value === "string" && LINK_TOKEN_PATTERN.test(value);

/** Parse a `#link=<token>` URL fragment (leading `#` optional). */
export const parseLinkFragment = (fragment: string): string | null => {
  if (typeof fragment !== "string") {
    return null;
  }
  const trimmed = fragment.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const withoutHash = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  if (withoutHash.length === 0) {
    return null;
  }
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(withoutHash);
  } catch {
    return null;
  }
  const values = params.getAll("link");
  if (values.length !== 1) {
    return null;
  }
  const token = values[0];
  return isLinkTokenFormat(token) ? token : null;
};

/** Room path using the same single-segment encoding as the app router. */
export const buildRoomPath = (roomId: string): string =>
  `/excalidraw/${encodeURIComponent(roomId)}`;

/** Build a share URL (`<origin>/excalidraw/<encoded id>#link=<token>`). */
export const buildShareUrl = (
  origin: string,
  roomId: string,
  token?: string | null
): string => {
  const base = origin.replace(/\/+$/, "");
  const path = buildRoomPath(roomId);
  if (isLinkTokenFormat(token)) {
    return `${base}${path}#link=${token}`;
  }
  return `${base}${path}`;
};

const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const ROOM_LINK_PATH_PATTERN = /(?:^|\/)excalidraw\/([^/?#]*)/;

export interface ParsedShareLinkInput {
  token: string;
  roomId: string | null;
}

/**
 * Parse pasted share-link text. Returns null when the input does not carry a
 * valid `#link=` fragment, so plain passphrases fall through to passphrase auth.
 */
export const parseShareLinkInput = (
  input: string
): ParsedShareLinkInput | null => {
  if (typeof input !== "string") {
    return null;
  }
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const hashIndex = trimmed.indexOf("#");
  if (hashIndex === -1) {
    return null;
  }
  const token = parseLinkFragment(trimmed.slice(hashIndex));
  if (!token) {
    return null;
  }
  const beforeHash = trimmed.slice(0, hashIndex);
  let roomId: string | null = null;
  const match = ROOM_LINK_PATH_PATTERN.exec(beforeHash);
  if (match && match[1]) {
    const decoded = safeDecodeURIComponent(match[1]);
    if (decoded.length > 0 && decoded.length <= ROOM_ID_MAX_LENGTH) {
      roomId = decoded;
    }
  }
  return { token, roomId };
};

const readJson = (
  storage: LinkTokenStorageLike,
  key: string
): unknown => {
  try {
    const raw = storage.getItem(key);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
};

const asPlainRecord = (value: unknown): Record<string, unknown> | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const sanitizeLinkTokenMap = (value: unknown): Record<string, string> => {
  const record = asPlainRecord(value);
  if (!record) {
    return {};
  }
  const entries: Array<[string, string]> = [];
  for (const [roomId, token] of Object.entries(record)) {
    const parsed = linkTokenEntrySchema.safeParse([roomId, token]);
    if (parsed.success) {
      entries.push(parsed.data);
    }
  }
  return Object.fromEntries(entries.slice(-MAX_STORED_LINK_TOKENS));
};

const sanitizeLinkKindMap = (
  value: unknown
): Record<string, StoredLinkKind> => {
  const record = asPlainRecord(value);
  if (!record) {
    return {};
  }
  const entries: Array<[string, StoredLinkKind]> = [];
  for (const [roomId, kind] of Object.entries(record)) {
    const parsed = linkKindEntrySchema.safeParse([roomId, kind]);
    if (parsed.success) {
      entries.push(parsed.data);
    }
  }
  return Object.fromEntries(entries.slice(-MAX_STORED_LINK_TOKENS));
};

const sanitizeCreatedLinksEntry = (value: unknown): CreatedRoomLinks => {
  const record = asPlainRecord(value);
  if (!record) {
    return {};
  }
  const view = linkTokenSchema.safeParse(record.view);
  const edit = linkTokenSchema.safeParse(record.edit);
  return {
    ...(view.success ? { view: view.data } : {}),
    ...(edit.success ? { edit: edit.data } : {}),
  };
};

const sanitizeCreatedLinksMap = (
  value: unknown
): Record<string, CreatedRoomLinks> => {
  const record = asPlainRecord(value);
  if (!record) {
    return {};
  }
  const entries: Array<[string, CreatedRoomLinks]> = [];
  for (const [roomId, entry] of Object.entries(record)) {
    if (!roomIdSchema.safeParse(roomId).success) {
      continue;
    }
    const cleaned = sanitizeCreatedLinksEntry(entry);
    if (cleaned.view || cleaned.edit) {
      entries.push([roomId, cleaned]);
    }
  }
  return Object.fromEntries(entries.slice(-MAX_STORED_LINK_TOKENS));
};

const writeMap = (
  storage: LinkTokenStorageLike,
  key: string,
  map: Record<string, unknown>
): boolean => {
  try {
    if (Object.keys(map).length === 0) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(map));
    }
    return true;
  } catch {
    return false;
  }
};

const trimToCap = <T>(map: Record<string, T>): Record<string, T> => {
  const next = { ...map };
  const keys = Object.keys(next);
  while (keys.length > MAX_STORED_LINK_TOKENS) {
    const oldest = keys.shift();
    if (oldest !== undefined) {
      delete next[oldest];
    }
  }
  return next;
};

/** Read the stored share-link token for a room from `excalidraw-room-links`. */
export const getStoredLinkToken = (
  roomId: string,
  storage?: LinkTokenStorageLike | null
): string | null => {
  if (!roomIdSchema.safeParse(roomId).success) {
    return null;
  }
  const target = resolveStorage(storage);
  if (!target) {
    return null;
  }
  const map = sanitizeLinkTokenMap(readJson(target, LINK_TOKENS_STORAGE_KEY));
  return map[roomId] ?? null;
};

/** Read the known kind (view/edit) of a room's stored share-link token. */
export const getStoredLinkKind = (
  roomId: string,
  storage?: LinkTokenStorageLike | null
): StoredLinkKind | null => {
  if (!roomIdSchema.safeParse(roomId).success) {
    return null;
  }
  const target = resolveStorage(storage);
  if (!target) {
    return null;
  }
  const map = sanitizeLinkKindMap(readJson(target, LINK_TOKEN_KINDS_STORAGE_KEY));
  return map[roomId] ?? null;
};

/** Record which link kind a room's stored token belongs to. */
export const setStoredLinkKind = (
  roomId: string,
  kind: StoredLinkKind,
  storage?: LinkTokenStorageLike | null
): boolean => {
  if (
    !roomIdSchema.safeParse(roomId).success ||
    !storedLinkKindSchema.safeParse(kind).success
  ) {
    return false;
  }
  const target = resolveStorage(storage);
  if (!target) {
    return false;
  }
  const map = sanitizeLinkKindMap(
    readJson(target, LINK_TOKEN_KINDS_STORAGE_KEY)
  );
  delete map[roomId];
  map[roomId] = kind;
  return writeMap(target, LINK_TOKEN_KINDS_STORAGE_KEY, trimToCap(map));
};

export const removeStoredLinkKind = (
  roomId: string,
  storage?: LinkTokenStorageLike | null
): void => {
  if (!roomIdSchema.safeParse(roomId).success) {
    return;
  }
  const target = resolveStorage(storage);
  if (!target) {
    return;
  }
  const map = sanitizeLinkKindMap(
    readJson(target, LINK_TOKEN_KINDS_STORAGE_KEY)
  );
  if (!(roomId in map)) {
    return;
  }
  delete map[roomId];
  writeMap(target, LINK_TOKEN_KINDS_STORAGE_KEY, map);
};

/** Store (or replace) the share-link token used for a room. */
export const setStoredLinkToken = (
  roomId: string,
  token: string,
  storage?: LinkTokenStorageLike | null
): boolean => {
  if (
    !roomIdSchema.safeParse(roomId).success ||
    !isLinkTokenFormat(token)
  ) {
    return false;
  }
  const target = resolveStorage(storage);
  if (!target) {
    return false;
  }
  const map = sanitizeLinkTokenMap(readJson(target, LINK_TOKENS_STORAGE_KEY));
  delete map[roomId];
  map[roomId] = token;
  const written = writeMap(target, LINK_TOKENS_STORAGE_KEY, trimToCap(map));
  // A replaced token loses its previous kind until its new kind is learned.
  removeStoredLinkKind(roomId, target);
  return written;
};

export const removeStoredLinkToken = (
  roomId: string,
  storage?: LinkTokenStorageLike | null
): void => {
  if (!roomIdSchema.safeParse(roomId).success) {
    return;
  }
  const target = resolveStorage(storage);
  if (!target) {
    return;
  }
  const map = sanitizeLinkTokenMap(readJson(target, LINK_TOKENS_STORAGE_KEY));
  if (roomId in map) {
    delete map[roomId];
    writeMap(target, LINK_TOKENS_STORAGE_KEY, map);
  }
  removeStoredLinkKind(roomId, target);
};

/** Read tokens created/rotated in this browser for a room. */
export const getCreatedRoomLinks = (
  roomId: string,
  storage?: LinkTokenStorageLike | null
): CreatedRoomLinks => {
  if (!roomIdSchema.safeParse(roomId).success) {
    return {};
  }
  const target = resolveStorage(storage);
  if (!target) {
    return {};
  }
  const map = sanitizeCreatedLinksMap(
    readJson(target, CREATED_LINK_TOKENS_STORAGE_KEY)
  );
  return map[roomId] ?? {};
};

/** Replace the cached created-link tokens for a room. */
export const writeCreatedRoomLinks = (
  roomId: string,
  links: CreatedRoomLinks,
  storage?: LinkTokenStorageLike | null
): boolean => {
  if (!roomIdSchema.safeParse(roomId).success) {
    return false;
  }
  const target = resolveStorage(storage);
  if (!target) {
    return false;
  }
  const cleaned = sanitizeCreatedLinksEntry(links);
  const map = sanitizeCreatedLinksMap(
    readJson(target, CREATED_LINK_TOKENS_STORAGE_KEY)
  );
  delete map[roomId];
  if (cleaned.view || cleaned.edit) {
    map[roomId] = cleaned;
  }
  return writeMap(target, CREATED_LINK_TOKENS_STORAGE_KEY, trimToCap(map));
};

export const setCreatedRoomLink = (
  roomId: string,
  kind: "view" | "edit",
  token: string,
  storage?: LinkTokenStorageLike | null
): boolean => {
  if (
    !roomIdSchema.safeParse(roomId).success ||
    !isLinkTokenFormat(token)
  ) {
    return false;
  }
  const current = getCreatedRoomLinks(roomId, storage);
  return writeCreatedRoomLinks(
    roomId,
    { ...current, [kind]: token },
    storage
  );
};

export const removeCreatedRoomLink = (
  roomId: string,
  kind: "view" | "edit",
  storage?: LinkTokenStorageLike | null
): void => {
  if (!roomIdSchema.safeParse(roomId).success) {
    return;
  }
  const current = getCreatedRoomLinks(roomId, storage);
  if (!(kind in current)) {
    return;
  }
  const next = { ...current };
  delete next[kind];
  writeCreatedRoomLinks(roomId, next, storage);
};

export interface LinkFragmentLocationLike {
  hash: string;
  pathname: string;
  search: string;
}

export interface LinkFragmentHistoryLike {
  state: unknown;
  replaceState(data: unknown, unused: string, url?: string | URL | null): void;
}

export interface LinkFragmentEnv {
  location: LinkFragmentLocationLike;
  history: LinkFragmentHistoryLike;
}

/**
 * Read a `#link=` room fragment on load: store valid tokens for the room and
 * strip the fragment from the address bar (keeping path and query). Invalid
 * `#link=` fragments are stripped without storing anything.
 */
export const consumeLinkFragment = (
  roomId: string,
  env: LinkFragmentEnv,
  storage?: LinkTokenStorageLike | null
): string | null => {
  const { hash, pathname, search } = env.location;
  if (!hash || hash === "#") {
    return null;
  }
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  let hasLinkParam = false;
  try {
    hasLinkParam = new URLSearchParams(fragment).has("link");
  } catch {
    hasLinkParam = false;
  }
  if (!hasLinkParam) {
    return null;
  }
  const token = parseLinkFragment(hash);
  if (token) {
    setStoredLinkToken(roomId, token, storage);
  }
  try {
    env.history.replaceState(env.history.state, "", `${pathname}${search}`);
  } catch {
    // History may be unavailable in restricted contexts; storage still works.
  }
  return token;
};
