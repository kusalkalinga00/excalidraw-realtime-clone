import { z } from "zod";
import {
  SHARE_LINK_TOKEN_BYTES,
  ViewAccessSchema,
  type RoomLinksState,
  type ShareLinkKind,
  type ViewAccess,
} from "../types/event.schema";
import {
  timingSafeEqualBytes,
  verifyPassphrase,
  type StoredAuth,
} from "./auth";
import { sha256Hex } from "./file-store";

export const SHARE_LINKS_STORAGE_KEY = "links";
export const LINK_AUTH_DEADLINE_MS = 10_000;
export const SHARE_LINK_TOKEN_LENGTH = 43;

const BASE64URL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export interface StoredShareLink {
  hash: string;
  createdAt: number;
  version: number;
}

export interface StoredRoomLinks {
  version: 1;
  viewAccess: ViewAccess;
  view: StoredShareLink | null;
  edit: StoredShareLink | null;
  counters: {
    view: number;
    edit: number;
  };
}

export interface RoomLinksStorageReader {
  get<T = unknown>(key: string): Promise<T | undefined>;
}

export const StoredShareLinkSchema = z.object({
  hash: z.string().regex(SHA256_HEX_PATTERN),
  createdAt: z.number().finite().nonnegative(),
  version: z.number().int().nonnegative(),
});

export const StoredRoomLinksSchema = z
  .object({
    version: z.literal(1),
    viewAccess: ViewAccessSchema,
    view: StoredShareLinkSchema.nullable(),
    edit: StoredShareLinkSchema.nullable(),
    counters: z
      .object({
        view: z.number().int().nonnegative(),
        edit: z.number().int().nonnegative(),
      })
      .optional(),
  })
  .transform(
    (record): StoredRoomLinks => ({
      version: 1,
      viewAccess: record.viewAccess,
      view: record.view,
      edit: record.edit,
      counters: {
        view: Math.max(record.counters?.view ?? 0, record.view?.version ?? 0),
        edit: Math.max(record.counters?.edit ?? 0, record.edit?.version ?? 0),
      },
    })
  );

export const createDefaultRoomLinksState = (): StoredRoomLinks => ({
  version: 1,
  viewAccess: "public",
  view: null,
  edit: null,
  counters: { view: 0, edit: 0 },
});

const bytesToBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};

/** Generate a 32-byte random share link token as 43 base64url characters. */
export const generateShareLinkToken = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(SHARE_LINK_TOKEN_BYTES));
  return bytesToBase64Url(bytes);
};

export const isShareLinkTokenFormat = (value: unknown): value is string =>
  typeof value === "string" && BASE64URL_TOKEN_PATTERN.test(value);

export const hashShareLinkToken = (token: string): Promise<string> =>
  sha256Hex(token);

