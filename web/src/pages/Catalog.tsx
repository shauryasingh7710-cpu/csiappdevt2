import { Link } from "react-router-dom";
import { useApp } from "../App";
import { formatBytes, formatDuration, getProgress } from "../lib/storage";
import { downloadId } from "../lib/downloads";

function hexColor(c: string): string {
  return c.startsWith("0x") ? `#${c.slice(2)}` : c;
}

export default function Catalog() {
  const { user, lectures, usage, settings, downloadsList, online, config } = useApp();
  const sub = user.subscription;
  const budgetBytes = settings.dailyBudgetGb * 1024 * 1024 * 1024;
  const usedPct = Math.min(100, budgetBytes > 0 ? (usage.todayBytes / budgetBytes) * 100 : 0);

  return (
    <div className="page">
      {!sub.active && (
        <div className="alert alert-error">
          Your subscription expired on {new Date(sub.expiresAt).toLocaleDateString()}. Renew your plan to stream and download lectures again.
        </div>
      )}

      <section className="hero-card">
        <div>
          <h1>Your lectures</h1>
          <p className="muted">
            Stream in adaptive quality or download for offline study. Downloads are encrypted on this device and removed when you log out.
          </p>
        </div>
        <div className="budget-box">
          <div className="budget-head">
            <span>Today's data</span>
            <strong>
              {formatBytes(usage.todayBytes)} / {settings.dailyBudgetGb} GB
            </strong>
          </div>
          <div className="progress">
            <div className={`progress-fill ${usedPct > 90 ? "danger" : usedPct > 60 ? "warn" : ""}`} style={{ width: `${usedPct}%` }} />
          </div>
          <small className="muted">
            {settings.wifiOnly ? "Wi-Fi only downloads are on." : "Downloads can use mobile data."} Offline access period: {settings.offlineDays} day
            {settings.offlineDays === 1 ? "" : "s"}.
          </small>
        </div>
      </section>

      {!online && lectures.length === 0 && (
        <div className="alert alert-info">
          You are offline. Open Downloads to watch lectures that are still valid on this device.
        </div>
      )}

      {sub.active && lectures.length === 0 && online && (
        <div className="empty">
          <p>Loading lectures…</p>
        </div>
      )}

      {lectures.length > 0 && (
        <section className="lecture-grid">
          {lectures.map((l) => {
            const progress = getProgress(user.id, l.id);
            const pct = Math.min(100, (progress / l.durationSec) * 100);
            const complete = downloadsList.find((d) => d.lectureId === l.id && d.status === "complete");
            const activeDl = downloadsList.find((d) => d.lectureId === l.id && (d.status === "downloading" || d.status === "paused" || d.status === "error"));
            const highest = [...l.variants].sort((a, b) => b.height - a.height)[0];
            const smallest = [...l.variants].sort((a, b) => a.height - b.height)[0];
            return (
              <Link key={l.id} to={`/lectures/${l.id}`} className="lecture-card" style={{ ["--accent" as any]: hexColor(l.color) }}>
                <div className="lecture-thumb">
                  <span className="subject-tag">{l.subject}</span>
                  <span className="duration-tag">{formatDuration(l.durationSec)}</span>
                  <span className="play-glyph">▶</span>
                  {l.durationSec > 1800 && <span className="long-tag">Long lecture</span>}
                </div>
                <div className="lecture-body">
                  <h3>{l.title}</h3>
                  <p className="muted small">{l.instructor}</p>
                  <div className="lecture-meta">
                    <span className="meta-chip">{l.variants.length} quality levels</span>
                    <span className="meta-chip">up to {highest?.label}</span>
                    <span className="meta-chip">from {formatBytes(smallest?.sizeBytes || 0)}</span>
                  </div>
                  {progress > 5 && (
                    <div className="resume">
                      <div className="progress thin">
                        <div className="progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                      <small className="muted">Resume at {formatDuration(progress)}</small>
                    </div>
                  )}
                  <div className="badges">
                    {complete && <span className="pill pill-ok">Downloaded</span>}
                    {activeDl && (
                      <span className="pill pill-warn">
                        {activeDl.status === "downloading"
                          ? `Downloading ${Math.floor((activeDl.receivedBytes / Math.max(1, activeDl.totalBytes)) * 100)}%`
                          : activeDl.status === "paused"
                          ? "Download paused"
                          : "Download needs attention"}
                      </span>
                    )}
                    {l.id === "full-mock-revision" && <span className="pill">31+ min</span>}
                  </div>
                </div>
              </Link>
            );
          })}
        </section>
      )}

      <section className="info-card">
        <h2>Low on data?</h2>
        <p className="muted">
          Open any lecture and use the data planner. It recommends a quality that fits your remaining daily data, then you make the final
          choice. Daily limit is currently {settings.dailyBudgetGb} GB (change it in Settings). Offline downloads stay valid for up to{" "}
          {Math.min(settings.offlineDays, config.offlineMaxDays)} day{settings.offlineDays === 1 ? "" : "s"} before the app verifies your
          subscription.
        </p>
      </section>
    </div>
  );
}
