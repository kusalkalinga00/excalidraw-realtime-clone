/**
 * Browser PDF export pipeline.
 *
 * The scene -> canvas step (Excalidraw's `exportToCanvas`) and the canvas ->
 * JPEG step (`canvas.toBlob`) are injected/kept at the edge so every pure
 * decision (pixel dimensions, page size, filename, which frames become pages)
 * lives in small, unit-testable helpers that never import Excalidraw at
 * runtime (Excalidraw touches `window` on import, which breaks bun tests).
 */

import { createPdf, type PdfMetadata, type PdfPage } from "./pdf-writer";

/**
 * Long edge of every PDF page in points. 842pt is the long side of A4
 * (595.28 x 841.89pt), so each page reads as an A4-proportioned slide while
 * the short edge follows the canvas aspect ratio.
 */
export const PDF_PAGE_LONG_EDGE_PT = 842;

export const DEFAULT_PDF_MAX_EDGE_PX = 2400;
export const DEFAULT_PDF_JPEG_QUALITY = 0.92;

/** Light canvas background / transparency flatten color. */
export const PDF_BACKGROUND_LIGHT = "#ffffff";
/**
 * Dark PDF background. Excalidraw's dark export applies
 * `invert(93%) hue-rotate(180deg)` to a white source canvas, which renders
 * white as #121212; we flatten any remaining transparency onto this color.
 */
export const PDF_BACKGROUND_DARK = "#121212";

export type PdfExportQuality = "standard" | "high";
export type PdfBackgroundTheme = "light" | "dark";

export interface PdfQualityPreset {
  maxEdgePx: number;
  jpegQuality: number;
}

export const PDF_EXPORT_QUALITY_PRESETS: Record<PdfExportQuality, PdfQualityPreset> =
  {
    standard: { maxEdgePx: 1600, jpegQuality: 0.82 },
    high: { maxEdgePx: 2400, jpegQuality: 0.92 },
  };

export const PDF_EXPORT_BACKGROUND_COLORS: Record<PdfBackgroundTheme, string> = {
  light: PDF_BACKGROUND_LIGHT,
  dark: PDF_BACKGROUND_DARK,
};

export interface PdfExportProgress {
  done: number;
  total: number;
}

export const createPdfAbortError = (): Error => {
  if (typeof DOMException === "function") {
    return new DOMException("PDF export was cancelled.", "AbortError");
  }
  const error = new Error("PDF export was cancelled.");
  error.name = "AbortError";
  return error;
};

export const isPdfAbortError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { name?: unknown }).name === "AbortError";

export interface CanvasDimensions {
  /** Pixel width of the exported canvas. */
  width: number;
  /** Pixel height of the exported canvas. */
  height: number;
  /** Scale factor passed to Excalidraw so vector content renders crisply. */
  scale: number;
}

/**
 * Fit a canvas of `width` x `height` scene units so its long edge is exactly
 * `maxEdgePx` pixels (upscaling small frames keeps a consistent ~205 DPI on
 * the 842pt PDF page; downscaling large ones bounds memory and file size).
 */
export const computeCanvasDimensions = (
  width: number,
  height: number,
  maxEdgePx: number = DEFAULT_PDF_MAX_EDGE_PX
): CanvasDimensions => {
  if (
    typeof width !== "number" ||
    !Number.isFinite(width) ||
    width <= 0 ||
    typeof height !== "number" ||
    !Number.isFinite(height) ||
    height <= 0
  ) {
    throw new RangeError("Canvas dimensions must be positive finite numbers.");
  }
  if (typeof maxEdgePx !== "number" || !Number.isFinite(maxEdgePx) || maxEdgePx <= 0) {
    throw new RangeError("maxEdgePx must be a positive finite number.");
  }
  const scale = maxEdgePx / Math.max(width, height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  };
};

export interface PdfPageSize {
  widthPt: number;
  heightPt: number;
}

const roundToHundredths = (value: number): number =>
  Math.round(value * 100) / 100;

/**
 * Page size in PDF points: the canvas aspect ratio with the long edge fixed
 * at `longEdgePt` (842pt by default). Landscape canvases get landscape pages,
 * portrait canvases portrait pages, squares square pages.
 */
