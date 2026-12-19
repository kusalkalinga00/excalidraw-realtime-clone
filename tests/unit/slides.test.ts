import { describe, expect, test } from "bun:test";
import {
  createSlideFrameRect,
  getOrderedSlides,
  reorderSlides,
  type ExcalidrawElementLike,
  type SlideFrame,
} from "../../src/react-app/slides";

const frame = (
  id: string,
  overrides: Partial<ExcalidrawElementLike> = {}
): ExcalidrawElementLike => ({
  id,
  type: "frame",
  isDeleted: false,
  name: null,
  x: 0,
  y: 0,
  width: 1600,
  height: 900,
  customData: undefined,
  ...overrides,
});

describe("getOrderedSlides", () => {
  test("returns live frames and magicframes only and assigns sequential indexes", () => {
    const slides = getOrderedSlides([
      frame("a", { x: 0, y: 0 }),
      frame("shape", { type: "rectangle", x: 2000, y: 0 }),
      frame("deleted", { x: 4000, y: 0, isDeleted: true }),
      frame("b", { type: "magicframe", x: 1700, y: 0 }),
    ]);
    expect(slides.map((slide) => slide.id)).toEqual(["a", "b"]);
    expect(slides.map((slide) => slide.index)).toEqual([0, 1]);
    expect(slides[0]).toMatchObject({
      id: "a",
      x: 0,
      y: 0,
      width: 1600,
      height: 900,
    });
  });

  test("falls back to Slide N when a frame has no name", () => {
    const slides = getOrderedSlides([
      frame("a", { name: "Intro", x: 0, y: 0 }),
      frame("b", { name: null, x: 1700, y: 0 }),
      frame("c", { name: "   ", x: 3400, y: 0 }),
      frame("d", { name: "", x: 5100, y: 0 }),
      frame("e", { name: "Outro", x: 6800, y: 0 }),
    ]);
    expect(slides.map((slide) => slide.name)).toEqual([
      "Intro",
      "Slide 2",
      "Slide 3",
      "Slide 4",
      "Outro",
    ]);
  });

  test("orders explicit numeric slideOrder first ascending with id tie-breaks", () => {
    const slides = getOrderedSlides([
      frame("z", { x: 0, y: 0 }),
      frame("c", { x: 5100, y: 0, customData: { slideOrder: 1 } }),
      frame("b", { x: 6800, y: 0, customData: { slideOrder: 1 } }),
      frame("a", { x: 8500, y: 0, customData: { slideOrder: 0 } }),
      frame("neg", { x: 10200, y: 0, customData: { slideOrder: -1 } }),
    ]);
    expect(slides.map((slide) => slide.id)).toEqual([
      "neg",
      "a",
      "b",
      "c",
      "z",
    ]);
    expect(slides.map((slide) => slide.index)).toEqual([0, 1, 2, 3, 4]);
  });

  test("ignores non-numeric or non-finite slideOrder values", () => {
    const slides = getOrderedSlides([
      frame("a", {
        x: 1700,
        y: 0,
        customData: { slideOrder: "0" },
      }),
      frame("b", {
        x: 0,
        y: 0,
        customData: { slideOrder: Number.NaN },
      }),
      frame("c", {
        x: 3400,
        y: 0,
        customData: { slideOrder: Number.POSITIVE_INFINITY },
      }),
      frame("d", {
        x: 5100,
        y: 0,
        customData: { slideOrder: null },
      }),
    ]);
    expect(slides.map((slide) => slide.id)).toEqual(["b", "a", "c", "d"]);
  });

  test("orders remaining frames in reading rows using half the median height", () => {
    // Median height 1000 -> row tolerance 500. Frames within 500px of the
    // row's first (topmost) y share a row, then sort left-to-right.
    const slides = getOrderedSlides([
      frame("r1c2", { x: 2000, y: 0, width: 1000, height: 1000 }),
      frame("r1c1", { x: 0, y: 100, width: 1000, height: 1000 }),
      frame("r2c2", { x: 2100, y: 1600, width: 1000, height: 1000 }),
      frame("r2c1", { x: 50, y: 1500, width: 1000, height: 1000 }),
      frame("r3", { x: 0, y: 3000, width: 1000, height: 1000 }),
    ]);
    expect(slides.map((slide) => slide.id)).toEqual([
      "r1c1",
      "r1c2",
      "r2c1",
      "r2c2",
      "r3",
    ]);
  });

  test("row tolerance is half the median, not the max, height", () => {
    // Heights [100, 100, 300] -> median 100 -> tolerance 50.
    const slides = getOrderedSlides([
      frame("tall", { x: 0, y: 0, width: 500, height: 300 }),
      frame("mid", { x: 2000, y: 60, width: 500, height: 100 }),
      frame("low", { x: 0, y: 120, width: 500, height: 100 }),
    ]);
    // y=0 and y=60 are within 50? No: 60 > 50 so mid starts a new row,
    // and y=120 is 60 past mid's anchor so it starts another row.
    expect(slides.map((slide) => slide.id)).toEqual(["tall", "mid", "low"]);

    const within = getOrderedSlides([
      frame("tall", { x: 0, y: 0, width: 500, height: 300 }),
      frame("mid", { x: 2000, y: 40, width: 500, height: 100 }),
      frame("low", { x: 10, y: 50, width: 500, height: 100 }),
    ]);
    // mid (y=40) and low (y=50) share row 1 (within 50 of the row anchor),
    // then the row is ordered left-to-right: tall (x=0), low (x=10), mid.
    expect(within.map((slide) => slide.id)).toEqual(["tall", "low", "mid"]);
  });

  test("ties on row and column coordinates sort by id deterministically", () => {
    const slides = getOrderedSlides([
      frame("b", { x: 0, y: 0 }),
      frame("a", { x: 0, y: 0 }),
      frame("d", { x: 1700, y: 0 }),
      frame("c", { x: 1700, y: 0 }),
    ]);
    expect(slides.map((slide) => slide.id)).toEqual(["a", "b", "c", "d"]);
  });

  test("handles negative coordinates and empty input", () => {
    expect(getOrderedSlides([])).toEqual([]);
    const slides = getOrderedSlides([
      frame("right", { x: 0, y: -2000 }),
      frame("left", { x: -1700, y: -2000 }),
    ]);
    expect(slides.map((slide) => slide.id)).toEqual(["left", "right"]);
  });

  test("sanitizes missing/non-finite geometry and ignores malformed elements", () => {
    const slides = getOrderedSlides([
      {
        id: "odd",
        type: "frame",
        x: Number.NaN,
        y: Number.POSITIVE_INFINITY,
        width: -5,
        height: undefined,
      },
    ]);
    expect(slides).toEqual([
      {
        id: "odd",
        name: "Slide 1",
        index: 0,
        x: 0,
        y: 0,
        width: -5,
        height: 0,
      },
    ]);
  });

  test("does not mutate the input elements array", () => {
    const input = [
      frame("b", { x: 1700, y: 0 }),
      frame("a", { x: 0, y: 0 }),
    ];
    const before = input.map((element) => ({ ...element }));
    getOrderedSlides(input);
    expect(input).toEqual(before);
  });
});

