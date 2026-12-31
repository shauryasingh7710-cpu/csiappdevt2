import { useEffect, useState } from "react";
import { useApp } from "../App";
import { canDetectWifi, describeConnection, getStorageInfo, type StorageInfo } from "../lib/device";
import { formatBytes, formatClock } from "../lib/storage";

export default function SettingsPage() {
  const { user, config, settings, updateSettings, downloadsList, usage, lectures, online, logout, refreshUser } = useApp();
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [verifyMsg, setVerifyMsg] = useState("");

  useEffect(() => {
    let cancelled = false;
    void getStorageInfo().then((s) => {
      if (!cancelled) setStorage(s);
    });
    return () => {
      cancelled = true;
    };
  }, [downloadsList]);

  const sub = user.subscription;
  const titleFor = (lectureId: string) =>
    lectures.find((l) => l.id === lectureId)?.title || downloadsList.find((d) => d.lectureId === lectureId)?.title || lectureId;

  const daysOptions = Array.from({ length: config.offlineMaxDays }, (_, i) => i + 1);

  return (
    <div className="page">
      <h1>Settings</h1>

      <section className="card">
        <h2>Subscription</h2>
        <div className="kv">
          <span>Plan</span>
          <strong>{sub.plan}</strong>
          <span>Status</span>
          <strong className={sub.active ? "ok" : "bad"}>{sub.active ? "Active" : "Expired"}</strong>
          <span>Valid until</span>
          <strong>{formatClock(sub.expiresAt)}</strong>
        </div>
        {!sub.active && (
          <div className="alert alert-error">Your subscription has expired. Renew it to stream and download lectures again.</div>
        )}
        <div className="btn-row">
          <button
            className="btn"
            disabled={!online}
            onClick={async () => {
              await refreshUser();
              setVerifyMsg("Subscription checked with the server.");
            }}
          >
            Verify subscription now
          </button>
          <button className="btn btn-danger" onClick={() => void logout()}>
            Log out and remove downloads
          </button>
        </div>
        {verifyMsg && <p className="muted small">{verifyMsg}</p>}
      </section>

      <section className="card">
        <h2>Mobile data</h2>
        <label className="switch-row">
          <span>
            <strong>Wi-Fi only downloads</strong>
            <small className="muted">Use mobile data only for streaming, never for downloads.</small>
          </span>
          <input type="checkbox" checked={settings.wifiOnly} onChange={(e) => updateSettings({ wifiOnly: e.target.checked })} />
        </label>
        <label className="switch-row">
          <span>
            <strong>Data saver</strong>
            <small className="muted">Recommend the lowest quality that fits your budget.</small>
          </span>
          <input type="checkbox" checked={settings.dataSaver} onChange={(e) => updateSettings({ dataSaver: e.target.checked })} />
        </label>
        <label className="field">
          <span>Daily data limit (GB)</span>
          <input
            type="number"
            min={0.25}
            max={50}
            step={0.25}
            value={settings.dailyBudgetGb}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && v > 0) updateSettings({ dailyBudgetGb: Math.min(50, Math.max(0.1, v)) });
            }}
          />
          <small className="muted">
            The data planner uses this limit to recommend a quality. You always make the final choice.
          </small>
        </label>
        <div className="kv">
          <span>Current connection</span>
          <strong>{describeConnection()}</strong>
          <span>Today's usage</span>
          <strong>
            {formatBytes(usage.todayBytes)} of {settings.dailyBudgetGb} GB
          </strong>
        </div>
        {!canDetectWifi() && (
          <div className="alert alert-info">
            This browser does not report the network type. "Wi-Fi only" is enforced only where the browser exposes it (for example Chrome on
            Android).
          </div>
        )}
      </section>

      <section className="card">
        <h2>Offline access</h2>
        <label className="field">
          <span>Keep downloads playable offline for (days)</span>
          <select value={settings.offlineDays} onChange={(e) => updateSettings({ offlineDays: Number(e.target.value) })}>
            {daysOptions.map((d) => (
              <option key={d} value={d}>
                {d} day{d === 1 ? "" : "s"}
              </option>
            ))}
          </select>
          <small className="muted">
            After this period the app must verify your subscription online. Offline access never extends past your subscription end date.
            Policy maximum: {config.offlineMaxDays} days.
          </small>
        </label>
      </section>

      <section className="card">
        <h2>Storage</h2>
        {storage === null && <p className="muted">Checking storage…</p>}
        {storage && !storage.supported && <p className="muted">This browser does not report storage limits.</p>}
        {storage && storage.supported && (
          <>
            <div className="kv">
              <span>Available to this app</span>
              <strong>{formatBytes(storage.availableBytes)}</strong>
              <span>Used by the app</span>
              <strong>{formatBytes(storage.usageBytes)}</strong>
            </div>
            <div className="progress">
              <div
                className="progress-fill"
                style={{ width: `${Math.min(100, storage.quotaBytes ? (storage.usageBytes / storage.quotaBytes) * 100 : 0)}%` }}
              />
            </div>
            <small className="muted">The app checks free storage before every download starts.</small>
          </>
        )}
      </section>

      <section className="card">
        <h2>Data usage per lecture</h2>
        {Object.keys(usage.totalByLecture).length === 0 && <p className="muted">No data has been used yet.</p>}
        {Object.keys(usage.totalByLecture).length > 0 && (
          <table className="table">
            <thead>
              <tr>
                <th>Lecture</th>
                <th>Today</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(usage.totalByLecture)
                .sort((a, b) => b[1] - a[1])
                .map(([lectureId, total]) => (
                  <tr key={lectureId}>
                    <td>{titleFor(lectureId)}</td>
                    <td>{formatBytes(usage.todayByLecture[lectureId] || 0)}</td>
                    <td>{formatBytes(total)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
        {usage.days.length > 0 && (
          <p className="muted small">
            Daily totals: {usage.days.slice(-5).map((d) => `${d.day}: ${formatBytes(d.bytes)}`).join(" · ")}
          </p>
        )}
      </section>

      <section className="card">
        <h2>Content protection</h2>
        <ul className="list">
          <li>Streams use encrypted HLS and short-lived signed links tied to your session.</li>
          <li>Download links expire quickly and are refreshed automatically to resume from the same byte.</li>
          <li>Downloads are encrypted on this device. They are not visible in your Downloads folder or in browser cache.</li>
          <li>Your email is shown as a watermark over the player to discourage recording.</li>
          <li>Logging out deletes all downloaded lectures and the device key that decrypts them.</li>
          <li>The player disables picture-in-picture and remote playback in supported browsers.</li>
        </ul>
        <p className="muted small">
          Browsers cannot fully block screen recording. See the README for how a native build would add FLAG_SECURE and hardware DRM.
        </p>
      </section>
    </div>
  );
}
