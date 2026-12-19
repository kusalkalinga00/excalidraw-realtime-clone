import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  PDF_EXPORT_BACKGROUND_COLORS,
  PDF_EXPORT_QUALITY_PRESETS,
  isPdfAbortError,
  type PdfBackgroundTheme,
  type PdfExportProgress,
  type PdfExportQuality,
} from "../pdf/pdf-export";
import { trapTabKey } from "./comments-popover";
import "./pdf-export-dialog.css";

export type PdfExportMode = "slides" | "canvas";

export interface PdfExportDialogExportOptions {
  /** "slides" exports one page per frame; "canvas" exports the whole scene. */
  mode: PdfExportMode;
  quality: PdfExportQuality;
  background: PdfBackgroundTheme;
  /** Long edge in pixels resolved from `quality`. */
  maxEdgePx: number;
  /** JPEG quality resolved from `quality`. */
  jpegQuality: number;
  /** Canvas/PDF background color resolved from `background`. */
  backgroundColor: string;
  /** Aborted when the user cancels an in-flight export. */
  signal: AbortSignal;
}

export interface PdfExportDialogProps {
  open: boolean;
  onClose: () => void;
  slideCount: number;
  onExport: (options: PdfExportDialogExportOptions) => Promise<void>;
  progress?: PdfExportProgress | null;
  error?: string | null;
  /** Called after the user cancels an in-flight export. */
  onCancel?: () => void;
}

const DEFAULT_EXPORT_ERROR = "Couldn't export the PDF. Please try again.";

const CloseIcon = () => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

/**
 * Self-contained PDF export dialog: page scope, quality and background
 * options, progress bar, cancel/abort, error alert, focus trap and Escape.
 * Rendered in a portal on `document.body`; the HUD wiring lives outside.
 */
