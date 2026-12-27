/**
 * Turns the recording into the file to upload: `npm run video:finish -w web`.
 *
 * Fast-forwards each wait for the ledger, with "Fast-forward" written on the screen while it
 * lasts, encodes H.264 at 30 frames a second, and times the captions to match. Writes
 * corridor-demo.mp4, captions.srt and voiceover.md next to the recording.
 *
 * Needs an ffmpeg with libx264: on the PATH, or named by FFMPEG. Playwright's own cannot.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const results = new URL("../test-results/", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");
const dir =
  process.argv[2] ??
  readdirSync(results)
    .map((d) => join(results, d))
    .filter((d) => existsSync(join(d, "gaps.json")))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
if (!dir) throw new Error("No recording found. Run `npm run video -w web` first.");

const ffmpeg = process.env.FFMPEG ?? "ffmpeg";
const font = process.env.FONT ?? "C:/Windows/Fonts/segoeuib.ttf";
const webm = join(dir, "video.webm");

/**
 * The recording starts a moment before the script's clock, on a blank page. The first card is
 * dark, and it went up just before the first caption, so the first dark frame lines the two up.
 */
const dark = spawnSync(
  ffmpeg,
  ["-t", "15", "-i", webm, "-vf", "blackdetect=d=0.3:pix_th=0.12", "-an", "-f", "null", "-"],
  { encoding: "utf8" },
).stderr.match(/black_start:([\d.]+)/);
const lead = dark ? Number(dark[1]) * 1000 : 0;

type Span = { start: number; end: number };
const read = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));
const raw: (Span & { text: string })[] = read("cues.json");
const offset = lead - (raw[0]?.start ?? 0);
const cues = raw.map((c) => ({ ...c, start: c.start + offset, end: c.end + offset }));
const gaps = (read("gaps.json") as Span[]).map((g) => ({
  start: g.start + offset,
  end: g.end + offset,
}));

/** Each wait plays at least six times faster, and in three seconds at most. */
const spans: { from: number; to: number; speed: number }[] = [];
// The video starts with the first card, not the blank page before it.
let at = lead;
for (const g of gaps.sort((a, b) => a.start - b.start)) {
  if (g.start <= at) continue;
  spans.push({ from: at, to: g.start, speed: 1 });
  spans.push({ from: g.start, to: g.end, speed: Math.max(6, (g.end - g.start) / 3000) });
  at = g.end;
}
spans.push({ from: at, to: Number.POSITIVE_INFINITY, speed: 1 });

/** Where a moment of the recording ends up in the finished video. */
const place = (t: number) =>
  spans.reduce((out, s) => (t <= s.from ? out : out + (Math.min(t, s.to) - s.from) / s.speed), 0);

// One pass: each frame is moved to its new time, and the fps filter drops the extra frames.
const sec = (ms: number) => (ms / 1000).toFixed(3);
const retime = spans.reduceRight((rest, s) => {
  const here = `${sec(place(s.from))}+(T-${sec(s.from)})/${s.speed.toFixed(3)}`;
  return Number.isFinite(s.to) ? `if(lt(T,${sec(s.to)}),${here},${rest})` : here;
}, "");
const shown = spans
  .filter((s) => s.speed !== 1)
  .map((s) => `between(t,${sec(place(s.from))},${sec(place(s.to))})`)
  .join("+");
const label =
  existsSync(font) && shown
    ? `,drawtext=fontfile='${font.replace(":", "\\:")}':text='Fast-forward':x=w-tw-60:y=50:fontsize=34:fontcolor=white:box=1:boxcolor=0x6e56cf@0.9:boxborderw=16:enable='${shown}'`
    : "";
const graph = `[0:v]trim=start=${sec(lead)},setpts='(${retime})/TB',fps=30${label},format=yuv420p[out]`;
writeFileSync(join(dir, "graph.txt"), graph);

const mp4 = join(dir, "corridor-demo.mp4");
execFileSync(
  ffmpeg,
  [
    "-y",
    "-loglevel",
    "error",
    "-i",
    webm,
    "-filter_complex_script",
    join(dir, "graph.txt"),
    "-map",
    "[out]",
    "-c:v",
    "libx264",
    "-preset",
    "slow",
    "-crf",
    "18",
    "-movflags",
    "+faststart",
    mp4,
  ],
  { stdio: "inherit" },
);

const stamp = (ms: number, sep: string) => {
  const t = Math.max(0, Math.round(ms));
  const [h, m, s] = [t / 3_600_000, (t / 60_000) % 60, (t / 1000) % 60].map(Math.floor);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(t % 1000, 3)}`;
};
const timed = cues.map((c) => ({ ...c, start: place(c.start), end: place(c.end) }));
writeFileSync(
  join(dir, "captions.srt"),
  timed
    .map((c, i) => `${i + 1}\n${stamp(c.start, ",")} --> ${stamp(c.end, ",")}\n${c.text}\n`)
    .join("\n"),
);
writeFileSync(
  join(dir, "voiceover.md"),
  `# Voiceover\n\nRead each line when the video reaches its time. The captions in the video show the same words.\n\n${timed
    .map((c) => `- **${stamp(c.start, ".").slice(3, 8)}** ${c.text}`)
    .join("\n")}\n`,
);
console.log(`${mp4}\n${gaps.length} waits fast-forwarded`);
