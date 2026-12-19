import { ACCOUNT_DISPLAY_NAME_MAX_LENGTH } from "../../types/account.schema";
import { timingSafeEqualBytes } from "../auth";
import {
  CLEARED_COOKIE_EXPIRES,
  parseCookieHeader,
  secureCookieAttribute,
} from "./cookies";
import { resolveAppOrigin } from "./email";
import {
  base64UrlToBytes,
  bytesToBase64Url,
  defaultRandomBytes,
  isAccountTokenFormat,
  type RandomBytes,
} from "./tokens";
import { normalizeEmail, validateDisplayNameValue } from "./validation";

export interface GoogleEnv {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_OAUTH_TEST_BASE_URL?: string;
  AUTH_DEV_LINKS?: string;
  APP_ORIGIN?: string;
}

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
}

export const GOOGLE_AUTH_ENDPOINT =
  "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_PROVIDER = "google";
export const GOOGLE_SCOPE = "openid email profile";
export const GOOGLE_CALLBACK_PATH = "/api/auth/google/callback";
export const GOOGLE_ISSUERS: readonly string[] = [
  "https://accounts.google.com",
  "accounts.google.com",
];

export const GOOGLE_OAUTH_STATE_COOKIE = "exr_oauth";
export const GOOGLE_OAUTH_STATE_COOKIE_PATH = "/api/auth/google";
export const GOOGLE_OAUTH_STATE_TTL_SECONDS = 600;
export const GOOGLE_OAUTH_STATE_TTL_MS =
  GOOGLE_OAUTH_STATE_TTL_SECONDS * 1000;

export const GOOGLE_TOKEN_BYTES = 32;
const OAUTH_STATE_KEY_PREFIX = "exr-google-oauth-state:v1:";
const textEncoder = new TextEncoder();

export const GOOGLE_START_IP_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 15 * 60 * 1000,
} as const;

/** Google sign-in needs both the OAuth client id and secret (trimmed). */
export const getGoogleConfig = (env: GoogleEnv): GoogleConfig | null => {
  const clientId = (env.GOOGLE_CLIENT_ID ?? "").trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET ?? "").trim();
  if (clientId.length === 0 || clientSecret.length === 0) {
    return null;
  }
  return { clientId, clientSecret };
};

export const isGoogleConfigured = (env: GoogleEnv): boolean =>
  getGoogleConfig(env) !== null;

export interface GoogleEndpoints {
  authorizationUrl: string;
  tokenUrl: string;
}

const parseGoogleTestBaseUrl = (env: GoogleEnv): string | null => {
  if (env.AUTH_DEV_LINKS !== "1") {
    return null;
  }
  const raw = env.GOOGLE_OAUTH_TEST_BASE_URL?.trim();
  if (!raw) {
    return null;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return raw.replace(/\/+$/, "");
  } catch {
    return null;
  }
};

/**
 * Real Google endpoints by default. Tests can point at a local stub through
 * `GOOGLE_OAUTH_TEST_BASE_URL` only while `AUTH_DEV_LINKS=1` (`/auth` and
 * `/token` under the base URL).
 */
export const resolveGoogleEndpoints = (env: GoogleEnv): GoogleEndpoints => {
  const base = parseGoogleTestBaseUrl(env);
  if (base !== null) {
    return {
      authorizationUrl: `${base}/auth`,
      tokenUrl: `${base}/token`,
    };
  }
  return {
    authorizationUrl: GOOGLE_AUTH_ENDPOINT,
    tokenUrl: GOOGLE_TOKEN_ENDPOINT,
  };
};

export const buildGoogleRedirectUri = (
  env: Pick<GoogleEnv, "APP_ORIGIN">,
  requestUrl: string
): string =>
  `${resolveAppOrigin(env, requestUrl).replace(/\/+$/, "")}${GOOGLE_CALLBACK_PATH}`;

// --- PKCE -------------------------------------------------------------------

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

/** RFC 7636 S256 challenge: base64url(SHA-256(ASCII verifier)). */
export const computePkceChallenge = async (
  codeVerifier: string
): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(codeVerifier) as BufferSource
  );
  return bytesToBase64Url(new Uint8Array(digest));
};

export const generatePkcePair = async (
  randomBytes: RandomBytes = defaultRandomBytes
): Promise<PkcePair> => {
  const codeVerifier = bytesToBase64Url(randomBytes(GOOGLE_TOKEN_BYTES));
  return {
    codeVerifier,
    codeChallenge: await computePkceChallenge(codeVerifier),
  };
};

/** 32 random bytes as 43 base64url chars (same shape as account tokens). */
export const generateOAuthState = (
  randomBytes: RandomBytes = defaultRandomBytes
): string => bytesToBase64Url(randomBytes(GOOGLE_TOKEN_BYTES));

