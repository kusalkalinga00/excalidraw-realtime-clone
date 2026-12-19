import { describe, expect, test } from "bun:test";
import {
  formatRelativeTime,
  safeExactTime,
  safeIsoTime,
} from "../../src/react-app/relative-time";

describe("relative time helpers", () => {
  const now = Date.UTC(2026, 5, 15, 12, 0, 0);

  test("formats recent timestamps as just now, minutes, hours, and days", () => {
    expect(formatRelativeTime(now - 10_000, now)).toBe("just now");
    expect(formatRelativeTime(now + 5_000, now)).toBe("just now");
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe("5m ago");
    expect(formatRelativeTime(now - 3 * 3_600_000, now)).toBe("3h ago");
    expect(formatRelativeTime(now - 2 * 86_400_000, now)).toBe("2d ago");
  });

  test("falls back to a short date for older timestamps", () => {
    const older = Date.UTC(2026, 0, 10, 12, 0, 0);
    const label = formatRelativeTime(older, now);
    expect(label).not.toContain("ago");
    expect(label.length).toBeGreaterThan(0);
  });

  test("emits ISO and exact time strings only for valid dates", () => {
    expect(safeIsoTime(0)).toBe("1970-01-01T00:00:00.000Z");
    expect(safeIsoTime(Number.NaN)).toBeUndefined();
    expect(typeof safeExactTime(0)).toBe("string");
    expect(safeExactTime(Number.POSITIVE_INFINITY)).toBeUndefined();
  });
});
