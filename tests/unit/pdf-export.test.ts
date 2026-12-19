import { afterEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_PDF_FILENAME_BASE,
  PDF_BACKGROUND_DARK,
  PDF_BACKGROUND_LIGHT,
  PDF_EXPORT_QUALITY_PRESETS,
  PDF_FILENAME_MAX_BASE_LENGTH,
  PDF_PAGE_LONG_EDGE_PT,
  buildExcalidrawRenderItem,
  buildPdfFilename,
  computeCanvasDimensions,
  computePageSize,
  createPdfAbortError,
  exportScenesToPdf,
  getPdfSceneTargets,
  isFrameLikeElement,
  isPdfAbortError,
  sanitizePdfFilenameBase,
  type ExcalidrawCanvasExportOptions,
  type ExcalidrawPdfScene,
  type ExcalidrawSceneElement,
} from "../../src/react-app/pdf/pdf-export";

describe("computeCanvasDimensions", () => {
  test("fits the long edge to maxEdgePx and returns the render scale", () => {
    expect(computeCanvasDimensions(1200, 800, 2400)).toEqual({
      width: 2400,
      height: 1600,
      scale: 2,
    });
    expect(computeCanvasDimensions(600, 1200, 2400)).toEqual({
      width: 1200,
      height: 2400,
      scale: 2,
    });
    expect(computeCanvasDimensions(4800, 2400, 2400)).toEqual({
      width: 2400,
      height: 1200,
      scale: 0.5,
    });
    expect(computeCanvasDimensions(100, 100, 2400)).toEqual({
      width: 2400,
      height: 2400,
      scale: 24,
    });
  });

  test("rounds pixel sizes and never drops below one pixel", () => {
    const result = computeCanvasDimensions(1000, 333, 2400);
    expect(result.width).toBe(2400);
    expect(result.height).toBe(799);
    expect(result.scale).toBe(2.4);
    expect(computeCanvasDimensions(10000, 1, 2400).height).toBe(1);
  });

  test("uses 2400px as the default long edge", () => {
    expect(computeCanvasDimensions(1200, 600)).toEqual({
      width: 2400,
      height: 1200,
      scale: 2,
    });
  });

  test("rejects non-positive or non-finite inputs", () => {
    expect(() => computeCanvasDimensions(0, 100, 2400)).toThrow(RangeError);
    expect(() => computeCanvasDimensions(100, -1, 2400)).toThrow(RangeError);
    expect(() => computeCanvasDimensions(Number.NaN, 100, 2400)).toThrow(RangeError);
    expect(() => computeCanvasDimensions(100, 100, 0)).toThrow(RangeError);
    expect(() => computeCanvasDimensions(100, 100, Number.POSITIVE_INFINITY)).toThrow(
      RangeError
    );
  });
});

describe("computePageSize", () => {
  test("keeps aspect ratio with an 842pt long edge (A4-ish)", () => {
    expect(PDF_PAGE_LONG_EDGE_PT).toBe(842);
    expect(computePageSize(2400, 1200)).toEqual({ widthPt: 842, heightPt: 421 });
    expect(computePageSize(1200, 2400)).toEqual({ widthPt: 421, heightPt: 842 });
    expect(computePageSize(1600, 1600)).toEqual({ widthPt: 842, heightPt: 842 });
    expect(computePageSize(2400, 1600)).toEqual({ widthPt: 842, heightPt: 561.33 });
    expect(computePageSize(1600, 2400)).toEqual({ widthPt: 561.33, heightPt: 842 });
  });

  test("supports a custom long edge", () => {
    expect(computePageSize(200, 100, 100)).toEqual({ widthPt: 100, heightPt: 50 });
  });

  test("rejects invalid dimensions", () => {
    expect(() => computePageSize(0, 100)).toThrow(RangeError);
    expect(() => computePageSize(100, Number.NaN)).toThrow(RangeError);
    expect(() => computePageSize(100, 100, -5)).toThrow(RangeError);
  });
});

