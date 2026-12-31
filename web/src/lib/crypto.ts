// Encryption helpers. Downloads are encrypted at rest with AES-GCM using a non-extractable device key.
// The key is created in the browser, stored in IndexedDB as a CryptoKey object and can never be read out
// by page scripts. Deleting the key (on logout) makes every downloaded chunk permanently unreadable.
import { idbGet, idbPut } from "./db";

export interface EncryptedChunk {
  data: ArrayBuffer;
  iv: Uint8Array;
  length: number;
}

export async function getDeviceKey(): Promise<CryptoKey> {
  const existing = await idbGet<CryptoKey>("device", "deviceKey");
  if (existing) return existing;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await idbPut("device", key, "deviceKey");
  return key;
}

export async function getExistingDeviceKey(): Promise<CryptoKey | null> {
  const existing = await idbGet<CryptoKey>("device", "deviceKey");
  return existing || null;
}

export async function encryptChunk(key: CryptoKey, plain: Uint8Array): Promise<EncryptedChunk> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const copy = new Uint8Array(plain.byteLength);
  copy.set(plain);
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, copy.buffer);
  return { data: cipher, iv, length: plain.byteLength };
}

export async function decryptChunk(key: CryptoKey, data: ArrayBuffer, iv: Uint8Array): Promise<ArrayBuffer> {
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as unknown as BufferSource }, key, data);
}
