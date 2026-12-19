import { describe, expect, test } from "bun:test";
import {
  ROOM_ID_MAX_LENGTH,
  canonicalizeRoomPathname,
  decodeRoomIdParam,
  isValidRoomId,
  rewriteRouterUrlInput,
  rewriteRouterUrlOutput,
  roomIdFromRoomPath,
  roomRouteParams,
  roomRouterRewrite,
} from "../../src/react-app/room-router";
import { PROTOCOL_LIMITS } from "../../src/types/event.schema";

const roundTripPathname = (pathname: string): string => {
  const input = rewriteRouterUrlInput({
    url: new URL(`http://localhost${pathname}`),
  });
  // Simulate TanStack Router's path segment parsing, which leaves the
  // percent-double-encoded param untouched.
  const param = input.pathname.split("/").pop() ?? "";
  expect(decodeRoomIdParam.bind(null, param)).not.toThrow();
  const output = rewriteRouterUrlOutput({
    url: new URL(`http://localhost${input.pathname}`),
  });
  return output.pathname;
};

const serverNormalizedRoomPath = (roomId: string): string =>
  `/excalidraw/${encodeURIComponent(roomId).replace(/%2F/gi, "/")}`;

describe("room router URL rewrite", () => {
  test("keeps encoded path segments stable across public URL round trips", () => {
    for (const pathname of [
      "/excalidraw/room-1",
      "/excalidraw/a%3Fb",
      "/excalidraw/a%23b",
      "/excalidraw/a%2Fb",
      "/excalidraw/a%20b",
      "/excalidraw/a%25b",
    ]) {
      const input = rewriteRouterUrlInput({
        url: new URL(`http://localhost${pathname}`),
      });
      expect(input.pathname).not.toContain("%3F");
      expect(input.pathname).not.toContain("%23");
      expect(input.pathname).not.toContain("%2F");
      expect(rewriteRouterUrlOutput({ url: input }).pathname).toBe(pathname);
      expect(roundTripPathname(pathname)).toBe(pathname);
    }
  });

  test("leaves query strings and hashes untouched", () => {
    const input = rewriteRouterUrlInput({
      url: new URL("http://localhost/excalidraw/a%3Fb?x=1#frag"),
    });
    expect(input.search).toBe("?x=1");
    expect(input.hash).toBe("#frag");
    const output = rewriteRouterUrlOutput({ url: input });
    expect(output.pathname).toBe("/excalidraw/a%3Fb");
    expect(output.search).toBe("?x=1");
    expect(output.hash).toBe("#frag");
  });

  test("exposes an input/output rewrite pair for createRouter", () => {
    expect(roomRouterRewrite.input).toBe(rewriteRouterUrlInput);
    expect(roomRouterRewrite.output).toBe(rewriteRouterUrlOutput);
  });

  test("canonicalizes server-normalized multi-segment room paths", () => {
    const input = rewriteRouterUrlInput({
      url: new URL(
        "http://localhost/excalidraw/a%20b/%C3%A7%3F%23%25?x=1#frag"
      ),
    });
    expect(input.pathname).toBe(
      "/excalidraw/a%2520b%252F%25C3%25A7%253F%2523%2525"
    );
    expect(input.search).toBe("?x=1");
    expect(input.hash).toBe("#frag");
    const output = rewriteRouterUrlOutput({ url: input });
    expect(output.pathname).toBe("/excalidraw/a%20b%2F%C3%A7%3F%23%25");
    expect(output.search).toBe("?x=1");
    expect(output.hash).toBe("#frag");
  });
});

describe("roomIdFromRoomPath", () => {
  test("rebuilds room ids containing separators and special characters", () => {
    const cases: Array<[roomPath: string, roomId: string]> = [
      ["a%20b/%C3%A7%3F%23%25", "a b/ç?#%"],
      ["x/y/z", "x/y/z"],
      ["a%3Fb/%23c/%E2%9C%A8", "a?b/#c/✨"],
      ["a%2520b/c", "a%20b/c"],
      ["plain-id", "plain-id"],
    ];
    for (const [roomPath, expected] of cases) {
      expect(roomIdFromRoomPath(roomPath)).toBe(expected);
    }
  });

  test("preserves trailing slashes and empty segments", () => {
    expect(roomIdFromRoomPath("x/")).toBe("x/");
    expect(roomIdFromRoomPath("a//b")).toBe("a//b");
    expect(roomIdFromRoomPath("/leading")).toBe("/leading");
  });

  test("does not throw on malformed escapes", () => {
    expect(roomIdFromRoomPath("a%ZZb/c")).toBe("a%ZZb/c");
  });

  test("rebuilt ids follow the 1–256 character room id rule", () => {
    expect(
      isValidRoomId(roomIdFromRoomPath("a".repeat(ROOM_ID_MAX_LENGTH)))
    ).toBe(true);
    expect(
      isValidRoomId(roomIdFromRoomPath("a".repeat(ROOM_ID_MAX_LENGTH + 1)))
    ).toBe(false);
  });
});