export const computePageSize = (
  canvasWidthPx: number,
  canvasHeightPx: number,
  longEdgePt: number = PDF_PAGE_LONG_EDGE_PT
): PdfPageSize => {
  if (
    typeof canvasWidthPx !== "number" ||
    !Number.isFinite(canvasWidthPx) ||
    canvasWidthPx <= 0 ||
    typeof canvasHeightPx !== "number" ||
    !Number.isFinite(canvasHeightPx) ||
    canvasHeightPx <= 0
  ) {
    throw new RangeError("Canvas dimensions must be positive finite numbers.");
  }
  if (typeof longEdgePt !== "number" || !Number.isFinite(longEdgePt) || longEdgePt <= 0) {
    throw new RangeError("longEdgePt must be a positive finite number.");
  }
  const scale = longEdgePt / Math.max(canvasWidthPx, canvasHeightPx);
  return {
    widthPt: roundToHundredths(canvasWidthPx * scale),
    heightPt: roundToHundredths(canvasHeightPx * scale),
  };
};

export const PDF_FILENAME_MAX_BASE_LENGTH = 80;
export const DEFAULT_PDF_FILENAME_BASE = "excalidraw-room";

const replaceControlCharacters = (value: string): string => {
  let result = "";
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    result += code <= 0x1f || code === 0x7f ? " " : value[index];
  }
  return result;
};

/**
 * Turn a room name or id into a filesystem-safe base name: path separators,
 * reserved filename characters and control characters become spaces, runs of
 * whitespace collapse, leading/trailing dots and spaces are stripped, and the
 * result is capped at 80 code points. Falls back to `excalidraw-room`.
 */
export const sanitizePdfFilenameBase = (
  roomNameOrId: string | null | undefined
): string => {
  if (typeof roomNameOrId !== "string") {
    return DEFAULT_PDF_FILENAME_BASE;
  }
  let cleaned = replaceControlCharacters(roomNameOrId)
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "");
  const codePoints = Array.from(cleaned);
  if (codePoints.length > PDF_FILENAME_MAX_BASE_LENGTH) {
    cleaned = codePoints
      .slice(0, PDF_FILENAME_MAX_BASE_LENGTH)
      .join("")
      .replace(/[.\s]+$/g, "");
  }
  return cleaned.length > 0 ? cleaned : DEFAULT_PDF_FILENAME_BASE;
};

/** Download filename for a room: `<room name or id> - slides.pdf`. */
export const buildPdfFilename = (
  roomNameOrId: string | null | undefined
): string => `${sanitizePdfFilenameBase(roomNameOrId)} - slides.pdf`;

export interface ExportScenesToPdfOptions<T> {
  /** One PDF page per item, in order. */
  items: readonly T[];
  /** Render one item to a canvas (injected; Excalidraw in production). */
  renderItem: (item: T) => Promise<HTMLCanvasElement>;
  title?: string;
  author?: string;
  /** Defaults to the time the PDF is assembled. */
  creationDate?: Date;
  /** Long edge of each rendered JPEG in pixels. */
  maxEdgePx?: number;
  /** JPEG quality between 0 (exclusive) and 1 (inclusive). */
  jpegQuality?: number;
  /** CSS color used to flatten canvas transparency before JPEG encoding. */
  background?: string;
  signal?: AbortSignal;
  /** Called with (0, total) up front and (done, total) after each page. */
  onProgress?: (done: number, total: number) => void;
}

const encodeCanvasToJpeg = async (
  canvas: HTMLCanvasElement,
  options: {
    maxEdgePx: number;
    jpegQuality: number;
    background: string;
    signal?: AbortSignal;
  }
): Promise<{ bytes: Uint8Array; widthPx: number; heightPx: number }> => {
  const { width, height } = computeCanvasDimensions(
    canvas.width,
    canvas.height,
    options.maxEdgePx
  );
  const scratch = document.createElement("canvas");
  scratch.width = width;
  scratch.height = height;
  const context = scratch.getContext("2d");
  if (!context) {
    throw new Error("Couldn't prepare the PDF page for encoding.");
  }
  // JPEG has no alpha channel: paint the background first, then the canvas.
  context.fillStyle = options.background;
  context.fillRect(0, 0, width, height);
  context.drawImage(canvas, 0, 0, width, height);

  const blob = await new Promise<Blob | null>((resolve) => {
    scratch.toBlob(resolve, "image/jpeg", options.jpegQuality);
  });
  if (options.signal?.aborted) {
    throw createPdfAbortError();
  }
  if (!blob) {
    throw new Error("Couldn't encode the PDF page as JPEG.");
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error("The browser didn't produce valid JPEG data for a PDF page.");
  }
  return { bytes, widthPx: width, heightPx: height };
};

