import { describe, expect, test } from "bun:test";
import {
  PDF_EXPORT_CANVAS_LOADING_ERROR,
  PDF_EXPORT_FALLBACK_ERROR,
  PDF_EXPORT_MISSING_SLIDES_ERROR,
  mapPdfExportError,
  selectPdfExportFrameIds,
} from "../../src/react-app/pdf-export-ui";
import type { ExcalidrawElementLike } from "../../src/react-app/slides";

const frame = (
  id: string,
  overrides: Partial<ExcalidrawElementLike> = {}
): ExcalidrawElementLike => ({
  id,
  type: "frame",
  isDeleted: false,
  name: null,
  x: 0,
  y: 0,
  width: 1600,
  height: 900,
  customData: undefined,
  ...overrides,
});

describe("selectPdfExportFrameIds", () => {
  test("returns ordered live frame ids for a slide export", () => {
    const elements: ExcalidrawElementLike[] = [
      frame("b", { x: 1700, y: 0 }),
      frame("shape", { type: "rectangle", x: 0, y: 0 }),
      frame("deleted", { isDeleted: true, x: 3400, y: 0 }),
      frame("a", { x: 0, y: 0, customData: { slideOrder: 2 } }),
      frame("c", {
        type: "magicframe",
        x: 5100,
        y: 0,
        customData: { slideOrder: 1 },
      }),
    ];
    expect(selectPdfExportFrameIds(elements, "slides")).toEqual([
      "c",
      "a",
      "b",
    ]);
  });

  test("returns an empty list when there are no live slides", () => {
    expect(selectPdfExportFrameIds([], "slides")).toEqual([]);
    expect(
      selectPdfExportFrameIds(
        [frame("gone", { isDeleted: true }), frame("shape", { type: "rectangle" })],
        "slides"
      )
    ).toEqual([]);
  });

  test("returns undefined for a whole-canvas export", () => {
    expect(selectPdfExportFrameIds([frame("a")], "canvas")).toBeUndefined();
  });
});

describe("mapPdfExportError", () => {
  test("passes known user-facing messages through", () => {
    expect(mapPdfExportError(new Error(PDF_EXPORT_MISSING_SLIDES_ERROR))).toBe(
      PDF_EXPORT_MISSING_SLIDES_ERROR
    );
    expect(mapPdfExportError(new Error(` ${PDF_EXPORT_CANVAS_LOADING_ERROR} `))).toBe(
      PDF_EXPORT_CANVAS_LOADING_ERROR
    );
  });

  test("maps unknown and technical errors to the friendly fallback", () => {
    expect(mapPdfExportError(new Error("Failed to execute toBlob"))).toBe(
      PDF_EXPORT_FALLBACK_ERROR
    );
    expect(mapPdfExportError(new Error("   "))).toBe(PDF_EXPORT_FALLBACK_ERROR);
    expect(mapPdfExportError("boom")).toBe(PDF_EXPORT_FALLBACK_ERROR);
    expect(mapPdfExportError(null)).toBe(PDF_EXPORT_FALLBACK_ERROR);
  });
});
