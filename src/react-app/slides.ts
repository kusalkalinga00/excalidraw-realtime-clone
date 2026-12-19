/**
 * Pure helpers for "frames as slides" presentations.
 *
 * Frames are Excalidraw `frame` / `magicframe` elements (tombstones excluded).
 * Ordering is derived from `customData.slideOrder` when present (numeric,
 * ascending) and otherwise falls back to reading order: top-to-bottom rows
 * using half the median frame height as the row tolerance, then left-to-right.
 */

export type SlideFrame = {
  id: string;
  name: string;
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export interface ExcalidrawElementLike {
  id: string;
  type: string;
  isDeleted?: boolean;
  name?: string | null;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  customData?: Record<string, unknown> | null;
}

const DEFAULT_SLIDE_WIDTH = 1600;
const DEFAULT_SLIDE_HEIGHT = 900;
const SLIDE_GAP = 100;

const finiteOrZero = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const compareIds = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const readSlideOrder = (customData: unknown): number | null => {
  if (typeof customData !== "object" || customData === null) {
    return null;
  }
  const value = (customData as Record<string, unknown>).slideOrder;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};

const isSlideFrame = (
  element: ExcalidrawElementLike
): element is ExcalidrawElementLike => {
  if (!element || element.isDeleted === true) {
    return false;
  }
  return element.type === "frame" || element.type === "magicframe";
};

const median = (values: readonly number[]): number => {
  if (values.length === 0) {
    return 0;
  }
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

const toSlideBase = (element: ExcalidrawElementLike) => ({
  id: element.id,
  rawName: typeof element.name === "string" ? element.name : null,
  x: finiteOrZero(element.x),
  y: finiteOrZero(element.y),
  width: finiteOrZero(element.width),
  height: finiteOrZero(element.height),
});

type SlideBase = ReturnType<typeof toSlideBase>;

const orderByReadingOrder = (frames: readonly SlideBase[]): SlideBase[] => {
  if (frames.length <= 1) {
    return frames.slice();
  }
  const tolerance = median(frames.map((frame) => frame.height)) / 2;
  const sorted = frames.slice().sort((a, b) => {
    if (a.y !== b.y) {
      return a.y - b.y;
    }
    if (a.x !== b.x) {
      return a.x - b.x;
    }
    return compareIds(a.id, b.id);
  });

  const rows: SlideBase[][] = [];
  let currentRow: SlideBase[] = [];
  let rowAnchorY = 0;
  for (const frame of sorted) {
    if (currentRow.length === 0) {
      currentRow = [frame];
      rowAnchorY = frame.y;
      continue;
    }
    if (frame.y - rowAnchorY <= tolerance) {
      currentRow.push(frame);
      continue;
    }
    rows.push(currentRow);
    currentRow = [frame];
    rowAnchorY = frame.y;
  }
  if (currentRow.length > 0) {
    rows.push(currentRow);
  }

  const ordered: SlideBase[] = [];
  for (const row of rows) {
    row.sort((a, b) => {
      if (a.x !== b.x) {
        return a.x - b.x;
      }
      if (a.y !== b.y) {
        return a.y - b.y;
      }
      return compareIds(a.id, b.id);
    });
    ordered.push(...row);
  }
  return ordered;
};

/**
 * Return live frame/magicframe elements as slides in presentation order.
 */
export const getOrderedSlides = (
  elements: readonly ExcalidrawElementLike[]
): SlideFrame[] => {
  const frames = (elements ?? []).filter(isSlideFrame);

  const explicit: Array<{ frame: SlideBase; order: number }> = [];
  const implicit: SlideBase[] = [];
  for (const element of frames) {
    const frame = toSlideBase(element);
    const order = readSlideOrder(element.customData);
    if (order !== null) {
      explicit.push({ frame, order });
    } else {
      implicit.push(frame);
    }
  }

  explicit.sort((a, b) => {
    if (a.order !== b.order) {
      return a.order - b.order;
    }
    return compareIds(a.frame.id, b.frame.id);
  });

  const ordered = [
    ...explicit.map((entry) => entry.frame),
    ...orderByReadingOrder(implicit),
  ];

  return ordered.map((frame, index) => ({
    id: frame.id,
    name:
      frame.rawName !== null && frame.rawName.trim().length > 0
        ? frame.rawName
        : `Slide ${index + 1}`,
    index,
    x: frame.x,
    y: frame.y,
    width: frame.width,
    height: frame.height,
  }));
};

/**
 * Move the slide at `fromIndex` to `toIndex` and return fresh
 * `customData.slideOrder` values (0..n-1) keyed by frame id for every slide.
 */
export const reorderSlides = (
  slides: readonly Pick<SlideFrame, "id">[],
  fromIndex: number,
  toIndex: number
): Map<string, number> => {
  const order = new Map<string, number>();
  const count = slides.length;
  if (count === 0) {
    return order;
  }
  const clampIndex = (value: number): number => {
    if (!Number.isFinite(value)) {
      return 0;
    }
    return Math.min(count - 1, Math.max(0, Math.trunc(value)));
  };
  const from = clampIndex(fromIndex);
  const to = clampIndex(toIndex);
  const ids = slides.map((slide) => slide.id);
  if (from !== to) {
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved);
  }
  ids.forEach((id, index) => {
    order.set(id, index);
  });
  return order;
};

/**
 * Compute the position/size for a new 1600x900 slide: to the right of the last
 * slide (100px gap, top-aligned) or centered on the viewport when none exist.
 */
export const createSlideFrameRect = (
  slides: readonly Pick<SlideFrame, "x" | "y" | "width" | "height">[],
  viewportCenter: { x: number; y: number }
): { x: number; y: number; width: number; height: number } => {
  const width = DEFAULT_SLIDE_WIDTH;
  const height = DEFAULT_SLIDE_HEIGHT;
  if (slides.length > 0) {
    const last = slides[slides.length - 1];
    return {
      x: finiteOrZero(last.x) + finiteOrZero(last.width) + SLIDE_GAP,
      y: finiteOrZero(last.y),
      width,
      height,
    };
  }
  const centerX = finiteOrZero(viewportCenter?.x);
  const centerY = finiteOrZero(viewportCenter?.y);
  return {
    x: centerX - width / 2,
    y: centerY - height / 2,
    width,
    height,
  };
};
