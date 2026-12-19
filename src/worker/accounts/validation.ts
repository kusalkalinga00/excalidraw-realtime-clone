import {
  ACCOUNT_DISPLAY_NAME_MAX_LENGTH,
  DEFAULT_LOGIN_NEXT_PATH,
} from "../../types/account.schema";
import { validateRoomId } from "../room-id";
import { validateRoomName } from "../room-meta";

const EMAIL_LOCAL_PATTERN = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_LABEL_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const MAX_NEXT_PATH_LENGTH = 2048;
const SAFE_URL_BASE = "https://same-origin.invalid";

const hasControlChar = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
};

/**
 * Trim and lowercase an email address, returning null when it is not a
 * plausible deliverable address. Keeps validation pragmatic (no lookup).
 */
export const normalizeEmail = (value: unknown): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  if (hasControlChar(value)) {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized.length === 0 || normalized.length > 254) {
    return null;
  }
  const atIndex = normalized.indexOf("@");
  if (atIndex <= 0 || atIndex !== normalized.lastIndexOf("@")) {
    return null;
  }
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  if (
    local.length > 64 ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    !EMAIL_LOCAL_PATTERN.test(local)
  ) {
    return null;
  }
  if (domain.length === 0 || domain.length > 253) {
    return null;
  }
  const labels = domain.split(".");
  if (labels.length < 2) {
    return null;
  }
  for (const label of labels) {
    if (!DOMAIN_LABEL_PATTERN.test(label)) {
      return null;
    }
  }
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || /^[0-9]+$/.test(tld)) {
    return null;
  }
  return normalized;
};

export const isValidEmail = (value: unknown): value is string =>
  normalizeEmail(value) !== null;

/**
 * A `next` redirect target must be a same-origin path starting with a single
 * "/": no scheme, protocol-relative "//host", backslash, control characters,
 * or URL-normalization surprises.
 */
export const isValidNextPath = (value: unknown): value is string => {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_NEXT_PATH_LENGTH
  ) {
    return false;
  }
  if (!value.startsWith("/") || value.startsWith("//")) {
    return false;
  }
  if (value.includes("\\") || hasControlChar(value)) {
    return false;
  }
  try {
    const parsed = new URL(value, SAFE_URL_BASE);
    return (
      parsed.origin === SAFE_URL_BASE &&
      parsed.username === "" &&
      parsed.password === "" &&
      parsed.pathname.startsWith("/") &&
      `${parsed.pathname}${parsed.search}${parsed.hash}` === value
    );
  } catch {
    return false;
  }
};

export const sanitizeNextPath = (
  value: unknown,
  fallback: string = DEFAULT_LOGIN_NEXT_PATH
): string => (isValidNextPath(value) ? value : fallback);

export type DisplayNameValidationResult =
  | { ok: true; displayName: string | null }
  | { ok: false; message: string };

/** Reuse the display-name rules (trim, control chars rejected, max 64 chars). */
export const validateDisplayNameValue = (
  value: unknown
): DisplayNameValidationResult => {
  if (value === null) {
    return { ok: true, displayName: null };
  }
  if (typeof value !== "string") {
    return { ok: false, message: "displayName must be a string or null" };
  }
  if (hasControlChar(value)) {
    return {
      ok: false,
      message: "Display name cannot contain control characters",
    };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: true, displayName: null };
  }
  if (trimmed.length > ACCOUNT_DISPLAY_NAME_MAX_LENGTH) {
    return {
      ok: false,
      message: `Display name must be ${ACCOUNT_DISPLAY_NAME_MAX_LENGTH} characters or fewer`,
    };
  }
  return { ok: true, displayName: trimmed };
};

export type MagicLinkBodyValidation =
  | { ok: true; email: string; next: string }
  | {
      ok: false;
      code: "INVALID_BODY" | "INVALID_EMAIL";
      message: string;
    };

export const validateMagicLinkRequestBody = (
  body: unknown
): MagicLinkBodyValidation => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return {
      ok: false,
      code: "INVALID_BODY",
      message: "Request body must be a JSON object with an email string",
    };
  }
  const record = body as { email?: unknown; next?: unknown };
  if (typeof record.email !== "string") {
    return {
      ok: false,
      code: "INVALID_EMAIL",
      message: "A valid email address is required",
    };
  }
  const email = normalizeEmail(record.email);
  if (email === null) {
    return {
      ok: false,
      code: "INVALID_EMAIL",
      message: "A valid email address is required",
    };
  }
  let next = DEFAULT_LOGIN_NEXT_PATH;
  if (record.next !== undefined) {
    if (!isValidNextPath(record.next)) {
      return {
        ok: false,
        code: "INVALID_BODY",
        message: 'next must be a same-origin path starting with "/"',
      };
    }
    next = record.next;
  }
  return { ok: true, email, next };
};

export type UpdateMeBodyValidation =
  | { ok: true; displayName: string | null }
  | { ok: false; message: string };

export const validateUpdateMeBody = (
  body: unknown
): UpdateMeBodyValidation => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return {
      ok: false,
      message: "Request body must be a JSON object with displayName",
    };
  }
  if (!("displayName" in body)) {
    return {
      ok: false,
      message: "Request body must include displayName",
    };
  }
  const result = validateDisplayNameValue(
    (body as { displayName?: unknown }).displayName
  );
  if (!result.ok) {
    return { ok: false, message: result.message };
  }
  return { ok: true, displayName: result.displayName };
};

export type CreateRoomBodyValidation =
  | {
      ok: true;
      roomId: string | null;
      nameProvided: boolean;
      name: string | null;
    }
  | {
      ok: false;
      code: "INVALID_ROOM_ID" | "INVALID_BODY";
      message: string;
    };

export const validateCreateRoomRequestBody = (
  body: unknown
): CreateRoomBodyValidation => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return {
      ok: false,
      code: "INVALID_BODY",
      message: "Request body must be a JSON object",
    };
  }
  const record = body as { roomId?: unknown; name?: unknown };
  let roomId: string | null = null;
  if (record.roomId !== undefined) {
    if (typeof record.roomId !== "string") {
      return {
        ok: false,
        code: "INVALID_ROOM_ID",
        message: "Room id must be a string",
      };
    }
    const valid = validateRoomId(record.roomId);
    if (!valid.ok) {
      return { ok: false, code: "INVALID_ROOM_ID", message: valid.error };
    }
    roomId = valid.roomId;
  }
  let nameProvided = false;
  let name: string | null = null;
  if (record.name !== undefined) {
    nameProvided = true;
    const valid = validateRoomName(record.name);
    if (!valid.ok) {
      return { ok: false, code: "INVALID_BODY", message: valid.message };
    }
    name = valid.name;
  }
  return { ok: true, roomId, nameProvided, name };
};

export type PinRoomBodyValidation =
  | { ok: true; pinned: boolean }
  | { ok: false; message: string };

export const validatePinRoomBody = (
  body: unknown
): PinRoomBodyValidation => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return {
      ok: false,
      message: "Request body must be a JSON object with a pinned boolean",
    };
  }
  const pinned = (body as { pinned?: unknown }).pinned;
  if (typeof pinned !== "boolean") {
    return {
      ok: false,
      message: "Request body must be a JSON object with a pinned boolean",
    };
  }
  return { ok: true, pinned };
};
