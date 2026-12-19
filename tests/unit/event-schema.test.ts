import { describe, expect, test } from "bun:test";
import {
  ALLOWED_IMAGE_MIME_TYPES,
  AuthStateMessageSchema,
  AUTH_IP_RATE_LIMIT,
  AUTH_SOCKET_RATE_LIMIT,
  ErrorMessageSchema,
  ExcalidrawElementChangeSchema,
  getUtf8ByteLength,
  isAllowedImageMimeType,
  MAX_CONNECTIONS_PER_ROOM,
  MAX_FILE_REFS_PER_MESSAGE,
  MAX_ROOM_NAME_LENGTH,
  MAX_SCENE_BYTES,
  MAX_STORED_BYTES_PER_ROOM,
  MAX_STORED_FILES_PER_ROOM,
  MAX_UPLOAD_FILE_BYTES,
  normalizeMimeType,
  parseClientMessage,
  PASSPHRASE_MAX_LENGTH,
  PASSPHRASE_MIN_LENGTH,
  PointerEventSchema,
  PresentationEventSchema,
  PROTOCOL_LIMITS,
  RoomLinksMessageSchema,
  RoomLinksStateSchema,
  RoomMetaMessageSchema,
  RoomMetaSchema,
  ROOM_RETENTION_MS,
  ServerMessageSchema,
  SHARE_LINK_TOKEN_BYTES,
  ShareLinkInfoSchema,
  ShareLinkKindSchema,
  ViewAccessSchema,
  WS_ERROR_CODES,
  SOCKET_ERROR_CODES,
  StoredFileRefSchema,
  UPLOAD_IP_RATE_LIMIT,
  ViewportEventSchema,
  WS_RATE_LIMIT,
} from "../../src/types/event.schema";

const validElement = {
  id: "el-1",
  type: "rectangle",
  version: 1,
  versionNonce: 123,
  isDeleted: false,
  x: 10,
  y: 20,
  customField: { nested: true },
};

const validFile = {
  id: "file-1",
  mimeType: "image/png",
  dataURL: "data:image/png;base64,AAAA",
  created: 1700000000000,
  version: 1,
};

describe("parseClientMessage handshake", () => {
  test("accepts raw setup", () => {
    expect(parseClientMessage("setup")).toEqual({
      ok: true,
      message: { type: "setup" },
    });
  });

  test("accepts JSON setup", () => {
    expect(parseClientMessage('{"type":"setup"}')).toEqual({
      ok: true,
      message: { type: "setup" },
    });
  });
});

describe("parseClientMessage pointer", () => {
  test("accepts a valid pointer", () => {
    const result = parseClientMessage(
      JSON.stringify({
        type: "pointer",
        data: { userId: "u1", x: 1.5, y: -2 },
      })
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message).toEqual({
        type: "pointer",
        data: { userId: "u1", x: 1.5, y: -2 },
      });
    }
  });

  test("rejects invalid pointers", () => {
    const cases = [
      { type: "pointer", data: { userId: "", x: 0, y: 0 } },
      { type: "pointer", data: { userId: "u1", x: "1", y: 0 } },
      { type: "pointer", data: { userId: "u1", x: 0 } },
      { type: "pointer", data: null },
    ];
    for (const payload of cases) {
      const result = parseClientMessage(JSON.stringify(payload));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_PAYLOAD");
      }
    }
  });
});

