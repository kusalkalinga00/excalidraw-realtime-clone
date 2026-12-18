/** Visible scene rectangle `[minX, minY, maxX, maxY]` shared in viewport frames. */
export type ViewportBounds = readonly [number, number, number, number];

/** Minimum interval between outgoing viewport frames (~10 per second). */
export const VIEWPORT_MIN_SEND_INTERVAL_MS = 100;

export const MIN_VIEWPORT_ZOOM = 0.1;
export const MAX_VIEWPORT_ZOOM = 30;

export interface VisibleViewportInput {
  scrollX: number;
  scrollY: number;
  zoom: number;
  width: number;
  height: number;
}

export interface FittedViewport {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

/**
 * Convert an Excalidraw appState viewport into visible scene coordinates.
 *
 * Matches Excalidraw's `getVisibleSceneBounds`:
 * visible scene x ranges from `-scrollX` to `-scrollX + width / zoom`.
 */
export const computeViewportBounds = ({
  scrollX,
  scrollY,
  zoom,
  width,
  height,
}: VisibleViewportInput): ViewportBounds => {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 0;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 0;
  const safeScrollX = Number.isFinite(scrollX) ? scrollX : 0;
  const safeScrollY = Number.isFinite(scrollY) ? scrollY : 0;
  const minX = 0 - safeScrollX;
  const minY = 0 - safeScrollY;
  return [
    minX,
    minY,
    minX + safeWidth / safeZoom,
    minY + safeHeight / safeZoom,
  ];
};

/**
 * Compute the local `scrollX`, `scrollY`, and `zoom` that fit a followed
 * user's visible scene bounds into this viewport, centered.
 */
export const fitViewportBounds = ({
  bounds,
  width,
  height,
  minZoom = MIN_VIEWPORT_ZOOM,
  maxZoom = MAX_VIEWPORT_ZOOM,
}: {
  bounds: ViewportBounds;
  width: number;
  height: number;
  minZoom?: number;
  maxZoom?: number;
}): FittedViewport => {
  const [x1, y1, x2, y2] = bounds;
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);
  const boundsWidth = right - left;
  const boundsHeight = bottom - top;
  const viewportWidth = Number.isFinite(width) && width > 0 ? width : 0;
  const viewportHeight = Number.isFinite(height) && height > 0 ? height : 0;

  const zoomCandidates: number[] = [];
  if (boundsWidth > 0 && viewportWidth > 0) {
    zoomCandidates.push(viewportWidth / boundsWidth);
  }
  if (boundsHeight > 0 && viewportHeight > 0) {
    zoomCandidates.push(viewportHeight / boundsHeight);
  }
  const rawZoom =
    zoomCandidates.length > 0 ? Math.min(...zoomCandidates) : 1;
  const safeMaxZoom = Number.isFinite(maxZoom) ? maxZoom : MAX_VIEWPORT_ZOOM;
  const safeMinZoom = Number.isFinite(minZoom) ? minZoom : MIN_VIEWPORT_ZOOM;
  const zoom = Math.min(
    safeMaxZoom,
    Math.max(safeMinZoom, Number.isFinite(rawZoom) ? rawZoom : 1)
  );

  const centerX = (left + right) / 2;
  const centerY = (top + bottom) / 2;
  return {
    scrollX: viewportWidth / 2 / zoom - centerX,
    scrollY: viewportHeight / 2 / zoom - centerY,
    zoom,
  };
};
