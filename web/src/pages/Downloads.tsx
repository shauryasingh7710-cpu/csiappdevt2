import { Link } from "react-router-dom";
import { useApp } from "../App";
import { downloads, downloadId } from "../lib/downloads";
import { formatBytes, formatClock, formatDuration } from "../lib/storage";

export default function Downloads() {
  const { downloadsList, online, user, refreshUser, settings, config } = useApp();

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Downloads</h1>
          <p className="muted">
            Lectures are stored encrypted on this device. They are removed when you log out. Offline access is valid for up to{" "}
            {settings.offlineDays} day{settings.offlineDays === 1 ? "" : "s"} (max {config.offlineMaxDays}), capped by your subscription end
            date.
          </p>
        </div>
        <button className="btn" onClick={() => refreshUser()} disabled={!online}>
          Verify subscription
        </button>
      </div>

      {downloadsList.length === 0 && (
        <div className="empty">
          <p>No downloads yet.</p>
          <p className="muted">Open a lecture and choose "Download for offline". You can pause and resume at any time.</p>
          <Link to="/" className="btn btn-primary">
            Browse lectures
          </Link>
        </div>
      )}

      <div className="download-list">
        {downloadsList.map((d) => {
          const pct = Math.min(100, Math.round((d.receivedBytes / Math.max(1, d.totalBytes)) * 100));
          const offlineExpired = d.status === "complete" && d.offlineUntil && d.offlineUntil < Date.now();
          const subExpired = !user.subscription.active;
          return (
            <div key={d.id} className="download-card">
              <div className="download-head">
                <div>
                  <h3>{d.title}</h3>
                  <p className="muted small">
                    {d.subject} · {d.quality} · {formatDuration(d.durationSec)} · {formatBytes(d.totalBytes)}
                  </p>
                </div>
                <span
                  className={`pill ${
                    d.status === "complete" ? (offlineExpired ? "pill-warn" : "pill-ok") : d.status === "error" ? "pill-bad" : "pill-warn"
                  }`}
                >
                  {d.status === "complete"
                    ? offlineExpired
                      ? "Needs verification"
                      : "Ready offline"
                    : d.status === "downloading"
                    ? `Downloading ${pct}%`
                    : d.status === "paused"
                    ? "Paused"
                    : "Error"}
                </span>
              </div>

              {d.status !== "complete" && (
                <div className="progress">
                  <div className="progress-fill" style={{ width: `${pct}%` }} />
                </div>
              )}

              {d.error && <div className="alert alert-warn">{d.error}</div>}
              {d.status === "complete" && offlineExpired && (
                <div className="alert alert-info">
                  The offline period ended on {formatClock(d.offlineUntil || 0)}. Open the lecture while online to verify your subscription.
                </div>
              )}
              {d.status === "complete" && subExpired && (
                <div className="alert alert-error">Your subscription has expired. Renew it to watch this download.</div>
              )}

              <div className="download-meta">
                {d.status === "downloading" && <span>{formatBytes(d.receivedBytes)} of {formatBytes(d.totalBytes)}</span>}
                {d.status === "paused" && <span>{formatBytes(d.receivedBytes)} of {formatBytes(d.totalBytes)} saved · resumes from the same byte</span>}
                {d.status === "complete" && !offlineExpired && d.offlineUntil && (
                  <span>Offline access until {formatClock(d.offlineUntil)}</span>
                )}
              </div>

              <div className="btn-row">
                {d.status === "downloading" && (
                  <button className="btn" onClick={() => downloads.pause(d.id)}>
                    Pause
                  </button>
                )}
                {(d.status === "paused" || d.status === "error") && (
                  <button
                    className="btn btn-primary"
                    onClick={() => downloads.resume(d.id)}
                    disabled={!user.subscription.active && /subscription/i.test(d.error || "")}
                  >
                    Resume
                  </button>
                )}
                {d.status === "complete" && (
                  <Link
                    to={`/lectures/${d.lectureId}?offline=1`}
                    className={`btn btn-primary ${offlineExpired || subExpired ? "disabled" : ""}`}
                    onClick={(e) => {
                      if (offlineExpired || subExpired) e.preventDefault();
                    }}
                  >
                    {subExpired ? "Subscription expired" : offlineExpired ? "Verify online to watch" : "Play offline"}
                  </Link>
                )}
                <button className="btn btn-danger" onClick={() => void downloads.remove(d.id)}>
                  Delete
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
