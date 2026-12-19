import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  PDF_EXPORT_BACKGROUND_COLORS,
  PDF_EXPORT_QUALITY_PRESETS,
  isPdfAbortError,
  type PdfBackgroundTheme,
  type PdfExportProgress,
  type PdfExportQuality,
} from "../pdf/pdf-export";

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

/**
 * Self-contained PDF export dialog: page scope, quality and background
 * options, progress bar, cancel/abort, error alert, focus trap and Escape.
 * Rendered in a radix portal on `document.body`; the HUD wiring lives outside.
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
  const pagesLabelId = `${idPrefix}-pages-label`;
  const qualityLabelId = `${idPrefix}-quality-label`;
  const slidesOptionId = `${idPrefix}-mode-slides`;
  const canvasOptionId = `${idPrefix}-mode-canvas`;
  const standardOptionId = `${idPrefix}-quality-standard`;
  const highOptionId = `${idPrefix}-quality-high`;
  const darkToggleId = `${idPrefix}-background-dark`;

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

  const handleOpenAutoFocus = (event: Event) => {
    event.preventDefault();
    const active = document.activeElement;
    restoreFocusRef.current =
      active instanceof HTMLElement && !dialogRef.current?.contains(active)
        ? active
        : null;
    dialogRef.current?.focus({ preventScroll: true });
  };

  const handleCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    const target = restoreFocusRef.current;
    restoreFocusRef.current = null;
    if (target && target.isConnected) {
      target.focus();
    }
  };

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

  const optionClass = (selected: boolean, disabled = false): string =>
    cn(
      "flex min-h-10 items-start gap-2.5 rounded-lg border px-2.5 py-2 text-xs leading-snug transition-colors",
      selected
        ? "border-ring bg-accent text-accent-foreground"
        : "border-border bg-muted/30 hover:bg-accent/50",
      disabled && "cursor-not-allowed opacity-50 hover:bg-muted/30"
    );

  const optionTextClass = (disabled = false): string =>
    cn(
      "flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 font-normal",
      disabled && "cursor-not-allowed"
    );

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          handleClose();
        }
      }}
    >
      <DialogContent
        ref={dialogRef}
        showCloseButton={false}
        tabIndex={-1}
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        aria-busy={busy ? "true" : undefined}
        onOpenAutoFocus={handleOpenAutoFocus}
        onCloseAutoFocus={handleCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          if (event.defaultPrevented) {
            return;
          }
          event.preventDefault();
          handleCancel();
        }}
        onPointerDownOutside={(event) => {
          if (busy) {
            event.preventDefault();
          }
        }}
        onInteractOutside={(event) => {
          if (busy) {
            event.preventDefault();
          }
        }}
        className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[400px] gap-0 overflow-y-auto overscroll-contain rounded-xl p-4 sm:max-w-[400px] max-sm:bottom-3 max-sm:top-auto max-sm:max-h-[calc(100dvh-1.5rem)] max-sm:w-[calc(100%-1.5rem)] max-sm:max-w-[calc(100%-1.5rem)] max-sm:translate-y-0 max-sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <DialogTitle id={titleId} className="text-base font-semibold">
              Export PDF
            </DialogTitle>
            <DialogDescription
              id={descriptionId}
              className="mt-1 text-xs leading-relaxed wrap-anywhere"
            >
              Download this drawing as a PDF. Every page is embedded as an
              image.
            </DialogDescription>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="-mt-1 -mr-1 shrink-0"
            aria-label="Close export dialog"
            onClick={handleClose}
            disabled={busy}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>

        <div className="mt-3.5 flex flex-col gap-3">
          <fieldset className="m-0 min-w-0 border-0 p-0" disabled={busy}>
            <legend
              id={pagesLabelId}
              className="mb-1.5 text-xs font-semibold text-foreground"
            >
              Pages
            </legend>
            <RadioGroup
              name={`${idPrefix}-mode`}
              aria-labelledby={pagesLabelId}
              value={effectiveMode}
              onValueChange={(value) => {
                if (value === "slides" || value === "canvas") {
                  setMode(value);
                }
              }}
              className="gap-1.5"
            >
              <div className={optionClass(effectiveMode === "slides", !slidesAvailable)}>
                <RadioGroupItem
                  id={slidesOptionId}
                  value="slides"
                  disabled={busy || !slidesAvailable}
                  className="mt-0.5"
                />
                <Label
                  htmlFor={slidesOptionId}
                  className={optionTextClass(!slidesAvailable)}
                >
                  <span className="font-semibold text-foreground">
                    {`Slides (${safeSlideCount} ${
                      safeSlideCount === 1 ? "frame" : "frames"
                    })`}
                  </span>
                  <span className="text-[11.5px] leading-snug text-muted-foreground wrap-anywhere">
                    {slidesAvailable
                      ? "One page per frame, in frame order."
                      : "Add a frame to export slides."}
                  </span>
                </Label>
              </div>
              <div className={optionClass(effectiveMode === "canvas")}>
                <RadioGroupItem
                  id={canvasOptionId}
                  value="canvas"
                  disabled={busy}
                  className="mt-0.5"
                />
                <Label htmlFor={canvasOptionId} className={optionTextClass()}>
                  <span className="font-semibold text-foreground">
                    Whole canvas
                  </span>
                  <span className="text-[11.5px] leading-snug text-muted-foreground wrap-anywhere">
                    Everything in the room on a single page.
                  </span>
                </Label>
              </div>
            </RadioGroup>
          </fieldset>

          <fieldset className="m-0 min-w-0 border-0 p-0" disabled={busy}>
            <legend
              id={qualityLabelId}
              className="mb-1.5 text-xs font-semibold text-foreground"
            >
              Quality
            </legend>
            <RadioGroup
              name={`${idPrefix}-quality`}
              aria-labelledby={qualityLabelId}
              value={quality}
              onValueChange={(value) => {
                if (value === "standard" || value === "high") {
                  setQuality(value);
                }
              }}
              className="grid-cols-2 gap-1.5"
            >
              <div className={optionClass(quality === "standard")}>
                <RadioGroupItem
                  id={standardOptionId}
                  value="standard"
                  disabled={busy}
                  className="mt-0.5"
                />
                <Label
                  htmlFor={standardOptionId}
                  className={optionTextClass()}
                >
                  <span className="font-semibold text-foreground">
                    Standard
                  </span>
                  <span className="text-[11.5px] leading-snug text-muted-foreground wrap-anywhere">
                    Smaller file (1600 px)
                  </span>
                </Label>
              </div>
              <div className={optionClass(quality === "high")}>
                <RadioGroupItem
                  id={highOptionId}
                  value="high"
                  disabled={busy}
                  className="mt-0.5"
                />
                <Label htmlFor={highOptionId} className={optionTextClass()}>
                  <span className="font-semibold text-foreground">High</span>
                  <span className="text-[11.5px] leading-snug text-muted-foreground wrap-anywhere">
                    Sharper text (2400 px)
                  </span>
                </Label>
              </div>
            </RadioGroup>
          </fieldset>

          <fieldset className="m-0 min-w-0 border-0 p-0" disabled={busy}>
            <legend className="mb-1.5 text-xs font-semibold text-foreground">
              Background
            </legend>
            <div className="flex min-h-11 items-center gap-2.5 rounded-lg border border-border bg-muted/30 px-2.5 py-2 text-xs">
              <Switch
                id={darkToggleId}
                checked={background === "dark"}
                onCheckedChange={(checked) =>
                  setBackground(checked ? "dark" : "light")
                }
                disabled={busy}
                className="max-sm:scale-110"
              />
              <Label
                htmlFor={darkToggleId}
                className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 font-normal"
              >
                <span className="font-semibold text-foreground">
                  Dark background
                </span>
                <span className="text-[11.5px] leading-snug text-muted-foreground wrap-anywhere">
                  {background === "dark"
                    ? "Near-black pages with inverted, light ink."
                    : "White pages with your drawing's original colors."}
                </span>
              </Label>
            </div>
          </fieldset>
        </div>

        {displayError ? (
          <p
            className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
            role="alert"
          >
            {displayError}
          </p>
        ) : null}

        {busy ? (
          <div className="mt-3 space-y-1.5">
            <p
              className="text-xs leading-snug font-medium text-muted-foreground"
              role="status"
            >
              {progressLabel}
            </p>
            <Progress
              value={progressPercent}
              aria-label="PDF export progress"
              aria-valuemin={0}
              aria-valuemax={progressTotal > 0 ? progressTotal : 1}
              aria-valuenow={progressDone}
              className="h-2"
            />
          </div>
        ) : null}

        <div className="mt-3.5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            onClick={handleCancel}
            className="max-sm:h-10 max-sm:w-full"
          >
            {busy ? "Cancel export" : "Cancel"}
          </Button>
          <Button
            type="button"
            onClick={() => {
              void handleExport();
            }}
            disabled={busy}
            className="max-sm:h-10 max-sm:w-full"
          >
            {busy ? "Exporting…" : "Export PDF"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default PdfExportDialog;
