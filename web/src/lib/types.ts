export interface Variant {
  quality: string;
  height: number;
  label: string;
  width: number;
  videoKbps: number;
  audioKbps: number;
  sizeBytes: number;
}

export interface Lecture {
  id: string;
  title: string;
  subject: string;
  instructor: string;
  description: string;
  durationSec: number;
  color: string;
  variants: Variant[];
}

export interface Subscription {
  plan: string;
  startedAt: number;
  expiresAt: number;
  active: boolean;
}

export interface User {
  id: string;
  name: string;
  email: string;
  subscription: Subscription;
}

export interface ServerConfig {
  offlineDefaultDays: number;
  offlineMaxDays: number;
  downloadTokenTtlSec: number;
  playbackTokenGraceSec: number;
  serverTime: number;
}

export interface Settings {
  wifiOnly: boolean;
  dataSaver: boolean;
  dailyBudgetGb: number;
  offlineDays: number;
}