/**
 * Render every item to a JPEG, wrap each in an aspect-matched PDF page and
 * return the assembled `application/pdf` Blob.
 */
export const exportScenesToPdf = async <T>({
  items,
  renderItem,
  title,
  author,
  creationDate,
  maxEdgePx = DEFAULT_PDF_MAX_EDGE_PX,
  jpegQuality = DEFAULT_PDF_JPEG_QUALITY,
  background = PDF_BACKGROUND_LIGHT,
  signal,
  onProgress,
}: ExportScenesToPdfOptions<T>): Promise<Blob> => {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("There's nothing to export as a PDF.");
  }
  if (typeof maxEdgePx !== "number" || !Number.isFinite(maxEdgePx) || maxEdgePx <= 0) {
    throw new RangeError("maxEdgePx must be a positive finite number.");
  }
  if (
    typeof jpegQuality !== "number" ||
    !Number.isFinite(jpegQuality) ||
    jpegQuality <= 0 ||
    jpegQuality > 1
  ) {
    throw new RangeError("jpegQuality must be greater than 0 and at most 1.");
  }
  if (typeof background !== "string" || background.trim().length === 0) {
    throw new TypeError("background must be a CSS color string.");
  }
  if (signal?.aborted) {
    throw createPdfAbortError();
  }

  const total = items.length;
  const pages: PdfPage[] = [];
  onProgress?.(0, total);

  for (let index = 0; index < total; index += 1) {
    if (signal?.aborted) {
      throw createPdfAbortError();
    }
    const canvas = await renderItem(items[index] as T);
    if (signal?.aborted) {
      throw createPdfAbortError();
    }
    if (
      !canvas ||
      typeof canvas.width !== "number" ||
      typeof canvas.height !== "number" ||
      canvas.width <= 0 ||
      canvas.height <= 0
    ) {
      throw new Error(`Page ${index + 1} couldn't be rendered.`);
    }
    const encoded = await encodeCanvasToJpeg(canvas, {
      maxEdgePx,
      jpegQuality,
      background,
      signal,
    });
    const { widthPt, heightPt } = computePageSize(
      encoded.widthPx,
      encoded.heightPx
    );
    pages.push({
      widthPt,
      heightPt,
      image: {
        kind: "jpeg",
        bytes: encoded.bytes,
        widthPx: encoded.widthPx,
        heightPx: encoded.heightPx,
      },
    });
    onProgress?.(index + 1, total);
  }

  if (signal?.aborted) {
    throw createPdfAbortError();
  }
  const meta: PdfMetadata = {};
  if (title !== undefined) {
    meta.title = title;
  }
  if (author !== undefined) {
    meta.author = author;
  }
  meta.creationDate = creationDate ?? new Date();

  const pdfBytes = createPdf(pages, meta);
  // Copy into a plain ArrayBuffer-backed view so the Blob part type is exact.
  return new Blob([new Uint8Array(pdfBytes)], { type: "application/pdf" });
};

/**
 * Minimal structural shape of an Excalidraw element used by the export
 * planner. Real `ExcalidrawElement` values are assignable to it.
 */
export interface ExcalidrawSceneElement {
  readonly id: string;
  readonly type: string;
  readonly isDeleted?: boolean;
  readonly frameId?: string | null;
}

export interface ExcalidrawPdfScene {
  readonly elements: readonly ExcalidrawSceneElement[];
  readonly files?: Readonly<Record<string, unknown>> | null;
}

export type PdfSceneTarget =
  | { readonly kind: "frame"; readonly frameId: string }
  | { readonly kind: "scene" };

export const isFrameLikeElement = (element: ExcalidrawSceneElement): boolean =>
  element.type === "frame" || element.type === "magicframe";

/**
 * Decide which pages to export. With a non-empty `frameIds` list, returns one
 * frame target per live frame in that order (deleted/unknown ids and
 * duplicates are skipped, so the result can be empty if every frame is gone).
 * With no frame ids, returns a single whole-scene target.
 */
export const getPdfSceneTargets = (
  elements: readonly ExcalidrawSceneElement[],
  frameIds?: readonly string[] | null
): PdfSceneTarget[] => {
  if (!frameIds || frameIds.length === 0) {
    return [{ kind: "scene" }];
  }
  const liveFrames = new Set<string>();
  for (const element of elements) {
    if (!element.isDeleted && isFrameLikeElement(element)) {
      liveFrames.add(element.id);
    }
  }
  const seen = new Set<string>();
  const targets: PdfSceneTarget[] = [];
  for (const frameId of frameIds) {
    if (typeof frameId !== "string" || seen.has(frameId) || !liveFrames.has(frameId)) {
      continue;
    }
    seen.add(frameId);
    targets.push({ kind: "frame", frameId });
  }
  return targets;
};

