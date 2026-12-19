import { Suspense, lazy, useCallback, useState } from "react";
import { exportToCanvas } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { Button } from "@/components/ui/button";
import type { PdfExportDialogExportOptions } from "./PdfExportDialog";
import type { PdfExportProgress } from "../pdf/pdf-export";
import {
  PDF_EXPORT_CANVAS_LOADING_ERROR,
  PDF_EXPORT_MISSING_SLIDES_ERROR,
  mapPdfExportError,
  selectPdfExportFrameIds,
} from "../pdf-export-ui";

// The dialog and the PDF pipeline load on demand so neither grows the main
// bundle.
const PdfExportDialog = lazy(() => import("./PdfExportDialog"));

export interface PdfExportControlProps {
  excalidrawAPI: ExcalidrawImperativeAPI | null;
  roomId: string;
  roomName: string | null;
  slideCount: number;
  onDialogOpenChange?: (open: boolean) => void;
}

const PdfExportControl = ({
  excalidrawAPI,
  roomId,
  roomName,
  slideCount,
  onDialogOpenChange,
}: PdfExportControlProps) => {
  const [open, setOpen] = useState(false);
  const [progress, setProgress] = useState<PdfExportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleOpen = useCallback(() => {
    setError(null);
    setProgress(null);
    setOpen(true);
    onDialogOpenChange?.(true);
  }, [onDialogOpenChange]);

  const handleClose = useCallback(() => {
    setOpen(false);
    setError(null);
    setProgress(null);
    onDialogOpenChange?.(false);
  }, [onDialogOpenChange]);

  const handleExport = useCallback(
    async (options: PdfExportDialogExportOptions) => {
      setError(null);
      setProgress(null);
      if (!excalidrawAPI) {
        setError(PDF_EXPORT_CANVAS_LOADING_ERROR);
        throw new Error(PDF_EXPORT_CANVAS_LOADING_ERROR);
      }
      let pdf: typeof import("../pdf/pdf-export") | null = null;
      try {
        pdf = await import("../pdf/pdf-export");
        const elements = excalidrawAPI.getSceneElements();
        const files = excalidrawAPI.getFiles();
        const frameIds = selectPdfExportFrameIds(elements, options.mode);
        if (options.mode === "slides" && (!frameIds || frameIds.length === 0)) {
          throw new Error(PDF_EXPORT_MISSING_SLIDES_ERROR);
        }
        const plan = pdf.buildExcalidrawRenderItem(
          { exportToCanvas },
          { elements, files },
          {
            frameIds,
            maxEdgePx: options.maxEdgePx,
            darkMode: options.background === "dark",
          }
        );
        if (options.mode === "slides" && plan.items.length === 0) {
          throw new Error(PDF_EXPORT_MISSING_SLIDES_ERROR);
        }
        const title = roomName?.trim() || roomId;
        setProgress({ done: 0, total: plan.items.length });
        const blob = await pdf.exportScenesToPdf({
          items: plan.items,
          renderItem: plan.renderItem,
          title,
          maxEdgePx: options.maxEdgePx,
          jpegQuality: options.jpegQuality,
          background: options.backgroundColor,
          signal: options.signal,
          onProgress: (done, total) => setProgress({ done, total }),
        });
        if (options.signal.aborted) {
          return;
        }
        pdf.downloadBlob(blob, pdf.buildPdfFilename(title));
      } catch (caught) {
        if (options.signal.aborted || pdf?.isPdfAbortError(caught)) {
          return;
        }
        const message = mapPdfExportError(caught);
        setError(message);
        throw new Error(message);
      } finally {
        setProgress(null);
      }
    },
    [excalidrawAPI, roomId, roomName]
  );

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="max-sm:h-10"
        data-export-pdf="true"
        aria-haspopup="dialog"
        onClick={handleOpen}
      >
        Export PDF
      </Button>
      {open ? (
        <Suspense fallback={null}>
          <PdfExportDialog
            open={open}
            onClose={handleClose}
            slideCount={slideCount}
            onExport={handleExport}
            progress={progress}
            error={error}
            onCancel={() => setProgress(null)}
          />
        </Suspense>
      ) : null}
    </>
  );
};

export default PdfExportControl;
