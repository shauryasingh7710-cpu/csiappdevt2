// Download manager: resumable, encrypted-at-rest downloads that survive expired URLs, network drops and app restarts.
import { api, ApiError } from "./api";
import { addUsage, cacheUser, getCachedUser, getSettings } from "./storage";
import { idbClear, idbDelete, idbGet, idbGetAll, idbPut } from "./db";
import { decryptChunk, encryptChunk, getDeviceKey, getExistingDeviceKey } from "./crypto";
import type { Lecture, Variant } from "./types";

export type DownloadStatus = "downloading" | "paused" | "complete" | "error";

export interface DownloadRecord {
  id: string;
  userId: string;
  lectureId: string;
  quality: string;
  title: string;
  subject: string;
  durationSec: number;
  totalBytes: number;
  receivedBytes: number;
  chunkCount: number;
  status: DownloadStatus;
  userPaused: boolean;
  error?: string;
  createdAt: number;
  completedAt?: number;
  offlineUntil?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const OFFLINE_INTERRUPT_MESSAGE = "Interrupted when the app closed. Resuming...";
const NETWORK_WAIT_MESSAGE = "Connection lost. It resumes automatically when you are online.";

export function downloadId(lectureId: string, quality: string): string {
  return `${lectureId}:${quality}`;
}

export function computeOfflineUntil(now: number, offlineDays: number, subExpiresAt?: number): number {
  const base = now + Math.max(1, offlineDays) * DAY_MS;
  return subExpiresAt ? Math.min(base, subExpiresAt) : base;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class DownloadManager {
  private records = new Map<string, DownloadRecord>();
  private controllers = new Map<string, AbortController>();
  private active = new Set<string>();
  private listeners = new Set<() => void>();
  private started = false;
  private snapshot: DownloadRecord[] = [];
  private emitTimer: ReturnType<typeof setTimeout> | null = null;

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  getSnapshot(): DownloadRecord[] {
    return this.snapshot;
  }

  get(id: string): DownloadRecord | undefined {
    const r = this.records.get(id);
    return r ? { ...r } : undefined;
  }

  async updateRecord(record: DownloadRecord): Promise<void> {
    this.records.set(record.id, record);
    try {
      await idbPut("downloads", { ...record });
    } catch {
      // ignore
    }
    this.emitNow();
  }

  private emitNow() {
    this.snapshot = [...this.records.values()].sort((a, b) => b.createdAt - a.createdAt).map((r) => ({ ...r }));
    for (const fn of this.listeners) fn();
  }

  private emitSoon() {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.emitNow();
    }, 120);
  }