describe("parseClientMessage elementChange", () => {
  test("accepts elements and files, preserving extra fields", () => {
    const result = parseClientMessage(
      JSON.stringify({
        type: "elementChange",
        data: [validElement],
        files: { [validFile.id]: validFile },
      })
    );
    expect(result.ok).toBe(true);
    if (result.ok && result.message.type === "elementChange") {
      expect(result.message.data).toHaveLength(1);
      expect(result.message.data[0].customField).toEqual({ nested: true });
      expect(result.message.files?.["file-1"]?.dataURL).toBe(validFile.dataURL);
    }
  });

  test("accepts legacy elementChange without files or revision", () => {
    const result = parseClientMessage(
      JSON.stringify({ type: "elementChange", data: [validElement] })
    );
    expect(result.ok).toBe(true);
    if (result.ok && result.message.type === "elementChange") {
      expect(result.message.files).toBeUndefined();
      expect(result.message.revision).toBeUndefined();
    }
  });

  test("accepts tombstones and optional revision", () => {
    const result = parseClientMessage(
      JSON.stringify({
        type: "elementChange",
        data: [{ ...validElement, isDeleted: true, version: 3 }],
        revision: 4,
      })
    );
    expect(result.ok).toBe(true);
  });

  test("rejects elements missing required structural fields", () => {
    const badElements = [
      { ...validElement, id: "" },
      { ...validElement, type: undefined },
      { ...validElement, version: "1" },
      { ...validElement, versionNonce: null },
      { ...validElement, isDeleted: "no" },
      { ...validElement, id: "x".repeat(PROTOCOL_LIMITS.maxIdLength + 1) },
      null,
      "element",
    ];
    for (const element of badElements) {
      const result = parseClientMessage(
        JSON.stringify({ type: "elementChange", data: [element] })
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_PAYLOAD");
      }
    }
  });

  test("rejects too many elements", () => {
    const data = Array.from(
      { length: PROTOCOL_LIMITS.maxElementsPerMessage + 1 },
      (_, index) => ({
        id: `e${index}`,
        type: "rectangle",
        version: 1,
        versionNonce: 0,
        isDeleted: false,
      })
    );
    const payload = JSON.stringify({ type: "elementChange", data });
    expect(getUtf8ByteLength(payload)).toBeLessThan(
      PROTOCOL_LIMITS.maxMessageBytes
    );
    const result = parseClientMessage(payload);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_PAYLOAD");
    }
  });

  test("rejects too many files and oversized file dataURLs", () => {
    const files: Record<string, typeof validFile> = {};
    for (let index = 0; index <= PROTOCOL_LIMITS.maxFilesPerMessage; index += 1) {
      files[`f-${index}`] = { ...validFile, id: `f-${index}` };
    }
    const tooMany = parseClientMessage(
      JSON.stringify({ type: "elementChange", data: [], files })
    );
    expect(tooMany.ok).toBe(false);

    const hugeFile = parseClientMessage(
      JSON.stringify({
        type: "elementChange",
        data: [],
        files: {
          big: {
            ...validFile,
            id: "big",
            dataURL: "x".repeat(PROTOCOL_LIMITS.maxFileDataUrlChars + 1),
          },
        },
      })
    );
    expect(hugeFile.ok).toBe(false);
  });

  test("rejects missing files shape", () => {
    const result = parseClientMessage(
      JSON.stringify({ type: "elementChange", data: [], files: [] })
    );
    expect(result.ok).toBe(false);
  });
});

describe("parseClientMessage malformed input", () => {
  test("rejects malformed JSON", () => {
    const result = parseClientMessage("{not-json");
    expect(result).toEqual({
      ok: false,
      code: "INVALID_JSON",
      error: "Message is not valid JSON",
    });
  });

  test("rejects non-object and missing/unknown type", () => {
    for (const raw of ["null", "[]", "123", '"hello"', "{}", '{"type":5}']) {
      const result = parseClientMessage(raw);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_MESSAGE");
      }
    }
    const unknown = parseClientMessage('{"type":"bogus"}');
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.code).toBe("UNKNOWN_MESSAGE_TYPE");
    }
  });

  test("rejects oversized messages before parsing", () => {
    const oversized = `{"type":"pointer","pad":"${"x".repeat(
      PROTOCOL_LIMITS.maxMessageBytes
    )}"}`;
    expect(getUtf8ByteLength(oversized)).toBeGreaterThan(
      PROTOCOL_LIMITS.maxMessageBytes
    );
    const result = parseClientMessage(oversized);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("MESSAGE_TOO_LARGE");
    }
  });
});

