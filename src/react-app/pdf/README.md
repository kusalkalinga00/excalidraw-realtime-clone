# PDF export module

Dependency-free PDF export for excalidraw-realtime-clone:

- `pdf-writer.ts` — pure, unit-tested minimal PDF 1.4 writer (`createPdf`).
  Each page embeds one baseline JPEG (`DCTDecode`, `DeviceRGB`, 8 bpc) scaled
  to fill the page, with a proper xref table, trailer, `/Info` metadata and
  UTF-16BE hex strings for non-ASCII titles.
- `pdf-export.ts` — browser pipeline (`exportScenesToPdf`) plus pure helpers
  (`computeCanvasDimensions`, `computePageSize`, `sanitizePdfFilenameBase`,
  `buildPdfFilename`, `getPdfSceneTargets`) and the Excalidraw adapter
  (`buildExcalidrawRenderItem`, `downloadBlob`).
- `../components/PdfExportDialog.tsx` + `pdf-export-dialog.css` — standalone
  accessible dialog (not wired into the HUD).

## Public API

```ts
// pdf-writer.ts
createPdf(
  pages: PdfPage[],
  meta?: { title?: string; author?: string; creationDate?: Date }
): Uint8Array;

// pdf-export.ts
exportScenesToPdf<T>({
  items: readonly T[],
  renderItem: (item: T) => Promise<HTMLCanvasElement>,
  title?: string,
  author?: string,
  creationDate?: Date,
  maxEdgePx?: number,       // default 2400
  jpegQuality?: number,     // default 0.92
  background?: string,      // default "#ffffff" (transparency flatten color)
  signal?: AbortSignal,
  onProgress?: (done: number, total: number) => void,
}): Promise<Blob>;

buildExcalidrawRenderItem(
  excalidraw: { exportToCanvas },   // pass `{ exportToCanvas }` from @excalidraw/excalidraw
  scene: { elements, files? },
  options?: {
    frameIds?: readonly string[] | null; // ordered; omit/empty = whole scene
    maxEdgePx?: number;                  // default 2400
    background?: string;                 // light-mode canvas background, default "#ffffff"
    darkMode?: boolean;                  // Excalidraw exportWithDarkMode (invert filter)
    exportPadding?: number;              // whole-scene padding; frames are always 0
  }
): {
  items: readonly ({ kind: "frame"; frameId: string } | { kind: "scene" })[];
  renderItem: (target) => Promise<HTMLCanvasElement>;
};

downloadBlob(blob: Blob, filename: string): void;
buildPdfFilename(roomNameOrId: string | null | undefined): string;
// "My Room" -> "My Room - slides.pdf", empty -> "excalidraw-room - slides.pdf"

// PdfExportDialog.tsx (default export)
<PdfExportDialog
  open={boolean}
  onClose={() => void}
  slideCount={number}
  onExport={(options) => Promise<void>}
  progress={{ done, total } | null}
  error={string | null}
  onCancel={() => void}   // optional, called when an in-flight export is cancelled
/>
```

### Page sizing and quality

- Canvas pixels: the rendered canvas long edge is always `maxEdgePx`
  (`2400` default / High, `1600` Standard), scaling vector content up or down
  so every PDF page has a consistent ~205 DPI at High.
