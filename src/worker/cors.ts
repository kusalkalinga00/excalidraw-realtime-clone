export interface AllowedOrigins {
  /** True when the allow-list contains `*` (allow any origin). */
  readonly allowAny: boolean;
  /** Normalized exact origins (scheme + host + optional non-default port). */
  readonly origins: ReadonlySet<string>;
}

const CORS_METHODS = "GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS";
const CORS_ALLOW_HEADERS =
  "Authorization, Content-Type, X-File-Created, X-File-Version, X-Comment-Key";
const CORS_MAX_AGE = "86400";

/**
 * Normalize an origin string to `scheme://host[:port]` (lowercased host,
 * default port dropped). Returns `null` for anything that is not a plain
 * http/https origin, including the literal `"null"`.
 */
const normalizeOrigin = (value: string): string | null => {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed === "null") {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return null;
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    return null;
  }
  if (parsed.pathname !== "/" && parsed.pathname !== "") {
    return null;
  }
  return parsed.origin;
};

/**
 * Parse a comma-separated `ALLOWED_ORIGINS` value. Whitespace is trimmed,
 * empty and invalid entries are ignored, trailing slashes are stripped, and
 * entries are normalized to exact `scheme://host[:port]` origins. A `*` entry
 * enables allowing any origin.
 */
export const parseAllowedOrigins = (value?: string): AllowedOrigins => {
  const origins = new Set<string>();
  let allowAny = false;
  if (typeof value !== "string") {
    return { allowAny, origins };
  }
  for (const rawEntry of value.split(",")) {
    const entry = rawEntry.trim().replace(/\/+$/, "");
    if (entry.length === 0) {
      continue;
    }
    if (entry === "*") {
      allowAny = true;
      continue;
    }
    const normalized = normalizeOrigin(entry);
    if (normalized !== null) {
      origins.add(normalized);
    }
  }
  return { allowAny, origins };
};

/**
 * Decide whether a request with the given `Origin` header (or none when
 * `undefined`) may access `requestUrl`. Requests without an `Origin` header
 * and same-origin requests are always allowed. `Origin: null` is only allowed
 * when the allow-list is `*`.
 */
export const isOriginAllowed = (
  origin: string | undefined,
  requestUrl: string,
  allowed: AllowedOrigins
): boolean => {
  if (origin === undefined) {
    return true;
  }
  if (allowed.allowAny) {
    return true;
  }
  const normalized = normalizeOrigin(origin);
  if (normalized === null) {
    return false;
  }
  let requestOrigin: string;
  try {
    requestOrigin = new URL(requestUrl).origin;
  } catch {
    return false;
  }
  if (normalized === requestOrigin) {
    return true;
  }
  return allowed.origins.has(normalized);
};

/**
 * Build the CORS response headers for a request. Returns an empty object when
 * the origin is disallowed or when the request has no `Origin` header and the
 * allow-list is not `*`. Allowed origins are echoed with `Vary: Origin`.
 */
export const buildCorsHeaders = (
  origin: string | undefined,
  requestUrl: string,
  allowed: AllowedOrigins
): Record<string, string> => {
  if (!isOriginAllowed(origin, requestUrl, allowed)) {
    return {};
  }
  if (origin === undefined) {
    if (!allowed.allowAny) {
      return {};
    }
    return {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": CORS_METHODS,
      "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
      "Access-Control-Max-Age": CORS_MAX_AGE,
    };
  }
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": CORS_METHODS,
    "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
    "Access-Control-Max-Age": CORS_MAX_AGE,
    Vary: "Origin",
  };
};
