import { describe, expect, test } from "bun:test";
import {
  PDF_PRODUCER,
  createPdf,
  encodePdfTextString,
  formatPdfDate,
  formatPdfNumber,
  type PdfPage,
} from "../../src/react-app/pdf/pdf-writer";

/** Byte-preserving view: one JS char per byte, so string indices are offsets. */
const binaryString = (bytes: Uint8Array): string => {
  let out = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    out += String.fromCharCode(
      ...bytes.subarray(index, Math.min(index + chunkSize, bytes.length))
    );
  }
  return out;
};

/** Deterministic fake JPEG payload; the writer only treats it as opaque bytes. */
const jpegBytes = (seed: number, length = 64): Uint8Array => {
  const bytes = new Uint8Array(length);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[length - 2] = 0xff;
  bytes[length - 1] = 0xd9;
  for (let index = 2; index < length - 2; index += 1) {
    bytes[index] = (seed * 31 + index * 17) & 0xff;
  }
  return bytes;
};

const page = (overrides: Partial<PdfPage> = {}): PdfPage => ({
  widthPt: 842,
  heightPt: 421,
  image: {
    kind: "jpeg",
    bytes: jpegBytes(1),
    widthPx: 2400,
    heightPx: 1200,
  },
  ...overrides,
});

interface ParsedXref {
  xrefOffset: number;
  entries: Array<{ offset: number; generation: number; kind: "n" | "f" }>;
  size: number;
  rootId: number;
  infoId: number;
  startxref: number;
}

const parseXref = (bytes: Uint8Array): ParsedXref => {
  const text = binaryString(bytes);
  const startxrefMatch = /startxref\n(\d+)\n%%EOF\n$/.exec(text);
  expect(startxrefMatch).not.toBeNull();
  const startxref = Number(startxrefMatch![1]);
  expect(text.slice(startxref, startxref + 5)).toBe("xref\n");

  const headerMatch = /^xref\n0 (\d+)\n/.exec(text.slice(startxref));
  expect(headerMatch).not.toBeNull();
  const entryCount = Number(headerMatch![1]);
  const tableStart = startxref + headerMatch![0].length;
  const entries: ParsedXref["entries"] = [];
  for (let index = 0; index < entryCount; index += 1) {
    const entry = text.slice(tableStart + index * 20, tableStart + (index + 1) * 20);
    const match = /^(\d{10}) (\d{5}) ([nf]) \n$/.exec(entry);
    expect(match).not.toBeNull();
    entries.push({
      offset: Number(match![1]),
      generation: Number(match![2]),
      kind: match![3] as "n" | "f",
    });
  }
  const trailerStart = tableStart + entryCount * 20;
  const trailerEnd = text.indexOf("startxref\n", trailerStart);
  const trailer = text.slice(trailerStart, trailerEnd);
  const trailerMatch =
    /^trailer\n<< \/Size (\d+) \/Root (\d+) 0 R \/Info (\d+) 0 R >>\n$/.exec(trailer);
  expect(trailerMatch).not.toBeNull();
  return {
    xrefOffset: startxref,
    entries,
    size: Number(trailerMatch![1]),
    rootId: Number(trailerMatch![2]),
    infoId: Number(trailerMatch![3]),
    startxref,
  };
};

const readObjectBody = (
  bytes: Uint8Array,
  entry: { offset: number; generation: number }
): { id: number; body: string; offset: number } => {
  const text = binaryString(bytes);
  const header = /^(\d+) 0 obj\n/.exec(text.slice(entry.offset));
  expect(header).not.toBeNull();
  expect(entry.generation).toBe(0);
  const bodyStart = entry.offset + header![0].length;
  const end = text.indexOf("\nendobj\n", bodyStart);
  expect(end).toBeGreaterThanOrEqual(bodyStart);
  return {
    id: Number(header![1]),
    body: text.slice(bodyStart, end),
    offset: entry.offset,
  };
};