const PdfExportDialog = ({
  open,
  onClose,
  slideCount,
  onExport,
  progress = null,
  error = null,
  onCancel,
}: PdfExportDialogProps) => {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const descriptionId = `${idPrefix}-description`;
  const modeGroupName = `${idPrefix}-mode`;
  const qualityGroupName = `${idPrefix}-quality`;

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const safeSlideCount = Number.isFinite(slideCount)
    ? Math.max(0, Math.floor(slideCount))
    : 0;
  const slidesAvailable = safeSlideCount > 0;

  const [mode, setMode] = useState<PdfExportMode>(
    slidesAvailable ? "slides" : "canvas"
  );
  const [quality, setQuality] = useState<PdfExportQuality>("high");
  const [background, setBackground] = useState<PdfBackgroundTheme>("light");
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const effectiveMode: PdfExportMode =
    mode === "slides" && slidesAvailable ? "slides" : "canvas";
  const displayError = error ?? localError;

  // Reset the form to its defaults each time the dialog opens.
  useEffect(() => {
    if (!open) {
      return;
    }
    setMode(slidesAvailable ? "slides" : "canvas");
    setQuality("high");
    setBackground("light");
    setBusy(false);
    setLocalError(null);
  }, [open, slidesAvailable]);

  // Abort an in-flight export if the dialog closes or unmounts.
  useEffect(() => {
    if (open) {
      return;
    }
    const controller = abortRef.current;
    abortRef.current = null;
    controller?.abort();
  }, [open]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
    },
    []
  );

  // Move focus into the dialog on open and restore it on close.
  useEffect(() => {
    if (!open) {
      return;
    }
    const previouslyFocused = document.activeElement;
    restoreFocusRef.current =
      previouslyFocused instanceof HTMLElement ? previouslyFocused : null;
    dialogRef.current?.focus();
    return () => {
      const target = restoreFocusRef.current;
      restoreFocusRef.current = null;
      if (target && target.isConnected) {
        target.focus();
      }
    };
  }, [open]);

  const handleClose = useCallback(() => {
    if (busy) {
      return;
    }
    onClose();
  }, [busy, onClose]);

  const handleCancel = useCallback(() => {
    if (!busy) {
      onClose();
      return;
    }
    const controller = abortRef.current;
    abortRef.current = null;
    controller?.abort();
    setBusy(false);
    onCancel?.();
  }, [busy, onClose, onCancel]);

  // Escape closes (or cancels an export); Tab stays inside the dialog.
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.defaultPrevented) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        handleCancel();
        return;
      }
      if (event.key === "Tab" && trapTabKey(dialogRef.current, event)) {
        event.stopPropagation();
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [open, handleCancel]);

  const handleExport = async () => {
    if (busy) {
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setLocalError(null);
    const preset = PDF_EXPORT_QUALITY_PRESETS[quality];
    try {
      await onExport({
        mode: effectiveMode,
        quality,
        background,
        maxEdgePx: preset.maxEdgePx,
        jpegQuality: preset.jpegQuality,
        backgroundColor: PDF_EXPORT_BACKGROUND_COLORS[background],
        signal: controller.signal,
      });
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      if (controller.signal.aborted) {
        return;
      }
      setBusy(false);
      onClose();
    } catch (caught) {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setBusy(false);
      if (controller.signal.aborted || isPdfAbortError(caught)) {
        return;
      }
      const message =
        caught instanceof Error && caught.message.trim().length > 0
          ? caught.message
          : DEFAULT_EXPORT_ERROR;
      setLocalError(message);
    }
  };

  const handleBackdropMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || busy) {
      return;
    }
    onClose();
  };

  if (!open || typeof document === "undefined") {
    return null;
  }

  const progressTotal =
    progress && Number.isFinite(progress.total)
      ? Math.max(0, Math.floor(progress.total))
      : 0;
  const progressDone =
    progress && Number.isFinite(progress.done)
      ? Math.min(Math.max(0, Math.floor(progress.done)), progressTotal)
      : 0;
  const progressPercent =
    progressTotal > 0 ? Math.round((progressDone / progressTotal) * 100) : 0;
  const progressLabel =
    progressTotal > 0
      ? progressDone >= progressTotal
        ? "Finishing PDF…"
        : `Rendering page ${progressDone + 1} of ${progressTotal}…`
      : "Preparing PDF…";

  const modeOptionClass = (value: PdfExportMode, disabled = false): string =>
    [
      "excal-client-pdf__option",
      effectiveMode === value ? "excal-client-pdf__option--selected" : "",
      disabled ? "excal-client-pdf__option--disabled" : "",
    ]
      .filter(Boolean)
      .join(" ");

  return createPortal(
    <div
      className="excal-client-pdf__backdrop"
      onMouseDown={handleBackdropMouseDown}
    >
      <div
        ref={dialogRef}
        className="excal-client-pdf__dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        aria-busy={busy ? "true" : undefined}
        tabIndex={-1}
      >
        <div className="excal-client-pdf__header">
          <h2 id={titleId} className="excal-client-pdf__title">
            Export PDF
          </h2>
          <button
            type="button"
            className="excal-client-pdf__close"
            aria-label="Close export dialog"
            onClick={handleClose}
            disabled={busy}
          >
            <CloseIcon />
          </button>
        </div>
        <p id={descriptionId} className="excal-client-pdf__description">
          Download this drawing as a PDF. Every page is embedded as an image.
        </p>

        <fieldset className="excal-client-pdf__fieldset" disabled={busy}>
          <legend className="excal-client-pdf__legend">Pages</legend>
          <div className="excal-client-pdf__options">
            <label className={modeOptionClass("slides", !slidesAvailable)}>
              <input
                type="radio"
                name={modeGroupName}
                value="slides"
                checked={effectiveMode === "slides"}
                disabled={!slidesAvailable}
                onChange={() => setMode("slides")}
              />
              <span className="excal-client-pdf__option-text">
                <span className="excal-client-pdf__option-title">
                  {`Slides (${safeSlideCount} ${
                    safeSlideCount === 1 ? "frame" : "frames"
                  })`}
                </span>
                <span className="excal-client-pdf__option-hint">
                  {slidesAvailable
                    ? "One page per frame, in frame order."
                    : "Add a frame to export slides."}
                </span>
              </span>
            </label>
            <label className={modeOptionClass("canvas")}>
              <input
                type="radio"
                name={modeGroupName}
                value="canvas"
                checked={effectiveMode === "canvas"}
                onChange={() => setMode("canvas")}
              />
              <span className="excal-client-pdf__option-text">
                <span className="excal-client-pdf__option-title">
                  Whole canvas
                </span>
                <span className="excal-client-pdf__option-hint">
                  Everything in the room on a single page.
                </span>
              </span>
            </label>
          </div>
        </fieldset>

        <fieldset className="excal-client-pdf__fieldset" disabled={busy}>
          <legend className="excal-client-pdf__legend">Quality</legend>
          <div className="excal-client-pdf__options excal-client-pdf__options--row">
            <label
              className={`excal-client-pdf__option${
                quality === "standard" ? " excal-client-pdf__option--selected" : ""
              }`}
            >
              <input
                type="radio"
                name={qualityGroupName}
                value="standard"
                checked={quality === "standard"}
                onChange={() => setQuality("standard")}
              />
              <span className="excal-client-pdf__option-text">
                <span className="excal-client-pdf__option-title">Standard</span>
                <span className="excal-client-pdf__option-hint">
                  Smaller file (1600 px)
                </span>
              </span>
            </label>
            <label
              className={`excal-client-pdf__option${
                quality === "high" ? " excal-client-pdf__option--selected" : ""
              }`}
            >
              <input
                type="radio"
                name={qualityGroupName}
                value="high"
                checked={quality === "high"}
                onChange={() => setQuality("high")}
              />
              <span className="excal-client-pdf__option-text">
                <span className="excal-client-pdf__option-title">High</span>
                <span className="excal-client-pdf__option-hint">
                  Sharper text (2400 px)
                </span>
              </span>
            </label>
          </div>
        </fieldset>

        <fieldset className="excal-client-pdf__fieldset" disabled={busy}>
          <legend className="excal-client-pdf__legend">Background</legend>
          <label className="excal-client-pdf__toggle">
            <input
              type="checkbox"
              className="excal-client-pdf__toggle-input"
              checked={background === "dark"}
              onChange={(event) =>
                setBackground(event.target.checked ? "dark" : "light")
              }
            />
            <span className="excal-client-pdf__toggle-track" aria-hidden="true">
              <span className="excal-client-pdf__toggle-thumb" />
            </span>
            <span className="excal-client-pdf__option-text">
              <span className="excal-client-pdf__option-title">
                Dark background
              </span>
              <span className="excal-client-pdf__option-hint">
                {background === "dark"
                  ? "Near-black pages with inverted, light ink."
                  : "White pages with your drawing's original colors."}
              </span>
            </span>
          </label>
        </fieldset>

        {displayError ? (
          <p className="excal-client-pdf__error" role="alert">
            {displayError}
          </p>
        ) : null}

        {busy ? (
          <div className="excal-client-pdf__progress">
            <div className="excal-client-pdf__progress-label" role="status">
              {progressLabel}
            </div>
            <div
              className="excal-client-pdf__progress-track"
              role="progressbar"
              aria-label="PDF export progress"
              aria-valuemin={0}
              aria-valuemax={progressTotal > 0 ? progressTotal : 1}
              aria-valuenow={progressDone}
            >
              <div
                className="excal-client-pdf__progress-bar"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>
        ) : null}

        <div className="excal-client-pdf__actions">
          <button
            type="button"
            className="excal-client-pdf__button"
            onClick={handleCancel}
          >
            {busy ? "Cancel export" : "Cancel"}
          </button>
          <button
            type="button"
            className="excal-client-pdf__button excal-client-pdf__button--primary"
            onClick={() => {
              void handleExport();
            }}
            disabled={busy}
          >
            {busy ? "Exporting…" : "Export PDF"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default PdfExportDialog;
