// VITWallah API server: auth, subscriptions, signed short-lived streaming/download tokens, HLS + MP4 delivery.
import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..", "..");
const MEDIA_DIR = path.join(ROOT, "server", "media");
const HLS_DIR = path.join(MEDIA_DIR, "hls");
const DL_DIR = path.join(MEDIA_DIR, "downloads");
const KEY_DIR = path.join(ROOT, "server", "keys");
const WEB_DIST = path.join(ROOT, "web", "dist");

const requestedPort = Number(process.env.VITWALLAH_PORT || process.env.PORT || 8790);
const PORT = Number.isFinite(requestedPort) && requestedPort > 0 ? requestedPort : 8790;
const HOST = process.env.HOST || "127.0.0.1";
const SECRET = process.env.SESSION_SECRET || "vitwallah-dev-secret-change-in-production";
const OFFLINE_VALIDITY_DAYS = Number(process.env.OFFLINE_VALIDITY_DAYS || 3);
const OFFLINE_MAX_DAYS = Number(process.env.OFFLINE_MAX_DAYS || 7);
const DOWNLOAD_TOKEN_TTL_SEC = Number(process.env.DOWNLOAD_TOKEN_TTL_SEC || 45);
const PLAYBACK_TOKEN_GRACE_SEC = Number(process.env.PLAYBACK_TOKEN_GRACE_SEC || 180);
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const DAY_MS = 1000 * 60 * 60 * 24;

// ---------------------------------------------------------------- data

const catalogPath = path.join(MEDIA_DIR, "catalog.json");
if (!fs.existsSync(catalogPath)) {
  console.error("server/media/catalog.json is missing. Run: npm run media");
  process.exit(1);
}
const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
const lectures = new Map(catalog.lectures.map((l) => [l.id, l]));

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 32).toString("hex");
}

function makeUser(id, name, email, password, plan, expiryDaysFromNow) {
  const salt = crypto.randomBytes(8).toString("hex");
  return {
    id,
    name,
    email,
    salt,
    passwordHash: hashPassword(password, salt),
    subscription: {
      plan,
      startedAt: Date.now() - 30 * DAY_MS,
      expiresAt: Math.round(Date.now() + expiryDaysFromNow * DAY_MS),
    },
  };
}

const users = [
  makeUser("u_aarav", "Aarav Sharma", "student@vitwallah.in", "vit12345", "JEE/NEET Crash Course", 45),
  makeUser("u_demo", "Demo Student", "demo@vitwallah.in", "vit12345", "Foundation Batch", 10),
  makeUser("u_riya", "Riya Verma", "expired@vitwallah.in", "vit12345", "JEE/NEET Crash Course", -2),
];

const sessions = new Map(); // sid -> { userId, expiresAt }

// ---------------------------------------------------------------- helpers

function signToken(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", SECRET).update(body).digest("base64url");
  return `${body}.${sig}`;
}

function verifyToken(token, expectedPurpose) {
  if (typeof token !== "string" || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const want = crypto.createHmac("sha256", SECRET).update(body).digest("base64url");
  const sigBuf = Buffer.from(sig || "");
  const wantBuf = Buffer.from(want);
  if (sigBuf.length !== wantBuf.length || !crypto.timingSafeEqual(sigBuf, wantBuf)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (payload.p !== expectedPurpose) return null;
  if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
  return payload;
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function subActive(user) {
  return Boolean(user && user.subscription && user.subscription.expiresAt > Date.now());
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    subscription: { ...user.subscription, active: subActive(user) },
  };
}

function getAuth(req) {
  const sid = parseCookies(req).vw_session;
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session) return null;
  if (session.expiresAt < Date.now()) {
    sessions.delete(sid);
    return null;
  }
  const user = users.find((u) => u.id === session.userId);
  if (!user) return null;
  return { sid, session, user };
}

function requireAuth(req, res, next) {
  const auth = getAuth(req);
  if (!auth) return res.status(401).json({ error: "UNAUTHENTICATED", message: "Please log in again." });
  req.auth = auth;
  next();
}

function requireActiveSubscription(req, res, next) {
  if (!subActive(req.auth.user)) {
    return res.status(403).json({
      error: "SUBSCRIPTION_EXPIRED",
      message: "Your subscription has expired. Renew it to continue.",
      expiresAt: req.auth.user.subscription.expiresAt,
    });
  }
  next();
}

function publicLecture(l) {
  return {
    id: l.id,
    title: l.title,
    subject: l.subject,
    instructor: l.instructor,
    description: l.description,
    durationSec: l.durationSec,
    color: l.color,
    variants: l.variants,
  };
}

function findVariant(lectureId, quality) {
  const lecture = lectures.get(lectureId);
  if (!lecture) return null;
  const variant = lecture.variants.find((v) => v.quality === quality);
  if (!variant) return null;
  return { lecture, variant };
}

// Validates a signed media token, the session cookie it is bound to, and the subscription.
function authorizeMedia(req, res, purpose) {
  const token = req.query[purpose === "stream" ? "st" : "dl"];
  const payload = verifyToken(String(token || ""), purpose === "stream" ? "stream" : "download");
  if (!payload) {
    res.status(410).json({ error: "URL_EXPIRED", message: "This media URL has expired." });
    return null;
  }
  const auth = getAuth(req);
  // The URL is bound to the session that requested it. A shared link has no matching cookie.
  if (!auth || auth.sid !== payload.sid || auth.user.id !== payload.uid) {
    res.status(403).json({ error: "FORBIDDEN", message: "This media URL is bound to another session." });
    return null;
  }
  if (!subActive(auth.user)) {
    res.status(403).json({ error: "SUBSCRIPTION_EXPIRED", message: "Your subscription has expired." });
    return null;
  }
  const ids = req.params.lid ? { lid: req.params.lid, q: req.params.q } : { lid: payload.lid, q: payload.q };
  if (ids.lid !== payload.lid || ids.q !== payload.q) {
    res.status(403).json({ error: "FORBIDDEN", message: "Token does not match this lecture." });
    return null;
  }
  return { payload, auth };
}

// ---------------------------------------------------------------- app

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "64kb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
  next();
});

