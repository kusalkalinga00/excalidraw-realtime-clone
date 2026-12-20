import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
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
import SiteHeader, { siteNavLinkClass } from "./SiteHeader";
import BottomCta from "./landing/BottomCta";
import FeaturesSection from "./landing/FeaturesSection";
import Hero from "./landing/Hero";
import HowItWorks from "./landing/HowItWorks";
import LandingFooter from "./landing/LandingFooter";
import MiddleCta from "./landing/MiddleCta";
import RoomLauncher from "./landing/RoomLauncher";

const MINUTE_MS = 60_000;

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
    <div className="landing-page landing-paper sketchbook-page flex min-h-dvh flex-col text-foreground">
      <SiteHeader
        nav={
          <>
            <a href="#features" className={siteNavLinkClass}>
              Features
            </a>
            <a href="#how-it-works" className={siteNavLinkClass}>
              How it works
            </a>
          </>
        }
      />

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