const slide = (
  id: string,
  overrides: Partial<SlideFrame> = {}
): SlideFrame => ({
  id,
  name: id,
  index: 0,
  x: 0,
  y: 0,
  width: 1600,
  height: 900,
  ...overrides,
});

describe("reorderSlides", () => {
  const slides = ["a", "b", "c", "d"].map((id, index) =>
    slide(id, { index })
  );

  test("moves a slide later and returns 0..n-1 order values for every slide", () => {
    const order = reorderSlides(slides, 0, 2);
    expect(order).toBeInstanceOf(Map);
    expect(Array.from(order.entries())).toEqual([
      ["b", 0],
      ["c", 1],
      ["a", 2],
      ["d", 3],
    ]);
    expect(Array.from(order.values()).sort()).toEqual([0, 1, 2, 3]);
    expect(order.size).toBe(slides.length);
  });

  test("moves a slide earlier", () => {
    const order = reorderSlides(slides, 3, 1);
    expect(Array.from(order.entries())).toEqual([
      ["a", 0],
      ["d", 1],
      ["b", 2],
      ["c", 3],
    ]);
  });

  test("same source and target still returns identity orders for all slides", () => {
    const order = reorderSlides(slides, 2, 2);
    expect(Array.from(order.entries())).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
      ["d", 3],
    ]);
  });

  test("clamps out-of-range indexes and handles non-finite values", () => {
    expect(Array.from(reorderSlides(slides, -5, 1).entries())).toEqual([
      ["b", 0],
      ["a", 1],
      ["c", 2],
      ["d", 3],
    ]);
    expect(Array.from(reorderSlides(slides, 1, 99).entries())).toEqual([
      ["a", 0],
      ["c", 1],
      ["d", 2],
      ["b", 3],
    ]);
    expect(Array.from(reorderSlides(slides, Number.NaN, 0).entries())).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
      ["d", 3],
    ]);
  });

  test("returns an empty map for no slides", () => {
    expect(reorderSlides([], 0, 1).size).toBe(0);
  });

  test("works with minimal slide objects", () => {
    const order = reorderSlides([{ id: "x" }, { id: "y" }], 1, 0);
    expect(Array.from(order.entries())).toEqual([
      ["y", 0],
      ["x", 1],
    ]);
  });
});

describe("createSlideFrameRect", () => {
  test("centers a default 1600x900 slide on the viewport when there are none", () => {
    expect(createSlideFrameRect([], { x: 500, y: -200 })).toEqual({
      x: -300,
      y: -650,
      width: 1600,
      height: 900,
    });
  });

  test("places a new slide to the right of the last slide with a 100px gap", () => {
    const slides = [
      slide("a", { x: 100, y: 50, width: 1600, height: 900 }),
      slide("b", { x: 1800, y: 75, width: 800, height: 600 }),
    ];
    expect(createSlideFrameRect(slides, { x: 0, y: 0 })).toEqual({
      x: 2700,
      y: 75,
      width: 1600,
      height: 900,
    });
  });

  test("uses the last slide in the supplied order and tolerates missing values", () => {
    const rect = createSlideFrameRect(
      [
        {
          x: Number.NaN,
          y: 10,
          width: 100,
          height: 100,
        },
      ],
      { x: Number.NaN, y: 0 }
    );
    expect(rect).toEqual({ x: 200, y: 10, width: 1600, height: 900 });
  });
});
