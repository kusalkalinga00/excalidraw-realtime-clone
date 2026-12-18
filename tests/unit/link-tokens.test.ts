import { describe, expect, test } from "bun:test";
import {
  CREATED_LINK_TOKENS_STORAGE_KEY,
  LINK_TOKEN_KINDS_STORAGE_KEY,
  LINK_TOKENS_STORAGE_KEY,
  MAX_STORED_LINK_TOKENS,
  buildRoomPath,
  buildShareUrl,
  consumeLinkFragment,
  getCreatedRoomLinks,
  getStoredLinkKind,
  getStoredLinkToken,
  isLinkTokenFormat,
  parseLinkFragment,
  parseShareLinkInput,
  removeCreatedRoomLink,
  removeStoredLinkKind,
  removeStoredLinkToken,
  setCreatedRoomLink,
  setStoredLinkKind,
  setStoredLinkToken,
  writeCreatedRoomLinks,
  type LinkTokenStorageLike,
} from "../../src/react-app/link-tokens";

const TOKEN_A = "A".repeat(43);
const TOKEN_B = "b".repeat(42) + "_";
const TOKEN_C = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";

const createMemoryStorage = (): LinkTokenStorageLike & {
  data: Map<string, string>;
} => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
};

describe("link token format and fragments", () => {
  test("validates 43-char base64url tokens", () => {
    expect(isLinkTokenFormat(TOKEN_A)).toBe(true);
    expect(isLinkTokenFormat(TOKEN_B)).toBe(true);
    expect(isLinkTokenFormat(TOKEN_C)).toBe(true);
    expect(isLinkTokenFormat("A".repeat(42))).toBe(false);
    expect(isLinkTokenFormat("A".repeat(44))).toBe(false);
    expect(isLinkTokenFormat("A".repeat(42) + "=")).toBe(false);
    expect(isLinkTokenFormat("A".repeat(42) + "+")).toBe(false);
    expect(isLinkTokenFormat(null)).toBe(false);
    expect(isLinkTokenFormat(123)).toBe(false);
  });

  test("parses #link= fragments and rejects malformed ones", () => {
    expect(parseLinkFragment(`#link=${TOKEN_A}`)).toBe(TOKEN_A);
    expect(parseLinkFragment(`link=${TOKEN_B}`)).toBe(TOKEN_B);
    expect(parseLinkFragment(`#foo=1&link=${TOKEN_C}`)).toBe(TOKEN_C);
    expect(parseLinkFragment("#link=short")).toBeNull();
    expect(parseLinkFragment(`#link=${TOKEN_A}${TOKEN_A}`)).toBeNull();
    expect(parseLinkFragment("#other=value")).toBeNull();
    expect(parseLinkFragment("")).toBeNull();
    expect(parseLinkFragment(`#link=${TOKEN_A}&link=${TOKEN_B}`)).toBeNull();
  });

  test("parseShareLinkInput extracts tokens and room ids from pasted links", () => {
    expect(
      parseShareLinkInput(`https://app.example.com/excalidraw/my-room#link=${TOKEN_A}`)
    ).toEqual({ token: TOKEN_A, roomId: "my-room" });
    expect(
      parseShareLinkInput(`/excalidraw/a%20b%2Fc#link=${TOKEN_B}`)
    ).toEqual({ token: TOKEN_B, roomId: "a b/c" });
    expect(parseShareLinkInput(`#link=${TOKEN_C}`)).toEqual({
      token: TOKEN_C,
      roomId: null,
    });
    expect(parseShareLinkInput("my passphrase")).toBeNull();
    expect(parseShareLinkInput("pass#word")).toBeNull();
    expect(parseShareLinkInput(`/excalidraw/room#link=bad`)).toBeNull();
    expect(parseShareLinkInput("")).toBeNull();
  });
});

