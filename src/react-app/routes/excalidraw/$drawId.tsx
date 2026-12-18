import { Link, createFileRoute } from "@tanstack/react-router";
import ExcalidrawComponent from "../../components/ExcalidrawComponent";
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
  if (!isValidRoomId(roomId)) {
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
