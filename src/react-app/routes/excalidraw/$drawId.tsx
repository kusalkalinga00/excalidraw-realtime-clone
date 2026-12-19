import { useEffect, useRef } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useAccount } from "../../account-context";
import { visitRoom } from "../../account-api";
import ExcalidrawComponent from "../../components/ExcalidrawComponent";
import { recordRecentRoom } from "../../recent-rooms";
import {
  ROOM_ID_MAX_LENGTH,
  decodeRoomIdParam,
  isValidRoomId,
} from "../../room-router";

export const Route = createFileRoute("/excalidraw/$drawId")({
  component: RouteComponent,
});

function RouteComponent() {
  const { drawId } = Route.useParams();
  const roomId = decodeRoomIdParam(drawId);
  const valid = isValidRoomId(roomId);
  const { enabled, status } = useAccount();
  const visitedRoomRef = useRef<string | null>(null);

  useEffect(() => {
    if (valid) {
      recordRecentRoom(roomId);
    }
  }, [roomId, valid]);

  // Fire-and-forget dashboard visit tracking once per room open while signed in.
  useEffect(() => {
    if (!valid || !enabled || status !== "signed-in") {
      return;
    }
    if (visitedRoomRef.current === roomId) {
      return;
    }
    visitedRoomRef.current = roomId;
    void visitRoom(roomId).catch(() => {
      // Visit tracking is best-effort; ignore failures.
    });
  }, [roomId, valid, enabled, status]);

  if (!valid) {
    return (
      <main className="excal-route-page">
        <div className="excal-route-card">
          <h1 className="excal-route-card__title">Invalid room link</h1>
          <p className="excal-route-card__description">
            Room links must be between 1 and {ROOM_ID_MAX_LENGTH} characters.
            Check the link and try again.
          </p>
          <div className="excal-route-card__actions">
            <Link to="/" className="excal-route-card__action excal-route-card__action--primary">
              Go home
            </Link>
          </div>
        </div>
      </main>
    );
  }
  return <ExcalidrawComponent key={roomId} />;
}