const hexToBytes = (hex: string): Uint8Array | null => {
  if (!SHA256_HEX_PATTERN.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
};

/** Constant-time comparison of a presented token against a stored SHA-256 hex hash. */
export const verifyShareLinkToken = async (
  token: string,
  storedHash: string
): Promise<boolean> => {
  const actualHex = await hashShareLinkToken(token);
  const actual = hexToBytes(actualHex);
  const expected = hexToBytes(storedHash);
  if (!actual || !expected) {
    return false;
  }
  return timingSafeEqualBytes(actual, expected);
};

export const isValidShareLinkKind = (
  value: unknown
): value is ShareLinkKind => value === "view" || value === "edit";

export const getShareLinkVersion = (
  state: StoredRoomLinks,
  kind: ShareLinkKind
): number => state.counters[kind];

/**
 * Create or rotate a link token record. The per-kind version counter is
 * monotonic across revocations so stale socket attachments can never be
 * revalidated by a newly issued token.
 */
export const withShareLink = (
  state: StoredRoomLinks,
  kind: ShareLinkKind,
  hash: string,
  nowMs: number
): StoredRoomLinks => {
  const current = state[kind];
  const version =
    Math.max(state.counters[kind], current?.version ?? 0) + 1;
  const record: StoredShareLink = {
    hash,
    createdAt: nowMs,
    version,
  };
  return {
    version: 1,
    viewAccess: state.viewAccess,
    view: kind === "view" ? record : state.view,
    edit: kind === "edit" ? record : state.edit,
    counters: {
      ...state.counters,
      [kind]: version,
    },
  };
};

/** Revoke a link. Idempotent: revoking an inactive kind returns the same state. */
export const withoutShareLink = (
  state: StoredRoomLinks,
  kind: ShareLinkKind
): StoredRoomLinks => {
  if (state[kind] === null) {
    return state;
  }
  return {
    version: 1,
    viewAccess: state.viewAccess,
    view: kind === "view" ? null : state.view,
    edit: kind === "edit" ? null : state.edit,
    counters: { ...state.counters },
  };
};

export const withViewAccess = (
  state: StoredRoomLinks,
  viewAccess: ViewAccess
): StoredRoomLinks => ({
  version: 1,
  viewAccess,
  view: state.view,
  edit: state.edit,
  counters: { ...state.counters },
});

const toShareLinkInfo = (
  link: StoredShareLink | null
): RoomLinksState["links"]["view"] =>
  link
    ? { active: true, createdAt: link.createdAt }
    : { active: false, createdAt: null };

export const toRoomLinksState = (state: StoredRoomLinks): RoomLinksState => ({
  viewAccess: state.viewAccess,
  links: {
    view: toShareLinkInfo(state.view),
    edit: toShareLinkInfo(state.edit),
  },
});

export const sanitizeRoomLinksRecord = (value: unknown): StoredRoomLinks => {
  const result = StoredRoomLinksSchema.safeParse(value);
  return result.success ? result.data : createDefaultRoomLinksState();
};

export const loadRoomLinksFromStorage = async (
  storage: RoomLinksStorageReader
): Promise<StoredRoomLinks> => {
  const stored = await storage.get<unknown>(SHARE_LINKS_STORAGE_KEY);
  return sanitizeRoomLinksRecord(stored);
};

export type ViewAccessUpdateValidationResult =
  | { ok: true; viewAccess: ViewAccess }
  | { ok: false; code: "INVALID_BODY"; message: string };

const INVALID_VIEW_ACCESS_MESSAGE =
  'Request body must be a JSON object with viewAccess "public" or "link"';

/** Validate the parsed JSON body of `PUT /api/rooms/:roomId/access`. */
export const validateViewAccessUpdate = (
  body: unknown
): ViewAccessUpdateValidationResult => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return {
      ok: false,
      code: "INVALID_BODY",
      message: INVALID_VIEW_ACCESS_MESSAGE,
    };
  }
  const record = body as { viewAccess?: unknown };
  if (!("viewAccess" in record)) {
    return {
      ok: false,
      code: "INVALID_BODY",
      message: INVALID_VIEW_ACCESS_MESSAGE,
    };
  }
  const result = ViewAccessSchema.safeParse(record.viewAccess);
  if (!result.success) {
    return {
      ok: false,
      code: "INVALID_BODY",
      message: INVALID_VIEW_ACCESS_MESSAGE,
    };
  }
  return { ok: true, viewAccess: result.data };
};

export type SocketGrant =
  | "owner"
  | "passphrase"
  | "edit-link"
  | "view-link"
  | "public";
export type RoomRole = "editor" | "viewer";
export type AccessDenialCode = "LINK_REQUIRED" | "INVALID_LINK";

export type CredentialMatch =
  | { kind: "owner" }
  | { kind: "none" }
  | { kind: "passphrase" }
  | { kind: "edit-link"; version: number }
  | { kind: "view-link"; version: number }
  | { kind: "invalid" };

export interface RoomAccessState {
  protected: boolean;
  links: StoredRoomLinks;
}

export interface RoomCredentialState extends RoomAccessState {
  auth: StoredAuth;
}

export interface AccessDecision {
  canView: boolean;
  role: RoomRole | null;
  grant: SocketGrant | null;
  grantVersion: number | null;
  denial: AccessDenialCode | null;
}

/**
 * Resolve any presented credential (passphrase, edit link, view link) against
 * the room. Shared by WebSocket auth and HTTP Bearer handling.
 */
export const resolveRoomCredential = async (
  room: { auth: StoredAuth; links: StoredRoomLinks },
  rawCredential: string | null | undefined
): Promise<CredentialMatch> => {
  if (rawCredential === null || rawCredential === undefined) {
    return { kind: "none" };
  }
  if (rawCredential.length === 0) {
    return { kind: "invalid" };
  }
  if (
    room.auth.protected &&
    (await verifyPassphrase(rawCredential, room.auth.token))
  ) {
    return { kind: "passphrase" };
  }
  if (
    room.links.edit &&
    (await verifyShareLinkToken(rawCredential, room.links.edit.hash))
  ) {
    return {
      kind: "edit-link",
      version: room.links.counters.edit,
    };
  }
  if (
    room.links.view &&
    (await verifyShareLinkToken(rawCredential, room.links.view.hash))
  ) {
    return {
      kind: "view-link",
      version: room.links.counters.view,
    };
  }
  return { kind: "invalid" };
};