describe("share URL builders", () => {
  test("encodes room ids the same way as the app and appends valid tokens only", () => {
    expect(buildRoomPath("room/a?b#c")).toBe("/excalidraw/room%2Fa%3Fb%23c");
    expect(buildShareUrl("https://app.example.com", "room/a?b")).toBe(
      "https://app.example.com/excalidraw/room%2Fa%3Fb"
    );
    expect(
      buildShareUrl("https://app.example.com/", "room/a?b", TOKEN_A)
    ).toBe(
      `https://app.example.com/excalidraw/room%2Fa%3Fb#link=${TOKEN_A}`
    );
    expect(buildShareUrl("http://localhost:5173", "r", "invalid")).toBe(
      "http://localhost:5173/excalidraw/r"
    );
    expect(buildShareUrl("http://localhost:5173", "r", null)).toBe(
      "http://localhost:5173/excalidraw/r"
    );
  });
});

describe("stored room link tokens", () => {
  test("stores, reads, replaces, and removes tokens per room", () => {
    const storage = createMemoryStorage();
    expect(getStoredLinkToken("room-1", storage)).toBeNull();
    expect(setStoredLinkToken("room-1", TOKEN_A, storage)).toBe(true);
    expect(setStoredLinkToken("room-2", TOKEN_B, storage)).toBe(true);
    expect(getStoredLinkToken("room-1", storage)).toBe(TOKEN_A);
    expect(getStoredLinkToken("room-2", storage)).toBe(TOKEN_B);
    expect(
      JSON.parse(storage.data.get(LINK_TOKENS_STORAGE_KEY) ?? "{}")
    ).toEqual({ "room-1": TOKEN_A, "room-2": TOKEN_B });

    expect(setStoredLinkToken("room-1", TOKEN_C, storage)).toBe(true);
    expect(getStoredLinkToken("room-1", storage)).toBe(TOKEN_C);
    expect(getStoredLinkToken("room-2", storage)).toBe(TOKEN_B);

    removeStoredLinkToken("room-1", storage);
    expect(getStoredLinkToken("room-1", storage)).toBeNull();
    removeStoredLinkToken("room-2", storage);
    expect(storage.data.has(LINK_TOKENS_STORAGE_KEY)).toBe(false);
  });

  test("rejects invalid room ids and tokens and caps stored entries", () => {
    const storage = createMemoryStorage();
    expect(setStoredLinkToken("", TOKEN_A, storage)).toBe(false);
    expect(setStoredLinkToken("x".repeat(257), TOKEN_A, storage)).toBe(false);
    expect(setStoredLinkToken("room", "short", storage)).toBe(false);
    expect(setStoredLinkToken("room", `${TOKEN_A}=`, storage)).toBe(false);
    expect(storage.data.size).toBe(0);

    for (let index = 0; index < MAX_STORED_LINK_TOKENS + 5; index += 1) {
      expect(setStoredLinkToken(`room-${index}`, TOKEN_A, storage)).toBe(true);
    }
    const stored = JSON.parse(
      storage.data.get(LINK_TOKENS_STORAGE_KEY) ?? "{}"
    ) as Record<string, string>;
    expect(Object.keys(stored).length).toBe(MAX_STORED_LINK_TOKENS);
    expect(stored["room-0"]).toBeUndefined();
    expect(stored["room-4"]).toBeUndefined();
    expect(stored[`room-${MAX_STORED_LINK_TOKENS + 4}`]).toBe(TOKEN_A);
  });

  test("ignores corrupt or invalid stored entries without throwing", () => {
    const storage = createMemoryStorage();
    storage.setItem(LINK_TOKENS_STORAGE_KEY, "not json");
    expect(getStoredLinkToken("room", storage)).toBeNull();
    storage.setItem(
      LINK_TOKENS_STORAGE_KEY,
      JSON.stringify({ good: TOKEN_A, bad: "nope", "": TOKEN_B })
    );
    expect(getStoredLinkToken("good", storage)).toBe(TOKEN_A);
    expect(getStoredLinkToken("bad", storage)).toBeNull();
    storage.setItem(LINK_TOKENS_STORAGE_KEY, JSON.stringify([1, 2, 3]));
    expect(getStoredLinkToken("good", storage)).toBeNull();
  });

  test("storage errors and unavailable storage never throw", () => {
    const throwing: LinkTokenStorageLike = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(getStoredLinkToken("room", throwing)).toBeNull();
    expect(setStoredLinkToken("room", TOKEN_A, throwing)).toBe(false);
    expect(() => removeStoredLinkToken("room", throwing)).not.toThrow();
    expect(getStoredLinkToken("room", null)).toBeNull();
    expect(setStoredLinkToken("room", TOKEN_A, null)).toBe(false);
  });
});

