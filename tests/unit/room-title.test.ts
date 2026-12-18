import { describe, expect, test } from "bun:test";
import {
  ROOM_TITLE_MAX_LABEL_LENGTH,
  ROOM_TITLE_SUFFIX,
  formatRoomTitle,
} from "../../src/react-app/room-title";

const labelOf = (title: string): string =>
  title.slice(0, -` · ${ROOM_TITLE_SUFFIX}`.length);

describe("formatRoomTitle", () => {
  test("uses the room id when no name is provided", () => {
    expect(formatRoomTitle("my-room")).toBe("my-room · Excalidraw Realtime");
    expect(formatRoomTitle("my-room", null)).toBe(
      "my-room · Excalidraw Realtime"
    );
    expect(formatRoomTitle("my-room", "   ")).toBe(
      "my-room · Excalidraw Realtime"
    );
  });

  test("prefers a non-empty room name over the id", () => {
    expect(formatRoomTitle("room-123", "Design review")).toBe(
      "Design review · Excalidraw Realtime"
    );
    expect(formatRoomTitle("room-123", "  Design review  ")).toBe(
      "Design review · Excalidraw Realtime"
    );
  });

  test("truncates long labels to 60 characters with an ellipsis", () => {
    const longName = "a".repeat(80);
    const title = formatRoomTitle("room-1", longName);
    const label = labelOf(title);
    expect(label.length).toBe(ROOM_TITLE_MAX_LABEL_LENGTH);
    expect(label.endsWith("…")).toBe(true);
    expect(label).toBe(`${"a".repeat(ROOM_TITLE_MAX_LABEL_LENGTH - 1)}…`);

    const longIdTitle = formatRoomTitle("b".repeat(100));
    expect(labelOf(longIdTitle).length).toBe(ROOM_TITLE_MAX_LABEL_LENGTH);
    expect(longIdTitle.endsWith(" · Excalidraw Realtime")).toBe(true);
  });

  test("does not truncate labels at or below the limit", () => {
    const exact = "c".repeat(ROOM_TITLE_MAX_LABEL_LENGTH);
    expect(labelOf(formatRoomTitle("room", exact))).toBe(exact);
    expect(labelOf(formatRoomTitle("room", "d".repeat(59)))).toBe(
      "d".repeat(59)
    );
  });

  test("falls back to a readable label when both name and id are empty", () => {
    expect(formatRoomTitle("")).toBe("Untitled room · Excalidraw Realtime");
    expect(formatRoomTitle("   ", "  ")).toBe(
      "Untitled room · Excalidraw Realtime"
    );
  });
});
