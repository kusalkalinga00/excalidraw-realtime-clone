import { describe, expect, test } from "bun:test";
import {
  AUTH_KEY_BYTES,
  AUTH_SALT_BYTES,
  AUTH_STORAGE_KEY,
  createDefaultAuthState,
  createTokenRecord,
  derivePassphraseHash,
  isMalformedPassphraseInput,
  isValidTokenRecord,
  loadAuthFromStorage,
  parseBearerToken,
  PBKDF2_ALGORITHM,
  PBKDF2_ITERATIONS,
  sanitizeAuthRecord,
  timingSafeEqualBytes,
  validateNewPassphrase,
  verifyPassphrase,
  withProtectedPassphrase,
  withoutPassphrase,
} from "../../src/worker/auth";
import {
  PASSPHRASE_MAX_LENGTH,
  PASSPHRASE_MIN_LENGTH,
} from "../../src/types/event.schema";

const decodeBase64 = (value: string): Uint8Array =>
  new Uint8Array(Buffer.from(value, "base64"));

describe("passphrase validation", () => {
  test("accepts and trims valid passphrases", () => {
    const result = validateNewPassphrase("  correct horse battery staple  ");
    expect(result).toEqual({ ok: true, value: "correct horse battery staple" });
  });

  test("rejects wrong types, empty/whitespace, short, long, and controls", () => {
    for (const value of [
      undefined,
      null,
      123,
      {},
      "",
      "        ",
      "short",
      "a".repeat(PASSPHRASE_MAX_LENGTH + 1),
      "good-pass\nword",
      "good-pass\u0000word",
      "good-pass\u007fword",
    ]) {
      const result = validateNewPassphrase(value);
      expect(result.ok).toBe(false);
    }
    const min = validateNewPassphrase("a".repeat(PASSPHRASE_MIN_LENGTH));
    expect(min.ok).toBe(true);
    const max = validateNewPassphrase("a".repeat(PASSPHRASE_MAX_LENGTH));
    expect(max.ok).toBe(true);
  });

  test("flags malformed auth input without rejecting ordinary wrong passphrases", () => {
    expect(isMalformedPassphraseInput("")).toBe(true);
    expect(isMalformedPassphraseInput("   ")).toBe(true);
    expect(isMalformedPassphraseInput("a".repeat(PASSPHRASE_MAX_LENGTH + 1))).toBe(
      true
    );
    expect(isMalformedPassphraseInput("bad\npass")).toBe(true);
    expect(isMalformedPassphraseInput("wrong")).toBe(false);
    expect(isMalformedPassphraseInput("valid passphrase")).toBe(false);
  });
});

describe("passphrase hashing and verification", () => {
  test("hashes with PBKDF2-SHA256 by default and verifies matches", async () => {
    expect(PBKDF2_ITERATIONS).toBe(100_000);
    const token = await createTokenRecord("my secret phrase");
    expect(token.algorithm).toBe(PBKDF2_ALGORITHM);
    expect(token.iterations).toBe(100_000);
    expect(decodeBase64(token.salt).length).toBe(AUTH_SALT_BYTES);
    expect(decodeBase64(token.hash).length).toBe(AUTH_KEY_BYTES);
    expect(isValidTokenRecord(token)).toBe(true);

    expect(await verifyPassphrase("my secret phrase", token)).toBe(true);
    expect(await verifyPassphrase("  my secret phrase  ", token)).toBe(true);
    expect(await verifyPassphrase("wrong passphrase", token)).toBe(false);
    expect(await verifyPassphrase("", token)).toBe(false);
    expect(await verifyPassphrase("my secret phrase", undefined)).toBe(false);
  });

  test("uses a fresh salt per record and deterministic derivation per salt", async () => {
    const a = await createTokenRecord("same passphrase", 1000);
    const b = await createTokenRecord("same passphrase", 1000);
    expect(a.salt).not.toBe(b.salt);
    expect(a.hash).not.toBe(b.hash);
    const again = await derivePassphraseHash("same passphrase", a.salt, 1000);
    expect(again).toBe(a.hash);
  });

  test("rejects malformed token records", async () => {
    const token = await createTokenRecord("my secret phrase", 1000);
    expect(isValidTokenRecord(null)).toBe(false);
    expect(
      isValidTokenRecord({ ...token, algorithm: "PBKDF2-SHA1" })
    ).toBe(false);
    expect(isValidTokenRecord({ ...token, iterations: 0 })).toBe(false);
    expect(isValidTokenRecord({ ...token, iterations: 1.5 })).toBe(false);
    expect(isValidTokenRecord({ ...token, salt: "not base64!!" })).toBe(false);
    expect(isValidTokenRecord({ ...token, salt: "AAAA" })).toBe(false);
    expect(isValidTokenRecord({ ...token, hash: "AAAA" })).toBe(false);
    expect(
      await verifyPassphrase("my secret phrase", {
        ...token,
        hash: "not base64!!",
      })
    ).toBe(false);
  });

  test("constant-time byte comparison handles equal and different inputs", () => {
    expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(timingSafeEqualBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false);
    expect(timingSafeEqualBytes(new Uint8Array([]), new Uint8Array([]))).toBe(true);
  });
});