- Page points: aspect ratio of the canvas with the long edge fixed at `842pt`
  (A4's long side is 841.89pt), so landscape drawings get landscape A4-ish
  pages, portrait drawings portrait pages. A 2:1 canvas becomes `842 x 421pt`.
- Quality presets (`PDF_EXPORT_QUALITY_PRESETS`):
  - `standard`: 1600 px long edge, JPEG quality 0.82
  - `high`: 2400 px long edge, JPEG quality 0.92
- Dark background: Excalidraw's dark export (`exportWithDarkMode: true`)
  applies `invert(93%) hue-rotate(180deg)` to a white source canvas, which
  renders the background as `#121212` with light ink. The adapter therefore
  passes `viewBackgroundColor: "#ffffff"` in dark mode and the pipeline
  flattens transparency onto `#121212` (`PDF_BACKGROUND_DARK`).
- Frame exports pass `exportingFrame`, so Excalidraw renders only the elements
  overlapping that frame, sized to the frame bounds with zero padding.
- Whole-canvas exports pass every live element without `exportingFrame`.

## Wiring into the HUD (after slides UI merges)

The dialog is intentionally not mounted in `ExcalidrawComponent.tsx` yet. A
HUD chip/button (next to Share/History/Comments) can own the dialog state:

```tsx
import { useCallback, useState } from "react";
import { exportToCanvas } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import PdfExportDialog, {
  type PdfExportDialogExportOptions,
} from "../components/PdfExportDialog";
import {
  PDF_BACKGROUND_DARK,
  buildExcalidrawRenderItem,
  buildPdfFilename,
  downloadBlob,
  exportScenesToPdf,
  isPdfAbortError,
  type PdfExportProgress,
} from "./pdf-export";

interface PdfExportButtonProps {
  excalidrawAPI: ExcalidrawImperativeAPI | null;
  roomId: string;
  roomName: string | null;
  /** Ordered frame ids from the slides panel; empty when there are no slides. */
  frameIds: readonly string[];
}

const PdfExportButton = ({
  excalidrawAPI,
  roomId,
  roomName,
  frameIds,
}: PdfExportButtonProps) => {
  const [open, setOpen] = useState(false);
  const [progress, setProgress] = useState<PdfExportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleExport = useCallback(
    async (options: PdfExportDialogExportOptions) => {
      if (!excalidrawAPI) {
        throw new Error("The canvas is still loading. Try again in a moment.");
      }
      const darkMode = options.background === "dark";
      const scene = {
        elements: excalidrawAPI.getSceneElements(),
        files: excalidrawAPI.getFiles(),
      };
      const baseOptions = {
        maxEdgePx: options.maxEdgePx,
        background: options.backgroundColor,
        darkMode,
      };
      let plan = buildExcalidrawRenderItem({ exportToCanvas }, scene, {
        ...baseOptions,
        frameIds: options.mode === "slides" ? frameIds : undefined,
      });
      if (plan.items.length === 0) {
        // Every frame in the slide list was deleted: fall back to the canvas.
        plan = buildExcalidrawRenderItem({ exportToCanvas }, scene, baseOptions);
      }

      setError(null);
      setProgress({ done: 0, total: plan.items.length });
      try {
        const blob = await exportScenesToPdf({
          items: plan.items,
          renderItem: plan.renderItem,
          title: roomName?.trim() || roomId,
          maxEdgePx: options.maxEdgePx,
          jpegQuality: options.jpegQuality,
          // Flatten transparency onto the dark page color when inverted.
          background: darkMode ? PDF_BACKGROUND_DARK : options.backgroundColor,
          signal: options.signal,
          onProgress: (done, total) => setProgress({ done, total }),
        });
        if (options.signal.aborted) {
          return;
        }
        downloadBlob(blob, buildPdfFilename(roomName?.trim() || roomId));
      } catch (caught) {
        if (isPdfAbortError(caught) || options.signal.aborted) {
          return;
        }
        setError(
          caught instanceof Error ? caught.message : "Couldn't export the PDF."
        );
        throw caught;
      } finally {
        setProgress(null);
      }
    },
    [excalidrawAPI, frameIds, roomId, roomName]
  );

  return (
    <>
      <button
        type="button"
        className="excal-client-share__chip"
        onClick={() => {
          setError(null);
          setProgress(null);
          setOpen(true);
        }}
      >
        Export PDF
      </button>
      <PdfExportDialog
        open={open}
        onClose={() => setOpen(false)}
        slideCount={frameIds.length}
        onExport={handleExport}
        onCancel={() => setProgress(null)}
        progress={progress}
        error={error}
      />
    </>
  );
};
```

Notes for the wiring:

- Pass `frameIds` in slide order; `buildExcalidrawRenderItem` skips deleted,
  unknown and duplicate ids and returns `items: []` if no requested frame is
  live (the snippet above falls back to the whole canvas).
- `options.signal` is aborted when the user clicks Cancel/Escape during an
  export; the pipeline throws an `AbortError` (see `isPdfAbortError`).
- `onExport` should reject on failure (as above) so the dialog re-enables
  itself; the dialog shows the `error` prop if provided, otherwise the
  rejection message.
- The dialog resets to `Slides` (when `slideCount > 0`), `High` quality and
  `Light` background each time it opens.
