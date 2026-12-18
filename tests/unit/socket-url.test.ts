import { describe, expect, test } from "bun:test";
import { buildWebSocketUrl } from "../../src/react-app/hooks/socket";

const httpLocation = { protocol: "http:", host: "localhost:5173" };
const httpsLocation = { protocol: "https:", host: "app.example.com" };

describe("buildWebSocketUrl", () => {
  test("defaults to same-origin ws/wss when VITE_API is unset", () => {
    expect(buildWebSocketUrl("room-1", undefined, httpLocation)).toBe(
      "ws://localhost:5173/api/ws/room-1"
    );
    expect(buildWebSocketUrl("room-1", "", httpsLocation)).toBe(
      "wss://app.example.com/api/ws/room-1"
    );
    expect(buildWebSocketUrl("room-1", "undefined", httpsLocation)).toBe(
      "wss://app.example.com/api/ws/room-1"
    );
  });

  test("encodes room ids", () => {
    expect(buildWebSocketUrl("room/with spaces?x=1", undefined, httpLocation)).toBe(
      "ws://localhost:5173/api/ws/room%2Fwith%20spaces%3Fx%3D1"
    );
  });

  test("supports bare hosts, http/https URLs, and ws/wss URLs without double scheme", () => {
    expect(buildWebSocketUrl("r", "api.example.com", httpLocation)).toBe(
      "ws://api.example.com/api/ws/r"
    );
    expect(buildWebSocketUrl("r", "api.example.com", httpsLocation)).toBe(
      "wss://api.example.com/api/ws/r"
    );
    expect(buildWebSocketUrl("r", "https://api.example.com", httpLocation)).toBe(
      "wss://api.example.com/api/ws/r"
    );
    expect(buildWebSocketUrl("r", "http://localhost:8787/", httpsLocation)).toBe(
      "ws://localhost:8787/api/ws/r"
    );
    expect(buildWebSocketUrl("r", "wss://api.example.com/ws", httpLocation)).toBe(
      "wss://api.example.com/api/ws/r"
    );
    expect(buildWebSocketUrl("r", "ws://localhost:8787", httpsLocation)).toBe(
      "ws://localhost:8787/api/ws/r"
    );
  });

  test("falls back to same-origin on invalid configured URLs", () => {
    expect(buildWebSocketUrl("r", "ftp://bad.example.com", httpLocation)).toBe(
      "ws://localhost:5173/api/ws/r"
    );
  });
});
