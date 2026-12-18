import { useEffect } from "react";
import type { ClientNotice } from "../client-feedback";
import { noticeRole } from "../client-feedback";
import "./client-feedback.css";

export interface NoticeToastsProps {
  notices: readonly ClientNotice[];
  onDismiss: (id: string) => void;
}

interface NoticeToastProps {
  notice: ClientNotice;
  onDismiss: (id: string) => void;
}

const NoticeToast = ({ notice, onDismiss }: NoticeToastProps) => {
  const { id, autoDismissMs } = notice;

  useEffect(() => {
    if (autoDismissMs === undefined || autoDismissMs <= 0) {
      return;
    }
    const timer = setTimeout(() => onDismiss(id), autoDismissMs);
    return () => clearTimeout(timer);
  }, [autoDismissMs, id, onDismiss]);

  return (
    <div
      className={`excal-client-notice excal-client-notice--${notice.tone}`}
      role={noticeRole(notice.tone)}
      aria-atomic="true"
      data-notice-id={notice.id}
    >
      <span className="excal-client-notice__message">{notice.message}</span>
      <button
        type="button"
        className="excal-client-notice__close"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(id)}
      >
        ×
      </button>
    </div>
  );
};

/**
 * Non-blocking sync notices stacked in the corner. The container ignores
 * pointer events so only the dismiss button/card itself is interactive.
 */
const NoticeToasts = ({ notices, onDismiss }: NoticeToastsProps) => {
  if (notices.length === 0) {
    return null;
  }
  return (
    <div className="excal-client-notices">
      {notices.map((notice) => (
        <NoticeToast key={notice.id} notice={notice} onDismiss={onDismiss} />
      ))}
    </div>
  );
};

export default NoticeToasts;