export const buildGoogleAuthorizationUrl = (params: {
  endpoints: GoogleEndpoints;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string => {
  const url = new URL(params.endpoints.authorizationUrl);
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_SCOPE);
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  return url.toString();
};

// --- signed state cookie ----------------------------------------------------

export interface OAuthStatePayload {
  state: string;
  codeVerifier: string;
  next: string;
  /** Expiry as epoch milliseconds. */
  exp: number;
}

const importOAuthStateKey = (clientSecret: string): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    "raw",
    textEncoder.encode(`${OAUTH_STATE_KEY_PREFIX}${clientSecret}`) as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

const signOAuthStatePayload = async (
  encodedPayload: string,
  clientSecret: string
): Promise<string> => {
  const key = await importOAuthStateKey(clientSecret);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    textEncoder.encode(encodedPayload) as BufferSource
  );
  return bytesToBase64Url(new Uint8Array(signature));
};

/**
 * HttpOnly cookie value: `base64url(JSON payload).base64url(HMAC-SHA256)`,
 * keyed with a domain-separated key derived from GOOGLE_CLIENT_SECRET. No
 * server-side OAuth state table is needed.
 */
export const signOAuthState = async (
  payload: OAuthStatePayload,
  clientSecret: string
): Promise<string> => {
  const encodedPayload = bytesToBase64Url(
    textEncoder.encode(JSON.stringify(payload))
  );
  const signature = await signOAuthStatePayload(encodedPayload, clientSecret);
  return `${encodedPayload}.${signature}`;
};

export const verifyOAuthState = async (
  value: unknown,
  clientSecret: string,
  nowMs: number
): Promise<OAuthStatePayload | null> => {
  if (typeof value !== "string" || value.length > 4096) {
    return null;
  }
  const parts = value.split(".");
  if (parts.length !== 2) {
    return null;
  }
  const [encodedPayload, encodedSignature] = parts;
  const actualSignature = base64UrlToBytes(encodedSignature);
  const payloadBytes = base64UrlToBytes(encodedPayload);
  if (
    encodedPayload.length === 0 ||
    !actualSignature ||
    !payloadBytes
  ) {
    return null;
  }
  const expectedSignature = base64UrlToBytes(
    await signOAuthStatePayload(encodedPayload, clientSecret)
  );
  if (
    !expectedSignature ||
    !timingSafeEqualBytes(actualSignature, expectedSignature)
  ) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(payloadBytes)
    ) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Partial<OAuthStatePayload>;
  if (
    !isAccountTokenFormat(record.state) ||
    !isAccountTokenFormat(record.codeVerifier) ||
    typeof record.next !== "string" ||
    record.next.length === 0 ||
    record.next.length > 2048 ||
    typeof record.exp !== "number" ||
    !Number.isFinite(record.exp) ||
    record.exp <= nowMs
  ) {
    return null;
  }
  return {
    state: record.state,
    codeVerifier: record.codeVerifier,
    next: record.next,
    exp: record.exp,
  };
};

export const buildOAuthStateCookie = (
  value: string,
  requestUrl: string | URL
): string =>
  `${GOOGLE_OAUTH_STATE_COOKIE}=${value}; Path=${GOOGLE_OAUTH_STATE_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${GOOGLE_OAUTH_STATE_TTL_SECONDS}${secureCookieAttribute(requestUrl)}`;

export const buildClearOAuthStateCookie = (
  requestUrl: string | URL
): string =>
  `${GOOGLE_OAUTH_STATE_COOKIE}=; Path=${GOOGLE_OAUTH_STATE_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=0; Expires=${CLEARED_COOKIE_EXPIRES}${secureCookieAttribute(requestUrl)}`;

export const parseOAuthStateCookie = (
  cookieHeader: string | null | undefined
): string | null =>
  parseCookieHeader(cookieHeader, GOOGLE_OAUTH_STATE_COOKIE);

/** Constant-time comparison for fixed-format 43-char OAuth state tokens. */
export const matchesOAuthState = (
  expected: string,
  actual: unknown
): boolean => {
  if (
    !isAccountTokenFormat(expected) ||
    !isAccountTokenFormat(actual)
  ) {
    return false;
  }
  return timingSafeEqualBytes(
    textEncoder.encode(expected),
    textEncoder.encode(actual)
  );
};

// --- token exchange and id_token validation ---------------------------------

export type GoogleFetch = (
  input: string,
  init?: RequestInit
) => Promise<Response>;

export type GoogleTokenExchangeResult =
  | { ok: true; idToken: string }
  | {
      ok: false;
      reason: "http" | "network" | "invalid_response";
      status: number | null;
    };

