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
  accessible dialog, opened from the Slides panel via
  `../components/PdfExportControl.tsx`.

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

## Wiring

`PdfExportControl.tsx` renders the **Export PDF** button in the Slides panel
(editors and viewers; hidden in presenter mode with the rest of the HUD). It
lazy-loads the dialog and this pipeline, snapshots the scene at export time,
passes the ordered slide frame ids from `getOrderedSlides` in Slides mode, and
downloads `<room name> - slides.pdf`.

Notes for the wiring:

- Pass `frameIds` in slide order; `buildExcalidrawRenderItem` skips deleted,
  unknown and duplicate ids and returns `items: []` if no requested frame is
  live (the Slides panel then shows "Those slides no longer exist.").
- `options.signal` is aborted when the user clicks Cancel/Escape during an
  export; the pipeline throws an `AbortError` (see `isPdfAbortError`).
- `onExport` should reject on failure (as above) so the dialog re-enables
  itself; the dialog shows the `error` prop if provided, otherwise the
  rejection message.
- The dialog resets to `Slides` (when `slideCount > 0`), `High` quality and
  `Light` background each time it opens.