export const roleForGrant = (
  grant: SocketGrant,
  protectedRoom: boolean
): RoomRole => {
  switch (grant) {
    case "owner":
    case "passphrase":
    case "edit-link":
      return "editor";
    case "view-link":
      // Unprotected rooms remain editable by anyone who can view them; a
      // view-link holder on a protected room is a viewer only.
      return protectedRoom ? "viewer" : "editor";
    case "public":
      return protectedRoom ? "viewer" : "editor";
  }
};

const allow = (
  role: RoomRole,
  grant: SocketGrant,
  grantVersion: number | null = null
): AccessDecision => ({
  canView: true,
  role,
  grant,
  grantVersion,
  denial: null,
});

const deny = (denial: AccessDenialCode): AccessDecision => ({
  canView: false,
  role: null,
  grant: null,
  grantVersion: null,
  denial,
});

/**
 * Pure role/access matrix:
 *
 * | room         | viewAccess | credential        | result                   |
 * |--------------|------------|-------------------|--------------------------|
 * | unprotected  | public     | none/wrong/pass   | editor (public)          |
 * | unprotected  | public     | edit link         | editor (edit-link)       |
 * | unprotected  | public     | view link         | editor (view-link)       |
 * | unprotected  | link       | none              | denied LINK_REQUIRED     |
 * | unprotected  | link       | wrong             | denied INVALID_LINK      |
 * | unprotected  | link       | edit/view link    | editor (link grant)      |
 * | unprotected  | link       | passphrase        | n/a (no passphrase)      |
 * | protected    | public     | none/wrong        | viewer (public)          |
 * | protected    | public     | passphrase        | editor (passphrase)      |
 * | protected    | public     | edit link         | editor (edit-link)       |
 * | protected    | public     | view link         | viewer (view-link)       |
 * | protected    | link       | none              | denied LINK_REQUIRED     |
 * | protected    | link       | wrong             | denied INVALID_LINK      |
 * | protected    | link       | passphrase        | editor (passphrase)      |
 * | protected    | link       | edit link         | editor (edit-link)       |
 * | protected    | link       | view link         | viewer (view-link)       |
 */
export const resolveAccess = (
  room: RoomAccessState,
  match: CredentialMatch
): AccessDecision => {
  const invalidDecision = (): AccessDecision =>
    room.links.viewAccess === "link"
      ? deny("INVALID_LINK")
      : allow(room.protected ? "viewer" : "editor", "public");

  switch (match.kind) {
    case "owner":
      // Owners are never locked out: editor in every room state, including
      // protected and link-only rooms.
      return allow("editor", "owner");
    case "none":
      if (room.links.viewAccess === "link") {
        return deny("LINK_REQUIRED");
      }
      return allow(room.protected ? "viewer" : "editor", "public");
    case "invalid":
      return invalidDecision();
    case "passphrase":
      if (!room.protected) {
        return allow("editor", "public");
      }
      return allow("editor", "passphrase");
    case "edit-link":
      if (
        !room.links.edit ||
        match.version !== room.links.counters.edit
      ) {
        return invalidDecision();
      }
      return allow("editor", "edit-link", match.version);
    case "view-link":
      if (
        !room.links.view ||
        match.version !== room.links.counters.view
      ) {
        return invalidDecision();
      }
      return allow(
        room.protected ? "viewer" : "editor",
        "view-link",
        match.version
      );
  }
};

/**
 * A room is fully open when it has no passphrase, public viewing, and no
 * active edit link. Management and auth mutations (create/revoke links,
 * change viewAccess, set/remove passphrase) need no credential only then.
 */
export const requiresEditorCredentialForManagement = (
  room: RoomAccessState
): boolean =>
  room.protected ||
  room.links.viewAccess === "link" ||
  room.links.edit !== null;

/**
 * Shared management/auth-mutation authorization rule: fully open rooms allow
 * anonymous management; otherwise the presented credential must resolve to
 * the editor role under the current room state. In an unprotected room a view
 * link resolves to editor; in a protected room it resolves to viewer only.
 * Missing and invalid credentials never qualify when a credential is required.
 */
export const isManagementAuthorized = (
  room: RoomAccessState,
  match: CredentialMatch
): boolean => {
  if (match.kind === "owner") {
    return true;
  }
  if (!requiresEditorCredentialForManagement(room)) {
    return true;
  }
  if (match.kind === "none" || match.kind === "invalid") {
    return false;
  }
  const decision = resolveAccess(room, match);
  return decision.canView && decision.role === "editor";
};

export const isEditorGrant = (
  grant: SocketGrant,
  protectedRoom = true
): boolean => roleForGrant(grant, protectedRoom) === "editor";
