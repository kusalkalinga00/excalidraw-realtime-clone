import { Hono } from "hono";
import { validateRoomId } from "./room-id";
export { ExcalidrawWebSocketServer } from "./durable-object";

const app = new Hono<{ Bindings: Env }>();

// app.get("/api", async (c) => {
//   const id = c.env.DURABLE_OBJECT.idFromName("test-name");
//   const stub = c.env.DURABLE_OBJECT.get(id);
//   // const count = await stub.increment();
//   // console.log("Count:", count);
//   // return c.json({ count });
// });

app.get("/api/ws/:drawingId", async (c) => {
  const roomId = validateRoomId(c.req.param("drawingId"));
  if (!roomId.ok) {
    return c.text(roomId.error, 400);
  }

  const upgradeHeader = c.req.header("Upgrade");
  if (!upgradeHeader || upgradeHeader.trim().toLowerCase() !== "websocket") {
    return c.text("Expected Upgrade: websocket", 400);
  }

  const id = c.env.DURABLE_OBJECT.idFromName(roomId.roomId);
  const stub = c.env.DURABLE_OBJECT.get(id);

  return stub.fetch(c.req.raw);
});

export default app;
