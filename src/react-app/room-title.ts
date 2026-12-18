/** Maximum display length of the room label in the browser tab title. */
export const ROOM_TITLE_MAX_LABEL_LENGTH = 60;

/** Suffix shown after the room label in the browser tab title. */
export const ROOM_TITLE_SUFFIX = "Excalidraw Realtime";

const FALLBACK_LABEL = "Untitled room";

/**
 * Format the browser tab title for a room. Prefers a non-empty room name over
 * the raw room id and truncates the label to 60 characters (including the
 * trailing ellipsis) so long ids/names stay readable in tabs.
 */
export const formatRoomTitle = (
  roomId: string,
  name?: string | null
): string => {
  const raw = (name ?? "").trim() || roomId.trim() || FALLBACK_LABEL;
  const label =
    raw.length > ROOM_TITLE_MAX_LABEL_LENGTH
      ? `${raw.slice(0, ROOM_TITLE_MAX_LABEL_LENGTH - 1).trimEnd()}…`
      : raw;
  return `${label} · ${ROOM_TITLE_SUFFIX}`;
};