export interface ExcalidrawCanvasExportOptions {
  elements: readonly ExcalidrawSceneElement[];
  appState: Record<string, unknown>;
  files: Readonly<Record<string, unknown>> | null;
  exportingFrame?: ExcalidrawSceneElement | null;
  exportPadding?: number;
  getDimensions?: (
    width: number,
    height: number
  ) => { width: number; height: number; scale?: number };
}

export interface BuildExcalidrawRenderItemOptions {
  /** Ordered frame ids for slide export; omit/empty for the whole scene. */
  frameIds?: readonly string[] | null;
  maxEdgePx?: number;
  /** Light-mode canvas background (default #ffffff). */
  background?: string;
  /**
   * Use Excalidraw's dark export (`exportWithDarkMode: true`): the scene is
   * rendered with the invert filter against a white source background, which
   * yields a #121212 page with light ink. Flatten transparency onto
   * PDF_BACKGROUND_DARK when using this option.
   */
  darkMode?: boolean;
  /** Padding around whole-scene exports; frame exports are always 0. */
  exportPadding?: number;
}

export interface ExcalidrawPdfRenderPlan {
  readonly items: readonly PdfSceneTarget[];
  readonly renderItem: (target: PdfSceneTarget) => Promise<HTMLCanvasElement>;
}

/**
 * Adapt Excalidraw's `exportToCanvas` into the `items` + `renderItem` pair
 * expected by `exportScenesToPdf`.
 *
 * The exporter is accepted as `{ exportToCanvas }` and the `never` parameter
 * trick lets the real (narrower) Excalidraw function pass without casts.
 * Frame targets pass `exportingFrame`, which makes Excalidraw render only the
 * elements overlapping that frame and size the canvas to the frame bounds.
 */
export const buildExcalidrawRenderItem = <
  TExporter extends {
    exportToCanvas: (options: never) => Promise<HTMLCanvasElement>;
  },
>(
  excalidraw: TExporter,
  scene: ExcalidrawPdfScene,
  options: BuildExcalidrawRenderItemOptions = {}
): ExcalidrawPdfRenderPlan => {
  const {
    frameIds,
    maxEdgePx = DEFAULT_PDF_MAX_EDGE_PX,
    background = PDF_BACKGROUND_LIGHT,
    darkMode = false,
    exportPadding,
  } = options;
  if (typeof maxEdgePx !== "number" || !Number.isFinite(maxEdgePx) || maxEdgePx <= 0) {
    throw new RangeError("maxEdgePx must be a positive finite number.");
  }
  if (typeof background !== "string" || background.trim().length === 0) {
    throw new TypeError("background must be a CSS color string.");
  }

  const callExportToCanvas = excalidraw.exportToCanvas as unknown as (
    request: ExcalidrawCanvasExportOptions
  ) => Promise<HTMLCanvasElement>;

  const items = getPdfSceneTargets(scene.elements, frameIds);

  const renderItem = async (target: PdfSceneTarget): Promise<HTMLCanvasElement> => {
    const liveElements = scene.elements.filter((element) => !element.isDeleted);
    let exportingFrame: ExcalidrawSceneElement | undefined;
    if (target.kind === "frame") {
      exportingFrame = liveElements.find(
        (element) => element.id === target.frameId && isFrameLikeElement(element)
      );
      if (!exportingFrame) {
        throw new Error("That frame is no longer available to export.");
      }
    }
    const request: ExcalidrawCanvasExportOptions = {
      elements: liveElements,
      appState: {
        exportBackground: true,
        // Dark exports invert a white source canvas to #121212; never pass the
        // dark flatten color as the source background or it would invert to white.
        viewBackgroundColor: darkMode ? PDF_BACKGROUND_LIGHT : background,
        exportWithDarkMode: darkMode,
      },
      files: scene.files ?? {},
      getDimensions: (width, height) =>
        computeCanvasDimensions(width, height, maxEdgePx),
    };
    if (exportingFrame) {
      request.exportingFrame = exportingFrame;
    }
    if (exportPadding !== undefined) {
      request.exportPadding = exportPadding;
    }
    return callExportToCanvas(request);
  };

  return { items, renderItem };
};

/** Trigger a browser download for a Blob. */
export const downloadBlob = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Give the browser a moment to start the download before revoking.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};
