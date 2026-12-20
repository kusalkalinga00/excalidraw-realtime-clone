import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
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
import SiteHeader, { siteNavLinkClass } from "./SiteHeader";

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

const sketchPanelClass =
  "rounded-3xl border border-border/80 bg-card/90 shadow-[0_20px_50px_-40px_rgba(28,25,23,0.45)] dark:shadow-none";

const SwashHighlight = ({ children }: { children: ReactNode }) => (
  <span className="relative inline-block px-2 whitespace-nowrap">
    <svg
      viewBox="0 0 320 90"
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
      className="absolute inset-x-0 top-1/2 z-0 h-[1.18em] w-full -translate-y-1/2 -rotate-1 text-highlight"
    >
      <path
        d="M 12 26 C 62 12 136 16 198 10 C 244 6 286 12 310 22 L 304 68 C 264 80 212 82 158 78 C 104 74 54 80 16 70 Z"
        fill="currentColor"
      />
    </svg>
    <span className="relative z-10 text-highlight-ink">{children}</span>
  </span>
);

const SketchPageTitle = ({
  id,
  className,
  children,
}: {
  id: string;
  className?: string;
  children: ReactNode;
}) => (
  <h1
    id={id}
    className={cn(
      "font-hand text-4xl leading-[1.02] font-normal tracking-tight text-balance sm:text-5xl",
      className
    )}
  >
    {children}
  </h1>
);

const EmptyRoomsDoodle = ({ className }: { className?: string }) => (
  <svg
    viewBox="0 0 220 140"
    aria-hidden="true"
    focusable="false"
    className={cn("h-auto w-44", className)}
  >
    <g transform="rotate(-3 110 70)">
      <rect
        x="38"
        y="42"
        width="98"
        height="66"
        rx="12"
        className="fill-card stroke-border"
        strokeWidth="2.5"
      />
      <path
        d="M 54 62 C 72 56 92 64 112 58"
        className="fill-none stroke-ink-violet"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M 54 80 C 70 74 86 82 104 76"
        className="fill-none stroke-muted-foreground"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </g>
    <g transform="rotate(4 140 78)">
      <rect
        x="94"
        y="50"
        width="92"
        height="62"
        rx="12"
        className="fill-sticky stroke-sticky-ink"
        strokeWidth="2.5"
      />
      <rect
        x="116"
        y="43"
        width="48"
        height="14"
        rx="2"
        className="fill-highlight stroke-highlight-ink"
        strokeOpacity="0.25"
        strokeWidth="1.5"
        transform="rotate(2 140 50)"
      />
      <path
        d="M 110 74 C 126 68 142 76 160 70"
        className="fill-none stroke-sticky-ink"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M 110 90 C 124 85 138 92 152 87"
        className="fill-none stroke-sticky-ink"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </g>
    <g className="landing-float">
      <path
        d="M 182 26 C 184 34 186 36 194 38 C 186 40 184 42 182 50 C 180 42 178 40 170 38 C 178 36 180 34 182 26 Z"
        className="fill-highlight stroke-highlight-ink"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </g>
    <path
      d="M 20 98 C 30 92 40 98 46 108"
      className="fill-none stroke-ink-violet"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeDasharray="4 6"
    />
  </svg>
);

const LoadingDoodle = ({ className }: { className?: string }) => (
  <svg
    viewBox="0 0 96 72"
    aria-hidden="true"
    focusable="false"
    className={cn("h-auto w-24 shrink-0", className)}
  >
    <rect
      x="10"
      y="16"
      width="60"
      height="42"
      rx="10"
      className="fill-card stroke-border"
      strokeWidth="2.5"
    />
    <path
      d="M 22 30 C 34 26 46 32 58 28"
      className="fill-none stroke-ink-violet"
      strokeWidth="2.5"
      strokeLinecap="round"
    />
    <path
      d="M 22 42 C 32 38 42 44 52 40"
      className="fill-none stroke-muted-foreground"
      strokeWidth="2.5"
      strokeLinecap="round"
    />
    <g transform="translate(58 22) rotate(24)">
      <g className="landing-float">
        <rect
          x="0"
          y="0"
          width="10"
          height="34"
          rx="3"
          className="fill-highlight stroke-highlight-ink"
          strokeWidth="2"
        />
        <path
          d="M 0 34 L 5 46 L 10 34 Z"
          className="fill-card stroke-highlight-ink"
          strokeWidth="2"
          strokeLinejoin="round"
        />
      </g>
    </g>
  </svg>
);

