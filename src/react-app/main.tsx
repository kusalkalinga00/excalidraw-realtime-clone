import ReactDOM from "react-dom/client";
import { RouterProvider, createRouter } from "@tanstack/react-router";

import "./index.css";
import ThemeProvider from "./components/ThemeProvider";
import { routeTree } from "./routeTree.gen";
import { roomRouterRewrite } from "./room-router";

const router = createRouter({ routeTree, rewrite: roomRouterRewrite });

// Register the router instance for type safety
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

// Render the app
const rootElement = document.getElementById("root")!;
if (!rootElement.innerHTML) {
  const root = ReactDOM.createRoot(rootElement);
  root.render(
    <ThemeProvider>
      <RouterProvider router={router} />
    </ThemeProvider>
  );
}
