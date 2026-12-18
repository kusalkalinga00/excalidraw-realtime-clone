import { describe, expect, test } from "bun:test";
import {
  getUtf8ByteLength,
  parseClientMessage,
  PROTOCOL_LIMITS,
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