const validFileRef = {
  id: "ref-1",
  mimeType: "image/png",
  created: 1700000000000,
  version: 2,
  size: 1234,
  storage: "r2",
};

describe("security and storage constants", () => {
  test("exports frozen limits", () => {
    expect(MAX_UPLOAD_FILE_BYTES).toBe(10 * 1024 * 1024);
    expect(MAX_SCENE_BYTES).toBe(6 * 1024 * 1024);
    expect(SOCKET_ERROR_CODES).toContain("SCENE_TOO_LARGE");
    expect(MAX_FILE_REFS_PER_MESSAGE).toBe(100);
    expect(PASSPHRASE_MIN_LENGTH).toBe(8);
    expect(PASSPHRASE_MAX_LENGTH).toBe(128);
    expect(MAX_CONNECTIONS_PER_ROOM).toBe(50);
    expect(WS_RATE_LIMIT).toEqual({
      messageCapacity: 300,
      messageRefillPerSec: 200,
      byteCapacity: 4 * 1024 * 1024,
      byteRefillPerSec: 1024 * 1024,
      elementChangeMessageCost: 5,
      authMessageCost: 5,
    });
    expect(AUTH_SOCKET_RATE_LIMIT).toEqual({
      maxFailures: 5,
      windowMs: 60_000,
    });
    expect(AUTH_IP_RATE_LIMIT).toEqual({
      maxFailures: 10,
      windowMs: 5 * 60_000,
    });
    expect(UPLOAD_IP_RATE_LIMIT).toEqual({
      maxUploads: 30,
      windowMs: 60_000,
    });
    expect(MAX_STORED_FILES_PER_ROOM).toBe(200);
    expect(MAX_STORED_BYTES_PER_ROOM).toBe(100 * 1024 * 1024);
    expect(ROOM_RETENTION_MS).toBe(90 * 24 * 60 * 60 * 1000);
    expect(ALLOWED_IMAGE_MIME_TYPES).toEqual([
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
      "image/svg+xml",
      "image/bmp",
      "image/x-icon",
      "image/vnd.microsoft.icon",
      "image/avif",
      "image/jfif",
    ]);
    expect(isAllowedImageMimeType("image/png")).toBe(true);
    expect(isAllowedImageMimeType("IMAGE/PNG; charset=binary")).toBe(true);
    expect(normalizeMimeType(" Image/PNG; charset=binary ")).toBe("image/png");
    expect(isAllowedImageMimeType("text/html")).toBe(false);
    expect(isAllowedImageMimeType("image/pngx")).toBe(false);
  });
});