describe("filename helpers", () => {
  test("builds '<room> - slides.pdf' from a room name or id", () => {
    expect(buildPdfFilename("Q4 Roadmap")).toBe("Q4 Roadmap - slides.pdf");
    expect(buildPdfFilename("room-123")).toBe("room-123 - slides.pdf");
    expect(buildPdfFilename("Café planning")).toBe("Café planning - slides.pdf");
  });

  test("replaces illegal filename characters and collapses whitespace", () => {
    expect(sanitizePdfFilenameBase('  Q4 / Roadmap: "Final"?  ')).toBe(
      "Q4 Roadmap Final"
    );
    expect(sanitizePdfFilenameBase("a\\b/c:d*e?f\"g<h>i|j")).toBe("a b c d e f g h i j");
    expect(sanitizePdfFilenameBase("line\nbreak\tname")).toBe("line break name");
  });

  test("strips leading/trailing dots and spaces", () => {
    expect(sanitizePdfFilenameBase("../etc/passwd")).toBe("etc passwd");
    expect(sanitizePdfFilenameBase("..hidden.. ")).toBe("hidden");
    expect(sanitizePdfFilenameBase("...")).toBe(DEFAULT_PDF_FILENAME_BASE);
  });

  test("falls back for empty or missing names", () => {
    expect(sanitizePdfFilenameBase("")).toBe(DEFAULT_PDF_FILENAME_BASE);
    expect(sanitizePdfFilenameBase("   ")).toBe(DEFAULT_PDF_FILENAME_BASE);
    expect(sanitizePdfFilenameBase(null)).toBe(DEFAULT_PDF_FILENAME_BASE);
    expect(sanitizePdfFilenameBase(undefined)).toBe(DEFAULT_PDF_FILENAME_BASE);
    expect(buildPdfFilename(null)).toBe("excalidraw-room - slides.pdf");
  });

  test("caps the base name at 80 code points", () => {
    const longName = "x".repeat(200);
    expect(sanitizePdfFilenameBase(longName).length).toBe(
      PDF_FILENAME_MAX_BASE_LENGTH
    );
    // Emoji count as single code points, not two UTF-16 units.
    const emoji = "🚀".repeat(100);
    expect(Array.from(sanitizePdfFilenameBase(emoji)).length).toBe(
      PDF_FILENAME_MAX_BASE_LENGTH
    );
    const trailingDots = `${"a".repeat(79)}...`;
    expect(sanitizePdfFilenameBase(trailingDots)).toBe("a".repeat(79));
  });
});

describe("getPdfSceneTargets", () => {
  const elements: ExcalidrawSceneElement[] = [
    { id: "rect-1", type: "rectangle", isDeleted: false, frameId: "frame-b" },
    { id: "frame-a", type: "frame", isDeleted: false, frameId: null },
    { id: "frame-b", type: "frame", isDeleted: false, frameId: null },
    { id: "frame-deleted", type: "frame", isDeleted: true, frameId: null },
    { id: "magic-1", type: "magicframe", isDeleted: false, frameId: null },
  ];

  test("returns the whole scene when no frame ids are given", () => {
    expect(getPdfSceneTargets(elements)).toEqual([{ kind: "scene" }]);
    expect(getPdfSceneTargets(elements, null)).toEqual([{ kind: "scene" }]);
    expect(getPdfSceneTargets(elements, [])).toEqual([{ kind: "scene" }]);
  });

  test("returns frame targets in the given order", () => {
    expect(getPdfSceneTargets(elements, ["frame-b", "frame-a", "magic-1"])).toEqual([
      { kind: "frame", frameId: "frame-b" },
      { kind: "frame", frameId: "frame-a" },
      { kind: "frame", frameId: "magic-1" },
    ]);
  });

  test("skips deleted, unknown, non-frame and duplicate ids", () => {
    expect(
      getPdfSceneTargets(elements, [
        "frame-deleted",
        "missing",
        "rect-1",
        "frame-a",
        "frame-a",
        "frame-b",
      ])
    ).toEqual([
      { kind: "frame", frameId: "frame-a" },
      { kind: "frame", frameId: "frame-b" },
    ]);
    expect(getPdfSceneTargets(elements, ["frame-deleted", "missing"])).toEqual([]);
  });

  test("isFrameLikeElement recognises frame and magicframe only", () => {
    expect(isFrameLikeElement({ id: "a", type: "frame" })).toBe(true);
    expect(isFrameLikeElement({ id: "b", type: "magicframe" })).toBe(true);
    expect(isFrameLikeElement({ id: "c", type: "rectangle" })).toBe(false);
    expect(isFrameLikeElement({ id: "d", type: "text" })).toBe(false);
  });
});