const DisabledAccountsDoodle = ({ className }: { className?: string }) => (
  <svg
    viewBox="0 0 160 120"
    aria-hidden="true"
    focusable="false"
    className={cn("h-auto w-32", className)}
  >
    <rect
      x="30"
      y="28"
      width="84"
      height="66"
      rx="12"
      className="fill-card stroke-border"
      strokeWidth="2.5"
    />
    <path d="M 30 46 H 114" className="stroke-border" strokeWidth="2" />
    <circle cx="42" cy="37" r="3" className="fill-cursor-2" />
    <circle
      cx="52"
      cy="37"
      r="3"
      className="fill-highlight stroke-highlight-ink"
      strokeWidth="1"
    />
    <path
      d="M 62 64 V 56 C 62 48 82 48 82 56 V 64"
      className="fill-none stroke-ink-violet"
      strokeWidth="2.5"
      strokeLinecap="round"
    />
    <rect
      x="56"
      y="62"
      width="32"
      height="24"
      rx="7"
      className="fill-ink-violet-soft stroke-ink-violet"
      strokeWidth="2.5"
    />
    <circle cx="72" cy="72" r="3" className="fill-ink-violet" />
    <path
      d="M 72 75 V 79"
      className="stroke-ink-violet"
      strokeWidth="2"
      strokeLinecap="round"
    />
    <g className="landing-twinkle">
      <path
        d="M 126 32 C 128 40 130 42 138 44 C 130 46 128 48 126 56 C 124 48 122 46 114 44 C 122 42 124 40 126 32 Z"
        className="fill-highlight stroke-highlight-ink"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </g>
  </svg>
);

const RedirectDoodle = ({ className }: { className?: string }) => (
  <svg
    viewBox="0 0 160 96"
    aria-hidden="true"
    focusable="false"
    className={cn("h-auto w-32", className)}
  >
    <rect
      x="22"
      y="22"
      width="70"
      height="52"
      rx="11"
      className="fill-card stroke-border"
      strokeWidth="2.5"
    />
    <path
      d="M 36 40 C 48 34 60 42 72 36"
      className="fill-none stroke-muted-foreground"
      strokeWidth="2.5"
      strokeLinecap="round"
    />
    <path
      d="M 36 54 C 46 50 56 56 66 52"
      className="fill-none stroke-muted-foreground"
      strokeWidth="2.5"
      strokeLinecap="round"
    />
    <g className="landing-float">
      <path
        d="M 104 48 C 118 36 132 40 142 44"
        className="fill-none stroke-ink-violet"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path
        d="M 136 30 L 148 46 L 130 52"
        className="fill-none stroke-ink-violet"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>
    <path
      d="M 104 66 C 112 72 122 74 132 72"
      className="fill-none stroke-ink-violet"
      strokeOpacity="0.4"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeDasharray="4 5"
    />
  </svg>
);

const ErrorDoodle = ({ className }: { className?: string }) => (
  <svg
    viewBox="0 0 120 96"
    aria-hidden="true"
    focusable="false"
    className={cn("h-auto w-24 shrink-0", className)}
  >
    <g transform="rotate(-4 60 48)">
      <rect
        x="18"
        y="18"
        width="80"
        height="62"
        rx="11"
        className="fill-card stroke-destructive"
        strokeWidth="2.5"
      />
      <path
        d="M 58 32 V 54"
        className="stroke-destructive"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <circle cx="58" cy="66" r="3.5" className="fill-destructive" />
      <path
        d="M 46 12 L 58 24 L 70 12"
        className="fill-none stroke-destructive"
        strokeOpacity="0.45"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M 28 30 C 34 27 40 29 46 27"
        className="fill-none stroke-destructive"
        strokeOpacity="0.45"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M 72 27 C 78 29 84 27 90 30"
        className="fill-none stroke-destructive"
        strokeOpacity="0.45"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </g>
  </svg>
);

const SearchDoodle = ({ className }: { className?: string }) => (
  <svg
    viewBox="0 0 96 84"
    aria-hidden="true"
    focusable="false"
    className={cn("h-auto w-20", className)}
  >
    <circle
      cx="42"
      cy="36"
      r="22"
      className="fill-ink-violet-soft stroke-ink-violet"
      strokeWidth="3"
    />
    <path
      d="M 58 52 L 78 72"
      className="stroke-ink-violet"
      strokeWidth="4"
      strokeLinecap="round"
    />
    <path
      d="M 32 34 C 36 28 42 26 48 28"
      className="fill-none stroke-ink-violet"
      strokeOpacity="0.5"
      strokeWidth="2"
      strokeLinecap="round"
    />
    <path
      d="M 14 18 C 16 24 18 26 24 28 C 18 30 16 32 14 38 C 12 32 10 30 4 28 C 10 26 12 24 14 18 Z"
      className="fill-highlight stroke-highlight-ink"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
  </svg>
);

