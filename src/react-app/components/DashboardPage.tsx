import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useAccount } from "../account-context";
import {
  AccountApiError,
  createDashboardRoom,
  deleteDashboardRoom,
  fetchDashboardRooms,
  pinDashboardRoom,
  type DashboardRoom,
} from "../account-api";
import {
  dashboardRoomLabel,
  filterDashboardRooms,
  groupDashboardRooms,
  mapAccountErrorMessage,
  sortDashboardRooms,
} from "../account-ui";
import { copyText } from "../clipboard";
import { buildShareUrl } from "../link-tokens";
import {
  formatRelativeTime,
  safeExactTime,
  safeIsoTime,
} from "../relative-time";
import { roomRouteParams } from "../room-router";
import { validateRoomNameInput } from "../room-meta-api";
import AccountMenu from "./AccountMenu";
import BrandMark from "./BrandMark";
import "./home.css";
import "./account.css";

type LoadState = "idle" | "loading" | "ready" | "error";

interface RoomFeedback {
  tone: "info" | "error";
  message: string;
  url?: string;
}

interface PendingAction {
  roomId: string;
  action: "pin" | "delete";
}

const MINUTE_MS = 60_000;
const COPY_FEEDBACK_MS = 2_500;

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

const DashboardPage = () => {
  const navigate = useNavigate();
  const { enabled, status, refresh } = useAccount();

  const newRoomInputId = useId();
  const newRoomErrorId = useId();
  const searchInputId = useId();

  const [rooms, setRooms] = useState<DashboardRoom[] | null>(null);
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [newRoomName, setNewRoomName] = useState("");
  const [newRoomError, setNewRoomError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [confirmingRoomId, setConfirmingRoomId] = useState<string | null>(
    null
  );
  const [releaseOwnership, setReleaseOwnership] = useState(false);
  const [feedbackByRoom, setFeedbackByRoom] = useState<
    Record<string, RoomFeedback>
  >({});
  const [now, setNow] = useState(() => Date.now());

  const loadRequestRef = useRef(0);
  const confirmRef = useRef<HTMLDivElement | null>(null);
  const copyTimersRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    document.title = "Dashboard · Excalidraw Realtime";
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => window.clearInterval(timer);
  }, []);

  const clearCopyTimers = useCallback(() => {
    for (const timer of copyTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    copyTimersRef.current.clear();
  }, []);

  useEffect(() => clearCopyTimers, [clearCopyTimers]);

  const setRoomFeedback = useCallback(
    (roomId: string, feedback: RoomFeedback | null) => {
      setFeedbackByRoom((current) => {
        if (feedback === null) {
          if (!(roomId in current)) {
            return current;
          }
          const next = { ...current };
          delete next[roomId];
          return next;
        }
        return { ...current, [roomId]: feedback };
      });
    },
    []
  );

  const scheduleFeedbackClear = useCallback(
    (roomId: string, delayMs: number) => {
      const existing = copyTimersRef.current.get(roomId);
      if (existing !== undefined) {
        window.clearTimeout(existing);
      }
      const timer = window.setTimeout(() => {
        copyTimersRef.current.delete(roomId);
        setRoomFeedback(roomId, null);
      }, delayMs);
      copyTimersRef.current.set(roomId, timer);
    },
    [setRoomFeedback]
  );

  const handleAccountError = useCallback(
    (error: unknown) => {
      if (
        error instanceof AccountApiError &&
        error.code === "UNAUTHENTICATED"
      ) {
        void refresh();
      }
    },
    [refresh]
  );

  const loadRooms = useCallback(async () => {
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    setLoadState("loading");
    setLoadError(null);
    try {
      const list = await fetchDashboardRooms();
      if (loadRequestRef.current !== requestId) {
        return;
      }
      setRooms(sortDashboardRooms(list));
      setLoadState("ready");
    } catch (error) {
      if (loadRequestRef.current !== requestId) {
        return;
      }
      handleAccountError(error);
      setLoadError(
        mapAccountErrorMessage(error, "Couldn't load your rooms. Try again.")
      );
      setLoadState("error");
    }
  }, [handleAccountError]);

  const signedIn = enabled && status === "signed-in";

  useEffect(() => {
    if (!signedIn) {
      loadRequestRef.current += 1;
      return;
    }
    void loadRooms();
    return () => {
      loadRequestRef.current += 1;
    };
  }, [signedIn, loadRooms]);

  // Requires sign-in: send signed-out visitors to /login?next=/dashboard.
  useEffect(() => {
    if (enabled && status === "signed-out") {
      navigate({
        to: "/login",
        search: { next: "/dashboard" },
        replace: true,
      });
    }
  }, [enabled, status, navigate]);

  // Move focus into the inline remove confirmation for keyboard users.
  useEffect(() => {
    if (confirmingRoomId !== null) {
      confirmRef.current?.focus();
    }
  }, [confirmingRoomId]);

  const handleCreateRoom = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (creating) {
      return;
    }
    let name: string | null = null;
    if (newRoomName.trim().length > 0) {
      const validation = validateRoomNameInput(newRoomName);
      if (!validation.ok) {
        setNewRoomError(validation.error);
        return;
      }
      name = validation.name;
    }
    setNewRoomError(null);
    setCreating(true);
    try {
      const room = await createDashboardRoom(name !== null ? { name } : {});
      navigate({
        to: "/excalidraw/$drawId",
        params: roomRouteParams(room.roomId),
      });
    } catch (error) {
      handleAccountError(error);
      setNewRoomError(
        mapAccountErrorMessage(error, "Couldn't create a room. Try again.")
      );
    } finally {
      setCreating(false);
    }
  };

  const handleTogglePin = async (room: DashboardRoom) => {
    if (pending) {
      return;
    }
    setPending({ roomId: room.roomId, action: "pin" });
    setRoomFeedback(room.roomId, null);
    try {
      const updated = await pinDashboardRoom(room.roomId, !room.pinned);
      setRooms((current) =>
        current
          ? sortDashboardRooms(
              current.map((entry) =>
                entry.roomId === updated.roomId ? updated : entry
              )
            )
          : current
      );
    } catch (error) {
      handleAccountError(error);
      setRoomFeedback(room.roomId, {
        tone: "error",
        message: mapAccountErrorMessage(
          error,
          "Couldn't update the pin. Try again."
        ),
      });
    } finally {
      setPending(null);
    }
  };

  const handleCopyLink = async (room: DashboardRoom) => {
    const origin =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "http://localhost";
    const url = buildShareUrl(origin, room.roomId);
    const copied = await copyText(url);
    if (copied) {
      setRoomFeedback(room.roomId, {
        tone: "info",
        message: "Link copied to clipboard.",
      });
      scheduleFeedbackClear(room.roomId, COPY_FEEDBACK_MS);
    } else {
      setRoomFeedback(room.roomId, {
        tone: "error",
        message: "Couldn't copy automatically. Copy the link below:",
        url,
      });
    }
  };

  const openConfirm = (room: DashboardRoom) => {
    setConfirmingRoomId(room.roomId);
    setReleaseOwnership(false);
    setRoomFeedback(room.roomId, null);
  };

  const cancelConfirm = (roomId: string) => {
    if (pending?.action === "delete") {
      return;
    }
    setConfirmingRoomId(null);
    setReleaseOwnership(false);
    setRoomFeedback(roomId, null);
  };

  const handleDeleteRoom = async (room: DashboardRoom) => {
    if (pending) {
      return;
    }
    setPending({ roomId: room.roomId, action: "delete" });
    setRoomFeedback(room.roomId, null);
    try {
      await deleteDashboardRoom(room.roomId, {
        release: room.role === "owner" && releaseOwnership,
      });
      setRooms((current) =>
        current ? current.filter((entry) => entry.roomId !== room.roomId) : current
      );
      setConfirmingRoomId(null);
      setReleaseOwnership(false);
    } catch (error) {
      handleAccountError(error);
      setRoomFeedback(room.roomId, {
        tone: "error",
        message: mapAccountErrorMessage(
          error,
          "Couldn't remove the room. Try again."
        ),
      });
    } finally {
      setPending(null);
    }
  };

  const filteredRooms = useMemo(
    () => filterDashboardRooms(rooms ?? [], searchQuery),
    [rooms, searchQuery]
  );
  const groups = useMemo(
    () => groupDashboardRooms(filteredRooms),
    [filteredRooms]
  );
  const hasQuery = searchQuery.trim().length > 0;
  const hasPinned = groups.pinned.length > 0;

  const renderRoom = (room: DashboardRoom) => {
    const label = dashboardRoomLabel(room);
    const confirming = confirmingRoomId === room.roomId;
    const isPinnedPending =
      pending?.roomId === room.roomId && pending.action === "pin";
    const isDeleting =
      pending?.roomId === room.roomId && pending.action === "delete";
    const feedback = feedbackByRoom[room.roomId];
    const isOwner = room.role === "owner";

    return (
      <li
        key={room.roomId}
        className="dashboard-room"
        aria-busy={isPinnedPending || isDeleting || undefined}
      >
        <div className="dashboard-room__main">
          <Link
            to="/excalidraw/$drawId"
            params={roomRouteParams(room.roomId)}
            className={`dashboard-room__open${
              room.name === null ? " dashboard-room__open--plain" : ""
            }`}
            aria-label={`Open ${label}`}
          >
            <span className="dashboard-room__title-row">
              <span className="dashboard-room__name" title={label}>
                {label}
              </span>
              {isOwner ? (
                <span className="dashboard-badge">Owner</span>
              ) : null}
              {room.pinned ? (
                <span className="dashboard-badge dashboard-badge--pinned">
                  Pinned
                </span>
              ) : null}
            </span>
            {room.name !== null ? (
              <span className="dashboard-room__id" title={room.roomId}>
                {room.roomId}
              </span>
            ) : null}
          </Link>
        </div>

        <div className="dashboard-room__meta">
          {room.lastOpenedAt !== null ? (
            <span>
              Last opened{" "}
              <time
                dateTime={safeIsoTime(room.lastOpenedAt)}
                title={safeExactTime(room.lastOpenedAt)}
              >
                {formatRelativeTime(room.lastOpenedAt, now)}
              </time>
            </span>
          ) : (
            <span>Never opened</span>
          )}
          {room.createdAt !== null ? (
            <span>
              · Added{" "}
              <time
                dateTime={safeIsoTime(room.createdAt)}
                title={safeExactTime(room.createdAt)}
              >
                {formatRelativeTime(room.createdAt, now)}
              </time>
            </span>
          ) : null}
        </div>

        {confirming ? (
          <div
            ref={confirmRef}
            className="dashboard-confirm"
            role="group"
            aria-label={`Remove ${label} from your dashboard`}
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                cancelConfirm(room.roomId);
              }
            }}
          >
            <p className="dashboard-confirm__text">
              Remove “{label}” from your dashboard?
            </p>
            {isOwner ? (
              <label className="dashboard-confirm__check">
                <input
                  type="checkbox"
                  checked={releaseOwnership}
                  onChange={(event) =>
                    setReleaseOwnership(event.target.checked)
                  }
                  disabled={isDeleting}
                />
                <span>Also release ownership (the room becomes unowned)</span>
              </label>
            ) : null}
            <p className="account-inline-hint">
              The room and its drawings aren&apos;t deleted; anyone with the
              link can still open it.
            </p>
            <div className="dashboard-confirm__actions">
              <button
                type="button"
                className="dashboard-action dashboard-action--danger"
                onClick={() => {
                  void handleDeleteRoom(room);
                }}
                disabled={isDeleting}
                aria-label={`Confirm remove ${label}`}
              >
                {isDeleting ? "Removing…" : "Remove"}
              </button>
              <button
                type="button"
                className="dashboard-action"
                onClick={() => cancelConfirm(room.roomId)}
                disabled={isDeleting}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="dashboard-room__actions">
            <button
              type="button"
              className="dashboard-action"
              onClick={() => {
                void handleTogglePin(room);
              }}
              disabled={isPinnedPending || isDeleting}
              aria-label={`${room.pinned ? "Unpin" : "Pin"} ${label}`}
            >
              {isPinnedPending ? "Saving…" : room.pinned ? "Unpin" : "Pin"}
            </button>
            <button
              type="button"
              className="dashboard-action"
              onClick={() => {
                void handleCopyLink(room);
              }}
              aria-label={`Copy link for ${label}`}
            >
              Copy link
            </button>
            <Link
              to="/excalidraw/$drawId"
              params={roomRouteParams(room.roomId)}
              className="dashboard-action dashboard-action--accent"
              aria-label={`Open ${label} in room`}
            >
              Open
            </Link>
            <button
              type="button"
              className="dashboard-action dashboard-action--danger"
              onClick={() => openConfirm(room)}
              aria-label={`Remove ${label} from dashboard`}
              disabled={isDeleting}
            >
              Remove
            </button>
          </div>
        )}

        {feedback ? (
          <div className="dashboard-room__feedback-wrap">
            <p
              className={`dashboard-room__feedback${
                feedback.tone === "error"
                  ? " dashboard-room__feedback--error"
                  : ""
              }`}
              role={feedback.tone === "error" ? "alert" : "status"}
            >
              {feedback.message}
            </p>
            {feedback.url ? (
              <p className="dashboard-copy-url">{feedback.url}</p>
            ) : null}
          </div>
        ) : null}
      </li>
    );
  };

  const header = (
    <header className="dashboard-topbar">
      <Link to="/" className="account-brand-link">
        <BrandMark />
        <span className="home-brand-name">Realtime whiteboard</span>
      </Link>
      <div className="account-topbar-actions">
        <Link to="/" className="account-link">
          Home
        </Link>
        <AccountMenu hideDashboardLink />
      </div>
    </header>
  );

  const hero = (
    <section className="dashboard-hero">
      <h1 className="dashboard-title">Your rooms</h1>
      <p className="dashboard-subtitle">
        Rooms you create or open while signed in show up here.
      </p>
    </section>
  );

  if (status === "loading") {
    return (
      <main className="home-page">
        <div className="dashboard-shell">
          {header}
          {hero}
          <div
            className="dashboard-skeleton"
            aria-busy="true"
            aria-label="Loading your dashboard"
          >
            <span className="account-sr-only">Loading your dashboard…</span>
            <div className="dashboard-skeleton__row" aria-hidden="true" />
            <div className="dashboard-skeleton__row" aria-hidden="true" />
          </div>
        </div>
      </main>
    );
  }

  if (!enabled) {
    return (
      <main className="home-page">
        <div className="dashboard-shell">
          {header}
          <section
            className="home-panel account-auth-card"
            aria-labelledby="dashboard-disabled-title"
          >
            <h1 id="dashboard-disabled-title" className="account-auth-title">
              Accounts aren&apos;t enabled on this server
            </h1>
            <p className="account-auth-copy">
              This server is running in anonymous mode, so there&apos;s no
              dashboard to sign in to. You can still create and join rooms.
            </p>
            <div className="account-actions-row">
              <Link to="/" className="home-button home-button--primary">
                Go to home
              </Link>
            </div>
          </section>
        </div>
      </main>
    );
  }

  if (status !== "signed-in") {
    return (
      <main className="home-page">
        <div className="dashboard-shell">
          {header}
          {hero}
          <section
            className="home-panel account-auth-card"
            aria-busy="true"
            aria-label="Redirecting to sign in"
          >
            <p className="account-inline-hint">Redirecting to sign in…</p>
          </section>
        </div>
      </main>
    );
  }

  return (
    <main className="home-page">
      <div className="dashboard-shell">
        {header}
        {hero}

        <section
          className="home-panel dashboard-new"
          aria-labelledby="dashboard-new-title"
        >
          <div>
            <h2 id="dashboard-new-title" className="home-section-title">
              New room
            </h2>
            <p className="home-section-copy">
              Start a fresh whiteboard. You can name it now or later.
            </p>
          </div>
          <form className="dashboard-new" onSubmit={handleCreateRoom} noValidate>
            <div className="dashboard-new-row">
              <div className="dashboard-new-field">
                <label className="account-field-label" htmlFor={newRoomInputId}>
                  Room name (optional)
                </label>
                <input
                  id={newRoomInputId}
                  className="home-input"
                  type="text"
                  name="roomName"
                  value={newRoomName}
                  onChange={(event) => {
                    setNewRoomName(event.target.value);
                    if (newRoomError) {
                      setNewRoomError(null);
                    }
                  }}
                  placeholder="e.g. Sprint planning"
                  autoComplete="off"
                  disabled={creating}
                  aria-invalid={newRoomError ? true : undefined}
                  aria-describedby={newRoomError ? newRoomErrorId : undefined}
                />
              </div>
              <button
                type="submit"
                className="home-button home-button--primary"
                disabled={creating}
                aria-busy={creating || undefined}
              >
                <PlusIcon />
                {creating ? "Creating…" : "New room"}
              </button>
            </div>
            {newRoomError ? (
              <p id={newRoomErrorId} className="home-error" role="alert">
                {newRoomError}
              </p>
            ) : null}
          </form>
        </section>

        <section
          className="home-panel dashboard-rooms-panel"
          aria-labelledby="dashboard-rooms-heading"
        >
          <h2 id="dashboard-rooms-heading" className="home-section-title">
            Your rooms
          </h2>

          <div className="dashboard-toolbar">
            <div className="dashboard-search">
              <label className="account-field-label" htmlFor={searchInputId}>
                Search rooms
              </label>
              <input
                id={searchInputId}
                className="home-input"
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Search by name or room ID"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
            </div>
            {rooms !== null && rooms.length > 0 ? (
              <p className="dashboard-count" role="status">
                {filteredRooms.length} of {rooms.length}{" "}
                {rooms.length === 1 ? "room" : "rooms"}
              </p>
            ) : null}
          </div>

          {loadState === "loading" || loadState === "idle" ? (
            <div
              className="dashboard-skeleton"
              aria-busy="true"
              aria-label="Loading your rooms"
            >
              <span className="account-sr-only">Loading your rooms…</span>
              <div className="dashboard-skeleton__row" aria-hidden="true" />
              <div className="dashboard-skeleton__row" aria-hidden="true" />
              <div className="dashboard-skeleton__row" aria-hidden="true" />
            </div>
          ) : loadState === "error" ? (
            <div className="dashboard-error" role="alert">
              <p className="dashboard-error__text">
                {loadError ?? "Couldn't load your rooms. Try again."}
              </p>
              <button
                type="button"
                className="home-button home-button--secondary"
                onClick={() => {
                  void loadRooms();
                }}
              >
                Retry
              </button>
            </div>
          ) : rooms !== null && rooms.length === 0 ? (
            <p className="home-empty">
              No rooms yet. Create a new room above, or open any room while
              signed in and it will show up here.
            </p>
          ) : filteredRooms.length === 0 ? (
            <div className="dashboard-no-results">
              <p className="home-empty">
                No rooms match “{searchQuery.trim()}”.
              </p>
              <button
                type="button"
                className="dashboard-action"
                onClick={() => setSearchQuery("")}
              >
                Clear search
              </button>
            </div>
          ) : (
            <div className="dashboard-sections">
              {hasPinned ? (
                <section
                  className="dashboard-section"
                  aria-labelledby="dashboard-pinned-title"
                >
                  <h3
                    id="dashboard-pinned-title"
                    className="dashboard-section-title"
                  >
                    Pinned
                  </h3>
                  <ul className="dashboard-list">
                    {groups.pinned.map(renderRoom)}
                  </ul>
                </section>
              ) : null}
              {groups.unpinned.length > 0 ? (
                <section
                  className="dashboard-section"
                  aria-labelledby={
                    hasPinned ? "dashboard-other-title" : "dashboard-all-title"
                  }
                >
                  <h3
                    id={
                      hasPinned ? "dashboard-other-title" : "dashboard-all-title"
                    }
                    className="dashboard-section-title"
                  >
                    {hasPinned
                      ? "Other rooms"
                      : hasQuery
                        ? "Search results"
                        : "All rooms"}
                  </h3>
                  <ul className="dashboard-list">
                    {groups.unpinned.map(renderRoom)}
                  </ul>
                </section>
              ) : null}
            </div>
          )}
        </section>
      </div>
    </main>
  );
};

export default DashboardPage;
