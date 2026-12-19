import { useEffect, useId, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus, X } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import ThemeSwitcher from "./ThemeSwitcher";
import {
  formatRelativeTime,
  safeExactTime,
  safeIsoTime,
} from "../relative-time";

const MINUTE_MS = 60_000;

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
    <main className="min-h-dvh bg-gradient-to-b from-muted/50 via-background to-background">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:gap-8 sm:px-6 sm:py-10">
        <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <span className="flex min-w-0 items-center gap-2.5 text-[15px] font-semibold tracking-tight">
            <BrandMark />
            <span className="truncate">Realtime whiteboard</span>
          </span>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Badge
              variant="outline"
              className="h-7 gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted-foreground"
            >
              <span
                className="size-1.5 rounded-full bg-emerald-500 shadow-[0_0_0_3px_rgba(16,185,129,0.15)]"
                aria-hidden="true"
              />
              Live sync
            </Badge>
            <ThemeSwitcher />
            {account.enabled ? (
              account.status === "signed-in" ? (
                <div className="flex min-w-0 items-center gap-1.5">
                  <Button
                    asChild
                    variant="ghost"
                    size="sm"
                    className="h-9 rounded-full px-3.5 text-[13px] font-semibold"
                  >
                    <Link to="/dashboard">Dashboard</Link>
                  </Button>
                  <AccountMenu />
                </div>
              ) : (
                <Button
                  asChild
                  variant="outline"
                  size="sm"
                  className="h-9 rounded-full px-3.5 text-[13px] font-semibold"
                >
                  <Link to="/login" search={{ next: "/" }}>
                    Sign in
                  </Link>
                </Button>
              )
            ) : null}
          </div>
        </header>

        <section className="px-0.5 pt-1" aria-labelledby="home-title">
          <h1
            id="home-title"
            className="text-4xl leading-[1.05] font-semibold tracking-tight sm:text-5xl"
          >
            Excalidraw Realtime
          </h1>
          <p className="mt-3 max-w-xl text-base text-muted-foreground sm:text-lg">
            Sketch, share, and collaborate on a whiteboard in real time — no
            account needed.
          </p>
        </section>

        <section aria-label="Start a room">
          <Card>
            <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1.5">
                <h2 className="text-xl leading-tight font-semibold tracking-tight">
                  Create a new room
                </h2>
                <p className="text-sm text-muted-foreground">
                  Open a fresh whiteboard and share the link to invite others.
                </p>
              </div>
              <Button
                type="button"
                size="lg"
                className="h-11 w-full sm:w-auto"
                onClick={() => {
                  void handleNewRoom();
                }}
                disabled={creatingRoom}
                aria-busy={creatingRoom || undefined}
              >
                <Plus aria-hidden="true" />
                {creatingRoom ? "Opening…" : "New room"}
              </Button>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              <div className="flex items-center gap-3 text-xs font-medium text-muted-foreground">
                <span aria-hidden="true" className="h-px flex-1 bg-border" />
                <span>or join an existing room</span>
                <span aria-hidden="true" className="h-px flex-1 bg-border" />
              </div>

              <form
                className="flex flex-col gap-2"
                onSubmit={handleJoinSubmit}
                noValidate
              >
                <Label htmlFor={inputId} className="text-sm font-semibold">
                  Join a room
                </Label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    id={inputId}
                    className="h-11 flex-1 text-base md:text-sm"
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
                  <Button
                    type="submit"
                    variant="secondary"
                    size="lg"
                    className="h-11 w-full sm:w-auto"
                  >
                    Join room
                  </Button>
                </div>
                {joinError ? (
                  <Alert
                    id={errorId}
                    variant="destructive"
                    className="border-destructive/30 bg-destructive/5"
                  >
                    <AlertDescription>{joinError}</AlertDescription>
                  </Alert>
                ) : (
                  <p id={hintId} className="text-xs text-muted-foreground">
                    Paste a room link or type a room ID.
                  </p>
                )}
              </form>
            </CardContent>
          </Card>
        </section>

        <section aria-labelledby="recent-rooms-title">
          <Card>
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1.5">
                <h2
                  id="recent-rooms-title"
                  className="text-lg font-semibold tracking-tight"
                >
                  Recent rooms
                </h2>
                <p className="text-sm text-muted-foreground">
                  Rooms you open on this device show up here.
                </p>
              </div>
              {recentRooms.length > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 self-start text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  onClick={handleClearAll}
                >
                  Clear all
                </Button>
              ) : null}
            </CardHeader>
            <CardContent>
              {recentRooms.length === 0 ? (
                <p className="rounded-xl border border-dashed bg-muted/30 px-4 py-7 text-center text-sm text-muted-foreground">
                  No recent rooms yet. Create a new room or join one to get
                  started.
                </p>
              ) : (
                <ul className="flex list-none flex-col gap-2 p-0">
                  {recentRooms.map((room) => {
                    const label = room.name ?? room.id;
                    return (
                      <li
                        key={room.id}
                        className="flex items-center gap-1 rounded-xl border bg-muted/30 p-1 transition-colors hover:border-border hover:bg-accent/50"
                      >
                        <Link
                          to="/excalidraw/$drawId"
                          params={roomRouteParams(room.id)}
                          className="group flex min-w-0 flex-1 items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-inherit no-underline"
                        >
                          <span className="flex min-w-0 flex-col gap-0.5">
                            <span
                              className="truncate text-[15px] font-semibold transition-colors group-hover:text-primary"
                              title={label}
                            >
                              {label}
                            </span>
                            {room.name ? (
                              <span
                                className="truncate font-mono text-xs text-muted-foreground"
                                title={room.id}
                              >
                                {room.id}
                              </span>
                            ) : null}
                          </span>
                          <time
                            className="shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums max-sm:text-[11px]"
                            dateTime={safeIsoTime(room.lastVisitedAt)}
                            title={safeExactTime(room.lastVisitedAt)}
                          >
                            {formatRelativeTime(room.lastVisitedAt, now)}
                          </time>
                        </Link>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-9 shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive max-sm:size-8"
                          aria-label={`Remove ${
                            room.name ? `${room.name} (${room.id})` : room.id
                          } from recent rooms`}
                          onClick={() => handleRemove(room.id)}
                        >
                          <X aria-hidden="true" />
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        </section>

        <footer className="text-center text-[13px] text-muted-foreground">
          <p>Rooms sync live over WebSockets. Share the link to invite others.</p>
        </footer>
      </div>
    </main>
  );
};

export default HomePage;