interface FakeExporter {
  calls: ExcalidrawCanvasExportOptions[];
  exporter: {
    exportToCanvas: (options: ExcalidrawCanvasExportOptions) => Promise<HTMLCanvasElement>;
  };
}

const createFakeExporter = (): FakeExporter => {
  const calls: ExcalidrawCanvasExportOptions[] = [];
  return {
    calls,
    exporter: {
      exportToCanvas: async (options) => {
        calls.push(options);
        return { width: 100, height: 50 } as HTMLCanvasElement;
      },
    },
  };
};

const sampleScene = (): ExcalidrawPdfScene => ({
  elements: [
    { id: "frame-1", type: "frame", isDeleted: false, frameId: null },
    { id: "rect-1", type: "rectangle", isDeleted: false, frameId: "frame-1" },
    { id: "frame-2", type: "frame", isDeleted: false, frameId: null },
    { id: "rect-2", type: "rectangle", isDeleted: false, frameId: "frame-2" },
    { id: "frame-3", type: "frame", isDeleted: true, frameId: null },
    { id: "gone", type: "ellipse", isDeleted: true, frameId: null },
  ],
  files: { "file-1": { id: "file-1" } },
});

describe("buildExcalidrawRenderItem", () => {
  test("whole-scene plan renders all live elements without exportingFrame", async () => {
    const { calls, exporter } = createFakeExporter();
    const scene = sampleScene();
    const plan = buildExcalidrawRenderItem(exporter, scene);

    expect(plan.items).toEqual([{ kind: "scene" }]);
    const canvas = await plan.renderItem(plan.items[0]!);
    expect(canvas.width).toBe(100);

    expect(calls.length).toBe(1);
    const request = calls[0]!;
    expect(request.elements.map((element) => element.id)).toEqual([
      "frame-1",
      "rect-1",
      "frame-2",
      "rect-2",
    ]);
    expect(request.exportingFrame).toBeUndefined();
    expect("exportingFrame" in request).toBe(false);
    expect(request.files).toEqual(scene.files);
    expect(request.appState).toEqual({
      exportBackground: true,
      viewBackgroundColor: PDF_BACKGROUND_LIGHT,
      exportWithDarkMode: false,
    });
    expect(request.getDimensions?.(1200, 600)).toEqual({
      width: 2400,
      height: 1200,
      scale: 2,
    });
  });

  test("frame plan follows frameIds order and passes exportingFrame", async () => {
    const { calls, exporter } = createFakeExporter();
    const scene = sampleScene();
    const plan = buildExcalidrawRenderItem(exporter, scene, {
      frameIds: ["frame-2", "frame-1", "frame-3"],
      maxEdgePx: 1600,
    });

    expect(plan.items).toEqual([
      { kind: "frame", frameId: "frame-2" },
      { kind: "frame", frameId: "frame-1" },
    ]);

    await plan.renderItem(plan.items[0]!);
    await plan.renderItem(plan.items[1]!);

    expect(calls.length).toBe(2);
    expect(calls[0]!.exportingFrame?.id).toBe("frame-2");
    expect(calls[1]!.exportingFrame?.id).toBe("frame-1");
    // Only live elements are handed to Excalidraw; it filters by exportingFrame.
    expect(calls[0]!.elements.every((element) => !element.isDeleted)).toBe(true);
    expect(calls[0]!.getDimensions?.(400, 800)).toEqual({
      width: 800,
      height: 1600,
      scale: 2,
    });
  });

  test("dark mode uses Excalidraw's invert export against a white source canvas", async () => {
    const { calls, exporter } = createFakeExporter();
    const plan = buildExcalidrawRenderItem(exporter, sampleScene(), {
      darkMode: true,
      background: PDF_BACKGROUND_DARK,
    });
    await plan.renderItem(plan.items[0]!);
    expect(calls[0]!.appState).toEqual({
      exportBackground: true,
      viewBackgroundColor: PDF_BACKGROUND_LIGHT,
      exportWithDarkMode: true,
    });
  });

  test("passes custom background and export padding through", async () => {
    const { calls, exporter } = createFakeExporter();
    const scene = sampleScene();
    const scenePlan = buildExcalidrawRenderItem(exporter, scene, {
      background: "#fef3c7",
      exportPadding: 24,
    });
    await scenePlan.renderItem(scenePlan.items[0]!);
    expect(calls[0]!.appState.viewBackgroundColor).toBe("#fef3c7");
    expect(calls[0]!.exportPadding).toBe(24);

    const framePlan = buildExcalidrawRenderItem(exporter, scene, {
      frameIds: ["frame-1"],
      exportPadding: 24,
    });
    await framePlan.renderItem(framePlan.items[0]!);
    expect(calls[1]!.exportPadding).toBe(24);
  });

  test("rejects when a planned frame disappears before rendering", async () => {
    const { exporter } = createFakeExporter();
    const scene = sampleScene();
    const plan = buildExcalidrawRenderItem(exporter, scene, {
      frameIds: ["frame-1"],
    });
    const mutableScene = scene as { elements: ExcalidrawSceneElement[] };
    mutableScene.elements = mutableScene.elements.filter(
      (element) => element.id !== "frame-1"
    );
    await expect(plan.renderItem(plan.items[0]!)).rejects.toThrow(
      "no longer available"
    );
  });

  test("uses an empty files object when the scene has none", async () => {
    const { calls, exporter } = createFakeExporter();
    const plan = buildExcalidrawRenderItem(exporter, {
      elements: [{ id: "r", type: "rectangle" }],
    });
    await plan.renderItem({ kind: "scene" });
    expect(calls[0]!.files).toEqual({});
  });

  test("validates options eagerly", () => {
    const { exporter } = createFakeExporter();
    const scene = sampleScene();
    expect(() => buildExcalidrawRenderItem(exporter, scene, { maxEdgePx: 0 })).toThrow(
      RangeError
    );
    expect(() => buildExcalidrawRenderItem(exporter, scene, { background: " " })).toThrow(
      TypeError
    );
  });

  test("quality presets expose standard and high settings", () => {
    expect(PDF_EXPORT_QUALITY_PRESETS.standard.maxEdgePx).toBe(1600);
    expect(PDF_EXPORT_QUALITY_PRESETS.high).toEqual({
      maxEdgePx: 2400,
      jpegQuality: 0.92,
    });
    expect(PDF_EXPORT_QUALITY_PRESETS.standard.jpegQuality).toBeLessThan(
      PDF_EXPORT_QUALITY_PRESETS.high.jpegQuality
    );
  });
});