describe("stored room link token kinds", () => {
  test("tracks kind metadata separately and clears it with the token", () => {
    const storage = createMemoryStorage();
    expect(getStoredLinkKind("room-1", storage)).toBeNull();
    expect(setStoredLinkToken("room-1", TOKEN_A, storage)).toBe(true);
    expect(getStoredLinkKind("room-1", storage)).toBeNull();
    expect(setStoredLinkKind("room-1", "view", storage)).toBe(true);
    expect(getStoredLinkKind("room-1", storage)).toBe("view");
    expect(
      JSON.parse(storage.data.get(LINK_TOKEN_KINDS_STORAGE_KEY) ?? "{}")
    ).toEqual({ "room-1": "view" });

    // Replacing the token drops the stale kind until it is learned again.
    expect(setStoredLinkToken("room-1", TOKEN_B, storage)).toBe(true);
    expect(getStoredLinkKind("room-1", storage)).toBeNull();
    expect(setStoredLinkKind("room-1", "edit", storage)).toBe(true);

    expect(setStoredLinkKind("room-1", "owner" as unknown as "view", storage)).toBe(false);
    removeStoredLinkKind("room-1", storage);
    expect(getStoredLinkKind("room-1", storage)).toBeNull();

    setStoredLinkKind("room-1", "view", storage);
    removeStoredLinkToken("room-1", storage);
    expect(getStoredLinkKind("room-1", storage)).toBeNull();
    expect(storage.data.has(LINK_TOKEN_KINDS_STORAGE_KEY)).toBe(false);
  });

  test("sanitizes stored kind maps and survives unavailable storage", () => {
    const storage = createMemoryStorage();
    storage.setItem(LINK_TOKEN_KINDS_STORAGE_KEY, "not json");
    expect(getStoredLinkKind("room", storage)).toBeNull();
    storage.setItem(
      LINK_TOKEN_KINDS_STORAGE_KEY,
      JSON.stringify({ good: "edit", bad: "owner", "": "view" })
    );
    expect(getStoredLinkKind("good", storage)).toBe("edit");
    expect(getStoredLinkKind("bad", storage)).toBeNull();
    expect(getStoredLinkKind("", storage)).toBeNull();
    expect(setStoredLinkKind("room", "view", null)).toBe(false);
    expect(getStoredLinkKind("room", null)).toBeNull();
  });
});