describe("StoredFileRef schema", () => {
  test("accepts a valid R2 file ref and preserves extra fields", () => {
    const result = StoredFileRefSchema.safeParse({
      ...validFileRef,
      custom: "kept",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.id).toBe("ref-1");
      expect(result.data.custom).toBe("kept");
    }
    expect(
      StoredFileRefSchema.safeParse({ ...validFileRef, version: undefined })
        .success
    ).toBe(true);
  });

  test("rejects dataURL, disallowed MIME, bad sizes, and missing storage", () => {
    for (const bad of [
      { ...validFileRef, dataURL: "data:image/png;base64,AAAA" },
      { ...validFileRef, dataURL: "" },
      { ...validFileRef, mimeType: "text/html" },
      { ...validFileRef, mimeType: "IMAGE/PNG" },
      { ...validFileRef, mimeType: "image/png; charset=utf-8" },
      { ...validFileRef, mimeType: "" },
      { ...validFileRef, size: -1 },
      { ...validFileRef, size: 1.5 },
      { ...validFileRef, size: MAX_UPLOAD_FILE_BYTES + 1 },
      { ...validFileRef, size: "10" },
      { ...validFileRef, created: Infinity },
      { ...validFileRef, version: NaN },
      { ...validFileRef, storage: "inline" },
      { ...validFileRef, id: "" },
      { ...validFileRef, id: "x".repeat(PROTOCOL_LIMITS.maxIdLength + 1) },
    ]) {
      expect(StoredFileRefSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("parseClientMessage auth and fileRefs", () => {
  test("parses auth frames and rejects malformed shapes", () => {
    expect(
      parseClientMessage(JSON.stringify({ type: "auth", token: "secret123" }))
    ).toEqual({
      ok: true,
      message: { type: "auth", token: "secret123" },
    });
    expect(
      parseClientMessage(JSON.stringify({ type: "auth", token: "" }))
    ).toEqual({ ok: true, message: { type: "auth", token: "" } });
    for (const bad of [
      { type: "auth" },
      { type: "auth", token: 123 },
      { type: "auth", token: null },
      { type: "auth", token: ["x"] },
    ]) {
      const result = parseClientMessage(JSON.stringify(bad));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_PAYLOAD");
      }
    }
    expect(AuthStateMessageSchema.parse({ type: "auth", protected: true, role: "viewer" })).toEqual({
      type: "auth",
      protected: true,
      role: "viewer",
    });
    expect(
      ServerMessageSchema.safeParse({
        type: "auth",
        protected: false,
        role: "editor",
      })
    ).toEqual({
      success: true,
      data: { type: "auth", protected: false, role: "editor" },
    });
    expect(
      ServerMessageSchema.safeParse({
        type: "auth",
        protected: true,
        role: "owner",
      }).success
    ).toBe(false);
  });

  test("accepts linkToken auth frames and rejects frames with both or neither", () => {
    expect(
      parseClientMessage(
        JSON.stringify({ type: "auth", linkToken: "link-token" })
      )
    ).toEqual({
      ok: true,
      message: { type: "auth", linkToken: "link-token" },
    });
    for (const bad of [
      { type: "auth" },
      { type: "auth", token: "pass", linkToken: "link" },
      { type: "auth", linkToken: 123 },
      { type: "auth", linkToken: null },
      { type: "auth", token: "pass", extra: true },
    ]) {
      const result = parseClientMessage(JSON.stringify(bad));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_PAYLOAD");
      }
    }
  });

  test("accepts elementChange with fileRefs and optional server auth field", () => {
    const result = parseClientMessage(
      JSON.stringify({
        type: "elementChange",
        data: [validElement],
        fileRefs: { [validFileRef.id]: validFileRef },
      })
    );
    expect(result.ok).toBe(true);
    if (result.ok && result.message.type === "elementChange") {
      expect(result.message.fileRefs?.["ref-1"]).toEqual(validFileRef);
    }

    const serverShape = ExcalidrawElementChangeSchema.safeParse({
      type: "elementChange",
      data: [validElement],
      files: { [validFile.id]: validFile },
      fileRefs: { [validFileRef.id]: validFileRef },
      revision: 3,
      auth: { protected: true, role: "viewer" },
    });
    expect(serverShape.success).toBe(true);
    expect(
      ServerMessageSchema.safeParse({
        type: "elementChange",
        data: [validElement],
        files: {},
        revision: 3,
        auth: { protected: false, role: "editor" },
      }).success
    ).toBe(true);
    expect(
      ExcalidrawElementChangeSchema.safeParse({
        type: "elementChange",
        data: [validElement],
        auth: { protected: true, role: "editor", grant: "owner" },
      }).success
    ).toBe(true);
  });

  test("rejects overlapping inline file and fileRef ids and too many refs", () => {
    const overlap = parseClientMessage(
      JSON.stringify({
        type: "elementChange",
        data: [],
        files: { shared: { ...validFile, id: "shared" } },
        fileRefs: {
          shared: { ...validFileRef, id: "shared" },
        },
      })
    );
    expect(overlap.ok).toBe(false);
    if (!overlap.ok) {
      expect(overlap.code).toBe("INVALID_PAYLOAD");
    }

    const fileRefs: Record<string, typeof validFileRef> = {};
    for (
      let index = 0;
      index <= MAX_FILE_REFS_PER_MESSAGE;
      index += 1
    ) {
      fileRefs[`r-${index}`] = { ...validFileRef, id: `r-${index}` };
    }
    const tooMany = parseClientMessage(
      JSON.stringify({ type: "elementChange", data: [], fileRefs })
    );
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) {
      expect(tooMany.code).toBe("INVALID_PAYLOAD");
    }

    const badRef = parseClientMessage(
      JSON.stringify({
        type: "elementChange",
        data: [],
        fileRefs: { bad: { ...validFileRef, dataURL: "data:image/png;base64,AA" } },
      })
    );
    expect(badRef.ok).toBe(false);
  });

  test("error messages accept optional retryAfterMs", () => {
    expect(
      ErrorMessageSchema.safeParse({
        type: "error",
        code: "RATE_LIMITED",
        message: "Slow down",
        retryAfterMs: 250,
      }).success
    ).toBe(true);
    expect(
      ErrorMessageSchema.safeParse({
        type: "error",
        code: "RATE_LIMITED",
        message: "Slow down",
      }).success
    ).toBe(true);
    expect(
      ErrorMessageSchema.safeParse({
        type: "error",
        code: "RATE_LIMITED",
        message: "Slow down",
        retryAfterMs: -1,
      }).success
    ).toBe(false);
  });
});

describe("room metadata schemas", () => {
  test("exposes the 80 code point room name limit", () => {
    expect(MAX_ROOM_NAME_LENGTH).toBe(80);
  });

  test("parses nullable name and updatedAt room meta", () => {
    expect(RoomMetaSchema.parse({ name: null, updatedAt: null })).toEqual({
      name: null,
      updatedAt: null,
    });
    expect(RoomMetaSchema.parse({ name: "Team board", updatedAt: 123 })).toEqual({
      name: "Team board",
      updatedAt: 123,
    });
    expect(RoomMetaSchema.safeParse({ name: 1, updatedAt: 123 }).success).toBe(
      false
    );
    expect(
      RoomMetaSchema.safeParse({ name: "ok", updatedAt: "now" }).success
    ).toBe(false);
    expect(RoomMetaSchema.safeParse({ name: "ok" }).success).toBe(false);
  });

  test("parses meta server messages and includes them in ServerMessageSchema", () => {
    const meta = { type: "meta", name: "Team board", updatedAt: 123 };
    expect(RoomMetaMessageSchema.parse(meta)).toEqual(meta);
    expect(ServerMessageSchema.parse(meta)).toEqual(meta);
    expect(
      ServerMessageSchema.parse({ type: "meta", name: null, updatedAt: null })
    ).toEqual({ type: "meta", name: null, updatedAt: null });
    expect(
      RoomMetaMessageSchema.safeParse({ type: "meta", name: 1, updatedAt: 2 })
        .success
    ).toBe(false);
    expect(
      RoomMetaMessageSchema.safeParse({ type: "meta", name: "x" }).success
    ).toBe(false);
    expect(
      ServerMessageSchema.safeParse({ type: "meta", name: "x", updatedAt: 1 })
        .success
    ).toBe(true);
  });
});

describe("share link schemas", () => {
  test("exports the token size, kinds, view access, and error codes", () => {
    expect(SHARE_LINK_TOKEN_BYTES).toBe(32);
    expect(ShareLinkKindSchema.parse("view")).toBe("view");
    expect(ShareLinkKindSchema.parse("edit")).toBe("edit");
    expect(ShareLinkKindSchema.safeParse("owner").success).toBe(false);
    expect(ViewAccessSchema.parse("public")).toBe("public");
    expect(ViewAccessSchema.parse("link")).toBe("link");
    expect(ViewAccessSchema.safeParse("private").success).toBe(false);
    expect(ShareLinkInfoSchema.parse({ active: true, createdAt: 10 })).toEqual({
      active: true,
      createdAt: 10,
    });
    expect(ShareLinkInfoSchema.safeParse({ active: true }).success).toBe(false);
    expect(WS_ERROR_CODES).toContain("LINK_REQUIRED");
    expect(WS_ERROR_CODES).toContain("INVALID_LINK");
  });

  test("parses room links state and server messages", () => {
    const state = {
      viewAccess: "link",
      links: {
        view: { active: true, createdAt: 123 },
        edit: { active: false, createdAt: null },
      },
    };
    expect(RoomLinksStateSchema.parse(state)).toEqual(state);
    const message = { type: "links", ...state };
    expect(RoomLinksMessageSchema.parse(message)).toEqual(message);
    expect(ServerMessageSchema.parse(message)).toEqual(message);
    expect(
      RoomLinksMessageSchema.safeParse({ type: "links", viewAccess: "link" })
        .success
    ).toBe(false);
    expect(
      ShareLinkInfoSchema.safeParse({ active: false, createdAt: undefined })
        .success
    ).toBe(false);
  });

  test("allows optional viewAccess on auth state messages", () => {
    expect(
      AuthStateMessageSchema.parse({
        type: "auth",
        protected: true,
        role: "viewer",
        viewAccess: "link",
      })
    ).toEqual({
      type: "auth",
      protected: true,
      role: "viewer",
      viewAccess: "link",
    });
    expect(
      ServerMessageSchema.safeParse({
        type: "auth",
        protected: true,
        role: "viewer",
        viewAccess: "private",
      }).success
    ).toBe(false);
  });

  test("allows optional socket grant on auth state messages", () => {
    expect(
      AuthStateMessageSchema.parse({
        type: "auth",
        protected: true,
        role: "viewer",
        viewAccess: "public",
        grant: "view-link",
      })
    ).toEqual({
      type: "auth",
      protected: true,
      role: "viewer",
      viewAccess: "public",
      grant: "view-link",
    });
    expect(
      ServerMessageSchema.safeParse({
        type: "auth",
        protected: true,
        role: "viewer",
        grant: "admin",
      }).success
    ).toBe(false);
    expect(
      AuthStateMessageSchema.parse({
        type: "auth",
        protected: false,
        role: "editor",
        viewAccess: "link",
        grant: "owner",
      }).grant
    ).toBe("owner");
  });
});

describe("pointer metadata schema", () => {
  test("accepts optional tool, button, and trimmed username", () => {
    const result = parseClientMessage(
      JSON.stringify({
        type: "pointer",
        data: {
          userId: "u1",
          x: 1,
          y: 2,
          tool: "laser",
          button: "down",
          username: "  Alice  ",
        },
      })
    );
    expect(result).toEqual({
      ok: true,
      message: {
        type: "pointer",
        data: {
          userId: "u1",
          x: 1,
          y: 2,
          tool: "laser",
          button: "down",
          username: "Alice",
        },
      },
    });
  });

  test("accepts each optional field independently and preserves legacy frames", () => {
    for (const extra of [
      { tool: "pointer" },
      { tool: "laser" },
      { button: "up" },
      { button: "down" },
      { username: "Bob" },
    ]) {
      const result = parseClientMessage(
        JSON.stringify({
          type: "pointer",
          data: { userId: "u1", x: 0, y: 0, ...extra },
        })
      );
      expect(result.ok).toBe(true);
    }
    const legacy = parseClientMessage(
      JSON.stringify({
        type: "pointer",
        data: { userId: "u1", x: 0, y: 0 },
      })
    );
    expect(legacy).toEqual({
      ok: true,
      message: { type: "pointer", data: { userId: "u1", x: 0, y: 0 } },
    });
  });

  test("rejects invalid tool, button, and usernames", () => {
    const badValues: Array<Record<string, unknown>> = [
      { tool: "hand" },
      { tool: null },
      { button: "pressed" },
      { button: 1 },
      { username: "" },
      { username: "   " },
      { username: "x".repeat(65) },
      { username: 123 },
      { username: "bad\u0000name" },
      { username: "line\nbreak" },
      { username: "carriage\rreturn" },
      { username: "tab\there" },
      { username: "delete\u007f" },
      { username: "c1\u0085control" },
      { username: "trailing\n" },
    ];
    for (const extra of badValues) {
      const result = parseClientMessage(
        JSON.stringify({
          type: "pointer",
          data: { userId: "u1", x: 0, y: 0, ...extra },
        })
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_PAYLOAD");
      }
    }
  });

  test("accepts a 64-character username after trimming", () => {
    const name = "a".repeat(64);
    const result = PointerEventSchema.safeParse({
      type: "pointer",
      data: { userId: "u1", x: 0, y: 0, username: `  ${name}  ` },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.data.username).toBe(name);
    }
  });
});

describe("follow message schema", () => {
  test("accepts follow and unfollow frames through parse and server schemas", () => {
    for (const action of ["follow", "unfollow"] as const) {
      const message = {
        type: "follow",
        data: { userId: "u-a", targetUserId: "u-b", action },
      };
      expect(parseClientMessage(JSON.stringify(message))).toEqual({
        ok: true,
        message,
      });
      expect(ServerMessageSchema.safeParse(message)).toEqual({
        success: true,
        data: message,
      });
    }
  });

  test("rejects missing ids, bad actions, and oversized ids", () => {
    const base = {
      type: "follow",
      data: { userId: "u-a", targetUserId: "u-b", action: "follow" },
    };
    const bad = [
      { ...base, data: { ...base.data, userId: "" } },
      { ...base, data: { ...base.data, targetUserId: "" } },
      { ...base, data: { ...base.data, action: "toggle" } },
      { ...base, data: { ...base.data, action: "FOLLOW" } },
      { ...base, data: { ...base.data, userId: 42 } },
      { ...base, data: { ...base.data, targetUserId: null } },
      {
        ...base,
        data: {
          ...base.data,
          userId: "x".repeat(PROTOCOL_LIMITS.maxIdLength + 1),
        },
      },
      {
        ...base,
        data: {
          ...base.data,
          targetUserId: "x".repeat(PROTOCOL_LIMITS.maxIdLength + 1),
        },
      },
      { ...base, data: null },
      { ...base, data: undefined },
    ];
    for (const payload of bad) {
      const result = parseClientMessage(JSON.stringify(payload));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_PAYLOAD");
      }
    }
  });
});

describe("viewport message schema", () => {
  test("accepts valid bounds including degenerate and negative coordinates", () => {
    for (const bounds of [
      [0, 0, 100, 200],
      [-50.5, -25, 10.25, 0],
      [5, 5, 5, 5],
      [0, 0, 0, 10],
    ]) {
      const message = {
        type: "viewport",
        data: { userId: "u-a", bounds },
      };
      expect(parseClientMessage(JSON.stringify(message))).toEqual({
        ok: true,
        message,
      });
      expect(ServerMessageSchema.safeParse(message)).toEqual({
        success: true,
        data: message,
      });
    }
  });

  test("rejects unordered, non-finite, malformed, and oversized bounds", () => {
    const base = {
      type: "viewport",
      data: { userId: "u-a", bounds: [0, 0, 100, 100] },
    };
    const bad = [
      { ...base, data: { ...base.data, bounds: [10, 0, 5, 10] } },
      { ...base, data: { ...base.data, bounds: [0, 10, 10, 5] } },
      { ...base, data: { ...base.data, bounds: [0, 0, 100] } },
      { ...base, data: { ...base.data, bounds: [0, 0, 100, 100, 100] } },
      { ...base, data: { ...base.data, bounds: ["0", 0, 100, 100] } },
      { ...base, data: { ...base.data, bounds: [0, null, 100, 100] } },
      { ...base, data: { ...base.data, bounds: null } },
      { ...base, data: { ...base.data, bounds: [0, 0, Infinity, 100] } },
      { ...base, data: { ...base.data, bounds: [0, 0, NaN, 100] } },
      { ...base, data: { ...base.data, bounds: [0, -Infinity, 100, 100] } },
      { ...base, data: { ...base.data, userId: "" } },
      {
        ...base,
        data: {
          ...base.data,
          userId: "x".repeat(PROTOCOL_LIMITS.maxIdLength + 1),
        },
      },
      { ...base, data: null },
    ];
    for (const payload of bad) {
      const direct = ViewportEventSchema.safeParse(payload);
      expect(direct.success).toBe(false);
      // JSON cannot represent non-finite numbers; they serialize as null and
      // are still rejected as invalid payloads by the client parser.
      const result = parseClientMessage(JSON.stringify(payload));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_PAYLOAD");
      }
    }
  });
});

describe("presentation message schema", () => {
  const validFrames = [
    {
      type: "presentation",
      data: {
        userId: "u-a",
        action: "start",
        slideId: "frame-1",
        slideIndex: 0,
        slideCount: 3,
        username: "Alice",
      },
    },
    {
      type: "presentation",
      data: {
        userId: "u-a",
        action: "slide",
        slideId: "frame-2",
        slideIndex: 1,
        slideCount: 3,
      },
    },
    {
      type: "presentation",
      data: {
        userId: "u-a",
        action: "stop",
        slideId: null,
        slideIndex: 0,
        slideCount: 0,
      },
    },
  ];

  test("accepts start/slide/stop frames through parse and server schemas", () => {
    for (const message of validFrames) {
      expect(parseClientMessage(JSON.stringify(message))).toEqual({
        ok: true,
        message,
      });
      expect(ServerMessageSchema.safeParse(message)).toEqual({
        success: true,
        data: message,
      });
      expect(PresentationEventSchema.safeParse(message).success).toBe(true);
    }
  });

  test("rejects invalid actions, slide fields, indexes, and usernames", () => {
    const base = validFrames[0]!;
    const bad = [
      { ...base, data: { ...base.data, action: "pause" } },
      { ...base, data: { ...base.data, action: "SLIDE" } },
      { ...base, data: { ...base.data, userId: "" } },
      { ...base, data: { ...base.data, userId: 42 } },
      {
        ...base,
        data: {
          ...base.data,
          userId: "x".repeat(PROTOCOL_LIMITS.maxIdLength + 1),
        },
      },
      { ...base, data: { ...base.data, slideId: 123 } },
      { ...base, data: { ...base.data, slideId: "" } },
      {
        ...base,
        data: {
          ...base.data,
          slideId: "x".repeat(PROTOCOL_LIMITS.maxIdLength + 1),
        },
      },
      { ...base, data: { ...base.data, slideIndex: -1 } },
      { ...base, data: { ...base.data, slideIndex: 1.5 } },
      { ...base, data: { ...base.data, slideIndex: "0" } },
      { ...base, data: { ...base.data, slideCount: -1 } },
      { ...base, data: { ...base.data, slideCount: 2.2 } },
      { ...base, data: { ...base.data, slideCount: null } },
      { ...base, data: { ...base.data, username: "Bad\u0007Name" } },
      { ...base, data: { ...base.data, username: "" } },
      { ...base, data: { ...base.data, username: "x".repeat(65) } },
      { ...base, data: { ...base.data, slideId: undefined } },
      { ...base, data: null },
      { ...base, data: undefined },
    ];
    for (const payload of bad) {
      expect(PresentationEventSchema.safeParse(payload).success).toBe(false);
      const result = parseClientMessage(JSON.stringify(payload));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_PAYLOAD");
      }
    }
  });
});