interface FakeCanvasRecord {
  width: number;
  height: number;
  fills: Array<{ color: string; width: number; height: number }>;
  draws: Array<{ source: unknown; width: number; height: number }>;
  toBlobTypes: Array<{ type: string | undefined; quality: number | undefined }>;
}

interface FakeDocumentEnv {
  scratches: FakeCanvasRecord[];
  restore: () => void;
}

const fakeJpeg = (seed: number): Uint8Array => {
  const bytes = new Uint8Array(16);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = seed & 0xff;
  bytes[bytes.length - 2] = 0xff;
  bytes[bytes.length - 1] = 0xd9;
  return bytes;
};

const installFakeDocument = (
  nextJpeg: () => Uint8Array | null = () => fakeJpeg(1)
): FakeDocumentEnv => {
  const globalScope = globalThis as unknown as { document?: unknown };
  const hadDocument = Object.prototype.hasOwnProperty.call(globalScope, "document");
  const previousDocument = globalScope.document;
  const scratches: FakeCanvasRecord[] = [];

  globalScope.document = {
    createElement: (tag: string) => {
      if (tag !== "canvas") {
        throw new Error(`unexpected element ${tag}`);
      }
      const record: FakeCanvasRecord = {
        width: 0,
        height: 0,
        fills: [],
        draws: [],
        toBlobTypes: [],
      };
      const scratch = {
        get width() {
          return record.width;
        },
        set width(value: number) {
          record.width = value;
        },
        get height() {
          return record.height;
        },
        set height(value: number) {
          record.height = value;
        },
        getContext: (kind: string) => {
          if (kind !== "2d") {
            return null;
          }
          return {
            fillStyle: "#000000",
            fillRect(this: { fillStyle: string }, x: number, y: number, w: number, h: number) {
              record.fills.push({ color: this.fillStyle, width: w, height: h });
            },
            drawImage: (_source: unknown, _x: number, _y: number, w: number, h: number) => {
              record.draws.push({ source: _source, width: w, height: h });
            },
          };
        },
        toBlob: (
          callback: (blob: Blob | null) => void,
          type?: string,
          quality?: number
        ) => {
          record.toBlobTypes.push({ type, quality });
          const bytes = nextJpeg();
          callback(bytes ? new Blob([bytes], { type: "image/jpeg" }) : null);
        },
      };
      scratches.push(record);
      return scratch;
    },
  };

  return {
    scratches,
    restore: () => {
      if (hadDocument) {
        globalScope.document = previousDocument;
      } else {
        delete globalScope.document;
      }
    },
  };
};

