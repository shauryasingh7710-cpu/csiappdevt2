// Device helpers: storage checks, network type detection and offline access verification.
import { api, ApiError } from "./api";
import { cacheUser, getSettings } from "./storage";
import type { DownloadRecord } from "./downloads";
import { computeOfflineUntil, downloads } from "./downloads";
import type { User } from "./types";

export interface StorageInfo {
  supported: boolean;
  quotaBytes: number;
  usageBytes: number;
  availableBytes: number;
}

export async function getStorageInfo(): Promise<StorageInfo> {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      const quota = est.quota || 0;
      const usage = est.usage || 0;
      return { supported: true, quotaBytes: quota, usageBytes: usage, availableBytes: Math.max(0, quota - usage) };
    }
  } catch {
    // fall through
  }
  return { supported: false, quotaBytes: 0, usageBytes: 0, availableBytes: 0 };
}

export function connectionType(): string {
  const conn = (navigator as any).connection;
  if (!conn) return "unknown";
  if (conn.type) return String(conn.type);
  if (conn.effectiveType) return String(conn.effectiveType);
  return "unknown";
}

export function canDetectWifi(): boolean {
  const conn = (navigator as any).connection;
  return Boolean(conn && conn.type);
}

export function isMeteredConnection(): boolean {
  const conn = (navigator as any).connection;
  if (!conn) return false;
  if (conn.saveData) return true;
  if (conn.type) return conn.type === "cellular";
  return false;
}

export function describeConnection(): string {
  const conn = (navigator as any).connection;
  if (!navigator.onLine) return "Offline";
  if (!conn) return "Online";
  if (conn.type) {
    const map: Record<string, string> = { wifi: "Wi-Fi", cellular: "Mobile data", ethernet: "Ethernet", none: "No network", bluetooth: "Bluetooth", wimax: "WiMAX", other: "Other" };
    return map[conn.type] || conn.type;
  }
  return conn.effectiveType ? `Online (${conn.effectiveType})` : "Online";
}

// Called before starting a download. Returns null when allowed, or a reason when blocked.
export async function checkDownloadPreconditions(variantSizeBytes: number): Promise<string | null> {
  const settings = getSettings();
  if (!navigator.onLine) return "You are offline. Connect to the internet to start this download.";
  if (settings.wifiOnly) {
    const conn = (navigator as any).connection;
    if (conn && conn.type && conn.type !== "wifi" && conn.type !== "ethernet") {
      return `Wi-Fi only is on and you are on ${describeConnection()}. Connect to Wi-Fi or turn the setting off.`;
    }
  }
  const storage = await getStorageInfo();
  if (storage.supported) {
    const needed = Math.ceil(variantSizeBytes * 1.1);
    if (storage.availableBytes < needed) {
      return `Not enough storage. This download needs about ${(needed / 1048576).toFixed(1)} MB but only ${(storage.availableBytes / 1048576).toFixed(1)} MB is free.`;
    }
  }
  return null;
}

export interface OfflineAccessResult {
  allowed: boolean;
  reason?: string;
  record?: DownloadRecord;
  user?: User;
}

// Offline access is valid until offlineUntil (download time + offline period, capped by subscription expiry).
// After that, the app must verify the subscription online before it unlocks the lecture again.
export async function checkOfflineAccess(record: DownloadRecord): Promise<OfflineAccessResult> {
  const now = Date.now();
  const user = await verifySubscriptionIfOnline();
  if (record.status !== "complete") {
    return { allowed: false, reason: "This download is not complete. Resume it to finish." };
  }
  if (user && !user.subscription.active) {
    return { allowed: false, reason: "Your subscription has expired. Renew it to watch downloaded lectures.", user };
  }
  const offlineUntil = record.offlineUntil || 0;
  if (now <= offlineUntil) {
    return { allowed: true, record, user: user || undefined };
  }
  // Offline period over: must verify online.
  if (!user) {
    if (!navigator.onLine) {
      return { allowed: false, reason: "Your offline access period has ended. Connect to the internet so we can verify your subscription." };
    }
    return { allowed: false, reason: "We could not verify your subscription. Check your connection and try again." };
  }
  if (!user.subscription.active) {
    return { allowed: false, reason: "Your subscription has expired. Renew it to watch downloaded lectures.", user };
  }
  // Verified online and active: extend offline access.
  const settings = getSettings();
  const updated: DownloadRecord = {
    ...record,
    offlineUntil: computeOfflineUntil(now, settings.offlineDays, user.subscription.expiresAt),
  };
  await downloads.updateRecord(updated);
  return { allowed: true, record: updated, user };
}

async function verifySubscriptionIfOnline(): Promise<User | null> {
  if (!navigator.onLine) return null;
  try {
    const { user } = await api.me();
    cacheUser(user);
    return user;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    return null;
  }
}