app.get("/api/health", (req, res) => res.json({ ok: true, time: Date.now() }));

// ---- auth

app.post("/api/auth/login", (req, res) => {
  const { email, password } = req.body || {};
  const user = users.find((u) => u.email.toLowerCase() === String(email || "").trim().toLowerCase());
  const ok = user && hashPassword(String(password || ""), user.salt) === user.passwordHash;
  if (!ok) return res.status(401).json({ error: "BAD_CREDENTIALS", message: "Incorrect email or password." });
  const sid = crypto.randomBytes(24).toString("hex");
  sessions.set(sid, { userId: user.id, expiresAt: Date.now() + SESSION_TTL_MS });
  res.setHeader(
    "Set-Cookie",
    `vw_session=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${process.env.COOKIE_SECURE ? "; Secure" : ""}`
  );
  res.json({ user: publicUser(user), config: clientConfig() });
});

app.post("/api/auth/logout", (req, res) => {
  const sid = parseCookies(req).vw_session;
  if (sid) sessions.delete(sid);
  res.setHeader("Set-Cookie", "vw_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
  res.json({ ok: true });
});

function clientConfig() {
  return {
    offlineDefaultDays: OFFLINE_VALIDITY_DAYS,
    offlineMaxDays: OFFLINE_MAX_DAYS,
    downloadTokenTtlSec: DOWNLOAD_TOKEN_TTL_SEC,
    playbackTokenGraceSec: PLAYBACK_TOKEN_GRACE_SEC,
    serverTime: Date.now(),
  };
}

app.get("/api/me", requireAuth, (req, res) => {
  res.json({ user: publicUser(req.auth.user), config: clientConfig() });
});

// ---- catalog

app.get("/api/lectures", requireAuth, (req, res) => {
  res.json({
    lectures: catalog.lectures.map(publicLecture),
    subscriptionActive: subActive(req.auth.user),
    serverTime: Date.now(),
  });
});

app.get("/api/lectures/:id", requireAuth, (req, res) => {
  const lecture = lectures.get(req.params.id);
  if (!lecture) return res.status(404).json({ error: "NOT_FOUND", message: "Lecture not found." });
  res.json({ lecture: publicLecture(lecture), subscriptionActive: subActive(req.auth.user) });
});

// ---- streaming (encrypted HLS with short-lived session-bound tokens)

app.post("/api/lectures/:id/playback-token", requireAuth, requireActiveSubscription, (req, res) => {
  const { quality } = req.body || {};
  const found = findVariant(req.params.id, quality);
  if (!found) return res.status(404).json({ error: "NOT_FOUND", message: "Quality not found." });
  const ttlMs = (found.lecture.durationSec + PLAYBACK_TOKEN_GRACE_SEC) * 1000;
  const exp = Date.now() + ttlMs;
  const token = signToken({
    p: "stream",
    sid: req.auth.sid,
    uid: req.auth.user.id,
    lid: found.lecture.id,
    q: quality,
    exp,
  });
  res.json({
    token,
    expiresAt: exp,
    playlistUrl: `/api/stream/${found.lecture.id}/${quality}/index.m3u8?st=${encodeURIComponent(token)}`,
    watermark: req.auth.user.email,
  });
});

app.get("/api/stream/:lid/:q/:file", (req, res) => {
  const ctx = authorizeMedia(req, res, "stream");
  if (!ctx) return;
  const { lid, q, file } = req.params;
  const base = path.join(HLS_DIR, lid, q);
  if (file === "index.m3u8") {
    const playlistPath = path.join(base, "index.m3u8");
    if (!fs.existsSync(playlistPath)) return res.status(404).json({ error: "MISSING_FILE", message: "Lecture file is missing." });
    const token = String(req.query.st);
    let text = fs.readFileSync(playlistPath, "utf8");
    text = text.replace(
      /URI="key\.bin"/,
      `URI="/api/stream/${lid}/${q}/key?st=${encodeURIComponent(token)}"`
    );
    text = text
      .split("\n")
      .map((line) => {
        const t = line.trim();
        if (!t || t.startsWith("#")) return line;
        return `/api/stream/${lid}/${q}/${t}?st=${encodeURIComponent(token)}`;
      })
      .join("\n");
    res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
    return res.send(text);
  }
  if (file === "key") {
    const keyPath = path.join(KEY_DIR, `${lid}.key`);
    if (!fs.existsSync(keyPath)) return res.status(404).json({ error: "MISSING_FILE" });
    res.setHeader("Content-Type", "application/octet-stream");
    return res.send(fs.readFileSync(keyPath));
  }
  if (!/^seg_\d{5}\.ts$/.test(file)) return res.status(400).json({ error: "BAD_REQUEST" });
  const segPath = path.join(base, file);
  if (!fs.existsSync(segPath)) return res.status(404).json({ error: "MISSING_FILE", message: "Lecture segment is missing." });
  res.setHeader("Content-Type", "video/mp2t");
  fs.createReadStream(segPath).pipe(res);
});

// ---- downloads (short-lived signed URLs, Range + expiry recovery)

app.post("/api/lectures/:id/download-token", requireAuth, requireActiveSubscription, (req, res) => {
  const { quality } = req.body || {};
  const found = findVariant(req.params.id, quality);
  if (!found) return res.status(404).json({ error: "NOT_FOUND", message: "Quality not found." });
  if (!fs.existsSync(path.join(DL_DIR, found.lecture.id, `${quality}.mp4`))) {
    return res.status(404).json({ error: "MISSING_FILE", message: "Download file is missing on the server." });
  }
  const exp = Date.now() + DOWNLOAD_TOKEN_TTL_SEC * 1000;
  const token = signToken({
    p: "download",
    sid: req.auth.sid,
    uid: req.auth.user.id,
    lid: found.lecture.id,
    q: quality,
    exp,
  });
  res.json({
    token,
    expiresAt: exp,
    url: `/api/download/${found.lecture.id}/${quality}?dl=${encodeURIComponent(token)}`,
  });
});

app.get("/api/download/:lid/:q", (req, res) => {
  const ctx = authorizeMedia(req, res, "dl");
  if (!ctx) return;
  const filePath = path.join(DL_DIR, req.params.lid, `${req.params.q}.mp4`);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: "MISSING_FILE", message: "Lecture file is missing on the server." });
  }
  const stat = fs.statSync(filePath);
  const total = stat.size;
  res.setHeader("Content-Type", "video/mp4");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Disposition", `attachment; filename="${req.params.lid}-${req.params.q}.mp4"`);
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m) {
      res.setHeader("Content-Range", `bytes */${total}`);
      return res.status(416).end();
    }
    let start = m[1] === "" ? null : Number(m[1]);
    let end = m[2] === "" ? null : Number(m[2]);
    if (start === null && end === null) {
      res.setHeader("Content-Range", `bytes */${total}`);
      return res.status(416).end();
    }
    if (start === null) {
      // suffix range: last N bytes
      start = Math.max(0, total - end);
      end = total - 1;
    } else {
      end = end === null ? total - 1 : Math.min(end, total - 1);
    }
    if (start > end || start >= total) {
      res.setHeader("Content-Range", `bytes */${total}`);
      return res.status(416).end();
    }
    res.status(206);
    res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
    res.setHeader("Content-Length", String(end - start + 1));
    return fs.createReadStream(filePath, { start, end }).pipe(res);
  }
  res.setHeader("Content-Length", String(total));
  fs.createReadStream(filePath).pipe(res);
});

// ---- static web app (production build)

app.use("/api", (req, res) => res.status(404).json({ error: "NOT_FOUND" }));

if (fs.existsSync(path.join(WEB_DIST, "index.html"))) {
  app.use(express.static(WEB_DIST, { index: false, maxAge: "1h" }));
  app.get("*", (req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(WEB_DIST, "index.html"));
  });
} else {
  app.get("*", (req, res) => res.status(503).send("Web app is not built yet. Run: npm run build"));
}

app.listen(PORT, HOST, () => {
  console.log(`VITWallah server running at http://${HOST}:${PORT}`);
  console.log(`Demo logins: student@vitwallah.in / vit12345 (active), expired@vitwallah.in / vit12345 (expired)`);
});
