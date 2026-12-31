import type { Lecture, ServerConfig, User } from "./types";

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
    });
  } catch {
    throw new ApiError(0, "NETWORK", "You appear to be offline.");
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    // non-JSON response
  }
  if (!res.ok) {
    throw new ApiError(res.status, data?.error || "ERROR", data?.message || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  login: (email: string, password: string) =>
    request<{ user: User; config: ServerConfig }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  me: () => request<{ user: User; config: ServerConfig }>("/api/me"),
  lectures: () => request<{ lectures: Lecture[]; subscriptionActive: boolean; serverTime: number }>("/api/lectures"),
  playbackToken: (lectureId: string, quality: string) =>
    request<{ token: string; expiresAt: number; playlistUrl: string; watermark: string }>(
      `/api/lectures/${encodeURIComponent(lectureId)}/playback-token`,
      { method: "POST", body: JSON.stringify({ quality }) }
    ),
  downloadToken: (lectureId: string, quality: string) =>
    request<{ token: string; expiresAt: number; url: string }>(
      `/api/lectures/${encodeURIComponent(lectureId)}/download-token`,
      { method: "POST", body: JSON.stringify({ quality }) }
    ),
};