const readStreamAt = (
  bytes: Uint8Array,
  objectOffset: number
): { dictionary: string; data: Uint8Array } => {
  const text = binaryString(bytes);
  const header = /^\d+ 0 obj\n/.exec(text.slice(objectOffset));
  expect(header).not.toBeNull();
  const dictionaryStart = objectOffset + header![0].length;
  const streamKeyword = text.indexOf("\nstream\n", dictionaryStart);
  expect(streamKeyword).toBeGreaterThanOrEqual(dictionaryStart);
  const dictionary = text.slice(dictionaryStart, streamKeyword);
  const lengthMatch = /\/Length (\d+)/.exec(dictionary);
  expect(lengthMatch).not.toBeNull();
  const length = Number(lengthMatch![1]);
  const dataStart = streamKeyword + "\nstream\n".length;
  const data = bytes.slice(dataStart, dataStart + length);
  expect(text.slice(dataStart + length, dataStart + length + "\nendstream".length)).toBe(
    "\nendstream"
  );
  return { dictionary, data };
};

describe("createPdf header and structure", () => {
  test("starts with %PDF-1.4, a binary comment line and ends with %%EOF", () => {
    const pdf = createPdf([page()]);
    expect(binaryString(pdf.subarray(0, 9))).toBe("%PDF-1.4\n");
    expect(Array.from(pdf.subarray(9, 15))).toEqual([
      0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a,
    ]);
    expect(binaryString(pdf.subarray(pdf.length - 6))).toBe("%%EOF\n");
  });

  test("emits the expected object count, page tree and trailer", () => {
    const pdf = createPdf([page()]);
    const text = binaryString(pdf);
    const objectHeaders = text.match(/\n\d+ 0 obj\n/g) ?? [];
    // 1 catalog + 2 pages + (page, content, image) + Info = 6.
    expect(objectHeaders.length).toBe(6);
    expect(text).toContain("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>");
    expect(text).toContain(
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>"
    );

    const xref = parseXref(pdf);
    expect(xref.size).toBe(7);
    expect(xref.entries.length).toBe(7);
    expect(xref.entries[0]).toEqual({ offset: 0, generation: 65535, kind: "f" });
    expect(xref.rootId).toBe(1);
    expect(xref.infoId).toBe(6);
    expect(text.slice(xref.xrefOffset, xref.xrefOffset + 5)).toBe("xref\n");
  });

  test("every in-use xref offset points at its own `N 0 obj` header", () => {
    const pdf = createPdf([page(), page(), page()]);
    const text = binaryString(pdf);
    const xref = parseXref(pdf);
    expect(xref.entries.length).toBe(xref.size);
    for (let id = 1; id < xref.entries.length; id += 1) {
      const entry = xref.entries[id]!;
      expect(entry.kind).toBe("n");
      expect(entry.generation).toBe(0);
      expect(text.slice(entry.offset, entry.offset + `${id} 0 obj\n`.length)).toBe(
        `${id} 0 obj\n`
      );
      expect(readObjectBody(pdf, entry).id).toBe(id);
    }
  });

  test("each xref entry is exactly 20 bytes", () => {
    const pdf = createPdf([page(), page()]);
    const text = binaryString(pdf);
    const xref = parseXref(pdf);
    const xrefStart = text.indexOf("xref\n0 ");
    expect(xrefStart).toBeGreaterThan(0);
    const header = /^xref\n0 \d+\n/.exec(text.slice(xrefStart));
    expect(header).not.toBeNull();
    const tableStart = xrefStart + header![0].length;
    const tableEnd = text.indexOf("trailer\n", tableStart);
    expect(tableEnd - tableStart).toBe(xref.size * 20);
  });
});