describe("auth persistence and transitions", () => {
  test("defaults to unprotected authVersion 0 and loads stored records", async () => {
    expect(createDefaultAuthState()).toEqual({
      protected: false,
      authVersion: 0,
      updatedAt: 0,
    });
    const emptyStorage = {
      get: async <T,>() => undefined as T | undefined,
    };
    expect(await loadAuthFromStorage(emptyStorage)).toEqual(
      createDefaultAuthState()
    );

    const token = await createTokenRecord("stored passphrase", 1000);
    const stored = {
      protected: true,
      authVersion: 4,
      token,
      updatedAt: 12345,
    };
    const storage = {
      get: async <T,>(key: string) =>
        (key === AUTH_STORAGE_KEY ? stored : undefined) as T | undefined,
    };
    expect(await loadAuthFromStorage(storage)).toEqual(stored);
  });

  test("sanitizes corrupt auth records", () => {
    expect(sanitizeAuthRecord(null)).toEqual(createDefaultAuthState());
    expect(sanitizeAuthRecord({ protected: true })).toEqual({
      protected: false,
      authVersion: 0,
      updatedAt: 0,
    });
    expect(
      sanitizeAuthRecord({
        protected: true,
        authVersion: -1,
        token: "bad",
        updatedAt: "now",
      })
    ).toEqual({ protected: false, authVersion: 0, updatedAt: 0 });
    expect(
      sanitizeAuthRecord({
        protected: false,
        authVersion: 2.5,
        token: "ignored",
        updatedAt: 10,
      })
    ).toEqual({ protected: false, authVersion: 0, updatedAt: 10 });
    expect(
      sanitizeAuthRecord({
        protected: false,
        authVersion: 2,
        updatedAt: 10,
      })
    ).toEqual({ protected: false, authVersion: 2, updatedAt: 10 });
  });

  test("increments authVersion on set/change/remove and clears token", async () => {
    const token = await createTokenRecord("first passphrase", 1000);
    let auth = createDefaultAuthState();
    const set = withProtectedPassphrase(auth, token, 100);
    expect(set).toEqual({
      protected: true,
      authVersion: 1,
      token,
      updatedAt: 100,
    });
    expect(auth.authVersion).toBe(0);

    const changed = withProtectedPassphrase(set, token, 200);
    expect(changed.protected).toBe(true);
    expect(changed.authVersion).toBe(2);
    expect(changed.updatedAt).toBe(200);

    auth = withoutPassphrase(changed, 300);
    expect(auth).toEqual({
      protected: false,
      authVersion: 3,
      updatedAt: 300,
    });
    expect("token" in auth).toBe(false);
  });

  test("parses Authorization Bearer headers safely", () => {
    expect(parseBearerToken("Bearer secret123")).toBe("secret123");
    expect(parseBearerToken("bearer   secret with spaces  ")).toBe(
      "secret with spaces"
    );
    expect(parseBearerToken("Secret123")).toBeNull();
    expect(parseBearerToken("Bearer ")).toBeNull();
    expect(parseBearerToken(null)).toBeNull();
    expect(parseBearerToken(undefined)).toBeNull();
  });
});