describe("created room link token cache", () => {
  test("stores view/edit tokens per room and removes individual kinds", () => {
    const storage = createMemoryStorage();
    expect(getCreatedRoomLinks("room-1", storage)).toEqual({});
    expect(setCreatedRoomLink("room-1", "view", TOKEN_A, storage)).toBe(true);
    expect(setCreatedRoomLink("room-1", "edit", TOKEN_B, storage)).toBe(true);
    expect(getCreatedRoomLinks("room-1", storage)).toEqual({
      view: TOKEN_A,
      edit: TOKEN_B,
    });
    expect(getCreatedRoomLinks("room-2", storage)).toEqual({});
    expect(
      JSON.parse(storage.data.get(CREATED_LINK_TOKENS_STORAGE_KEY) ?? "{}")
    ).toEqual({ "room-1": { view: TOKEN_A, edit: TOKEN_B } });

    removeCreatedRoomLink("room-1", "view", storage);
    expect(getCreatedRoomLinks("room-1", storage)).toEqual({ edit: TOKEN_B });
    removeCreatedRoomLink("room-1", "edit", storage);
    expect(storage.data.has(CREATED_LINK_TOKENS_STORAGE_KEY)).toBe(false);
  });

  test("writeCreatedRoomLinks sanitizes, replaces, and caps entries", () => {
    const storage = createMemoryStorage();
    expect(
      writeCreatedRoomLinks(
        "room-1",
        { view: TOKEN_A, edit: "bad" as unknown as string },
        storage
      )
    ).toBe(true);
    expect(getCreatedRoomLinks("room-1", storage)).toEqual({ view: TOKEN_A });
    expect(writeCreatedRoomLinks("room-1", {}, storage)).toBe(true);
    expect(getCreatedRoomLinks("room-1", storage)).toEqual({});

    for (let index = 0; index < MAX_STORED_LINK_TOKENS + 2; index += 1) {
      writeCreatedRoomLinks(`r-${index}`, { edit: TOKEN_A }, storage);
    }
    const stored = JSON.parse(
      storage.data.get(CREATED_LINK_TOKENS_STORAGE_KEY) ?? "{}"
    ) as Record<string, unknown>;
    expect(Object.keys(stored).length).toBe(MAX_STORED_LINK_TOKENS);
    expect(stored["r-0"]).toBeUndefined();
  });

  test("rejects malformed tokens and corrupt stored maps", () => {
    const storage = createMemoryStorage();
    expect(setCreatedRoomLink("room", "view", "bad", storage)).toBe(false);
    storage.setItem(CREATED_LINK_TOKENS_STORAGE_KEY, "garbage");
    expect(getCreatedRoomLinks("room", storage)).toEqual({});
    storage.setItem(
      CREATED_LINK_TOKENS_STORAGE_KEY,
      JSON.stringify({
        good: { view: TOKEN_A, edit: "bad", extra: 1 },
        invalid: { view: "bad" },
        "": { view: TOKEN_B },
      })
    );
    expect(getCreatedRoomLinks("good", storage)).toEqual({ view: TOKEN_A });
    expect(getCreatedRoomLinks("invalid", storage)).toEqual({});
  });
});

describe("consumeLinkFragment", () => {
  test("stores valid tokens and strips the fragment keeping path and query", () => {
    const storage = createMemoryStorage();
    const calls: Array<{ state: unknown; url: string | URL | null | undefined }> =
      [];
    const token = consumeLinkFragment(
      "room-1",
      {
        location: {
          hash: `#link=${TOKEN_A}`,
          pathname: "/excalidraw/room-1",
          search: "?x=1",
        },
        history: {
          state: { key: "abc" },
          replaceState: (state, _unused, url) => {
            calls.push({ state, url });
          },
        },
      },
      storage
    );
    expect(token).toBe(TOKEN_A);
    expect(getStoredLinkToken("room-1", storage)).toBe(TOKEN_A);
    expect(calls).toEqual([{ state: { key: "abc" }, url: "/excalidraw/room-1?x=1" }]);
  });

  test("strips invalid #link fragments without storing, ignores other fragments", () => {
    const storage = createMemoryStorage();
    let replaced = 0;
    const env = (hash: string) => ({
      location: { hash, pathname: "/excalidraw/r", search: "" },
      history: {
        state: null,
        replaceState: () => {
          replaced += 1;
        },
      },
    });
    expect(consumeLinkFragment("r", env("#link=short"), storage)).toBeNull();
    expect(replaced).toBe(1);
    expect(getStoredLinkToken("r", storage)).toBeNull();

    replaced = 0;
    expect(consumeLinkFragment("r", env("#section"), storage)).toBeNull();
    expect(replaced).toBe(0);
    expect(consumeLinkFragment("r", env(""), storage)).toBeNull();
    expect(replaced).toBe(0);
  });

  test("history failures are swallowed after storing the token", () => {
    const storage = createMemoryStorage();
    const token = consumeLinkFragment(
      "room-1",
      {
        location: {
          hash: `#link=${TOKEN_B}`,
          pathname: "/excalidraw/room-1",
          search: "",
        },
        history: {
          state: null,
          replaceState: () => {
            throw new Error("blocked");
          },
        },
      },
      storage
    );
    expect(token).toBe(TOKEN_B);
    expect(getStoredLinkToken("room-1", storage)).toBe(TOKEN_B);
  });
});
