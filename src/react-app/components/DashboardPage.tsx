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
import {
  ArrowUpRight,
  Copy,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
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
import ThemeSwitcher from "./ThemeSwitcher";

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
        className="flex flex-col gap-3 rounded-2xl border bg-muted/30 p-3 transition-colors hover:border-border sm:p-4"
        aria-busy={isPinnedPending || isDeleting || undefined}
      >
        <div className="flex min-w-0 items-center justify-between gap-3">
          <Link
            to="/excalidraw/$drawId"
            params={roomRouteParams(room.roomId)}
            className="group flex min-w-0 flex-1 flex-col gap-0.5 text-inherit no-underline"
            aria-label={`Open ${label}`}
          >
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <span
                className={cn(
                  "min-w-0 truncate transition-colors group-hover:text-primary",
                  room.name === null
                    ? "font-mono text-sm font-medium"
                    : "text-[15px] font-semibold"
                )}
                title={label}
              >
                {label}
              </span>
              {isOwner ? (
                <Badge variant="secondary">Owner</Badge>
              ) : null}
              {room.pinned ? (
                <Badge
                  variant="outline"
                  className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300"
                >
                  Pinned
                </Badge>
              ) : null}
            </span>
            {room.name !== null ? (
              <span
                className="truncate font-mono text-xs text-muted-foreground"
                title={room.roomId}
              >
                {room.roomId}
              </span>
            ) : null}
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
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
            className="flex flex-col gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 p-3 outline-none"
          >
            <p className="text-sm font-semibold wrap-anywhere">
              Remove “{label}” from your dashboard?
            </p>
            {isOwner ? (
              <label className="flex cursor-pointer items-start gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-destructive"
                  checked={releaseOwnership}
                  onChange={(event) =>
                    setReleaseOwnership(event.target.checked)
                  }
                  disabled={isDeleting}
                />
                <span>Also release ownership (the room becomes unowned)</span>
              </label>
            ) : null}
            <p className="text-xs text-muted-foreground">
              The room and its drawings aren&apos;t deleted; anyone with the
              link can still open it.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                className="h-9 flex-1 sm:flex-none"
                onClick={() => {
                  void handleDeleteRoom(room);
                }}
                disabled={isDeleting}
                aria-label={`Confirm remove ${label}`}
              >
                {isDeleting ? "Removing…" : "Remove"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 flex-1 sm:flex-none"
                onClick={() => cancelConfirm(room.roomId)}
                disabled={isDeleting}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 flex-1 gap-1.5 sm:flex-none"
              onClick={() => {
                void handleTogglePin(room);
              }}
              disabled={isPinnedPending || isDeleting}
              aria-label={`${room.pinned ? "Unpin" : "Pin"} ${label}`}
            >
              {room.pinned ? (
                <PinOff aria-hidden="true" />
              ) : (
                <Pin aria-hidden="true" />
              )}
              {isPinnedPending ? "Saving…" : room.pinned ? "Unpin" : "Pin"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 flex-1 gap-1.5 sm:flex-none"
              onClick={() => {
                void handleCopyLink(room);
              }}
              aria-label={`Copy link for ${label}`}
            >
              <Copy aria-hidden="true" />
              Copy link
            </Button>
            <Button
              asChild
              variant="secondary"
              size="sm"
              className="h-9 flex-1 gap-1.5 sm:flex-none"
            >
              <Link
                to="/excalidraw/$drawId"
                params={roomRouteParams(room.roomId)}
                aria-label={`Open ${label} in room`}
              >
                Open
                <ArrowUpRight aria-hidden="true" />
              </Link>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 flex-1 gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive sm:flex-none"
              onClick={() => openConfirm(room)}
              aria-label={`Remove ${label} from dashboard`}
              disabled={isDeleting}
            >
              <Trash2 aria-hidden="true" />
              Remove
            </Button>
          </div>
        )}

        {feedback ? (
          <div className="flex flex-col gap-2">
            <p
              className={cn(
                "text-sm wrap-anywhere",
                feedback.tone === "error"
                  ? "font-medium text-destructive"
                  : "text-muted-foreground"
              )}
              role={feedback.tone === "error" ? "alert" : "status"}
            >
              {feedback.message}
            </p>
            {feedback.url ? (
              <code className="block rounded-lg border bg-background px-2.5 py-2 font-mono text-xs wrap-anywhere select-all">
                {feedback.url}
              </code>
            ) : null}
          </div>
        ) : null}
      </li>
    );
  };

  const header = (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <Link
        to="/"
        className="flex min-w-0 items-center gap-2.5 font-semibold tracking-tight"
      >
        <BrandMark />
        <span className="truncate text-[15px]">Realtime whiteboard</span>
      </Link>
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Button
          asChild
          variant="ghost"
          size="sm"
          className="h-9 rounded-full px-3.5 text-[13px] font-semibold max-sm:h-8 max-sm:px-3 max-sm:text-xs"
        >
          <Link to="/">Home</Link>
        </Button>
        <ThemeSwitcher />
        <AccountMenu hideDashboardLink />
      </div>
    </header>
  );

  const hero = (
    <section className="px-0.5">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
        Your rooms
      </h1>
      <p className="mt-2 text-[15px] text-muted-foreground">
        Rooms you create or open while signed in show up here.
      </p>
    </section>
  );

  if (status === "loading") {
    return (
      <main className="min-h-dvh bg-gradient-to-b from-muted/50 via-background to-background">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10">
          {header}
          {hero}
          <div
            className="flex flex-col gap-2"
            aria-busy="true"
            aria-label="Loading your dashboard"
          >
            <span className="sr-only">Loading your dashboard…</span>
            <Skeleton
              className="h-[76px] rounded-2xl motion-reduce:animate-none"
              aria-hidden="true"
            />
            <Skeleton
              className="h-[76px] rounded-2xl motion-reduce:animate-none"
              aria-hidden="true"
            />
          </div>
        </div>
      </main>
    );
  }

  if (!enabled) {
    return (
      <main className="min-h-dvh bg-gradient-to-b from-muted/50 via-background to-background">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10">
          {header}
          <section aria-labelledby="dashboard-disabled-title">
            <Card>
              <CardHeader className="gap-2">
                <h1
                  id="dashboard-disabled-title"
                  className="text-2xl font-semibold tracking-tight"
                >
                  Accounts aren&apos;t enabled on this server
                </h1>
                <p className="text-[15px] leading-relaxed text-muted-foreground">
                  This server is running in anonymous mode, so there&apos;s no
                  dashboard to sign in to. You can still create and join rooms.
                </p>
              </CardHeader>
              <CardContent>
                <Button asChild className="h-11 w-full sm:w-auto">
                  <Link to="/">Go to home</Link>
                </Button>
              </CardContent>
            </Card>
          </section>
        </div>
      </main>
    );
  }

  if (status !== "signed-in") {
    return (
      <main className="min-h-dvh bg-gradient-to-b from-muted/50 via-background to-background">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10">
          {header}
          {hero}
          <section aria-busy="true" aria-label="Redirecting to sign in">
            <Card>
              <CardContent>
                <p className="text-sm text-muted-foreground">
                  Redirecting to sign in…
                </p>
              </CardContent>
            </Card>
          </section>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-dvh bg-gradient-to-b from-muted/50 via-background to-background">
      <div className="mx-auto flex w-full max-w-[860px] flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10">
        {header}
        {hero}

        <section aria-labelledby="dashboard-new-title">
          <Card>
            <CardHeader className="gap-2">
              <h2
                id="dashboard-new-title"
                className="text-lg font-semibold tracking-tight"
              >
                New room
              </h2>
              <p className="text-sm text-muted-foreground">
                Start a fresh whiteboard. You can name it now or later.
              </p>
            </CardHeader>
            <CardContent>
              <form
                className="flex flex-col gap-3"
                onSubmit={handleCreateRoom}
                noValidate
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <Label htmlFor={newRoomInputId}>
                      Room name (optional)
                    </Label>
                    <Input
                      id={newRoomInputId}
                      className="h-11 text-base md:text-sm"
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
                  <Button
                    type="submit"
                    size="lg"
                    className="h-11 w-full sm:w-auto"
                    disabled={creating}
                    aria-busy={creating || undefined}
                  >
                    <Plus aria-hidden="true" />
                    {creating ? "Creating…" : "New room"}
                  </Button>
                </div>
                {newRoomError ? (
                  <p
                    id={newRoomErrorId}
                    className="text-sm font-medium text-destructive"
                    role="alert"
                  >
                    {newRoomError}
                  </p>
                ) : null}
              </form>
            </CardContent>
          </Card>
        </section>

        <section aria-labelledby="dashboard-rooms-heading">
          <Card className="gap-5">
            <CardHeader className="gap-4">
              <h2
                id="dashboard-rooms-heading"
                className="text-lg font-semibold tracking-tight"
              >
                Your rooms
              </h2>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Label htmlFor={searchInputId}>Search rooms</Label>
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      id={searchInputId}
                      className="h-11 pl-9 text-base md:text-sm"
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
                </div>
                {rooms !== null && rooms.length > 0 ? (
                  <p
                    className="shrink-0 text-sm text-muted-foreground tabular-nums sm:pb-2.5"
                    role="status"
                  >
                    {filteredRooms.length} of {rooms.length}{" "}
                    {rooms.length === 1 ? "room" : "rooms"}
                  </p>
                ) : null}
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {loadState === "loading" || loadState === "idle" ? (
                <div
                  className="flex flex-col gap-2"
                  aria-busy="true"
                  aria-label="Loading your rooms"
                >
                  <span className="sr-only">Loading your rooms…</span>
                  <Skeleton
                    className="h-[76px] rounded-2xl motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  <Skeleton
                    className="h-[76px] rounded-2xl motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  <Skeleton
                    className="h-[76px] rounded-2xl motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                </div>
              ) : loadState === "error" ? (
                <div
                  className="flex flex-col items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4"
                  role="alert"
                >
                  <p className="text-sm font-medium text-destructive wrap-anywhere">
                    {loadError ?? "Couldn't load your rooms. Try again."}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9"
                    onClick={() => {
                      void loadRooms();
                    }}
                  >
                    Retry
                  </Button>
                </div>
              ) : rooms !== null && rooms.length === 0 ? (
                <p className="rounded-xl border border-dashed bg-muted/30 px-4 py-7 text-center text-sm text-muted-foreground">
                  No rooms yet. Create a new room above, or open any room while
                  signed in and it will show up here.
                </p>
              ) : filteredRooms.length === 0 ? (
                <div className="flex flex-col items-start gap-3">
                  <p className="w-full rounded-xl border border-dashed bg-muted/30 px-4 py-7 text-center text-sm text-muted-foreground">
                    No rooms match “{searchQuery.trim()}”.
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9"
                    onClick={() => setSearchQuery("")}
                  >
                    Clear search
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-5">
                  {hasPinned ? (
                    <section
                      className="flex flex-col gap-2"
                      aria-labelledby="dashboard-pinned-title"
                    >
                      <h3
                        id="dashboard-pinned-title"
                        className="text-xs font-semibold tracking-wider text-muted-foreground uppercase"
                      >
                        Pinned
                      </h3>
                      <ul className="flex list-none flex-col gap-2 p-0">
                        {groups.pinned.map(renderRoom)}
                      </ul>
                    </section>
                  ) : null}
                  {groups.unpinned.length > 0 ? (
                    <section
                      className="flex flex-col gap-2"
                      aria-labelledby={
                        hasPinned
                          ? "dashboard-other-title"
                          : "dashboard-all-title"
                      }
                    >
                      <h3
                        id={
                          hasPinned
                            ? "dashboard-other-title"
                            : "dashboard-all-title"
                        }
                        className="text-xs font-semibold tracking-wider text-muted-foreground uppercase"
                      >
                        {hasPinned
                          ? "Other rooms"
                          : hasQuery
                            ? "Search results"
                            : "All rooms"}
                      </h3>
                      <ul className="flex list-none flex-col gap-2 p-0">
                        {groups.unpinned.map(renderRoom)}
                      </ul>
                    </section>
                  ) : null}
                </div>
              )}
            </CardContent>
          </Card>
        </section>
      </div>
    </main>
  );
};

export default DashboardPage;
