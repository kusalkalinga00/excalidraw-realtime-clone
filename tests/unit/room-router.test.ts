import { describe, expect, test } from "bun:test";
import {
  decodeRoomIdParam,
  rewriteRouterUrlInput,
  rewriteRouterUrlOutput,
  roomRouterRewrite,
} from "../../src/react-app/room-router";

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
