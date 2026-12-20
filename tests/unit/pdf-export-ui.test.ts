import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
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

describe("PDF export dialog migration", () => {
  const readComponent = (name: string) =>
    readFileSync(
      new URL(`../../src/react-app/components/${name}`, import.meta.url),
      "utf8"
    );

  test("keeps the dialog chunk and PDF pipeline lazily loaded", () => {
    const control = readComponent("PdfExportControl.tsx");
    expect(control).toContain('lazy(() => import("./PdfExportDialog"))');
    expect(control).toContain('await import("../pdf/pdf-export")');
    expect(control).toContain("import type { PdfExportDialogExportOptions }");
    expect(control).toContain('data-export-pdf="true"');
    expect(control).not.toContain("pdf-export-dialog.css");
  });

  test("uses shadcn dialog, radio group, switch, button and progress primitives", () => {
    const dialog = readComponent("PdfExportDialog.tsx");
    expect(dialog).toContain('from "@/components/ui/dialog"');
    expect(dialog).toContain('from "@/components/ui/radio-group"');
    expect(dialog).toContain('from "@/components/ui/switch"');
    expect(dialog).toContain('from "@/components/ui/progress"');
    expect(dialog).toContain('from "@/components/ui/button"');
    expect(dialog).toContain("showCloseButton={false}");
    expect(dialog).toContain('aria-label="Close export dialog"');
    expect(dialog).toContain('aria-label="PDF export progress"');
    expect(dialog).toContain('role="alert"');
    expect(dialog).toContain("max-sm:top-auto");
    expect(dialog).not.toContain("pdf-export-dialog.css");
    expect(dialog).not.toContain("excal-client-pdf");
    expect(dialog).not.toContain("trapTabKey");
  });
});