describe("createPdf pages", () => {
  test("multiple pages each get a page, content stream and image XObject", () => {
    const images = [jpegBytes(1, 40), jpegBytes(2, 55), jpegBytes(3, 70)];
    const pages: PdfPage[] = images.map((bytes, index) => ({
      widthPt: 842 - index * 10,
      heightPt: 421 + index * 10,
      image: {
        kind: "jpeg",
        bytes,
        widthPx: 2400 - index * 100,
        heightPx: 1200 + index * 50,
      },
    }));
    const pdf = createPdf(pages);
    const text = binaryString(pdf);
    const xref = parseXref(pdf);

    // 3 + 3 * 3 = 12 objects.
    expect(xref.entries.length).toBe(13);
    expect(text).toContain(
      "/Type /Pages /Kids [3 0 R 6 0 R 9 0 R] /Count 3"
    );

    const pagesEntry = xref.entries[2]!;
    expect(readObjectBody(pdf, pagesEntry).body).toContain("/Count 3");

    pages.forEach((expected, index) => {
      const pageId = 3 + index * 3;
      const contentId = pageId + 1;
      const imageId = pageId + 2;
      const pageObject = readObjectBody(pdf, xref.entries[pageId]!);
      expect(pageObject.id).toBe(pageId);
      expect(pageObject.body).toContain("/Type /Page ");
      expect(pageObject.body).toContain("/Parent 2 0 R");
      expect(pageObject.body).toContain(
        `/MediaBox [0 0 ${expected.widthPt} ${expected.heightPt}]`
      );
      expect(pageObject.body).toContain(`/Im0 ${imageId} 0 R`);
      expect(pageObject.body).toContain(`/Contents ${contentId} 0 R`);

      const content = readStreamAt(pdf, xref.entries[contentId]!.offset);
      expect(binaryString(content.data)).toBe(
        `q\n${expected.widthPt} 0 0 ${expected.heightPt} 0 0 cm\n/Im0 Do\nQ`
      );

      const image = readStreamAt(pdf, xref.entries[imageId]!.offset);
      expect(image.dictionary).toContain("/Subtype /Image");
      expect(image.dictionary).toContain("/ColorSpace /DeviceRGB");
      expect(image.dictionary).toContain("/BitsPerComponent 8");
      expect(image.dictionary).toContain("/Filter /DCTDecode");
      expect(image.dictionary).toContain(
        `/Width ${expected.image.widthPx} /Height ${expected.image.heightPx}`
      );
      expect(Array.from(image.data)).toEqual(Array.from(expected.image.bytes));
    });
  });
});

describe("createPdf metadata", () => {
  test("escapes parentheses and backslashes in ASCII titles and authors", () => {
    const pdf = createPdf([page()], {
      title: "Q&A (draft) \\ final",
      author: "Ada (Lovelace)",
    });
    const text = binaryString(pdf);
    expect(text).toContain("/Title (Q&A \\(draft\\) \\\\ final)");
    expect(text).toContain("/Author (Ada \\(Lovelace\\))");
    expect(text).toContain(`/Producer (${PDF_PRODUCER})`);
  });

  test("encodes non-ASCII strings as UTF-16BE hex with a BOM", () => {
    const title = "Café ☕ 日本";
    let expectedHex = "FEFF";
    for (let index = 0; index < title.length; index += 1) {
      expectedHex += title
        .charCodeAt(index)
        .toString(16)
        .toUpperCase()
        .padStart(4, "0");
    }
    const pdf = createPdf([page()], { title });
    const text = binaryString(pdf);
    expect(text).toContain(`/Title <${expectedHex}>`);

    // Emoji are surrogate pairs in JS; each UTF-16 code unit becomes 4 hex digits.
    expect(encodePdfTextString("🚀")).toBe("<FEFFD83DDE80>");
  });

  test("formats creationDate as a UTC PDF date", () => {
    const pdf = createPdf([page()], {
      title: "Deck",
      creationDate: new Date(Date.UTC(2026, 11, 19, 10, 30, 5)),
    });
    const text = binaryString(pdf);
    expect(text).toContain("/CreationDate (D:20261219103005Z)");
    expect(formatPdfDate(new Date("2020-01-02T03:04:05.678Z"))).toBe(
      "D:20200102030405Z"
    );
  });

  test("omits optional metadata entries when not provided", () => {
    const pdf = createPdf([page()]);
    const text = binaryString(pdf);
    expect(text).not.toContain("/Title");
    expect(text).not.toContain("/Author");
    expect(text).not.toContain("/CreationDate");
    expect(text).toContain(`/Producer (${PDF_PRODUCER})`);
  });

  test("rejects invalid metadata values", () => {
    expect(() =>
      createPdf([page()], { title: 42 as unknown as string })
    ).toThrow(TypeError);
    expect(() =>
      createPdf([page()], { creationDate: new Date("not a date") })
    ).toThrow(RangeError);
  });
});

