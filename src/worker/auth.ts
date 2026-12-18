import {
  PASSPHRASE_MAX_LENGTH,
  PASSPHRASE_MIN_LENGTH,
} from "../types/event.schema";

export const AUTH_STORAGE_KEY = "auth";
export const PBKDF2_ALGORITHM = "PBKDF2-SHA256";
export const PBKDF2_ITERATIONS = 100_000;
export const AUTH_SALT_BYTES = 16;
export const AUTH_KEY_BYTES = 32;
export const MAX_PBKDF2_ITERATIONS = 10_000_000;

export interface AuthTokenRecord {
  algorithm: "PBKDF2-SHA256";
  iterations: number;
  salt: string;
  hash: string;
}

export interface StoredAuth {
  protected: boolean;
  authVersion: number;
  token?: AuthTokenRecord;
  updatedAt: number;
}

export interface AuthStorageReader {
  get<T = unknown>(key: string): Promise<T | undefined>;
}

export type PassphraseValidationResult =
  | { ok: true; value: string }
  | { ok: false; message: string };

const textEncoder = new TextEncoder();

const hasControlChar = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
};

const base64ToBytes = (value: string): Uint8Array | null => {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
};

export const createDefaultAuthState = (): StoredAuth => ({
  protected: false,
  authVersion: 0,
  updatedAt: 0,
});

/** Validate a new room passphrase and return the trimmed value to store. */
export const validateNewPassphrase = (
  value: unknown
): PassphraseValidationResult => {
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

/** Empty, oversized, or control-containing tokens are malformed input. */
export const isMalformedPassphraseInput = (value: string): boolean => {
  const trimmed = value.trim();
  return (
    trimmed.length === 0 ||
    trimmed.length > PASSPHRASE_MAX_LENGTH ||
    hasControlChar(trimmed)
  );
};

const derivePassphraseBytes = async (
  passphrase: string,
  salt: Uint8Array,
  iterations: number
): Promise<Uint8Array> => {
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: salt as BufferSource,
      iterations,
    },
    key,
    AUTH_KEY_BYTES * 8
  );
  return new Uint8Array(bits);
};

export const derivePassphraseHash = async (
  passphrase: string,
  saltBase64: string,
  iterations = PBKDF2_ITERATIONS
): Promise<string> => {
  const salt = base64ToBytes(saltBase64);
  if (!salt) {
    throw new Error("Invalid salt encoding");
  }
  const derived = await derivePassphraseBytes(passphrase, salt, iterations);
  return bytesToBase64(derived);
};

export const createTokenRecord = async (
  passphrase: string,
  iterations = PBKDF2_ITERATIONS
): Promise<AuthTokenRecord> => {
  const salt = crypto.getRandomValues(new Uint8Array(AUTH_SALT_BYTES));
  const saltBase64 = bytesToBase64(salt);
  const derived = await derivePassphraseBytes(passphrase, salt, iterations);
  return {
    algorithm: PBKDF2_ALGORITHM,
    iterations,
    salt: saltBase64,
    hash: bytesToBase64(derived),
  };
};

/**
 * Constant-time byte comparison using the Workers timingSafeEqual primitive
 * when present, otherwise a constant-time XOR accumulation fallback.
 */
export const timingSafeEqualBytes = (
  a: Uint8Array,
  b: Uint8Array
): boolean => {
  if (a.length !== b.length) {
    return false;
  }
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (left: BufferSource, right: BufferSource) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    try {
      return subtle.timingSafeEqual(a, b);
    } catch {
      // Fall through to the portable constant-time comparison.
    }
  }
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a[index] ^ b[index];
  }
  return diff === 0;
};

export const isValidTokenRecord = (
  value: unknown
): value is AuthTokenRecord => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<AuthTokenRecord>;
  if (candidate.algorithm !== PBKDF2_ALGORITHM) {
    return false;
  }
  if (
    typeof candidate.iterations !== "number" ||
    !Number.isInteger(candidate.iterations) ||
    candidate.iterations <= 0 ||
    candidate.iterations > MAX_PBKDF2_ITERATIONS
  ) {
    return false;
  }
  if (typeof candidate.salt !== "string" || typeof candidate.hash !== "string") {
    return false;
  }
  const salt = base64ToBytes(candidate.salt);
  const hash = base64ToBytes(candidate.hash);
  return (
    salt !== null &&
    salt.length === AUTH_SALT_BYTES &&
    hash !== null &&
    hash.length === AUTH_KEY_BYTES
  );
};

export const verifyPassphrase = async (
  passphrase: string,
  token: AuthTokenRecord | undefined
): Promise<boolean> => {
  if (!isValidTokenRecord(token)) {
    return false;
  }
  const trimmed = passphrase.trim();
  if (trimmed.length === 0) {
    return false;
  }
  const salt = base64ToBytes(token.salt);
  const expected = base64ToBytes(token.hash);
  if (!salt || !expected) {
    return false;
  }
  try {
    const actual = await derivePassphraseBytes(
      trimmed,
      salt,
      token.iterations
    );
    return timingSafeEqualBytes(actual, expected);
  } catch {
    return false;
  }
};

export const sanitizeAuthRecord = (value: unknown): StoredAuth => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return createDefaultAuthState();
  }
  const record = value as Partial<StoredAuth>;
  const authVersion =
    typeof record.authVersion === "number" &&
    Number.isInteger(record.authVersion) &&
    record.authVersion >= 0
      ? record.authVersion
      : 0;
  const updatedAt =
    typeof record.updatedAt === "number" &&
    Number.isFinite(record.updatedAt) &&
    record.updatedAt >= 0
      ? record.updatedAt
      : 0;
  const isProtected =
    record.protected === true && isValidTokenRecord(record.token);
  if (!isProtected) {
    return { protected: false, authVersion, updatedAt };
  }
  return {
    protected: true,
    authVersion,
    token: record.token as AuthTokenRecord,
    updatedAt,
  };
};

export const loadAuthFromStorage = async (
  storage: AuthStorageReader
): Promise<StoredAuth> => {
  const stored = await storage.get<unknown>(AUTH_STORAGE_KEY);
  return sanitizeAuthRecord(stored);
};

export const withProtectedPassphrase = (
  current: StoredAuth,
  token: AuthTokenRecord,
  nowMs: number
): StoredAuth => ({
  protected: true,
  authVersion: current.authVersion + 1,
  token,
  updatedAt: nowMs,
});

export const withoutPassphrase = (
  current: StoredAuth,
  nowMs: number
): StoredAuth => ({
  protected: false,
  authVersion: current.authVersion + 1,
  updatedAt: nowMs,
});

export const parseBearerToken = (
  header: string | null | undefined
): string | null => {
  if (typeof header !== "string") {
    return null;
  }
  const match = /^Bearer[ \t]+(.+)$/i.exec(header.trim());
  if (!match) {
    return null;
  }
  const token = match[1].trim();
  return token.length > 0 ? token : null;
};
