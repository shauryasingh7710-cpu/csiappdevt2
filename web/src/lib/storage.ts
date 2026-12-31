import type { Settings, User } from "./types";

const SETTINGS_KEY = "vw:settings";
const DEFAULT_SETTINGS: Settings = { wifiOnly: false, dataSaver: false, dailyBudgetGb: 1.5, offlineDays: 3 };

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or blocked: keep going with in-memory state
  }
}

export function getSettings(): Settings {
  const saved = readJson<Partial<Settings>>(SETTINGS_KEY) || {};
  return { ...DEFAULT_SETTINGS, ...saved };
}

export function saveSettings(settings: Settings) {
  writeJson(SETTINGS_KEY, settings);
}

export function cacheUser(user: User | null) {
  if (!user) {
    try {
      localStorage.removeItem("vw:user");
    } catch {
      // ignore
    }
    return;
  }
  writeJson("vw:user", user);
}

export function getCachedUser(): User | null {
  return readJson<User>("vw:user");
}

// ---- data usage (bytes per lecture, per local day)

export interface UsageData {
  days: Record<string, Record<string, number>>;
}

export function dayKey(ts: number = Date.now()): string {
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function usageKey(uid: string) {
  return `vw:usage:${uid}`;
}

export function getUsage(uid: string): UsageData {
  // keep only the last 14 days
  const data = readJson<UsageData>(usageKey(uid)) || { days: {} };
  const keys = Object.keys(data.days).sort();
  while (keys.length > 14) {
    const old = keys.shift();
    if (old) delete data.days[old];
  }
  return data;
}

export function addUsage(uid: string, lectureId: string, bytes: number) {
  if (!uid || bytes <= 0) return;
  const data = getUsage(uid);
  const today = dayKey();
  data.days[today] = data.days[today] || {};
  data.days[today][lectureId] = (data.days[today][lectureId] || 0) + bytes;
  writeJson(usageKey(uid), data);
  window.dispatchEvent(new Event("vw-usage"));
}

export interface UsageSummary {
  todayBytes: number;
  todayByLecture: Record<string, number>;
  totalByLecture: Record<string, number>;
  days: { day: string; bytes: number }[];
}

export function summarizeUsage(uid: string): UsageSummary {
  const data = getUsage(uid);
  const today = dayKey();
  const todayByLecture = data.days[today] || {};
  const totalByLecture: Record<string, number> = {};
  const days: { day: string; bytes: number }[] = [];
  for (const [day, byLecture] of Object.entries(data.days)) {
    let dayBytes = 0;
    for (const [lectureId, bytes] of Object.entries(byLecture)) {
      dayBytes += bytes;
      totalByLecture[lectureId] = (totalByLecture[lectureId] || 0) + bytes;
    }
    days.push({ day, bytes: dayBytes });
  }
  days.sort((a, b) => a.day.localeCompare(b.day));
  const todayBytes = Object.values(todayByLecture).reduce((a, b) => a + b, 0);
  return { todayBytes, todayByLecture, totalByLecture, days };
}

// ---- playback position per lecture

function progressKey(uid: string, lectureId: string) {
  return `vw:progress:${uid}:${lectureId}`;
}

export function getProgress(uid: string, lectureId: string): number {
  try {
    const raw = localStorage.getItem(progressKey(uid, lectureId));
    const n = raw ? Number(raw) : 0;
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function setProgress(uid: string, lectureId: string, sec: number) {
  try {
    localStorage.setItem(progressKey(uid, lectureId), String(Math.max(0, Math.floor(sec))));
  } catch {
    // ignore
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  return `${m}:${String(r).padStart(2, "0")}`;
}

export function formatClock(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
