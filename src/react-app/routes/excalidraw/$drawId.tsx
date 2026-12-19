import { useEffect, useRef } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useAccount } from "../../account-context";
import { visitRoom } from "../../account-api";
import ExcalidrawComponent from "../../components/ExcalidrawComponent";
import RouteMessage from "../../components/RouteMessage";
import { Button } from "@/components/ui/button";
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
      <RouteMessage
        title="Invalid room link"
        description={`Room links must be between 1 and ${ROOM_ID_MAX_LENGTH} characters. Check the link and try again.`}
      >
        <Button asChild>
          <Link to="/">Go home</Link>
        </Button>
      </RouteMessage>
    );
  }
  return <ExcalidrawComponent key={roomId} />;
}
