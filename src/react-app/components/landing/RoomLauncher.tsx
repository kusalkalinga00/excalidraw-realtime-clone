import { useId, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { RecentRoom } from "../../recent-rooms";
import { roomRouteParams } from "../../room-router";
import {
  formatRelativeTime,
  safeExactTime,
  safeIsoTime,
} from "../../relative-time";

export interface RoomLauncherProps {
  joinValue: string;
  joinError: string | null;
  onJoinValueChange: (value: string) => void;
  onJoinSubmit: (event: FormEvent<HTMLFormElement>) => void;
  recentRooms: RecentRoom[];
  now: number;
  onRemove: (id: string) => void;
  onClearAll: () => void;
}

const RoomLauncher = ({
  joinValue,
  joinError,
  onJoinValueChange,
  onJoinSubmit,
  recentRooms,
  now,
  onRemove,
  onClearAll,
}: RoomLauncherProps) => {
  const errorId = useId();
  const hintId = useId();
  const inputId = useId();

  return (
    <section
      aria-labelledby="launcher-title"
      className="relative z-10 mx-auto -mt-4 w-full max-w-6xl px-4 sm:-mt-7 sm:px-6"
    >
      <Card className="gap-0 overflow-hidden rounded-3xl border-border/80 bg-card py-0 shadow-[0_24px_60px_-38px_rgba(28,25,23,0.45)] dark:shadow-[0_24px_60px_-38px_rgba(0,0,0,0.9)]">
        <CardHeader className="gap-1.5 px-5 pt-6 pb-5 sm:px-7 sm:pt-7">
          <p className="text-xs font-semibold tracking-[0.16em] text-ink-violet uppercase">
            Start drawing
          </p>
          <h2
            id="launcher-title"
            className="font-hand text-3xl leading-tight font-normal tracking-tight sm:text-4xl"
          >
            Jump into a room
          </h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Paste a room link or ID to join, or pick up one you visited
            recently. New here? Hit “New room” above for a fresh canvas.
          </p>
        </CardHeader>
        <CardContent className="grid gap-0 px-0 pb-0 md:grid-cols-2">
          <div className="px-5 pb-6 sm:px-7 sm:pb-7 md:border-r md:border-border/70">
            <form
              className="flex flex-col gap-2"
              onSubmit={onJoinSubmit}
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
                  onChange={(event) => onJoinValueChange(event.target.value)}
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
          </div>

          <section
            aria-labelledby="recent-rooms-title"
            className="border-t border-border/70 bg-muted/20 px-5 py-6 sm:px-7 sm:py-7 md:border-t-0"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1.5">
                <h3
                  id="recent-rooms-title"
                  className="font-hand text-2xl leading-none font-normal tracking-tight"
                >
                  Recent rooms
                </h3>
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
                  onClick={onClearAll}
                >
                  Clear all
                </Button>
              ) : null}
            </div>

            {recentRooms.length === 0 ? (
              <p className="mt-4 rounded-2xl border border-dashed bg-background/70 px-4 py-7 text-center text-sm text-muted-foreground">
                No recent rooms yet. Create a new room or join one to get
                started.
              </p>
            ) : (
              <ul className="mt-4 flex max-h-72 list-none flex-col gap-2 overflow-y-auto overscroll-contain p-0 pr-1">
                {recentRooms.map((room) => {
                  const label = room.name ?? room.id;
                  return (
                    <li
                      key={room.id}
                      className="flex items-center gap-1 rounded-xl border bg-card p-1 transition-colors hover:border-border hover:bg-accent/50"
                    >
                      <Link
                        to="/excalidraw/$drawId"
                        params={roomRouteParams(room.id)}
                        className="group flex min-w-0 flex-1 items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-inherit no-underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card focus-visible:outline-none"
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
                        onClick={() => onRemove(room.id)}
                      >
                        <X aria-hidden="true" />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </CardContent>
      </Card>
    </section>
  );
};

export default RoomLauncher;
