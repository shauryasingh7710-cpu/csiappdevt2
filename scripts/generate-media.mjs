// Generates the demo lecture media for VITWallah.
// All content here is original and produced by this script, so the project has full rights to it.
// Requirements: ffmpeg (with libx264 + aac) and openssl on PATH.
// Output:
//   server/media/downloads/<lectureId>/<quality>.mp4   (plain source used only by the authorised download endpoint)
//   server/media/hls/<lectureId>/<quality>/index.m3u8  (AES-128 encrypted HLS for streaming)
//   server/keys/<lectureId>.key                         (AES-128 content key, never shipped to the browser directly)
//   server/media/catalog.json                           (lecture metadata + real file sizes)

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync, statSync, rmSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mediaDir = join(root, "server/media");
const hlsDir = join(mediaDir, "hls");
const dlDir = join(mediaDir, "downloads");
const keyDir = join(root, "server/keys");

const FONT_BOLD = "/System/Library/Fonts/Supplemental/Arial Bold.ttf";
const FONT = "/System/Library/Fonts/Supplemental/Arial.ttf";

const QUALITY_PRESETS = {
  720: { width: 1280, height: 720, videoKbps: 520, audioKbps: 64, crf: 29 },
  480: { width: 854, height: 480, videoKbps: 280, audioKbps: 48, crf: 30 },
  360: { width: 640, height: 360, videoKbps: 170, audioKbps: 40, crf: 31 },
  240: { width: 426, height: 240, videoKbps: 90, audioKbps: 32, crf: 33 },
};
// The long lecture is encoded with low bitrates so the demo repo stays small.
const LONG_PRESETS = {
  480: { width: 854, height: 480, videoKbps: 95, audioKbps: 24, crf: 34 },
  240: { width: 426, height: 240, videoKbps: 48, audioKbps: 16, crf: 36 },
};

export const LECTURES = [
  {
    id: "arrays-big-o",
    title: "Arrays and Big-O Notation",
    subject: "Data Structures",
    instructor: "Prof. A. Mehta",
    description: "How arrays are laid out in memory, and how to reason about time and space complexity.",
    durationSec: 240,
    color: "0x1e3a8a",
    qualities: [720, 480, 360, 240],
  },
  {
    id: "laws-of-motion",
    title: "Laws of Motion",
    subject: "Physics",
    instructor: "Dr. R. Iyer",
    description: "Newton's three laws, inertia and free-body diagrams with worked examples.",
    durationSec: 210,
    color: "0x7c2d12",
    qualities: [480, 240],
  },
  {
    id: "dbms-normalization",
    title: "Database Normalization",
    subject: "DBMS",
    instructor: "Prof. S. Nair",
    description: "Functional dependencies, 1NF to BCNF, and when to denormalize.",
    durationSec: 270,
    color: "0x14532d",
    qualities: [480, 240],
  },
  {
    id: "limits-continuity",
    title: "Limits and Continuity",
    subject: "Mathematics",
    instructor: "Dr. K. Rao",
    description: "Limits from both sides, standard results and continuity tests.",
    durationSec: 240,
    color: "0x581c87",
    qualities: [480, 240],
  },
  {
    id: "os-scheduling",
    title: "CPU Scheduling Algorithms",
    subject: "Operating Systems",
    instructor: "Prof. M. Das",
    description: "FCFS, SJF, round robin and priority scheduling with Gantt charts.",
    durationSec: 210,
    color: "0x0f766e",
    qualities: [480, 240],
  },
  {
    id: "full-mock-revision",
    title: "Full Mock Test: Complete Revision",
    subject: "Mock Test",
    instructor: "VITWallah Faculty",
    description: "A long revision session that covers every subject before the mock test.",
    durationSec: 1900,
    color: "0x312e81",
    qualities: [480, 240],
  },
];

function run(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: ["ignore", "inherit", "inherit"], ...opts });
}

