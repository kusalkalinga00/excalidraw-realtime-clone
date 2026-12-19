import {
  getOrderedSlides,
  type ExcalidrawElementLike,
} from "./slides";

export type PdfExportUiMode = "slides" | "canvas";

export const PDF_EXPORT_MISSING_SLIDES_ERROR =
  "Those slides no longer exist.";
export const PDF_EXPORT_CANVAS_LOADING_ERROR =
  "The canvas is still loading. Try again in a moment.";
export const PDF_EXPORT_FALLBACK_ERROR =
  "Couldn't export the PDF. Please try again.";

/**
 * Ordered frame ids for a slide export, or undefined for a whole-canvas
 * export (the PDF adapter treats omitted frame ids as the whole scene).
 */
export const selectPdfExportFrameIds = (
  elements: readonly ExcalidrawElementLike[],
  mode: PdfExportUiMode
): readonly string[] | undefined =>
  mode === "slides"
    ? getOrderedSlides(elements).map((slide) => slide.id)
    : undefined;

const FRIENDLY_PDF_EXPORT_MESSAGES = new Set<string>([
  PDF_EXPORT_MISSING_SLIDES_ERROR,
  PDF_EXPORT_CANVAS_LOADING_ERROR,
]);

/**
 * Turn a failed export into a short, user-facing message for the dialog.
 * Known precondition messages pass through; anything else gets a generic
 * retry message instead of a raw technical error.
 */
export const mapPdfExportError = (error: unknown): string => {
  const message = error instanceof Error ? error.message.trim() : "";
  return FRIENDLY_PDF_EXPORT_MESSAGES.has(message)
    ? message
    : PDF_EXPORT_FALLBACK_ERROR;
};
