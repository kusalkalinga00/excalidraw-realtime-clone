import type { ConnectionStatus } from "../client-feedback";
import { getConnectionStatusMeta } from "../client-feedback";
import "./client-feedback.css";

export interface ConnectionBadgeProps {
  status: ConnectionStatus;
}

/**
 * Passive, accessible connection status pill. `pointer-events: none` keeps it
 * from ever intercepting canvas/toolbar/menu interactions.
 */
const ConnectionBadge = ({ status }: ConnectionBadgeProps) => {
  const meta = getConnectionStatusMeta(status);
  return (
    <div
      className={`excal-client-status excal-client-status--${meta.tone}`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-status={status}
      title={meta.description}
    >
      <span className="excal-client-status__dot" aria-hidden="true" />
      <span className="excal-client-status__label">{meta.label}</span>
    </div>
  );
};

export default ConnectionBadge;
