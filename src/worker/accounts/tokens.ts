import { GENERATED_ROOM_ID_LENGTH } from "../../types/account.schema";
import { timingSafeEqualBytes } from "../auth";

export const ACCOUNT_TOKEN_BYTES = 32;
export const ACCOUNT_TOKEN_LENGTH = 43;
const ACCOUNT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const ROOM_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export type RandomBytes = (length: number) => Uint8Array;

export const defaultRandomBytes: RandomBytes = (length) =>
  crypto.getRandomValues(new Uint8Array(length));

export const bytesToBase64Url = (bytes: Uint8Array): string => {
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

/** Generate a 32-byte random token encoded as 43 base64url characters. */
export const generateAccountToken = (
  randomBytes: RandomBytes = defaultRandomBytes
): string => bytesToBase64Url(randomBytes(ACCOUNT_TOKEN_BYTES));

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

/** Decode an unpadded base64url string; null when malformed. */
export const base64UrlToBytes = (value: string): Uint8Array | null => {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    !BASE64URL_PATTERN.test(value)
  ) {
    return null;
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = normalized.length % 4;
  if (remainder === 1) {
    return null;
  }
  const padded =
    remainder === 0 ? normalized : normalized + "=".repeat(4 - remainder);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
};

export const isAccountTokenFormat = (value: unknown): value is string =>
  typeof value === "string" && ACCOUNT_TOKEN_PATTERN.test(value);

/** SHA-256 hex digest of a token. Only this hash is ever stored. */
export const hashAccountToken = async (token: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token) as BufferSource
  );
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
};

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

/** Constant-time comparison of a token against a stored SHA-256 hex hash. */
export const verifyAccountTokenHash = async (
  token: string,
  storedHash: string
): Promise<boolean> => {
  if (typeof token !== "string" || typeof storedHash !== "string") {
    return false;
  }
  const actualHex = await hashAccountToken(token);
  const actual = hexToBytes(actualHex);
  const expected = hexToBytes(storedHash);
  if (!actual || !expected) {
    return false;
  }
  return timingSafeEqualBytes(actual, expected);
};

/** Opaque user id (`usr_` + 22 base64url chars from 16 random bytes). */
export const generateUserId = (
  randomBytes: RandomBytes = defaultRandomBytes
): string => `usr_${bytesToBase64Url(randomBytes(16))}`;

/**
 * Generate a 12-character alphanumeric room id. Rejection sampling keeps the
 * character distribution uniform (bytes >= 248 are discarded).
 */
export const generateRoomId = (
  randomBytes: RandomBytes = defaultRandomBytes
): string => {
  let id = "";
  while (id.length < GENERATED_ROOM_ID_LENGTH) {
    const bytes = randomBytes(16);
    for (const byte of bytes) {
      if (byte >= 248) {
        continue;
      }
      id += ROOM_ALPHABET[byte % ROOM_ALPHABET.length];
      if (id.length === GENERATED_ROOM_ID_LENGTH) {
        break;
      }
    }
  }
  return id;
};