let activeEnv: FakeDocumentEnv | null = null;

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

const fakeCanvas = (width: number, height: number, id = "canvas") =>
  ({ width, height, id }) as unknown as HTMLCanvasElement;

const binaryString = (bytes: Uint8Array): string => {
  let out = "";
  for (let index = 0; index < bytes.length; index += 1) {
    out += String.fromCharCode(bytes[index]!);
  }
  return out;
};

const pdfFromBlob = async (blob: Blob): Promise<{ bytes: Uint8Array; text: string }> => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { bytes, text: binaryString(bytes) };
};

describe("exportScenesToPdf", () => {
  test("renders each item, flattens onto the background and assembles a PDF", async () => {
    const env = installFakeDocument();
    activeEnv = env;
    const progress: Array<[number, number]> = [];
    const rendered: string[] = [];
    const items = [
      { id: "page-1", width: 1000, height: 500 },
      { id: "page-2", width: 500, height: 1000 },
    ];

    const blob = await exportScenesToPdf({
      items,
      renderItem: async (item) => {
        rendered.push(item.id);
        return fakeCanvas(item.width, item.height, item.id);
      },
      title: "My Deck",
      author: "Ada",
      creationDate: new Date(Date.UTC(2026, 0, 2, 3, 4, 5)),
      maxEdgePx: 100,
      jpegQuality: 0.8,
      background: "#101010",
      onProgress: (done, total) => progress.push([done, total]),
    });

    expect(rendered).toEqual(["page-1", "page-2"]);
    expect(progress).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ]);
    expect(blob.type).toBe("application/pdf");

    // Scratch canvases are normalized to the max edge and painted over the background.
    expect(env.scratches.length).toBe(2);
    expect(env.scratches[0]!.width).toBe(100);
    expect(env.scratches[0]!.height).toBe(50);
    expect(env.scratches[0]!.fills).toEqual([
      { color: "#101010", width: 100, height: 50 },
    ]);
    expect(env.scratches[0]!.draws[0]!.width).toBe(100);
    expect(env.scratches[0]!.toBlobTypes).toEqual([
      { type: "image/jpeg", quality: 0.8 },
    ]);
    expect(env.scratches[1]!.width).toBe(50);
    expect(env.scratches[1]!.height).toBe(100);

    const { text } = await pdfFromBlob(blob);
    expect(text.startsWith("%PDF-1.4\n")).toBe(true);
    expect(text).toContain("/Count 2");
    expect(text).toContain("/MediaBox [0 0 842 421]");
    expect(text).toContain("/MediaBox [0 0 421 842]");
    expect(text).toContain("/Title (My Deck)");
    expect(text).toContain("/Author (Ada)");
    expect(text).toContain("/CreationDate (D:20260102030405Z)");
    expect(text).toContain("/Width 100 /Height 50");
    expect(text).toContain("/Width 50 /Height 100");
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  });

  test("uses defaults and the current time when optional settings are omitted", async () => {
    const env = installFakeDocument(() => fakeJpeg(9));
    activeEnv = env;
    const before = Date.now();
    const blob = await exportScenesToPdf({
      items: ["only"],
      renderItem: async () => fakeCanvas(3000, 1500),
    });
    const after = Date.now();

    expect(env.scratches[0]!.width).toBe(2400);
    expect(env.scratches[0]!.height).toBe(1200);
    expect(env.scratches[0]!.fills[0]!.color).toBe(PDF_BACKGROUND_LIGHT);
    expect(env.scratches[0]!.toBlobTypes[0]).toEqual({
      type: "image/jpeg",
      quality: 0.92,
    });
    const { text } = await pdfFromBlob(blob);
    expect(text).toContain("/MediaBox [0 0 842 421]");
    const dateMatch = /\/CreationDate \(D:(\d{14})Z\)/.exec(text);
    expect(dateMatch).not.toBeNull();
    const stamp = dateMatch![1]!;
    const parsed = Date.UTC(
      Number(stamp.slice(0, 4)),
      Number(stamp.slice(4, 6)) - 1,
      Number(stamp.slice(6, 8)),
      Number(stamp.slice(8, 10)),
      Number(stamp.slice(10, 12)),
      Number(stamp.slice(12, 14))
    );
    // The PDF timestamp has one-second precision.
    expect(parsed).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000);
    expect(parsed).toBeLessThanOrEqual(Math.ceil(after / 1000) * 1000);
  });

  test("writes each page's encoded JPEG bytes into the PDF", async () => {
    const payloads = [fakeJpeg(3), fakeJpeg(4)];
    let call = 0;
    const env = installFakeDocument(() => payloads[call++] ?? null);
    activeEnv = env;
    const blob = await exportScenesToPdf({
      items: [1, 2],
      renderItem: async () => fakeCanvas(200, 100),
    });
    const { bytes } = await pdfFromBlob(blob);
    const text = binaryString(bytes);
    const positions = payloads.map((payload) => {
      const needle = binaryString(payload);
      const index = text.indexOf(needle);
      expect(index).toBeGreaterThan(0);
      return index;
    });
    expect(positions[0]!).toBeLessThan(positions[1]!);
  });

  test("throws AbortError before rendering when the signal is already aborted", async () => {
    const env = installFakeDocument();
    activeEnv = env;
    const controller = new AbortController();
    controller.abort();
    let called = 0;
    const error = await exportScenesToPdf({
      items: [1],
      renderItem: async () => {
        called += 1;
        return fakeCanvas(10, 10);
      },
      signal: controller.signal,
    }).catch((caught: unknown) => caught);

    expect(called).toBe(0);
    expect(env.scratches.length).toBe(0);
    expect(isPdfAbortError(error)).toBe(true);
    expect((error as Error).name).toBe("AbortError");
  });

  test("aborts between rendering and encoding when cancelled mid-page", async () => {
    const env = installFakeDocument();
    activeEnv = env;
    const controller = new AbortController();
    const progress: Array<[number, number]> = [];
    let calls = 0;
    const error = await exportScenesToPdf({
      items: [1, 2],
      renderItem: async () => {
        calls += 1;
        controller.abort();
        return fakeCanvas(100, 100);
      },
      signal: controller.signal,
      onProgress: (done, total) => progress.push([done, total]),
    }).catch((caught: unknown) => caught);

    expect(isPdfAbortError(error)).toBe(true);
    expect(calls).toBe(1);
    expect(progress).toEqual([[0, 2]]);
    expect(env.scratches.length).toBe(0);
  });

  test("aborts after the first page completes", async () => {
    const env = installFakeDocument();
    activeEnv = env;
    const controller = new AbortController();
    const progress: Array<[number, number]> = [];
    let calls = 0;
    const error = await exportScenesToPdf({
      items: [1, 2],
      renderItem: async () => {
        calls += 1;
        if (calls === 2) {
          controller.abort();
        }
        return fakeCanvas(100, 100);
      },
      signal: controller.signal,
      onProgress: (done, total) => progress.push([done, total]),
    }).catch((caught: unknown) => caught);

    expect(isPdfAbortError(error)).toBe(true);
    expect(calls).toBe(2);
    expect(progress).toEqual([
      [0, 2],
      [1, 2],
    ]);
  });

  test("rejects when the JPEG encoder returns null or non-JPEG bytes", async () => {
    const nullEnv = installFakeDocument(() => null);
    activeEnv = nullEnv;
    await expect(
      exportScenesToPdf({
        items: [1],
        renderItem: async () => fakeCanvas(100, 100),
      })
    ).rejects.toThrow("Couldn't encode the PDF page as JPEG.");
    nullEnv.restore();
    activeEnv = null;

    const badEnv = installFakeDocument(() => new Uint8Array([1, 2, 3, 4]));
    activeEnv = badEnv;
    await expect(
      exportScenesToPdf({
        items: [1],
        renderItem: async () => fakeCanvas(100, 100),
      })
    ).rejects.toThrow("valid JPEG");
  });

  test("validates options and propagates render failures", async () => {
    await expect(
      exportScenesToPdf({ items: [], renderItem: async () => fakeCanvas(1, 1) })
    ).rejects.toThrow("nothing to export");
    await expect(
      exportScenesToPdf({
        items: [1],
        renderItem: async () => fakeCanvas(1, 1),
        maxEdgePx: 0,
      })
    ).rejects.toThrow(RangeError);
    await expect(
      exportScenesToPdf({
        items: [1],
        renderItem: async () => fakeCanvas(1, 1),
        jpegQuality: 0,
      })
    ).rejects.toThrow(RangeError);
    await expect(
      exportScenesToPdf({
        items: [1],
        renderItem: async () => fakeCanvas(1, 1),
        jpegQuality: 1.5,
      })
    ).rejects.toThrow(RangeError);
    await expect(
      exportScenesToPdf({
        items: [1],
        renderItem: async () => fakeCanvas(1, 1),
        background: "",
      })
    ).rejects.toThrow(TypeError);
    await expect(
      exportScenesToPdf({
        items: [1],
        renderItem: async () => {
          throw new Error("render failed");
        },
      })
    ).rejects.toThrow("render failed");
  });

  test("rejects zero-sized canvases from renderItem", async () => {
    const env = installFakeDocument();
    activeEnv = env;
    await expect(
      exportScenesToPdf({
        items: [1],
        renderItem: async () => fakeCanvas(0, 100),
      })
    ).rejects.toThrow("couldn't be rendered");
  });
});

describe("createPdfAbortError", () => {
  test("produces an Error named AbortError recognised by isPdfAbortError", () => {
    const error = createPdfAbortError();
    expect(error.name).toBe("AbortError");
    expect(isPdfAbortError(error)).toBe(true);
    expect(isPdfAbortError(new Error("other"))).toBe(false);
    expect(isPdfAbortError(null)).toBe(false);
    expect(isPdfAbortError("AbortError")).toBe(false);
  });
});
