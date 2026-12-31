import Hls from "hls.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { useApp } from "../App";
import { api, ApiError } from "../lib/api";
import { downloads, downloadId, type DownloadRecord } from "../lib/downloads";
import { checkDownloadPreconditions, checkOfflineAccess } from "../lib/device";
import { adviseQuality, estimateVariantBytes } from "../lib/qualityAdvisor";
import { addUsage, formatBytes, formatClock, formatDuration, getProgress, setProgress } from "../lib/storage";
import type { Lecture } from "../lib/types";

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

type PlayerStatus =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "playing" }
  | { kind: "paused" }
  | { kind: "reconnecting"; message: string }
  | { kind: "blocked"; message: string; subscriptionExpired?: boolean }
  | { kind: "error"; message: string };

function hexColor(c: string): string {
  return c.startsWith("0x") ? `#${c.slice(2)}` : c;
}

export default function Player() {
  const { id = "" } = useParams();
  const location = useLocation();
  const { user, config, settings, lectures, downloadsList, usage, online, refreshUser } = useApp();

  const lecture = lectures.find((l) => l.id === id);
  const completeRecord = downloadsList.find((d) => d.lectureId === id && d.status === "complete");

  const info: Lecture | null = useMemo(() => {
    if (lecture) return lecture;
    if (completeRecord) {
      return {
        id,
        title: completeRecord.title,
        subject: completeRecord.subject,
        instructor: "",
        description: "",
        durationSec: completeRecord.durationSec,
        color: "0x312e81",
        variants: [],
      };
    }
    return null;
  }, [lecture, completeRecord, id]);

  const sub = user.subscription;
  const [mode, setMode] = useState<"stream" | "offline">(() => (location.search.includes("offline=1") ? "offline" : "stream"));
  const [streamQuality, setStreamQuality] = useState<string>("");
  const [speed, setSpeed] = useState(1);
  const [status, setStatus] = useState<PlayerStatus>({ kind: "idle" });
  const [notice, setNotice] = useState("");
  const [watermark, setWatermark] = useState(user.email);
  const [downloadQuality, setDownloadQuality] = useState<string>("");
  const [downloadMsg, setDownloadMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const positionRef = useRef<number>(getProgress(user.id, id));
  const lastSaveRef = useRef<number>(0);
  const lastTimeRef = useRef<number>(0);
  const pendingBytesRef = useRef<number>(0);
  const pendingUsageRef = useRef<number>(0);
  const modeRef = useRef(mode);
  const qualityRef = useRef(streamQuality);
  const speedRef = useRef(speed);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  modeRef.current = mode;
  qualityRef.current = streamQuality;
  speedRef.current = speed;

  const budgetBytes = settings.dailyBudgetGb * 1024 * 1024 * 1024;
  const advice = useMemo(() => {
    if (!info || info.variants.length === 0) return null;
    return adviseQuality(info.variants, info.durationSec, budgetBytes, usage.todayBytes);
  }, [info, budgetBytes, usage.todayBytes]);

  const recommendedQuality = useMemo(() => {
    if (!advice) return "";
    if (settings.dataSaver && info) {
      const lowest = [...info.variants].sort((a, b) => a.height - b.height)[0];
      return lowest ? lowest.quality : advice.recommended?.quality || "";
    }
    return advice.recommended?.quality || "";
  }, [advice, settings.dataSaver, info]);

  const selectedStreamVariant = info?.variants.find((v) => v.quality === streamQuality) || null;
  const selectedDownloadVariant = info?.variants.find((v) => v.quality === downloadQuality) || null;
  const lectureDownloads = downloadsList.filter((d) => d.lectureId === id);
  const lectureUsageToday = usage.todayByLecture[id] || 0;

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(""), 5000);
  }, []);

  // Default quality choices once advice is ready.
  useEffect(() => {
    if (recommendedQuality && info?.variants.some((v) => v.quality === recommendedQuality)) {
      setStreamQuality((q) => q || recommendedQuality);
      setDownloadQuality((q) => q || recommendedQuality);
    }
  }, [recommendedQuality, info]);

  // If the app goes offline while streaming, switch to a valid download when one exists.
  useEffect(() => {
    if (!online && mode === "stream" && completeRecord) {
      setMode("offline");
      showNotice("You are offline. Switched to the downloaded copy.");
    }
  }, [online, mode, completeRecord, showNotice]);

  const cleanupMedia = useCallback(() => {
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    const v = videoRef.current;
    if (v) {
      v.onloadedmetadata = null;
      v.removeAttribute("src");
      v.load();
    }
  }, []);

  const flushStreamUsage = useCallback(() => {
    if (pendingUsageRef.current > 0 && modeRef.current === "stream") {
      addUsage(user.id, id, pendingUsageRef.current);
      pendingUsageRef.current = 0;
    }
  }, [user.id, id]);

  const loadStream = useCallback(
    async (quality: string, startAt: number) => {
      const video = videoRef.current;
      if (!video || !id) return;
      cleanupMedia();
      setStatus({ kind: "loading" });
      try {
        const token = await api.playbackToken(id, quality);
        setWatermark(token.watermark);
        lastTimeRef.current = 0;

        const onReady = () => {
          video.defaultPlaybackRate = speedRef.current;
          video.playbackRate = speedRef.current;
          const target = startAt > 0 && startAt < (video.duration || Infinity) - 5 ? startAt : 0;
          if (target > 0) {
            try {
              video.currentTime = target;
            } catch {
              // ignore seek errors before data is ready
            }
            showNotice(`Resumed from ${formatDuration(target)}`);
          }
          void video.play().catch(() => {
            setStatus({ kind: "paused" });
          });
        };

        if (Hls.isSupported()) {
          const hls = new Hls({ maxBufferLength: 30, backBufferLength: 30 });
          hlsRef.current = hls;
          hls.on(Hls.Events.MANIFEST_PARSED, onReady);
          hls.on(Hls.Events.ERROR, (_evt, data) => {
            if (!data.fatal) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              setStatus({ kind: "reconnecting", message: "Network interrupted. Reconnecting…" });
              if (navigator.onLine) {
                setTimeout(() => {
                  if (qualityRef.current === quality && modeRef.current === "stream") setReloadNonce((n) => n + 1);
                }, 1500);
              }
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              hls.recoverMediaError();
            } else {
              setStatus({ kind: "error", message: "Playback stopped because the stream could not be loaded. Tap Retry." });
            }
          });
          hls.loadSource(token.playlistUrl);
          hls.attachMedia(video);
        } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
          video.src = token.playlistUrl;
          video.onloadedmetadata = onReady;
        } else {
          setStatus({ kind: "error", message: "This browser cannot play the lecture stream." });
        }
      } catch (e) {
        if (e instanceof ApiError) {
          if (e.code === "SUBSCRIPTION_EXPIRED") {
            setStatus({ kind: "blocked", message: e.message, subscriptionExpired: true });
            void refreshUser();
          } else if (e.code === "NETWORK") {
            setStatus({ kind: "reconnecting", message: "You appear to be offline. Reconnecting…" });
          } else {
            setStatus({ kind: "error", message: e.message });
          }
        } else {
          setStatus({ kind: "error", message: "Could not start playback." });
        }
      }
    },
    [id, cleanupMedia, refreshUser, showNotice]
  );

  const loadOffline = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !id) return;
    cleanupMedia();
    setStatus({ kind: "loading" });
    const record = downloads.get(downloadId(id, completeRecord?.quality || ""));
    if (!record || record.status !== "complete") {
      setStatus({ kind: "blocked", message: "No complete offline copy was found on this device. Download the lecture while online first." });
      return;
    }
    const result = await checkOfflineAccess(record);
    if (!result.allowed) {
      setStatus({ kind: "blocked", message: result.reason || "Offline access is not available.", subscriptionExpired: result.user ? !result.user.subscription.active : false });
      if (result.user) void refreshUser();
      return;
    }
    try {
      const blob = await downloads.getPlayableBlob(result.record || record);
      const url = URL.createObjectURL(blob);
      blobUrlRef.current = url;
      video.src = url;
      video.onloadedmetadata = () => {
        video.defaultPlaybackRate = speedRef.current;
        video.playbackRate = speedRef.current;
        const target = positionRef.current > 0 && positionRef.current < video.duration - 5 ? positionRef.current : 0;
        if (target > 0) {
          video.currentTime = target;
          showNotice(`Resumed from ${formatDuration(target)}`);
        }
        void video.play().catch(() => setStatus({ kind: "paused" }));
      };
    } catch (e) {
      setStatus({ kind: "blocked", message: e instanceof ApiError ? e.message : "Could not open the downloaded lecture." });
    }
  }, [id, completeRecord, cleanupMedia, refreshUser, showNotice]);

  // Start the right source when mode, quality, subscription or connectivity changes.
  useEffect(() => {
    if (!info) return;
    if (mode === "offline") {
      void loadOffline();
      return;
    }
    if (!online) {
      setStatus({ kind: "blocked", message: "You are offline. Connect to the internet to stream, or play a downloaded copy." });
      return;
    }
    if (!sub.active) {
      setStatus({ kind: "blocked", message: "Your subscription has expired. Renew it to stream lectures.", subscriptionExpired: true });
      return;
    }
    if (!streamQuality) return;
    void loadStream(streamQuality, positionRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, streamQuality, reloadNonce, online, sub.active, info?.id]);

  // Retry automatically when the network comes back.
  useEffect(() => {
    if (!online) return;
    if (mode === "stream" && (status.kind === "reconnecting" || status.kind === "blocked") && sub.active) {
      setReloadNonce((n) => n + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  // Save progress when the app closes.
  useEffect(() => {
    const save = () => {
      const v = videoRef.current;
      if (v && !Number.isNaN(v.currentTime)) setProgress(user.id, id, v.currentTime);
      flushStreamUsage();
    };
    window.addEventListener("pagehide", save);
    window.addEventListener("beforeunload", save);
    return () => {
      window.removeEventListener("pagehide", save);
      window.removeEventListener("beforeunload", save);
      save();
      cleanupMedia();
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    };
  }, [user.id, id, flushStreamUsage, cleanupMedia]);

  // Headphone / audio output disconnection: pause and tell the student.
  useEffect(() => {
    const md = navigator.mediaDevices as MediaDevices | undefined;
    if (!md || typeof md.addEventListener !== "function" || typeof md.enumerateDevices !== "function") return;
    let lastOutputs = -1;
    const countOutputs = async (): Promise<number> => {
      try {
        const devices = await md.enumerateDevices();
        return devices.filter((d) => d.kind === "audiooutput").length;
      } catch {
        return -1;
      }
    };
    void countOutputs().then((n) => {
      lastOutputs = n;
    });
    const onChange = async () => {
      const n = await countOutputs();
      if (lastOutputs > 0 && n >= 0 && n < lastOutputs) {
        const v = videoRef.current;
        if (v && !v.paused) {
          v.pause();
          showNotice("Headphones disconnected. Playback paused.");
        }
      }
      lastOutputs = n;
    };
    md.addEventListener("devicechange", onChange);
    return () => md.removeEventListener("devicechange", onChange);
  }, [showNotice]);

  // Lock-screen and background controls.
  useEffect(() => {
    if (!("mediaSession" in navigator) || !info) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: info.title,
      artist: `VITWallah · ${info.instructor || info.subject}`,
      album: info.subject,
      artwork: [
        { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      ],
    });
    const ms = navigator.mediaSession;
    try {
      ms.setActionHandler("play", () => void videoRef.current?.play());
      ms.setActionHandler("pause", () => videoRef.current?.pause());
      ms.setActionHandler("seekbackward", (d) => {
        const v = videoRef.current;
        if (v) v.currentTime = Math.max(0, v.currentTime - (d.seekOffset || 10));
      });
      ms.setActionHandler("seekforward", (d) => {
        const v = videoRef.current;
        if (v) v.currentTime = Math.min(v.duration || Infinity, v.currentTime + (d.seekOffset || 10));
      });
      ms.setActionHandler("seekto", (d) => {
        const v = videoRef.current;
        if (v && typeof d.seekTime === "number") v.currentTime = d.seekTime;
      });
      ms.setActionHandler("stop", () => {
        videoRef.current?.pause();
        ms.playbackState = "none";
      });
    } catch {
      // Some actions are not supported on every browser.
    }
    return () => {
      try {
        for (const a of ["play", "pause", "seekbackward", "seekforward", "seekto", "stop"] as MediaSessionAction[]) {
          ms.setActionHandler(a, null);
        }
      } catch {
        // ignore
      }
    };
  }, [info]);

  const onTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    positionRef.current = v.currentTime;
    const now = Date.now();
    const bitrateBps = selectedStreamVariant ? ((selectedStreamVariant.videoKbps + selectedStreamVariant.audioKbps) * 1000) / 8 : 0;
    if (modeRef.current === "stream" && bitrateBps > 0 && !v.paused) {
      const dt = v.currentTime - lastTimeRef.current;
      if (dt > 0 && dt < 5) {
        pendingUsageRef.current += dt * bitrateBps;
        if (pendingUsageRef.current > 512 * 1024) flushStreamUsage();
      }
    }
    lastTimeRef.current = v.currentTime;

    if (now - lastSaveRef.current > 4000) {
      lastSaveRef.current = now;
      setProgress(user.id, id, v.currentTime);
      flushStreamUsage();
    }
    if ("mediaSession" in navigator && Number.isFinite(v.duration) && v.duration > 0) {
      try {
        navigator.mediaSession.setPositionState({
          duration: v.duration,
          playbackRate: v.playbackRate,
          position: Math.min(v.currentTime, v.duration),
        });
      } catch {
        // ignore
      }
    }
  };

  const changeSpeed = (s: number) => {
    setSpeed(s);
    const v = videoRef.current;
    if (v) {
      v.defaultPlaybackRate = s;
      v.playbackRate = s;
    }
  };

  const changeStreamQuality = (q: string) => {
    const v = videoRef.current;
    if (v) positionRef.current = v.currentTime;
    setStreamQuality(q);
    showNotice("Switching quality…");
  };

  const switchMode = (next: "stream" | "offline") => {
    const v = videoRef.current;
    if (v) positionRef.current = v.currentTime;
    flushStreamUsage();
    setMode(next);
  };

  const startDownload = async () => {
    setDownloadMsg(null);
    if (!lecture || !selectedDownloadVariant) return;
    if (!sub.active) {
      setDownloadMsg({ kind: "error", text: "Your subscription has expired. Renew it to download lectures." });
      return;
    }
    const blocked = await checkDownloadPreconditions(selectedDownloadVariant.sizeBytes);
    if (blocked) {
      setDownloadMsg({ kind: "error", text: blocked });
      return;
    }
    const existing = downloads.get(downloadId(lecture.id, selectedDownloadVariant.quality));
    if (!existing) {
      setDownloadMsg({ kind: "ok", text: `Download started (${selectedDownloadVariant.label}, ${formatBytes(selectedDownloadVariant.sizeBytes)}).` });
    }
    await downloads.start(lecture, selectedDownloadVariant, user.id);
  };

  if (!info) {
    return (
      <div className="page">
        <div className="empty">
          <p>{online ? "This lecture was not found or the catalog has not loaded yet." : "You are offline and this lecture is not downloaded."}</p>
          <Link to="/" className="btn btn-primary">
            Back to lectures
          </Link>
        </div>
      </div>
    );
  }

  const hasCompleteDownload = Boolean(completeRecord);
  const offlineAllowedHere = mode === "offline" || !online || !sub.active;
  const recordFor = (quality: string): DownloadRecord | undefined => lectureDownloads.find((d) => d.quality === quality);

  return (
    <div className="page player-page">
      <Link to="/" className="back-link">
        ← All lectures
      </Link>

      <div className="player-layout">
        <div className="player-main">
          <div className="video-wrap" style={{ ["--accent" as any]: hexColor(info.color) }}>
            <video
              ref={videoRef}
              className="video"
              controls
              playsInline
              preload="metadata"
              disablePictureInPicture
              controlsList="nodownload noremoteplayback noplaybackrate"
              onContextMenu={(e) => e.preventDefault()}
              onTimeUpdate={onTimeUpdate}
              onPlay={() => {
                setStatus({ kind: "playing" });
                if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
              }}
              onPause={() => {
                setStatus((s) => (s.kind === "blocked" || s.kind === "error" || s.kind === "reconnecting" || s.kind === "loading" ? s : { kind: "paused" }));
                if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
                const v = videoRef.current;
                if (v && v.currentSrc && v.currentTime > 0 && !v.ended) {
                  setProgress(user.id, id, v.currentTime);
                }
                flushStreamUsage();
              }}
              onEnded={() => {
                setProgress(user.id, id, 0);
                setStatus({ kind: "paused" });
              }}
            />
            <div className="watermark" aria-hidden="true">
              {watermark}
            </div>
            {status.kind === "loading" && (
              <div className="video-overlay">
                <div className="spinner" />
                <p>{mode === "offline" ? "Decrypting offline lecture…" : "Starting secure stream…"}</p>
              </div>
            )}
            {(status.kind === "blocked" || status.kind === "error" || status.kind === "reconnecting") && (
              <div className="video-overlay dark">
                <p>{status.message}</p>
                {status.kind === "reconnecting" && online && (
                  <button className="btn btn-primary" onClick={() => setReloadNonce((n) => n + 1)}>
                    Retry now
                  </button>
                )}
                {status.kind === "error" && (
                  <button className="btn btn-primary" onClick={() => setReloadNonce((n) => n + 1)}>
                    Retry
                  </button>
                )}
                {status.kind === "blocked" && status.subscriptionExpired && (
                  <button className="btn" onClick={() => void refreshUser()}>
                    Check subscription
                  </button>
                )}
                {status.kind === "blocked" && !status.subscriptionExpired && mode === "offline" && hasCompleteDownload && online && (
                  <button className="btn btn-primary" onClick={() => switchMode("stream")}>
                    Stream online instead
                  </button>
                )}
              </div>
            )}
            {notice && <div className="video-toast">{notice}</div>}
          </div>

          <div className="controls-bar">
            <div className="control-group">
              <label htmlFor="speed">Speed</label>
              <select id="speed" value={speed} onChange={(e) => changeSpeed(Number(e.target.value))}>
                {SPEEDS.map((s) => (
                  <option key={s} value={s}>
                    {s}×
                  </option>
                ))}
              </select>
            </div>
            {mode === "stream" && info.variants.length > 0 && (
              <div className="control-group">
                <label htmlFor="stream-quality">Stream quality</label>
                <select id="stream-quality" value={streamQuality} onChange={(e) => changeStreamQuality(e.target.value)}>
                  {[...info.variants]
                    .sort((a, b) => b.height - a.height)
                    .map((v) => (
                      <option key={v.quality} value={v.quality}>
                        {v.label} · ~{formatBytes(estimateVariantBytes(v, info.durationSec))}
                      </option>
                    ))}
                </select>
              </div>
            )}
            <div className="control-group mode-switch">
              <button className={`seg ${mode === "stream" ? "seg-active" : ""}`} onClick={() => switchMode("stream")} disabled={!online || !sub.active}>
                Stream
              </button>
              <button
                className={`seg ${mode === "offline" ? "seg-active" : ""}`}
                onClick={() => switchMode("offline")}
                disabled={!hasCompleteDownload}
                title={hasCompleteDownload ? "Play the encrypted download" : "Download this lecture first"}
              >
                Offline copy
              </button>
            </div>
          </div>

          <div className="player-meta">
            <span className="subject-tag inline">{info.subject}</span>
            <h1>{info.title}</h1>
            <p className="muted">
              {info.instructor ? `${info.instructor} · ` : ""}
              {formatDuration(info.durationSec)}
              {mode === "offline" && completeRecord ? ` · Playing offline copy (${completeRecord.quality})` : selectedStreamVariant ? ` · Streaming ${selectedStreamVariant.label}` : ""}
            </p>
            {info.description && <p>{info.description}</p>}
            <div className="pill-row">
              <span className={`pill ${sub.active ? "pill-ok" : "pill-bad"}`}>{sub.active ? "Authorised stream" : "Subscription expired"}</span>
              <span className="pill">Protected stream · no PiP</span>
              <span className="pill">Watermarked for {user.email}</span>
              {online ? <span className="pill">Online</span> : <span className="pill pill-warn">Offline</span>}
            </div>
            <p className="muted small">
              Audio keeps playing when the screen turns off. Use the lock-screen controls to play, pause, skip 10 seconds or scrub. Calls and
              headphone disconnects pause playback and your position is saved automatically.
            </p>
          </div>
        </div>

        <aside className="player-side">
          <section className="card">
            <h2>Data planner</h2>
            {settings.dataSaver && (
              <div className="alert alert-info">Data saver is on. The app recommends the lowest quality.</div>
            )}
            {advice && (
              <>
                <p className="muted small">
                  Remaining data today: <strong>{formatBytes(advice.remainingBytes)}</strong> of {settings.dailyBudgetGb} GB. A{" "}
                  {formatDuration(info.durationSec)} lecture needs:
                </p>
                <div className="quality-list">
                  {advice.choices.map((c) => {
                    const isRec = c.variant.quality === recommendedQuality;
                    const selected = c.variant.quality === downloadQuality;
                    return (
                      <label key={c.variant.quality} className={`quality-option ${selected ? "selected" : ""}`}>
                        <input
                          type="radio"
                          name="download-quality"
                          value={c.variant.quality}
                          checked={selected}
                          onChange={() => setDownloadQuality(c.variant.quality)}
                        />
                        <span className="q-main">
                          <strong>{c.variant.label}</strong>
                          <small className="muted">
                            ~{formatBytes(c.bytes)} used · {formatBytes(c.variant.sizeBytes)} storage
                          </small>
                        </span>
                        {isRec && <span className="pill pill-ok">Recommended</span>}
                        {!c.fitsDailyBudget && <span className="pill pill-warn">Over budget</span>}
                      </label>
                    );
                  })}
                </div>
                <p className="muted small">
                  {settings.dataSaver ? "Data saver overrides the recommendation." : advice.note} The recommendation is only a suggestion — you
                  choose the final quality.
                </p>
              </>
            )}
            {info.variants.length > 0 ? (
              <>
                <div className="btn-row">
                  <button className="btn btn-primary" onClick={() => void startDownload()} disabled={!sub.active || !online}>
                    {recordFor(downloadQuality)?.status === "complete" ? "Downloaded" : `Download ${downloadQuality} for offline`}
                  </button>
                </div>
                {!online && <p className="muted small">Connect to the internet to download.</p>}
              </>
            ) : (
              <p className="muted small">Quality options are not available offline. Connect once to load the catalog.</p>
            )}
            {downloadMsg && <div className={`alert ${downloadMsg.kind === "error" ? "alert-error" : "alert-info"}`}>{downloadMsg.text}</div>}
          </section>

          {lectureDownloads.length > 0 && (
            <section className="card">
              <h2>This lecture on your device</h2>
              {lectureDownloads.map((d) => {
                const pct = Math.min(100, Math.round((d.receivedBytes / Math.max(1, d.totalBytes)) * 100));
                return (
                  <div key={d.id} className="mini-download">
                    <div className="download-head">
                      <strong>{d.quality}</strong>
                      <span className={`pill ${d.status === "complete" ? "pill-ok" : d.status === "error" ? "pill-bad" : "pill-warn"}`}>
                        {d.status === "complete"
                          ? "Ready offline"
                          : d.status === "downloading"
                          ? `${pct}%`
                          : d.status === "paused"
                          ? "Paused"
                          : "Error"}
                      </span>
                    </div>
                    {d.status !== "complete" && (
                      <div className="progress thin">
                        <div className="progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                    )}
                    {d.error && <p className="error-text">{d.error}</p>}
                    {d.status === "complete" && d.offlineUntil && (
                      <p className="muted small">
                        Offline until {formatClock(d.offlineUntil)} · encrypted on this device
                      </p>
                    )}
                    <div className="btn-row">
                      {d.status === "downloading" && (
                        <button className="btn" onClick={() => downloads.pause(d.id)}>
                          Pause
                        </button>
                      )}
                      {(d.status === "paused" || d.status === "error") && (
                        <button className="btn btn-primary" onClick={() => downloads.resume(d.id)}>
                          Resume
                        </button>
                      )}
                      {d.status === "complete" && mode !== "offline" && (
                        <button className="btn btn-primary" onClick={() => switchMode("offline")}>
                          Play offline
                        </button>
                      )}
                      <button className="btn btn-danger" onClick={() => void downloads.remove(d.id)}>
                        Delete
                      </button>
                    </div>
                  </div>
                );
              })}
            </section>
          )}

          <section className="card">
            <h2>Data used for this lecture</h2>
            <div className="kv">
              <span>Today</span>
              <strong>{formatBytes(lectureUsageToday)}</strong>
              <span>Total on this device</span>
              <strong>{formatBytes(usage.totalByLecture[id] || 0)}</strong>
            </div>
            <p className="muted small">
              Streaming usage is estimated from the selected bitrate. Download usage counts the bytes actually transferred. Download links
              refresh automatically before they expire, and resumed downloads continue from the same byte.
            </p>
          </section>
        </aside>
      </div>
      <div className="muted small" style={{ marginTop: 12 }}>
        Media token lifetime: about {Math.ceil((info.durationSec + config.playbackTokenGraceSec) / 60)} min, bound to this session. Download URLs
        expire every {config.downloadTokenTtlSec} s and are renewed on demand.
      </div>
    </div>
  );
}
