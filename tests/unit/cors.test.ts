import { describe, expect, test } from "bun:test";
import {
  buildCorsHeaders,
  isOriginAllowed,
  parseAllowedOrigins,
} from "../../src/worker/cors";

const requestUrl = "https://api.example.com/api/health";
const sameOrigin = "https://api.example.com";

const parsed = (value?: string) => parseAllowedOrigins(value);

describe("parseAllowedOrigins", () => {
  test("treats an undefined or empty value as an empty allow-list", () => {
    expect(parsed()).toEqual({ allowAny: false, origins: new Set() });
    expect(parsed("")).toEqual({ allowAny: false, origins: new Set() });
    expect(parsed("   , ,  ")).toEqual({ allowAny: false, origins: new Set() });
  });

  test("parses comma-separated exact origins with whitespace trimmed", () => {
    expect(
      parsed(" https://app.example.com , http://localhost:5173 ")
    ).toEqual({
      allowAny: false,
      origins: new Set([
        "https://app.example.com",
        "http://localhost:5173",
      ]),
    });
  });

  test("normalizes trailing slashes, host casing, and default ports", () => {
    expect(
      parsed(
        "HTTPS://App.Example.COM/, https://app.example.com:443/, http://other.example:80///"
      )
    ).toEqual({
      allowAny: false,
      origins: new Set(["https://app.example.com", "http://other.example"]),
    });
  });

  test("ignores invalid entries without affecting valid ones", () => {
    expect(
      parsed(
        [
          "not a url",
          "app.example.com",
          "ftp://app.example.com",
          "ws://app.example.com",
          "https://app.example.com/path",
          "https://user:pass@app.example.com",
          "https://app.example.com?x=1",
          "https://app.example.com#hash",
          "null",
          "https://ok.example.com",
        ].join(",")
      )
    ).toEqual({
      allowAny: false,
      origins: new Set(["https://ok.example.com"]),
    });
  });

  test("treats * as allow-any, even alongside other entries", () => {
    expect(parsed("*")).toEqual({ allowAny: true, origins: new Set() });
    expect(parsed(" https://a.example.com , * ")).toEqual({
      allowAny: true,
      origins: new Set(["https://a.example.com"]),
    });
  });
});

describe("isOriginAllowed", () => {
  test("allows requests without an Origin header", () => {
    expect(isOriginAllowed(undefined, requestUrl, parsed())).toBe(true);
  });

  test("always allows same-origin requests, ignoring host casing/default port", () => {
    expect(isOriginAllowed(sameOrigin, requestUrl, parsed())).toBe(true);
    expect(
      isOriginAllowed("HTTPS://API.EXAMPLE.COM:443", requestUrl, parsed())
    ).toBe(true);
    expect(
      isOriginAllowed("http://127.0.0.1:5173", "http://127.0.0.1:5173/api", parsed())
    ).toBe(true);
  });

  test("allows exact origins from the allow-list", () => {
    const allowed = parsed("https://app.example.com, http://localhost:5173");
    expect(
      isOriginAllowed("https://app.example.com", requestUrl, allowed)
    ).toBe(true);
    expect(isOriginAllowed("http://localhost:5173", requestUrl, allowed)).toBe(
      true
    );
    expect(
      isOriginAllowed("HTTPS://APP.EXAMPLE.COM:443", requestUrl, allowed)
    ).toBe(true);
  });

  test("rejects non-matching, non-http, and malformed origins", () => {
    const allowed = parsed("https://app.example.com");
    expect(
      isOriginAllowed("http://app.example.com", requestUrl, allowed)
    ).toBe(false);
    expect(
      isOriginAllowed("https://app.example.com:8443", requestUrl, allowed)
    ).toBe(false);
    expect(
      isOriginAllowed("https://sub.app.example.com", requestUrl, allowed)
    ).toBe(false);
    expect(
      isOriginAllowed("https://app.example.com.evil.test", requestUrl, allowed)
    ).toBe(false);
    expect(
      isOriginAllowed("https://app.example.com/path", requestUrl, allowed)
    ).toBe(false);
    expect(isOriginAllowed("", requestUrl, allowed)).toBe(false);
    expect(isOriginAllowed("not-an-origin", requestUrl, allowed)).toBe(false);
  });

  test("rejects Origin: null unless * is configured", () => {
    expect(isOriginAllowed("null", requestUrl, parsed())).toBe(false);
    expect(
      isOriginAllowed("null", requestUrl, parsed("https://app.example.com"))
    ).toBe(false);
    expect(isOriginAllowed("null", requestUrl, parsed("*"))).toBe(true);
  });

  test("allows any Origin header (including null) when * is configured", () => {
    const allowed = parsed("*");
    expect(
      isOriginAllowed("https://anything.example", requestUrl, allowed)
    ).toBe(true);
    expect(isOriginAllowed("null", requestUrl, allowed)).toBe(true);
  });
});

describe("buildCorsHeaders", () => {
  const expectedMethods = "GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS";
  const expectedAllowHeaders =
    "Authorization, Content-Type, X-File-Created, X-File-Version, X-Comment-Key";

  test("returns no headers for requests without Origin unless * is configured", () => {
    expect(buildCorsHeaders(undefined, requestUrl, parsed())).toEqual({});
    expect(
      buildCorsHeaders(undefined, requestUrl, parsed("https://app.example.com"))
    ).toEqual({});
  });

  test("returns wildcard headers for requests without Origin when * is configured", () => {
    expect(buildCorsHeaders(undefined, requestUrl, parsed("*"))).toEqual({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": expectedMethods,
      "Access-Control-Allow-Headers": expectedAllowHeaders,
      "Access-Control-Max-Age": "86400",
    });
  });

  test("echoes allowed cross-origin requests with Vary: Origin", () => {
    const headers = buildCorsHeaders(
      "https://app.example.com",
      requestUrl,
      parsed("https://app.example.com")
    );
    expect(headers).toEqual({
      "Access-Control-Allow-Origin": "https://app.example.com",
      "Access-Control-Allow-Methods": expectedMethods,
      "Access-Control-Allow-Headers": expectedAllowHeaders,
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    });
  });

  test("echoes same-origin requests with Vary: Origin", () => {
    expect(buildCorsHeaders(sameOrigin, requestUrl, parsed())).toEqual({
      "Access-Control-Allow-Origin": sameOrigin,
      "Access-Control-Allow-Methods": expectedMethods,
      "Access-Control-Allow-Headers": expectedAllowHeaders,
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    });
  });

  test("echoes Origin: null when * is configured", () => {
    expect(buildCorsHeaders("null", requestUrl, parsed("*"))).toEqual({
      "Access-Control-Allow-Origin": "null",
      "Access-Control-Allow-Methods": expectedMethods,
      "Access-Control-Allow-Headers": expectedAllowHeaders,
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    });
  });

  test("returns no headers for disallowed origins", () => {
    expect(
      buildCorsHeaders(
        "https://evil.example",
        requestUrl,
        parsed("https://app.example.com")
      )
    ).toEqual({});
    expect(buildCorsHeaders("null", requestUrl, parsed())).toEqual({});
  });
});
