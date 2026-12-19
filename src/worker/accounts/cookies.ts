import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
} from "../../types/account.schema";
import { isAccountTokenFormat } from "./tokens";

export const CLEARED_COOKIE_EXPIRES = "Thu, 01 Jan 1970 00:00:00 GMT";

/**
 * Cookies are Secure everywhere except plain http on localhost / 127.0.0.1
 * (local development and tests).
 */
export const isSecureCookieUrl = (url: URL): boolean =>
  !(
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  );

const parseRequestUrl = (requestUrl: string | URL): URL | null => {
  if (requestUrl instanceof URL) {
    return requestUrl;
  }
  try {
    return new URL(requestUrl);
  } catch {
    return null;
  }
};

export const secureCookieAttribute = (requestUrl: string | URL): string => {
  const parsed =
    requestUrl instanceof URL ? requestUrl : parseRequestUrl(requestUrl);
  return parsed && isSecureCookieUrl(parsed) ? "; Secure" : "";
};

const secureAttribute = secureCookieAttribute;

export const buildSessionCookie = (
  token: string,
  requestUrl: string | URL,
  maxAgeSeconds: number = Math.floor(SESSION_TTL_MS / 1000)
): string =>
  `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secureAttribute(requestUrl)}`;

export const buildClearSessionCookie = (
  requestUrl: string | URL
): string =>
  `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=${CLEARED_COOKIE_EXPIRES}${secureAttribute(requestUrl)}`;

export const parseCookieHeader = (
  cookieHeader: string | null | undefined,
  name: string
): string | null => {
  if (typeof cookieHeader !== "string" || cookieHeader.length === 0) {
    return null;
  }
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    const separator = trimmed.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    if (trimmed.slice(0, separator).trim() === name) {
      return trimmed.slice(separator + 1).trim();
    }
  }
  return null;
};

/** Extract a well-formed `exr_session` token from a Cookie header. */
export const parseSessionCookie = (
  cookieHeader: string | null | undefined
): string | null => {
  const value = parseCookieHeader(cookieHeader, SESSION_COOKIE_NAME);
  return isAccountTokenFormat(value) ? value : null;
};
