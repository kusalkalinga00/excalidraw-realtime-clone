import { Code2 } from "lucide-react";
import { Link } from "@tanstack/react-router";
import BrandMark from "../BrandMark";

const LandingFooter = () => {
  const year = new Date().getFullYear();

  return (
    <footer className="border-t border-border/80 bg-background/70">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-8 sm:px-6 md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 flex-col gap-2.5">
          <Link
            to="/"
            className="flex w-fit items-center gap-2.5 rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
          >
            <BrandMark />
            <span className="font-hand text-2xl leading-none tracking-tight">
              Excalidraw Realtime
            </span>
          </Link>
          <p className="max-w-md text-sm text-muted-foreground">
            A tiny, open-source whiteboard for thinking out loud with other
            people.
          </p>
        </div>
        <div className="flex flex-col items-start gap-2 text-sm text-muted-foreground md:items-end">
          <a
            href="https://github.com/kusalkalinga00/excalidraw-realtime-clone"
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:text-ink-violet focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
          >
            <Code2 className="size-4" aria-hidden="true" />
            GitHub
          </a>
          <p>© {year} Excalidraw Realtime</p>
        </div>
      </div>
    </footer>
  );
};

export default LandingFooter;
