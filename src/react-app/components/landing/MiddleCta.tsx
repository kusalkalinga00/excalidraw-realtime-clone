import NewRoomButton from "./NewRoomButton";

export interface MiddleCtaProps {
  creatingRoom: boolean;
  onNewRoom: () => void;
}

const MiddleCta = ({ creatingRoom, onNewRoom }: MiddleCtaProps) => (
  <section
    aria-label="Create a new room"
    className="mx-auto w-full max-w-6xl px-4 pt-2 pb-2 sm:px-6"
  >
    <div className="flex flex-col items-center gap-3 text-center">
      <p className="font-hand text-2xl leading-tight tracking-tight text-foreground sm:text-3xl">
        Got a blank page? Give it a room.
      </p>
      <NewRoomButton
        creatingRoom={creatingRoom}
        onNewRoom={onNewRoom}
        size="default"
        className="h-11 rounded-xl px-5"
      />
      <p className="text-xs text-muted-foreground">
        No account needed <span aria-hidden="true">·</span> Free and open
        source
      </p>
    </div>
  </section>
);

export default MiddleCta;
