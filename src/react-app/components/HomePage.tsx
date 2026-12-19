import { useEffect, useId, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  clearRecentRooms,
  generateRoomId,
  listRecentRooms,
  parseRoomInput,
  removeRecentRoom,
  type RecentRoom,
} from "../recent-rooms";
import { parseShareLinkInput, setStoredLinkToken } from "../link-tokens";
import { roomRouteParams } from "../room-router";
import { useAccount } from "../account-context";
import { createDashboardRoom } from "../account-api";
import AccountMenu from "./AccountMenu";
import BrandMark from "./BrandMark";
import {
  formatRelativeTime,
  safeExactTime,
  safeIsoTime,
} from "../relative-time";
import "./home.css";
import "./account.css";

const MINUTE_MS = 60_000;

const PlusIcon = () => (
  <svg
    className="home-button-icon"
    viewBox="0 0 16 16"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M8 3v10M3 8h10" />
  </svg>
);

const HomePage = () => {
  const navigate = useNavigate();
  const account = useAccount();
  const errorId = useId();
  const hintId = useId();
  const inputId = useId();

  const [recentRooms, setRecentRooms] = useState<RecentRoom[]>(() =>
    listRecentRooms()
  );
  const [joinValue, setJoinValue] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [creatingRoom, setCreatingRoom] = useState(false);

  useEffect(() => {
    document.title = "Excalidraw Realtime";
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => window.clearInterval(timer);
  }, []);

  const refreshRecentRooms = () => {
    setRecentRooms(listRecentRooms());
    setNow(Date.now());
  };

  const handleNewRoom = async () => {
    if (creatingRoom) {
      return;
    }
    const roomId = generateRoomId();
    if (account.enabled && account.status === "signed-in") {
      // Claim the room for the dashboard first (best-effort): failures never
      // block opening the room.
      setCreatingRoom(true);
      try {
        await createDashboardRoom({ roomId });
      } catch {
        // Ignore claim failures; the room still opens anonymously.
      } finally {
        setCreatingRoom(false);
      }
    }
    navigate({
      to: "/excalidraw/$drawId",
      params: roomRouteParams(roomId),
    });
  };

  const handleJoinSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const result = parseRoomInput(joinValue);
    if (!result.ok) {
      setJoinError(result.error);
      return;
    }
    const parsedLink = parseShareLinkInput(joinValue);
    if (
      parsedLink &&
      (parsedLink.roomId === null || parsedLink.roomId === result.id)
    ) {
      setStoredLinkToken(result.id, parsedLink.token);
    }
    setJoinError(null);
    navigate({
      to: "/excalidraw/$drawId",
      params: roomRouteParams(result.id),
    });
  };

  const handleRemove = (id: string) => {
    removeRecentRoom(id);
    refreshRecentRooms();
  };

  const handleClearAll = () => {
    clearRecentRooms();
    refreshRecentRooms();
  };

  return (
    <main className="home-page">
      <div className="home-shell">
        <header className="home-topbar">
          <span className="home-brand">
            <BrandMark />
            <span className="home-brand-name">Realtime whiteboard</span>
          </span>
          <div className="home-topbar-right">
            <span className="home-pill">
              <span className="home-pill-dot" aria-hidden="true" />
              Live sync
            </span>
            {account.enabled ? (
              account.status === "signed-in" ? (
                <div className="home-account">
                  <Link to="/dashboard" className="account-link">
                    Dashboard
                  </Link>
                  <AccountMenu />
                </div>
              ) : (
                <Link
                  to="/login"
                  search={{ next: "/" }}
                  className="account-link account-link--primary"
                >
                  Sign in
                </Link>
              )
            ) : null}
          </div>
        </header>

        <section className="home-hero" aria-labelledby="home-title">
          <h1 id="home-title" className="home-title">
            Excalidraw Realtime
          </h1>
          <p className="home-subtitle">
            Sketch, share, and collaborate on a whiteboard in real time — no
            account needed.
          </p>
        </section>

        <section className="home-panel home-start" aria-label="Start a room">
          <div className="home-start-primary">
            <div className="home-start-copy">
              <h2 className="home-section-title">Create a new room</h2>
              <p className="home-section-copy">
                Open a fresh whiteboard and share the link to invite others.
              </p>
            </div>
            <button
              type="button"
              className="home-button home-button--primary"
              onClick={() => {
                void handleNewRoom();
              }}
              disabled={creatingRoom}
              aria-busy={creatingRoom || undefined}
            >
              <PlusIcon />
              {creatingRoom ? "Opening…" : "New room"}
            </button>
          </div>

          <div className="home-divider">
            <span>or join an existing room</span>
          </div>

          <form className="home-join" onSubmit={handleJoinSubmit} noValidate>
            <label className="home-label" htmlFor={inputId}>
              Join a room
            </label>
            <div className="home-join-row">
              <input
                id={inputId}
                className="home-input"
                type="text"
                name="room"
                value={joinValue}
                onChange={(event) => {
                  setJoinValue(event.target.value);
                  if (joinError) {
                    setJoinError(null);
                  }
                }}
                placeholder="Room ID or /excalidraw/... link"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                aria-invalid={joinError ? true : undefined}
                aria-describedby={joinError ? errorId : hintId}
              />
              <button
                type="submit"
                className="home-button home-button--secondary"
              >
                Join room
              </button>
            </div>
            {joinError ? (
              <p id={errorId} className="home-error" role="alert">
                {joinError}
              </p>
            ) : (
              <p id={hintId} className="home-hint">
                Paste a room link or type a room ID.
              </p>
            )}
          </form>
        </section>

        <section
          className="home-panel home-recent"
          aria-labelledby="recent-rooms-title"
        >
          <div className="home-recent-header">
            <div>
              <h2 id="recent-rooms-title" className="home-section-title">
                Recent rooms
              </h2>
              <p className="home-section-copy">
                Rooms you open on this device show up here.
              </p>
            </div>
            {recentRooms.length > 0 ? (
              <button
                type="button"
                className="home-clear"
                onClick={handleClearAll}
              >
                Clear all
              </button>
            ) : null}
          </div>

          {recentRooms.length === 0 ? (
            <p className="home-empty">
              No recent rooms yet. Create a new room or join one to get
              started.
            </p>
          ) : (
            <ul className="home-recent-list">
              {recentRooms.map((room) => {
                const label = room.name ?? room.id;
                return (
                  <li key={room.id} className="home-recent-item">
                    <Link
                      to="/excalidraw/$drawId"
                      params={roomRouteParams(room.id)}
                      className="home-recent-link"
                    >
                      <span className="home-recent-info">
                        <span className="home-recent-name" title={label}>
                          {label}
                        </span>
                        {room.name ? (
                          <span className="home-recent-id" title={room.id}>
                            {room.id}
                          </span>
                        ) : null}
                      </span>
                      <time
                        className="home-recent-time"
                        dateTime={safeIsoTime(room.lastVisitedAt)}
                        title={safeExactTime(room.lastVisitedAt)}
                      >
                        {formatRelativeTime(room.lastVisitedAt, now)}
                      </time>
                    </Link>
                    <button
                      type="button"
                      className="home-recent-remove"
                      aria-label={`Remove ${
                        room.name ? `${room.name} (${room.id})` : room.id
                      } from recent rooms`}
                      onClick={() => handleRemove(room.id)}
                    >
                      <span aria-hidden="true">×</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <footer className="home-footer">
          <p>Rooms sync live over WebSockets. Share the link to invite others.</p>
        </footer>
      </div>
    </main>
  );
};

export default HomePage;