const ErrorScribble = ({ className }: { className?: string }) => (
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
    className={cn("size-4 shrink-0", className)}
  >
    <path
      d="M 12 3 L 21 20 H 3 Z"
      className="fill-background stroke-destructive"
      strokeWidth="1.8"
      strokeLinejoin="round"
    />
    <path
      d="M 12 9 V 14"
      className="stroke-destructive"
      strokeWidth="1.8"
      strokeLinecap="round"
    />
    <circle cx="12" cy="17" r="1" className="fill-destructive" />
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

  const createRoom = async () => {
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

  const handleCreateRoom = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await createRoom();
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
        className={cn(
          "relative flex min-w-0 flex-col gap-3 rounded-2xl border border-border/80 bg-card/90 p-4 shadow-[0_16px_34px_-30px_rgba(28,25,23,0.55)] transition-[border-color,background-color,box-shadow,rotate,translate] duration-200 before:pointer-events-none before:absolute before:inset-1.5 before:rounded-[0.85rem] before:border before:border-dashed before:border-ink-violet/10 motion-safe:odd:rotate-[0.35deg] motion-safe:even:-rotate-[0.3deg] motion-safe:hover:-translate-y-1 motion-safe:hover:rotate-0 hover:border-ink-violet/40 dark:shadow-none sm:p-5",
          room.pinned &&
            "border-sticky-ink/25 bg-sticky/25 hover:border-sticky-ink/40 dark:border-sticky/25 dark:bg-sticky/10 dark:hover:border-sticky/40"
        )}
        aria-busy={isPinnedPending || isDeleting || undefined}
      >
        {room.pinned ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -top-2.5 left-1/2 z-10 h-5 w-16 -translate-x-1/2 -rotate-2 rounded-[2px] border border-highlight-ink/15 bg-highlight/75 shadow-sm"
          />
        ) : null}
        <div className="flex min-w-0 items-center justify-between gap-3">
          <Link
            to="/excalidraw/$drawId"
            params={roomRouteParams(room.roomId)}
            className="group flex min-w-0 flex-1 flex-col gap-0.5 rounded-lg text-inherit no-underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card focus-visible:outline-none"
            aria-label={`Open ${label}`}
          >
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <span
                className={cn(
                  "min-w-0 truncate transition-colors group-hover:text-ink-violet",
                  room.name === null
                    ? "font-mono text-sm font-medium"
                    : "text-[15px] font-semibold"
                )}
                title={label}
              >
                {label}
              </span>
              {isOwner ? (
                <Badge
                  variant="secondary"
                  className="border-ink-violet/20 bg-ink-violet-soft text-ink-violet"
                >
                  Owner
                </Badge>
              ) : null}
              {room.pinned ? (
                <Badge
                  variant="outline"
                  className="border-sticky-ink/30 bg-sticky text-sticky-ink dark:border-sticky/40 dark:bg-sticky dark:text-sticky-ink"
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
            className="flex flex-col gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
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
              className="h-9 flex-1 gap-1.5 sm:flex-none rounded-xl"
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
              className="h-9 flex-1 gap-1.5 sm:flex-none rounded-xl"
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
              className="h-9 flex-1 gap-1.5 sm:flex-none rounded-xl"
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
              className="h-9 flex-1 gap-1.5 sm:flex-none rounded-xl text-destructive hover:bg-destructive/10 hover:text-destructive"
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
                "flex items-start gap-1.5 text-sm wrap-anywhere",
                feedback.tone === "error"
                  ? "font-medium text-destructive"
                  : "text-muted-foreground"
              )}
              role={feedback.tone === "error" ? "alert" : "status"}
            >
              {feedback.tone === "error" ? (
                <ErrorScribble className="mt-0.5" />
              ) : null}
              <span>{feedback.message}</span>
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

  const hero = (
    <section aria-labelledby="dashboard-title" className="relative">
      <p className="inline-flex items-center gap-2 rounded-full border border-border bg-card/80 px-3 py-1 text-xs font-semibold tracking-[0.13em] text-muted-foreground uppercase">
        <span className="size-1.5 rounded-full bg-live" aria-hidden="true" />
        Your workspace
      </p>
      <SketchPageTitle id="dashboard-title" className="mt-3">
        Your <SwashHighlight>rooms</SwashHighlight>
      </SketchPageTitle>
      <p className="mt-3 max-w-xl text-base leading-relaxed text-muted-foreground sm:text-lg">
        Rooms you create or open while signed in show up here.
      </p>
    </section>
  );

  const renderShell = (content: ReactNode) => (
    <div className="sketchbook-page landing-paper flex min-h-dvh flex-col text-foreground">
      <SiteHeader
        currentPage="dashboard"
        navLabel="Primary"
        nav={
          <Link to="/" className={siteNavLinkClass}>
            Home
          </Link>
        }
      />
      <main className="flex-1 overflow-x-clip">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10">
          {content}
        </div>
      </main>
    </div>
  );

  if (status === "loading") {
    return renderShell(
      <>
        {hero}
        <div
          className="flex flex-col gap-3"
          aria-busy="true"
          aria-label="Loading your dashboard"
        >
          <span className="sr-only">Loading your dashboard…</span>
          <div className="flex items-center gap-3 rounded-2xl border border-dashed border-border bg-card/75 p-4">
            <LoadingDoodle />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton
                className="h-4 w-2/3 rounded-full motion-reduce:animate-none"
                aria-hidden="true"
              />
              <Skeleton
                className="h-3 w-1/3 rounded-full motion-reduce:animate-none"
                aria-hidden="true"
              />
            </div>
          </div>
          <Skeleton
            className="h-[76px] rounded-2xl motion-reduce:animate-none"
            aria-hidden="true"
          />
          <Skeleton
            className="h-[76px] rounded-2xl motion-reduce:animate-none"
            aria-hidden="true"
          />
        </div>
      </>
    );
  }

  if (!enabled) {
    return renderShell(
      <section
        aria-labelledby="dashboard-disabled-title"
        className="mx-auto w-full max-w-3xl pt-2 sm:pt-6"
      >
        <Card className={cn("gap-5 py-0", sketchPanelClass)}>
          <CardHeader className="gap-3 px-5 pt-6 sm:px-7 sm:pt-7">
            <DisabledAccountsDoodle />
            <SketchPageTitle
              id="dashboard-disabled-title"
              className="text-3xl sm:text-4xl"
            >
              Accounts aren&apos;t <SwashHighlight>enabled</SwashHighlight> on this server
            </SketchPageTitle>
            <p className="text-[15px] leading-relaxed text-muted-foreground">
              This server is running in anonymous mode, so there&apos;s no
              dashboard to sign in to. You can still create and join rooms.
            </p>
          </CardHeader>
          <CardContent className="px-5 pb-6 sm:px-7 sm:pb-7">
            <Button asChild className="h-11 w-full rounded-xl sm:w-auto">
              <Link to="/">Go to home</Link>
            </Button>
          </CardContent>
        </Card>
      </section>
    );
  }

  if (status !== "signed-in") {
    return renderShell(
      <>
        {hero}
        <section aria-busy="true" aria-label="Redirecting to sign in">
          <Card className={cn("py-0", sketchPanelClass)}>
            <CardContent className="flex flex-col items-center gap-3 py-8 text-center">
              <RedirectDoodle />
              <p className="text-sm text-muted-foreground">
                Redirecting to sign in…
              </p>
            </CardContent>
          </Card>
        </section>
      </>
    );
  }

  return renderShell(
    <>
      {hero}

      <section aria-labelledby="dashboard-new-title">
        <div className={cn("relative p-4 sm:p-6", sketchPanelClass)}>
          <div className="flex flex-col gap-1.5">
            <h2
              id="dashboard-new-title"
              className="font-hand text-3xl leading-none font-normal tracking-tight"
            >
              New room
            </h2>
            <p className="text-sm text-muted-foreground">
              Start a fresh whiteboard. You can name it now or later.
            </p>
          </div>
          <form
            className="mt-4 flex flex-col gap-3"
            onSubmit={handleCreateRoom}
            noValidate
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <Label htmlFor={newRoomInputId} className="text-sm font-semibold">
                  Room name (optional)
                </Label>
                <Input
                  id={newRoomInputId}
                  className="h-11 rounded-xl text-base md:text-sm"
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
                className="h-12 w-full rounded-xl px-6 text-base font-semibold shadow-sm sm:w-auto"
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
                className="flex items-start gap-1.5 text-sm font-medium text-destructive"
                role="alert"
              >
                <ErrorScribble className="mt-0.5" />
                <span>{newRoomError}</span>
              </p>
            ) : null}
          </form>
        </div>
      </section>

      <section aria-labelledby="dashboard-rooms-heading">
        <Card
          className={cn(
            "gap-5 py-5 sm:py-6",
            sketchPanelClass,
            "shadow-[0_24px_60px_-38px_rgba(28,25,23,0.45)] dark:shadow-[0_24px_60px_-38px_rgba(0,0,0,0.9)]"
          )}
        >
          <CardHeader className="gap-4 px-5 sm:px-6">
            <h2
              id="dashboard-rooms-heading"
              className="font-hand text-3xl leading-none font-normal tracking-tight"
            >
              Your rooms
            </h2>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <Label htmlFor={searchInputId} className="text-sm font-semibold">
                  Search rooms
                </Label>
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    id={searchInputId}
                    className="h-11 rounded-xl pl-9 text-base md:text-sm"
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
          <CardContent className="flex flex-col gap-4 px-5 sm:px-6">
            {loadState === "loading" || loadState === "idle" ? (
              <div
                className="flex flex-col gap-3"
                aria-busy="true"
                aria-label="Loading your rooms"
              >
                <span className="sr-only">Loading your rooms…</span>
                <div className="flex items-center gap-3 rounded-2xl border border-dashed border-border bg-background/60 p-4">
                  <LoadingDoodle />
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <Skeleton
                      className="h-4 w-2/3 rounded-full motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                    <Skeleton
                      className="h-3 w-1/3 rounded-full motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  </div>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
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
            ) : loadState === "error" ? (
              <div
                className="flex flex-col items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-4 sm:p-5"
                role="alert"
              >
                <div className="flex items-start gap-3">
                  <ErrorDoodle />
                  <p className="text-sm font-medium text-destructive wrap-anywhere">
                    {loadError ?? "Couldn't load your rooms. Try again."}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 rounded-xl"
                  onClick={() => {
                    void loadRooms();
                  }}
                >
                  Retry
                </Button>
              </div>
            ) : rooms !== null && rooms.length === 0 ? (
              <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-border bg-background/60 px-4 py-8 text-center sm:py-10">
                <EmptyRoomsDoodle />
                <div className="flex max-w-md flex-col gap-1.5">
                  <p className="font-hand text-2xl leading-tight tracking-tight">
                    Pin your first room here
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {
                      "No rooms yet. Create a new room above, or open any room while signed in and it will show up here."
                    }
                  </p>
                </div>
                <Button
                  type="button"
                  size="lg"
                  className="h-12 rounded-xl px-6 text-base font-semibold shadow-sm"
                  onClick={() => {
                    void createRoom();
                  }}
                  disabled={creating}
                  aria-busy={creating || undefined}
                >
                  <Plus aria-hidden="true" />
                  {creating ? "Creating…" : "New room"}
                </Button>
              </div>
            ) : filteredRooms.length === 0 ? (
              <div className="flex flex-col items-start gap-3">
                <div className="flex w-full flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-background/60 px-4 py-7 text-center">
                  <SearchDoodle />
                  <p className="text-sm text-muted-foreground">
                    No rooms match “{searchQuery.trim()}”.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 rounded-xl"
                  onClick={() => setSearchQuery("")}
                >
                  Clear search
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-6">
                {hasPinned ? (
                  <section
                    className="flex flex-col gap-2"
                    aria-labelledby="dashboard-pinned-title"
                  >
                    <h3
                      id="dashboard-pinned-title"
                      className="text-xs font-semibold tracking-[0.16em] text-muted-foreground uppercase"
                    >
                      Pinned
                    </h3>
                    <ul className="grid list-none grid-cols-1 gap-3 p-0 pt-1 md:grid-cols-2">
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
                      className="text-xs font-semibold tracking-[0.16em] text-muted-foreground uppercase"
                    >
                      {hasPinned
                        ? "Other rooms"
                        : hasQuery
                          ? "Search results"
                          : "All rooms"}
                    </h3>
                    <ul className="grid list-none grid-cols-1 gap-3 p-0 pt-1 md:grid-cols-2">
                      {groups.unpinned.map(renderRoom)}
                    </ul>
                  </section>
                ) : null}
              </div>
            )}
          </CardContent>
        </Card>
      </section>
    </>
  );
};

export default DashboardPage;
