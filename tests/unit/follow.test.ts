import { describe, expect, test } from "bun:test";
import {
  MAX_VIEWPORT_ZOOM,
  MIN_VIEWPORT_ZOOM,
  VIEWPORT_MIN_SEND_INTERVAL_MS,
  computeViewportBounds,
  fitViewportBounds,
} from "../../src/react-app/follow";

describe("computeViewportBounds", () => {
  test("derives visible scene bounds from appState values", () => {
    expect(
      computeViewportBounds({
        scrollX: -100,
        scrollY: 50,
        zoom: 2,
        width: 800,
        height: 600,
      })
    ).toEqual([100, -50, 500, 250]);
  });

  test("handles fractional zoom and negative offsets", () => {
    const bounds = computeViewportBounds({
      scrollX: 40,
      scrollY: -20,
      zoom: 0.5,
      width: 1000,
      height: 500,
    });
    expect(bounds).toEqual([-40, 20, 1960, 1020]);
  });

  test("sanitizes invalid zoom, dimensions, and scroll values", () => {
    expect(
      computeViewportBounds({
        scrollX: Number.NaN,
        scrollY: Number.POSITIVE_INFINITY,
        zoom: 0,
        width: -10,
        height: Number.NaN,
      })
    ).toEqual([0, 0, 0, 0]);
    expect(
      computeViewportBounds({
        scrollX: 10,
        scrollY: 20,
        zoom: Number.NaN,
        width: 100,
        height: 50,
      })
    ).toEqual([-10, -20, 90, 30]);
  });

  test("respects the minimum viewport send interval constant", () => {
    expect(VIEWPORT_MIN_SEND_INTERVAL_MS).toBe(100);
  });
});

describe("fitViewportBounds", () => {
  test("mirrors the followed viewport at the same aspect ratio", () => {
    const bounds = computeViewportBounds({
      scrollX: -100,
      scrollY: 50,
      zoom: 2,
      width: 800,
      height: 600,
    });
    const fitted = fitViewportBounds({ bounds, width: 800, height: 600 });
    expect(fitted).toEqual({ scrollX: -100, scrollY: 50, zoom: 2 });
    expect(
      computeViewportBounds({
        ...fitted,
        width: 800,
        height: 600,
      })
    ).toEqual(bounds);
  });

  test("fits and centers bounds inside a differently sized viewport", () => {
    const fitted = fitViewportBounds({
      bounds: [0, 0, 100, 100],
      width: 400,
      height: 200,
    });
    expect(fitted.zoom).toBe(2);
    expect(fitted.scrollX).toBe(50);
    expect(fitted.scrollY).toBe(0);
    expect(
      computeViewportBounds({ ...fitted, width: 400, height: 200 })
    ).toEqual([-50, 0, 150, 100]);
  });

  test("fits a wider-than-tall viewport using the limiting height", () => {
    const fitted = fitViewportBounds({
      bounds: [-100, -50, 200, 150],
      width: 1200,
      height: 400,
    });
    // Bounds are 300x200; viewport ratio gives zoom min(4, 2) = 2.
    expect(fitted.zoom).toBe(2);
    expect(fitted.scrollX).toBe(250);
    expect(fitted.scrollY).toBe(50);
    expect(
      computeViewportBounds({ ...fitted, width: 1200, height: 400 })
    ).toEqual([-250, -50, 350, 150]);
  });

  test("clamps zoom to Excalidraw-safe limits", () => {
    const tiny = fitViewportBounds({
      bounds: [0, 0, 0.1, 0.1],
      width: 1000,
      height: 1000,
    });
    expect(tiny.zoom).toBe(MAX_VIEWPORT_ZOOM);
    const huge = fitViewportBounds({
      bounds: [0, 0, 100_000, 100_000],
      width: 100,
      height: 100,
    });
    expect(huge.zoom).toBe(MIN_VIEWPORT_ZOOM);
    expect(
      fitViewportBounds({
        bounds: [0, 0, 10, 10],
        width: 100,
        height: 100,
        maxZoom: 5,
      }).zoom
    ).toBe(5);
  });

  test("handles degenerate bounds and missing dimensions", () => {
    const degenerate = fitViewportBounds({
      bounds: [10, 20, 10, 20],
      width: 800,
      height: 600,
    });
    expect(degenerate).toEqual({ scrollX: 390, scrollY: 280, zoom: 1 });
    expect(
      fitViewportBounds({
        bounds: [0, 0, 100, 100],
        width: 0,
        height: 0,
      })
    ).toEqual({ scrollX: -50, scrollY: -50, zoom: 1 });
  });

  test("normalizes reversed bounds", () => {
    expect(
      fitViewportBounds({
        bounds: [100, 100, 0, 0],
        width: 200,
        height: 200,
      })
    ).toEqual({ scrollX: 0, scrollY: 0, zoom: 2 });
  });
});