export const exchangeGoogleAuthorizationCode = async (params: {
  endpoints: GoogleEndpoints;
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  codeVerifier: string;
  fetchImpl?: GoogleFetch;
}): Promise<GoogleTokenExchangeResult> => {
  const fetchImpl = params.fetchImpl ?? fetch;
  const body = new URLSearchParams();
  body.set("code", params.code);
  body.set("client_id", params.clientId);
  body.set("client_secret", params.clientSecret);
  body.set("redirect_uri", params.redirectUri);
  body.set("grant_type", "authorization_code");
  body.set("code_verifier", params.codeVerifier);

  let response: Response;
  try {
    response = await fetchImpl(params.endpoints.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: body.toString(),
    });
  } catch {
    return { ok: false, reason: "network", status: null };
  }
  if (!response.ok) {
    try {
      await response.body?.cancel();
    } catch {
      // Ignore body cleanup failures.
    }
    return { ok: false, reason: "http", status: response.status };
  }
  let parsed: unknown;
  try {
    parsed = (await response.json()) as unknown;
  } catch {
    return { ok: false, reason: "invalid_response", status: response.status };
  }
  const idToken =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as { id_token?: unknown }).id_token
      : undefined;
  if (typeof idToken !== "string" || idToken.length === 0) {
    return { ok: false, reason: "invalid_response", status: response.status };
  }
  return { ok: true, idToken };
};

/**
 * Decode the payload of a JWT-shaped id_token without verifying its
 * signature. Google returns id_tokens directly from its TLS token endpoint,
 * so callers still validate issuer, audience, expiry, and email claims.
 */
export const decodeGoogleIdTokenPayload = (
  idToken: string
): unknown | null => {
  if (typeof idToken !== "string") {
    return null;
  }
  const parts = idToken.split(".");
  if (parts.length !== 3 || parts[0].length === 0 || parts[1].length === 0) {
    return null;
  }
  const payloadBytes = base64UrlToBytes(parts[1]);
  if (!payloadBytes) {
    return null;
  }
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      payloadBytes
    );
    return JSON.parse(decoded) as unknown;
  } catch {
    return null;
  }
};

/** Trim and length-cap the Google `name` claim using the display-name rules. */
export const normalizeGoogleDisplayName = (value: unknown): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const capped =
    trimmed.length > ACCOUNT_DISPLAY_NAME_MAX_LENGTH
      ? trimmed.slice(0, ACCOUNT_DISPLAY_NAME_MAX_LENGTH)
      : trimmed;
  const validation = validateDisplayNameValue(capped);
  return validation.ok ? validation.displayName : null;
};

export interface GoogleIdentityClaims {
  subject: string;
  email: string;
  displayName: string | null;
}

export type GoogleIdTokenFailureReason =
  | "malformed"
  | "issuer"
  | "audience"
  | "expired"
  | "email_unverified"
  | "email"
  | "subject";

export type GoogleIdTokenValidationResult =
  | { ok: true; claims: GoogleIdentityClaims }
  | { ok: false; reason: GoogleIdTokenFailureReason };

export const validateGoogleIdTokenClaims = (
  payload: unknown,
  options: { clientId: string; nowMs?: number }
): GoogleIdTokenValidationResult => {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return { ok: false, reason: "malformed" };
  }
  const record = payload as Record<string, unknown>;
  if (
    typeof record.iss !== "string" ||
    !GOOGLE_ISSUERS.includes(record.iss)
  ) {
    return { ok: false, reason: "issuer" };
  }
  if (record.aud !== options.clientId) {
    return { ok: false, reason: "audience" };
  }
  const exp = record.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp)) {
    return { ok: false, reason: "malformed" };
  }
  const nowMs = options.nowMs ?? Date.now();
  if (exp * 1000 <= nowMs) {
    return { ok: false, reason: "expired" };
  }
  if (record.email_verified !== true) {
    return { ok: false, reason: "email_unverified" };
  }
  const email = normalizeEmail(record.email);
  if (email === null) {
    return { ok: false, reason: "email" };
  }
  const subject = record.sub;
  if (
    typeof subject !== "string" ||
    subject.trim().length === 0 ||
    subject.length > 255
  ) {
    return { ok: false, reason: "subject" };
  }
  return {
    ok: true,
    claims: {
      subject,
      email,
      displayName: normalizeGoogleDisplayName(record.name),
    },
  };
};

export const verifyGoogleIdToken = (
  idToken: string,
  options: { clientId: string; nowMs?: number }
): GoogleIdTokenValidationResult => {
  const payload = decodeGoogleIdTokenPayload(idToken);
  if (payload === null) {
    return { ok: false, reason: "malformed" };
  }
  return validateGoogleIdTokenClaims(payload, options);
};
