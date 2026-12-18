import { useEffect } from "react";
import { createFileRoute } from "@tanstack/react-router";
import ExcalidrawComponent from "../../components/ExcalidrawComponent";
import { recordRecentRoom } from "../../recent-rooms";
import { decodeRoomIdParam } from "../../room-router";

export const Route = createFileRoute("/excalidraw/$drawId")({
  component: RouteComponent,
});

function RouteComponent() {
  const { drawId } = Route.useParams();
  const roomId = decodeRoomIdParam(drawId);

  useEffect(() => {
    recordRecentRoom(roomId);
  }, [roomId]);

  return <ExcalidrawComponent key={roomId} />;
}
