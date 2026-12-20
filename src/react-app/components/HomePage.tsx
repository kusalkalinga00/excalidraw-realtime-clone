import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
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
import BottomCta from "./landing/BottomCta";
import FeaturesSection from "./landing/FeaturesSection";
import Hero from "./landing/Hero";
import HowItWorks from "./landing/HowItWorks";
import LandingFooter from "./landing/LandingFooter";
import MiddleCta from "./landing/MiddleCta";
import RoomLauncher from "./landing/RoomLauncher";

const MINUTE_MS = 60_000;

const navLinkClass =
  "rounded-full px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

const HomePage = () => {
  const navigate = useNavigate();
  const account = useAccount();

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

  const handleJoinValueChange = (value: string) => {
    setJoinValue(value);
    if (joinError) {
      setJoinError(null);
    }
  };

  const handleRemove = (id: string) => {
    removeRecentRoom(id);
    refreshRecentRooms();
  };

  const handleClearAll = () => {
    clearRecentRooms();
    refreshRecentRooms();
  };

  const onNewRoom = () => {
    void handleNewRoom();
  };

  return (
    <div className="landing-page landing-paper flex min-h-dvh flex-col text-foreground">
      <header className="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 sm:px-6 md:flex-nowrap md:py-3">
          <Link
            to="/"
            aria-label="Excalidraw Realtime home"
            className="flex shrink-0 items-center gap-2.5 rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
          >
            <BrandMark />
            <span className="hidden font-hand text-2xl leading-none tracking-tight min-[420px]:inline">
              Excalidraw Realtime
            </span>
          </Link>
          <nav
            aria-label="Landing page sections"
            className="order-3 flex w-full items-center justify-center gap-1 md:order-none md:w-auto md:flex-1 md:gap-2"
          >
            <a href="#features" className={navLinkClass}>
              Features
            </a>
            <a href="#how-it-works" className={navLinkClass}>
              How it works
            </a>
          </nav>
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5 md:ml-0 sm:gap-2">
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
        </div>
      </header>

      <main className="flex-1 overflow-x-clip">
        <Hero creatingRoom={creatingRoom} onNewRoom={onNewRoom} />
        <RoomLauncher
          joinValue={joinValue}
          joinError={joinError}
          onJoinValueChange={handleJoinValueChange}
          onJoinSubmit={handleJoinSubmit}
          recentRooms={recentRooms}
          now={now}
          onRemove={handleRemove}
          onClearAll={handleClearAll}
        />
        <FeaturesSection />
        <MiddleCta creatingRoom={creatingRoom} onNewRoom={onNewRoom} />
        <HowItWorks />
        <BottomCta creatingRoom={creatingRoom} onNewRoom={onNewRoom} />
      </main>

      <LandingFooter />
    </div>
  );
};

export default HomePage;
