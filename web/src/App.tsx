import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { api, ApiError } from "./lib/api";
import { cacheUser, getCachedUser, getSettings, saveSettings, summarizeUsage, type UsageSummary } from "./lib/storage";
import { downloads, type DownloadRecord } from "./lib/downloads";
import type { Lecture, ServerConfig, Settings, User } from "./lib/types";
import Login from "./pages/Login";
import Catalog from "./pages/Catalog";
import Player from "./pages/Player";
import Downloads from "./pages/Downloads";
import SettingsPage from "./pages/Settings";

export interface AppContextValue {
  user: User;
  config: ServerConfig;
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => void;
  lectures: Lecture[];
  refreshUser: () => Promise<void>;
  logout: () => Promise<void>;
  downloadsList: DownloadRecord[];
  usage: UsageSummary;
  online: boolean;
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside App");
  return ctx;
}

function Shell({ ctx, children }: { ctx: AppContextValue; children: ReactNode }) {
  const location = useLocation();
  const { user, online } = ctx;
  const active = location.pathname.startsWith("/lectures")
    ? "lectures"
    : location.pathname.startsWith("/downloads")
    ? "downloads"
    : location.pathname.startsWith("/settings")
    ? "settings"
    : "lectures";
  const sub = user.subscription;
  const daysLeft = Math.ceil((sub.expiresAt - Date.now()) / 86400000);
  return (
    <AppContext.Provider value={ctx}>
      <div className="app">
        {!online && (
          <div className="offline-banner">
            You are offline. Downloaded lectures that are still valid can play. Everything else waits for a connection.
          </div>
        )}
        <header className="topbar">
          <Link to="/" className="brand">
            <span className="brand-mark">VW</span>
            <span>
              <strong>VITWallah</strong>
              <small>Paid course lectures, secure and offline-ready</small>
            </span>
          </Link>
          <div className="topbar-right">
            <span className={`pill ${sub.active ? "pill-ok" : "pill-bad"}`}>
              {sub.active ? `${sub.plan} · ${daysLeft} day${daysLeft === 1 ? "" : "s"} left` : "Subscription expired"}
            </span>
            <span className="who" title={user.email}>{user.name}</span>
          </div>
        </header>
        <main className="main">{children}</main>
        <footer className="credit">Developed by Shaurya</footer>
        <nav className="bottom-nav">
          <Link to="/" className={active === "lectures" ? "active" : ""}>
            <span className="nav-icon">▶</span> Lectures
          </Link>
          <Link to="/downloads" className={active === "downloads" ? "active" : ""}>
            <span className="nav-icon">⬇</span> Downloads
          </Link>
          <Link to="/settings" className={active === "settings" ? "active" : ""}>
            <span className="nav-icon">⚙</span> Settings
          </Link>
        </nav>
      </div>
    </AppContext.Provider>
  );
}

export default function App() {
  const navigate = useNavigate();
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [lectures, setLectures] = useState<Lecture[]>([]);
  const [settings, setSettings] = useState<Settings>(() => getSettings());
  const [downloadsList, setDownloadsList] = useState<DownloadRecord[]>([]);
  const [online, setOnline] = useState(navigator.onLine);
  const [usageTick, setUsageTick] = useState(0);

  const cached = useMemo(() => getCachedUser(), []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await api.me();
        if (cancelled) return;
        setUser(res.user);
        setConfig(res.config);
        cacheUser(res.user);
      } catch (e) {
        if (e instanceof ApiError && e.code === "NETWORK" && cached) {
          // Offline start: use the last known session so downloaded lectures can still open.
          if (!cancelled) {
            setUser(cached);
            setConfig({
              offlineDefaultDays: 3,
              offlineMaxDays: 7,
              downloadTokenTtlSec: 45,
              playbackTokenGraceSec: 180,
              serverTime: Date.now(),
            });
          }
        }
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cached]);

  useEffect(() => {
    const unsub = downloads.subscribe(() => setDownloadsList(downloads.getSnapshot()));
    setDownloadsList(downloads.getSnapshot());
    return unsub;
  }, []);

  useEffect(() => {
    if (user) void downloads.init();
  }, [user]);

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    const onUsage = () => setUsageTick((t) => t + 1);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("vw-usage", onUsage);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("vw-usage", onUsage);
    };
  }, []);

  // Keep the settings offline period inside the server policy.
  useEffect(() => {
    if (!config) return;
    if (settings.offlineDays > config.offlineMaxDays) {
      const next = { ...settings, offlineDays: config.offlineMaxDays };
      setSettings(next);
      saveSettings(next);
    }
  }, [config, settings]);

  const refreshUser = useCallback(async () => {
    try {
      const res = await api.me();
      setUser(res.user);
      setConfig(res.config);
      cacheUser(res.user);
    } catch {
      // Keep the current user; pages show their own errors.
    }
  }, []);

  // Load lectures when online and logged in.
  const userId = user?.id;
  const subActive = Boolean(user?.subscription.active);
  useEffect(() => {
    if (!userId || !online) return;
    if (!subActive) {
      setLectures([]);
      return;
    }
    let cancelled = false;
    api
      .lectures()
      .then((res) => {
        if (!cancelled) setLectures(res.lectures);
      })
      .catch(() => {
        // Catalog keeps its previous list; the player shows its own error state.
      });
    return () => {
      cancelled = true;
    };
  }, [userId, subActive, online]);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Even if the server is unreachable, wipe the device.
    }
    await downloads.wipeAll();
    cacheUser(null);
    setUser(null);
    setLectures([]);
    setDownloadsList([]);
    navigate("/login");
  }, [navigate]);

  const usage = useMemo(() => (user ? summarizeUsage(user.id) : { todayBytes: 0, todayByLecture: {}, totalByLecture: {}, days: [] }), [user, usageTick]);

  if (booting) {
    return <div className="boot">Loading VITWallah…</div>;
  }

  if (!user || !config) {
    return (
      <Routes>
        <Route
          path="/login"
          element={
            <Login
              onLogin={(u, c) => {
                setUser(u);
                setConfig(c);
                cacheUser(u);
                setSettings((prev) => {
                  const next = { ...prev, offlineDays: Math.min(prev.offlineDays || c.offlineDefaultDays, c.offlineMaxDays) };
                  saveSettings(next);
                  return next;
                });
                navigate("/");
              }}
            />
          }
        />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  const ctx: AppContextValue = {
    user,
    config,
    settings,
    updateSettings,
    lectures,
    refreshUser,
    logout,
    downloadsList,
    usage,
    online,
  };

  return (
    <Shell ctx={ctx}>
      <Routes>
        <Route path="/" element={<Catalog />} />
        <Route path="/lectures/:id" element={<Player />} />
        <Route path="/downloads" element={<Downloads />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Shell>
  );
}
