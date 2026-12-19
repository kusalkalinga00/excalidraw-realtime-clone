import { describe, expect, test } from "bun:test";
import {
  buildApiUrl,
  buildHealthUrl,
  buildLogoutUrl,
  buildMagicLinkUrl,
  buildMeRoomUrl,
  buildMeRoomsUrl,
  buildMeRoomVisitUrl,
  buildMeUrl,
  buildRoomAccessUrl,
  buildRoomAuthUrl,
  buildRoomCommentRepliesUrl,
  buildRoomCommentsUrl,
  buildRoomCommentThreadUrl,
  buildRoomCommentUrl,
  buildRoomFileUrl,
  buildRoomLinkKindUrl,
  buildRoomLinksUrl,
  buildRoomMetaUrl,
  buildRoomSnapshotRestoreUrl,
  buildRoomSnapshotUrl,
  buildRoomSnapshotsUrl,
  resolveApiOrigin,
} from "../../src/react-app/api-url";

const httpLocation = { protocol: "http:", host: "localhost:5173" };
const httpsLocation = { protocol: "https:", host: "app.example.com" };

describe("buildApiUrl", () => {
  test("defaults to same-origin HTTP(S) when VITE_API is unset or invalid", () => {
    expect(buildApiUrl("/api/health", undefined, httpLocation)).toBe(
      "http://localhost:5173/api/health"
    );
    expect(buildApiUrl("/api/health", "", httpsLocation)).toBe(
      "https://app.example.com/api/health"
    );
    expect(buildApiUrl("api/health", "null", httpsLocation)).toBe(
      "https://app.example.com/api/health"
    );
    expect(buildApiUrl("/api/health", "undefined", httpLocation)).toBe(
      "http://localhost:5173/api/health"
    );
    expect(buildApiUrl("/api/health", "ftp://bad.example.com", httpsLocation)).toBe(
      "https://app.example.com/api/health"
    );
    expect(buildApiUrl("/api/health", "http://[broken", httpLocation)).toBe(
      "http://localhost:5173/api/health"
    );
  });

  test("normalizes bare hosts, protocol-relative, ws/wss, and http(s) overrides", () => {
    expect(buildApiUrl("/api/rooms/r/auth", "api.example.com", httpLocation)).toBe(
      "http://api.example.com/api/rooms/r/auth"
    );
    expect(buildApiUrl("/api/rooms/r/auth", "api.example.com", httpsLocation)).toBe(
      "https://api.example.com/api/rooms/r/auth"
    );
    expect(buildApiUrl("/x", "//api.example.com/v1", httpsLocation)).toBe(
      "https://api.example.com/x"
    );
    expect(buildApiUrl("/x", "ws://localhost:8787/ws", httpsLocation)).toBe(
      "http://localhost:8787/x"
    );
    expect(buildApiUrl("/x", "wss://api.example.com/ws", httpLocation)).toBe(
      "https://api.example.com/x"
    );
    expect(buildApiUrl("/x", "https://api.example.com/ignored/path", httpLocation)).toBe(
      "https://api.example.com/x"
    );
    expect(resolveApiOrigin("websocket", "api.example.com", httpsLocation)).toBe(
      "wss://api.example.com"
    );
  });

  test("encodes room and file ids in endpoint helpers", () => {
    expect(buildRoomAuthUrl("room/a?b", undefined, httpLocation)).toBe(
      "http://localhost:5173/api/rooms/room%2Fa%3Fb/auth"
    );
    expect(
      buildRoomFileUrl("room 1", "file/2.png", "https://api.example.com", httpsLocation)
    ).toBe("https://api.example.com/api/rooms/room%201/files/file%2F2.png");
    expect(buildRoomMetaUrl("room/a?b", undefined, httpLocation)).toBe(
      "http://localhost:5173/api/rooms/room%2Fa%3Fb/meta"
    );
    expect(
      buildRoomMetaUrl("room 1", "https://api.example.com", httpsLocation)
    ).toBe("https://api.example.com/api/rooms/room%201/meta");
  });

  test("builds link and access endpoint URLs with encoded room ids", () => {
    expect(buildRoomLinksUrl("room/a?b", undefined, httpLocation)).toBe(
      "http://localhost:5173/api/rooms/room%2Fa%3Fb/links"
    );
    expect(
      buildRoomLinkKindUrl("room 1", "view", "https://api.example.com", httpsLocation)
    ).toBe("https://api.example.com/api/rooms/room%201/links/view");
    expect(buildRoomLinkKindUrl("room 1", "edit", undefined, httpLocation)).toBe(
      "http://localhost:5173/api/rooms/room%201/links/edit"
    );
    expect(buildRoomAccessUrl("room/a?b", undefined, httpLocation)).toBe(
      "http://localhost:5173/api/rooms/room%2Fa%3Fb/access"
    );
  });

  test("builds account and auth endpoint URLs on the same API origin", () => {
    expect(buildHealthUrl(undefined, httpLocation)).toBe(
      "http://localhost:5173/api/health"
    );
    expect(buildMagicLinkUrl(undefined, httpsLocation)).toBe(
      "https://app.example.com/api/auth/magic-link"
    );
    expect(buildLogoutUrl("https://api.example.com", httpLocation)).toBe(
      "https://api.example.com/api/auth/logout"
    );
    expect(buildMeUrl(undefined, httpLocation)).toBe(
      "http://localhost:5173/api/me"
    );
    expect(buildMeRoomsUrl("https://api.example.com", httpsLocation)).toBe(
      "https://api.example.com/api/me/rooms"
    );
    expect(buildMeRoomUrl("room/a?b", undefined, httpLocation)).toBe(
      "http://localhost:5173/api/me/rooms/room%2Fa%3Fb"
    );
    expect(buildMeRoomUrl("room 1", "https://api.example.com", httpsLocation)).toBe(
      "https://api.example.com/api/me/rooms/room%201"
    );
    expect(buildMeRoomVisitUrl("room/a?b", undefined, httpLocation)).toBe(
      "http://localhost:5173/api/me/rooms/room%2Fa%3Fb/visit"
    );
    expect(
      buildMeRoomVisitUrl("room 1", "https://api.example.com", httpsLocation)
    ).toBe("https://api.example.com/api/me/rooms/room%201/visit");
  });

  test("builds snapshot list, detail, and restore URLs with encoded ids", () => {
    expect(buildRoomSnapshotsUrl("room/a?b", undefined, httpLocation)).toBe(
      "http://localhost:5173/api/rooms/room%2Fa%3Fb/snapshots"
    );
    expect(
      buildRoomSnapshotsUrl(
        "room 1",
        "https://api.example.com",
        httpsLocation
      )
    ).toBe("https://api.example.com/api/rooms/room%201/snapshots");
    expect(
      buildRoomSnapshotUrl("room 1", "snap/2", undefined, httpLocation)
    ).toBe("http://localhost:5173/api/rooms/room%201/snapshots/snap%2F2");
    expect(
      buildRoomSnapshotRestoreUrl(
        "room/a?b",
        "snap 2",
        "https://api.example.com",
        httpsLocation
      )
    ).toBe(
      "https://api.example.com/api/rooms/room%2Fa%3Fb/snapshots/snap%202/restore"
    );
  });

  test("builds comment thread, reply, and comment URLs with encoded ids", () => {
    expect(buildRoomCommentsUrl("room/a?b", undefined, httpLocation)).toBe(
      "http://localhost:5173/api/rooms/room%2Fa%3Fb/comments"
    );
    expect(
      buildRoomCommentsUrl(
        "room 1",
        "https://api.example.com",
        httpsLocation
      )
    ).toBe("https://api.example.com/api/rooms/room%201/comments");
    expect(
      buildRoomCommentThreadUrl("room 1", "thread/2", undefined, httpLocation)
    ).toBe(
      "http://localhost:5173/api/rooms/room%201/comments/thread%2F2"
    );
    expect(
      buildRoomCommentRepliesUrl(
        "room/a?b",
        "t 2",
        "https://api.example.com",
        httpsLocation
      )
    ).toBe(
      "https://api.example.com/api/rooms/room%2Fa%3Fb/comments/t%202/replies"
    );
    expect(
      buildRoomCommentUrl(
        "room 1",
        "thread/2",
        "comment 3",
        "https://api.example.com",
        httpsLocation
      )
    ).toBe(
      "https://api.example.com/api/rooms/room%201/comments/thread%2F2/comment%203"
    );
  });
});
