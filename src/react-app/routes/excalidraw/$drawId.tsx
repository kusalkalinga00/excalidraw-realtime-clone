import { createFileRoute } from "@tanstack/react-router";
import ExcalidrawComponent from "../../components/ExcalidrawComponent";
import { decodeRoomIdParam } from "../../room-router";

export const Route = createFileRoute("/excalidraw/$drawId")({
  component: RouteComponent,
});

function RouteComponent() {
  const { drawId } = Route.useParams();
  return <ExcalidrawComponent key={decodeRoomIdParam(drawId)} />;
}