describe("encodePdfTextString", () => {
  test("keeps printable ASCII literal and escapes delimiters", () => {
    expect(encodePdfTextString("plain text")).toBe("(plain text)");
    expect(encodePdfTextString("(a) \\ b")).toBe("(\\(a\\) \\\\ b)");
    expect(encodePdfTextString("")).toBe("()");
  });

  test("switches to UTF-16BE hex for control characters and non-ASCII", () => {
    expect(encodePdfTextString("line\nbreak")).toBe("<FEFF006C0069006E0065000A0062007200650061006B>");
    expect(encodePdfTextString("é")).toBe("<FEFF00E9>");
  });
});

describe("formatPdfNumber", () => {
  test("rounds to four decimals and avoids exponent notation", () => {
    expect(formatPdfNumber(842)).toBe("842");
    expect(formatPdfNumber(421.5)).toBe("421.5");
    expect(formatPdfNumber(595.27559)).toBe("595.2756");
    expect(formatPdfNumber(0.00001)).toBe("0");
    expect(formatPdfNumber(-0)).toBe("0");
    expect(formatPdfNumber(1e-7)).toBe("0");
    expect(formatPdfNumber(123456789)).toBe("123456789");
  });

  test("rejects non-finite values", () => {
    expect(() => formatPdfNumber(Number.NaN)).toThrow(RangeError);
    expect(() => formatPdfNumber(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe("createPdf validation", () => {
  test("requires at least one page", () => {
    expect(() => createPdf([])).toThrow("at least one page");
  });

  test("rejects invalid page dimensions", () => {
    expect(() => createPdf([page({ widthPt: 0 })])).toThrow(RangeError);
    expect(() => createPdf([page({ heightPt: -10 })])).toThrow(RangeError);
    expect(() => createPdf([page({ widthPt: Number.NaN })])).toThrow(RangeError);
  });

  test("rejects invalid image payloads", () => {
    expect(() =>
      createPdf([
        page({
          image: { kind: "jpeg", bytes: new Uint8Array(), widthPx: 10, heightPx: 10 },
        }),
      ])
    ).toThrow(RangeError);
    expect(() =>
      createPdf([
        page({
          image: {
            kind: "png" as unknown as "jpeg",
            bytes: jpegBytes(1),
            widthPx: 10,
            heightPx: 10,
          },
        }),
      ])
    ).toThrow(TypeError);
    expect(() =>
      createPdf([
        page({
          image: { kind: "jpeg", bytes: jpegBytes(1), widthPx: 10.5, heightPx: 10 },
        }),
      ])
    ).toThrow(RangeError);
    expect(() =>
      createPdf([
        page({
          image: {
            kind: "jpeg",
            bytes: "not bytes" as unknown as Uint8Array,
            widthPx: 10,
            heightPx: 10,
          },
        }),
      ])
    ).toThrow(RangeError);
  });
});

describe("round-trip through our own xref parser", () => {
  test("resolves catalog, pages, streams, images and Info from the xref table", () => {
    const firstImage = jpegBytes(7, 128);
    const secondImage = jpegBytes(9, 96);
    const pdf = createPdf(
      [
        {
          widthPt: 842,
          heightPt: 595.28,
          image: { kind: "jpeg", bytes: firstImage, widthPx: 2400, heightPx: 1697 },
        },
        {
          widthPt: 595.28,
          heightPt: 842,
          image: { kind: "jpeg", bytes: secondImage, widthPx: 1600, heightPx: 2263 },
        },
      ],
      { title: "Round trip (v2)", author: "Zoë", creationDate: new Date(0) }
    );

    const xref = parseXref(pdf);
    expect(xref.size).toBe(10);
    expect(xref.entries.length).toBe(10);

    // Catalog -> Pages.
    const catalog = readObjectBody(pdf, xref.entries[xref.rootId]!);
    expect(catalog.body).toContain("/Type /Catalog");
    const pagesRef = /\/Pages (\d+) 0 R/.exec(catalog.body);
    expect(pagesRef).not.toBeNull();
    const pages = readObjectBody(pdf, xref.entries[Number(pagesRef![1])]!);
    const kids = /\/Kids \[([^\]]+)\]/.exec(pages.body);
    expect(kids).not.toBeNull();
    const kidIds = kids![1]
      .trim()
      .split(/\s+/)
      .filter((token) => token !== "0" && token !== "R")
      .map(Number);
    expect(kidIds).toEqual([3, 6]);
    expect(pages.body).toContain(`/Count ${kidIds.length}`);

    const expectedImages = [firstImage, secondImage];
    const expectedBoxes = [
      [842, 595.28],
      [595.28, 842],
    ];
    kidIds.forEach((kidId, index) => {
      const pageObject = readObjectBody(pdf, xref.entries[kidId]!);
      const box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(pageObject.body);
      expect(box).not.toBeNull();
      expect([Number(box![1]), Number(box![2])]).toEqual(expectedBoxes[index]!);
      const contentId = Number(/\/Contents (\d+) 0 R/.exec(pageObject.body)![1]);
      const imageId = Number(/\/Im0 (\d+) 0 R/.exec(pageObject.body)![1]);

      const content = readStreamAt(pdf, xref.entries[contentId]!.offset);
      expect(binaryString(content.data)).toContain("/Im0 Do");
      const image = readStreamAt(pdf, xref.entries[imageId]!.offset);
      expect(Array.from(image.data)).toEqual(Array.from(expectedImages[index]!));
    });

    // Info dictionary strings decode back to the original values.
    const info = readObjectBody(pdf, xref.entries[xref.infoId]!);
    expect(info.body).toContain("/Title (Round trip \\(v2\\))");
    expect(info.body).toContain("/Author <FEFF005A006F00EB>");
    expect(info.body).toContain("/CreationDate (D:19700101000000Z)");
  });
});

describe("createPdf binary integrity", () => {
  test("image bytes containing PDF delimiters survive untouched", () => {
    const tricky = new Uint8Array([
      0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, // "%PDF-1.4\n"
      0x65, 0x6e, 0x64, 0x73, 0x74, 0x72, 0x65, 0x61, 0x6d, 0x0a, // "endstream\n"
      0x73, 0x74, 0x61, 0x72, 0x74, 0x78, 0x72, 0x65, 0x66, 0x0a, // "startxref\n"
    ]);
    const pdf = createPdf([
      page({
        image: { kind: "jpeg", bytes: tricky, widthPx: 4, heightPx: 3 },
      }),
    ]);
    const xref = parseXref(pdf);
    const imageId = 5;
    const stream = readStreamAt(pdf, xref.entries[imageId]!.offset);
    expect(Array.from(stream.data)).toEqual(Array.from(tricky));
    // Offsets still resolve after the embedded delimiters.
    expect(binaryString(pdf.subarray(xref.entries[6]!.offset, xref.entries[6]!.offset + 10))).toBe(
      "6 0 obj\n<<"
    );
  });
});