describe("canonicalizeRoomPathname", () => {
  test("restores canonical single-segment paths for slash-containing ids", () => {
    const ids = [
      "a b/ç?#%",
      "x/y/z",
      "a b",
      "a?b",
      "a#b",
      "a%b",
      "✨",
      "x/",
      "/leading",
      "a//b",
    ];
    for (const id of ids) {
      const serverPath = serverNormalizedRoomPath(id);
      expect(canonicalizeRoomPathname(serverPath)).toBe(
        `/excalidraw/${encodeURIComponent(id)}`
      );
    }
  });

  test("leaves non-room and single-segment paths untouched", () => {
    for (const pathname of [
      "/",
      "/other/a/b",
      "/excalidraw/",
      "/excalidraw/plain-id",
      "/excalidraw/a%20b",
      "/excalidraw/a%20b%2Fc",
    ]) {
      expect(canonicalizeRoomPathname(pathname)).toBe(pathname);
    }
  });

  test("rejects ids over the maximum length through isValidRoomId", () => {
    const longId = "a/".repeat(ROOM_ID_MAX_LENGTH);
    const canonical = canonicalizeRoomPathname(
      serverNormalizedRoomPath(longId)
    );
    const param = canonical.split("/").pop() ?? "";
    expect(isValidRoomId(decodeRoomIdParam(param))).toBe(false);
  });
});

describe("isValidRoomId", () => {
  test("shares the server 1–256 character room id rule", () => {
    expect(ROOM_ID_MAX_LENGTH).toBe(256);
    expect(ROOM_ID_MAX_LENGTH).toBe(PROTOCOL_LIMITS.maxIdLength);
    expect(isValidRoomId("room-1")).toBe(true);
    expect(isValidRoomId("a".repeat(ROOM_ID_MAX_LENGTH))).toBe(true);
    expect(isValidRoomId("")).toBe(false);
    expect(isValidRoomId("a".repeat(ROOM_ID_MAX_LENGTH + 1))).toBe(false);
  });

  test("treats whitespace-only and unicode ids like the server (length-based)", () => {
    expect(isValidRoomId(" ")).toBe(true);
    expect(isValidRoomId("✨")).toBe(true);
    expect(isValidRoomId("✨".repeat(ROOM_ID_MAX_LENGTH))).toBe(true);
    expect(isValidRoomId("✨".repeat(ROOM_ID_MAX_LENGTH + 1))).toBe(false);
  });
});

describe("decodeRoomIdParam", () => {
  test("decodes double-encoded route params back to room ids", () => {
    const cases: Array<[encodedParam: string, roomId: string]> = [
      ["room-1", "room-1"],
      ["a%253Fb", "a?b"],
      ["a%2523b", "a#b"],
      ["a%252Fb", "a/b"],
      ["a%2520b", "a b"],
      ["a%2525b", "a%b"],
      ["%25E2%259C%25A8", "✨"],
    ];
    for (const [param, expected] of cases) {
      expect(decodeRoomIdParam(param)).toBe(expected);
    }
  });

  test("does not throw on malformed escape sequences", () => {
    expect(decodeRoomIdParam("a%25ZZb")).toBe("a%ZZb");
    expect(decodeRoomIdParam("a%ZZb")).toBe("a%ZZb");
  });
});

describe("roomRouteParams", () => {
  test("pre-encodes room ids for the typed room route", () => {
    expect(roomRouteParams("room-1")).toEqual({ drawId: "room-1" });
    expect(roomRouteParams("a?b#c/d e")).toEqual({
      drawId: "a%3Fb%23c%2Fd%20e",
    });
  });
});