  private async save(record: DownloadRecord) {
    this.records.set(record.id, record);
    try {
      await idbPut("downloads", { ...record });
    } catch {
      // storage failure: keep going in memory, the download will still finish in this session
    }
    this.emitSoon();
  }

  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      const all = await idbGetAll<DownloadRecord>("downloads");
      const toResume: string[] = [];
      for (const r of all) {
        this.records.set(r.id, r);
        if (r.status === "downloading" && !r.userPaused) {
          r.status = "paused";
          r.error = OFFLINE_INTERRUPT_MESSAGE;
          toResume.push(r.id);
        }
      }
      this.emitNow();
      for (const id of toResume) this.resume(id);
    } catch {
      this.emitNow();
    }
    window.addEventListener("online", () => this.autoResumeWaiting());
    const conn = (navigator as any).connection;
    if (conn && typeof conn.addEventListener === "function") {
      conn.addEventListener("change", () => this.autoResumeWaiting());
    }
  }

  private autoResumeWaiting() {
    if (!navigator.onLine) return;
    for (const r of this.records.values()) {
      if (r.status === "paused" && !r.userPaused && r.error) {
        if (r.error.startsWith("Waiting for Wi-Fi") && !this.isWifiNow()) continue;
        this.resume(r.id);
      }
    }
  }

  private isWifiNow(): boolean {
    const conn = (navigator as any).connection;
    if (!conn || !conn.type) return true; // browser cannot tell: do not block
    return conn.type === "wifi" || conn.type === "ethernet";
  }

  async start(lecture: Lecture, variant: Variant, userId: string): Promise<void> {
    const id = downloadId(lecture.id, variant.quality);
    const existing = this.records.get(id);
    if (existing) {
      if (existing.status === "downloading") return;
      if (existing.status === "complete") return;
      await this.resume(id);
      return;
    }
    const record: DownloadRecord = {
      id,
      userId,
      lectureId: lecture.id,
      quality: variant.quality,
      title: lecture.title,
      subject: lecture.subject,
      durationSec: lecture.durationSec,
      totalBytes: variant.sizeBytes,
      receivedBytes: 0,
      chunkCount: 0,
      status: "downloading",
      userPaused: false,
      createdAt: Date.now(),
    };
    await this.save(record);
    void this.run(record);
  }

  pause(id: string) {
    const r = this.records.get(id);
    if (!r) return;
    r.userPaused = true;
    this.controllers.get(id)?.abort();
    r.status = "paused";
    r.error = undefined;
    this.save(r);
  }

  resume(id: string) {
    const r = this.records.get(id);
    if (!r || r.status === "complete") return;
    if (this.active.has(id)) return;
    r.userPaused = false;
    r.error = undefined;
    r.status = "downloading";
    this.save(r);
    void this.run(r);
  }

  async remove(id: string): Promise<void> {
    const r = this.records.get(id);
    this.controllers.get(id)?.abort();
    if (r) await this.deleteChunks(r);
    this.records.delete(id);
    try {
      await idbDelete("downloads", id);
    } catch {
      // ignore
    }
    this.emitNow();
  }

  private async deleteChunks(record: DownloadRecord) {
    for (let i = 0; i < record.chunkCount; i++) {
      try {
        await idbDelete("chunks", `${record.id}:${i}`);
      } catch {
        // ignore
      }
    }
    record.chunkCount = 0;
    record.receivedBytes = 0;
  }

  // Removes every downloaded lecture, every chunk and the device encryption key.
  async wipeAll(): Promise<void> {
    for (const c of this.controllers.values()) c.abort();
    this.controllers.clear();
    this.records.clear();
    this.active.clear();
    for (const store of ["chunks", "downloads", "device"]) {
      try {
        await idbClear(store);
      } catch {
        // ignore
      }
    }
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch {
      // Cache API not available
    }
    this.emitNow();
  }

  private async run(record: DownloadRecord) {
    if (this.active.has(record.id)) return;
    if (record.receivedBytes >= record.totalBytes && record.status === "complete") return;
    this.active.add(record.id);
    const controller = new AbortController();
    this.controllers.set(record.id, controller);
    let noProgressRounds = 0;
    try {
      record.status = "downloading";
      record.error = undefined;
      await this.save(record);

      while (record.receivedBytes < record.totalBytes) {
        if (record.userPaused) {
          record.status = "paused";
          await this.save(record);
          return;
        }
        const settings = getSettings();
        if (settings.wifiOnly && !this.isWifiNow()) {
          record.status = "paused";
          record.userPaused = false;
          record.error = "Waiting for Wi-Fi. This download is set to Wi-Fi only.";
          await this.save(record);
          return;
        }

        let token: { url: string; expiresAt: number };
        try {
          token = await api.downloadToken(record.lectureId, record.quality);
        } catch (e) {
          await this.handleError(record, e);
          return;
        }

        let res: Response;
        try {
          res = await fetch(token.url, {
            credentials: "same-origin",
            cache: "no-store",
            headers: { Range: `bytes=${record.receivedBytes}-` },
            signal: controller.signal,
          });
        } catch (e: any) {
          if (record.userPaused || e?.name === "AbortError") {
            record.status = "paused";
            await this.save(record);
            return;
          }
          await this.handleError(record, new ApiError(0, "NETWORK", "Connection lost."));
          return;
        }

        if (res.status === 410 || res.status === 403 || res.status === 401) {
          // Expired download URL (or a session change). Get a fresh URL and continue from the same byte.
          const body = await res.json().catch(() => null);
          if (res.status === 401 || body?.error === "SUBSCRIPTION_EXPIRED") {
            await this.handleError(record, new ApiError(res.status, body?.error || "UNAUTHENTICATED", body?.message || "Access denied."));
            return;
          }
          if (res.status === 403) {
            await this.handleError(record, new ApiError(403, body?.error || "FORBIDDEN", body?.message || "Access denied."));
            return;
          }
          // 410 URL_EXPIRED: refresh the URL and retry the same range.
          await sleep(100);
          noProgressRounds++;
          if (noProgressRounds > 8) {
            await this.handleError(record, new ApiError(410, "URL_EXPIRED", "Download link kept expiring. Tap Resume to try again."));
            return;
          }
          continue;
        }
        if (res.status === 404) {
          await this.handleError(record, new ApiError(404, "MISSING_FILE", "The lecture file is missing on the server."));
          return;
        }
        if (res.status === 416) {
          // Range not satisfiable: if the server file is smaller or different, treat as error.
          await this.handleError(record, new ApiError(416, "MISSING_FILE", "The download could not be resumed. Delete it and download again."));
          return;
        }
        if (!res.ok && res.status !== 206 && res.status !== 200) {
          await this.handleError(record, new ApiError(res.status, "ERROR", `Download failed (${res.status}).`));
          return;
        }
        if (!res.body) {
          await this.handleError(record, new ApiError(500, "ERROR", "The server sent no data."));
          return;
        }

        const andBefore = record.receivedBytes;
        const reader = res.body.getReader();
        const key = await getDeviceKey();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            const room = record.totalBytes - record.receivedBytes;
            if (room <= 0) continue;
            const plain = value.byteLength > room ? value.subarray(0, room) : value;
            const chunk = await encryptChunk(key, plain);
            const index = record.chunkCount;
            await idbPut("chunks", chunk, `${record.id}:${index}`);
            record.chunkCount = index + 1;
            record.receivedBytes += plain.byteLength;
            addUsage(record.userId, record.lectureId, plain.byteLength);
            await this.save(record);
          }
        } catch (e: any) {
          if (record.userPaused || e?.name === "AbortError") {
            record.status = "paused";
            await this.save(record);
            return;
          }
          await this.handleError(record, new ApiError(0, "NETWORK", "Connection lost during download."));
          return;
        }

        if (record.receivedBytes === andBefore) {
          noProgressRounds++;
          if (noProgressRounds > 3) {
            await this.handleError(record, new ApiError(0, "NETWORK", "Download made no progress. Tap Resume to try again."));
            return;
          }
          await sleep(400);
        } else {
          noProgressRounds = 0;
        }
      }

      // Complete
      record.status = "complete";
      record.completedAt = Date.now();
      record.error = undefined;
      const settings = getSettings();
      const cached = getCachedUser();
      record.offlineUntil = computeOfflineUntil(Date.now(), settings.offlineDays, cached?.subscription?.expiresAt);
      await this.save(record);
    } finally {
      this.controllers.delete(record.id);
      this.active.delete(record.id);
      this.emitNow();
    }
  }

  private async handleError(record: DownloadRecord, e: unknown) {
    const err = e instanceof ApiError ? e : new ApiError(0, "ERROR", "Download failed.");
    if (err.code === "SUBSCRIPTION_EXPIRED") {
      record.status = "error";
      record.userPaused = true;
      record.error = "Your subscription has expired. Renew it to finish this download.";
    } else if (err.code === "UNAUTHENTICATED") {
      record.status = "error";
      record.userPaused = true;
      record.error = "Your session has expired. Log in again to continue.";
    } else if (err.code === "MISSING_FILE" || err.code === "NOT_FOUND") {
      record.status = "error";
      record.userPaused = true;
      record.error = "The lecture file is missing on the server.";
    } else if (err.code === "NETWORK") {
      record.status = "paused";
      record.userPaused = false;
      record.error = NETWORK_WAIT_MESSAGE;
    } else {
      record.status = "error";
      record.userPaused = true;
      record.error = err.message;
    }
    await this.save(record);
  }

  // Decrypts all chunks into a Blob in memory for offline playback. Nothing is written to disk in plain form.
  async getPlayableBlob(record: DownloadRecord): Promise<Blob> {
    if (record.status !== "complete" || record.receivedBytes < record.totalBytes || record.chunkCount === 0) {
      throw new ApiError(404, "MISSING_FILE", "This download is incomplete. Resume it to finish.");
    }
    const key = await getExistingDeviceKey();
    if (!key) {
      throw new ApiError(403, "DECRYPT_FAILED", "Downloaded content can no longer be decrypted on this device.");
    }
    const parts: BlobPart[] = [];
    for (let i = 0; i < record.chunkCount; i++) {
      const chunk = await idbGet<{ data: ArrayBuffer; iv: Uint8Array; length: number }>("chunks", `${record.id}:${i}`);
      if (!chunk) {
        throw new ApiError(404, "MISSING_FILE", "Downloaded data is missing or damaged. Delete it and download again.");
      }
      try {
        parts.push(await decryptChunk(key, chunk.data, chunk.iv));
      } catch {
        throw new ApiError(403, "DECRYPT_FAILED", "Downloaded data is damaged. Delete it and download again.");
      }
    }
    return new Blob(parts, { type: "video/mp4" });
  }
}

export const downloads = new DownloadManager();

export function refreshCachedSubscription(user: { subscription?: { expiresAt: number } } | null) {
  const cached = getCachedUser();
  if (cached && user) cacheUser({ ...cached, subscription: { ...cached.subscription, expiresAt: user.subscription?.expiresAt ?? cached.subscription.expiresAt } });
}
