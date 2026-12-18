import { describe, expect, test } from "bun:test";
import {
  CURSOR_COLOR_PALETTE,
  getCursorColor,
  getGuestDisplayName,
  getRemoteCollaboratorProfile,
} from "../../src/react-app/presence";

describe("presence helpers", () => {
  test("derives a deterministic friendly guest name from a user id", () => {
    const name = getGuestDisplayName("u-abc123");
    expect(name).toMatch(/^Guest [0-9A-F]{4}$/);
    expect(getGuestDisplayName("u-abc123")).toBe(name);
    expect(getGuestDisplayName("u-different")).not.toBe(name);
  });

  test("handles blank or unusual user ids without throwing", () => {
    expect(getGuestDisplayName("")).toMatch(/^Guest [0-9A-F]{4}$/);
    expect(getGuestDisplayName("   ")).toBe(getGuestDisplayName(""));
    expect(getGuestDisplayName("room/user ✨")).toMatch(/^Guest [0-9A-F]{4}$/);
  });

  test("assigns a deterministic palette color", () => {
    const color = getCursorColor("u-abc123");
    expect(CURSOR_COLOR_PALETTE).toContainEqual(color);
    expect(getCursorColor("u-abc123")).toBe(color);
    expect(getCursorColor("")).toMatchObject({
      background: expect.any(String),
      stroke: expect.any(String),
    });
  });

  test("produces collaborator profile with id, username, and color", () => {
    const profile = getRemoteCollaboratorProfile("u-abc123");
    expect(profile).toEqual({
      id: "u-abc123",
      username: getGuestDisplayName("u-abc123"),
      color: getCursorColor("u-abc123"),
    });
  });

  test("spreads distinct user ids across more than one palette entry", () => {
    const colors = new Set(
      Array.from({ length: 20 }, (_, index) =>
        JSON.stringify(getCursorColor(`u-seed-${index}`))
      )
    );
    expect(colors.size).toBeGreaterThan(1);
  });
});