function renderVariant(lecture, height, longMode) {
  const p = (longMode ? LONG_PRESETS : QUALITY_PRESETS)[height];
  const outDir = join(dlDir, lecture.id);
  mkdirSync(outDir, { recursive: true });
  const out = join(outDir, `${height}p.mp4`);
  const D = lecture.durationSec;
  const titleSize = Math.round(p.height * 0.085);
  const subSize = Math.round(p.height * 0.048);
  const timerSize = Math.round(p.height * 0.04);

  const filter = [
    `drawtext=fontfile=${FONT_BOLD}:text='${lecture.slideTitle}':fontcolor=white:fontsize=${titleSize}:x=(w-text_w)/2:y=h*0.34`,
    `drawtext=fontfile=${FONT}:text='${lecture.subject} - VITWallah demo lecture':fontcolor=0xc7d2fe:fontsize=${subSize}:x=(w-text_w)/2:y=h*0.34+${Math.round(titleSize * 1.5)}`,
    `drawtext=fontfile=${FONT}:text='%{pts\\:hms}':fontcolor=white@0.9:fontsize=${timerSize}:x=w-text_w-20:y=h-text_h-16`,
  ].join(",");

  run("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", `color=c=${lecture.color}:s=${p.width}x${p.height}:r=5:d=${D}`,
    "-f", "lavfi", "-i", `sine=frequency=330:sample_rate=44100:duration=${D}`,
    "-vf", filter,
    "-af", "volume=0.035,lowpass=f=600",
    "-t", String(D),
    "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-pix_fmt", "yuv420p",
    "-crf", String(p.crf), "-maxrate", `${p.videoKbps}k`, "-bufsize", `${p.videoKbps * 2}k`,
    "-c:a", "aac", "-b:a", `${p.audioKbps}k`, "-ac", "1",
    "-movflags", "+faststart",
    out,
  ]);
  return out;
}

function packageHls(lecture, height, mp4) {
  const keyFile = join(keyDir, `${lecture.id}.key`);
  const outDir = join(hlsDir, lecture.id, `${height}p`);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  // ffmpeg opens the key URI itself while packaging, so run it from a temp folder that holds key.bin.
  const workDir = join(root, ".hls-tmp");
  mkdirSync(workDir, { recursive: true });
  copyFileSync(keyFile, join(workDir, "key.bin"));
  const keyInfo = join(workDir, "keyinfo.txt");
  // Line 1: key file, line 2: key URI written into the playlist (the server rewrites it to a signed URL), line 3: IV.
  const iv = "00000000000000000000000000000001";
  writeFileSync(keyInfo, `key.bin\nkey.bin\n${iv}\n`);
  run(
    "ffmpeg",
    [
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", mp4,
      "-c", "copy",
      "-hls_time", "6",
      "-hls_playlist_type", "vod",
      "-hls_key_info_file", keyInfo,
      "-hls_segment_filename", join(outDir, "seg_%05d.ts"),
      join(outDir, "index.m3u8"),
    ],
    { cwd: workDir }
  );
  rmSync(workDir, { recursive: true, force: true });
}

function main() {
  if (!existsSync(FONT) || !existsSync(FONT_BOLD)) {
    throw new Error("Arial fonts not found. Edit FONT paths in scripts/generate-media.mjs.");
  }
  mkdirSync(keyDir, { recursive: true });
  mkdirSync(hlsDir, { recursive: true });
  mkdirSync(dlDir, { recursive: true });

  const catalog = [];
  for (const lecture of LECTURES) {
    const longMode = lecture.durationSec > 1800;
    const keyFile = join(keyDir, `${lecture.id}.key`);
    if (!existsSync(keyFile)) {
      run("openssl", ["rand", "-out", keyFile, "16"]);
    }
    const variants = [];
    for (const q of lecture.qualities) {
      const p = (longMode ? LONG_PRESETS : QUALITY_PRESETS)[q];
      const mp4 = renderVariant({ ...lecture, slideTitle: lecture.slideTitle ?? lecture.title }, q, longMode);
      console.log(`[${lecture.id}] encoded ${q}p -> ${(statSync(mp4).size / 1048576).toFixed(2)} MB`);
      packageHls(lecture, q, mp4);
      variants.push({
        quality: `${q}p`,
        height: q,
        label: `${q}p`,
        width: p.width,
        videoKbps: p.videoKbps,
        audioKbps: p.audioKbps,
        sizeBytes: statSync(mp4).size,
      });
    }
    catalog.push({
      id: lecture.id,
      title: lecture.title,
      subject: lecture.subject,
      instructor: lecture.instructor,
      description: lecture.description,
      durationSec: lecture.durationSec,
      color: lecture.color,
      variants,
    });
    writeFileSync(join(mediaDir, "catalog.json"), JSON.stringify({ generatedAt: new Date().toISOString(), lectures: catalog }, null, 2));
    console.log(`[${lecture.id}] done`);
  }
  console.log("Media generation complete.");
}

main();
