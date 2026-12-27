/**
 * Gives the finished video a voice: `npm run video:voice -w web`, after `video:finish`.
 *
 * Reads each caption aloud with ElevenLabs, starts each line when its caption appears, and writes
 * corridor-demo-voiced.mp4 next to corridor-demo.mp4. A line that would run into the next one is
 * spoken a little faster. Each line is fetched once and kept in voice/, so running it again
 * costs nothing unless the words or the voice change.
 *
 * Needs an ElevenLabs key, in ELEVENLABS_API_KEY or in .corridor/elevenlabs-key (git-ignored),
 * and the same ffmpeg as video:finish. ELEVENLABS_VOICE picks another voice by its id.
 *
 * The whole video, picture and voice together, then plays SPEED times faster: 1.25 unless set.
 * captions-voiced.srt has the captions timed for it.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../../", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");
const results = join(root, "web", "test-results");
const dir =
  process.argv[2] ??
  readdirSync(results)
    .map((d) => join(results, d))
    .filter((d) => existsSync(join(d, "corridor-demo.mp4")))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
if (!dir) throw new Error("No finished video found. Run `npm run video:finish -w web` first.");

const keyFile = join(root, ".corridor", "elevenlabs-key");
const key =
  process.env.ELEVENLABS_API_KEY ??
  (existsSync(keyFile) ? readFileSync(keyFile, "utf8").trim() : undefined);
if (!key) throw new Error(`No ElevenLabs key: set ELEVENLABS_API_KEY or write it to ${keyFile}.`);

/** Sarah, one of ElevenLabs' own voices: an American woman, calm and confident. */
const voice = process.env.ELEVENLABS_VOICE ?? "EXAVITQu4vr4xnSDxMaL";
const model = process.env.ELEVENLABS_MODEL ?? "eleven_multilingual_v2";
const ffmpeg = process.env.FFMPEG ?? "ffmpeg";
const speed = Number(process.env.SPEED ?? 1.25);

const ms = (t: string) => {
  const [h, m, s] = t.replace(",", ".").split(":").map(Number);
  return Math.round(((h * 60 + m) * 60 + s) * 1000);
};
const cues = readFileSync(join(dir, "captions.srt"), "utf8")
  .trim()
  .split(/\r?\n\r?\n/)
  .map((block) => {
    const [, times, ...text] = block.split(/\r?\n/);
    const [start, end] = times.split(" --> ").map(ms);
    return { start, end, text: text.join(" ") };
  });

const length = (file: string) => {
  const out = spawnSync(ffmpeg, ["-i", file], { encoding: "utf8" }).stderr;
  const [, h, m, s] = out.match(/Duration: (\d+):(\d+):([\d.]+)/) ?? [];
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000;
};
const video = join(dir, "corridor-demo.mp4");
const total = length(video);

const cache = join(dir, "voice");
mkdirSync(cache, { recursive: true });
const clips: string[] = [];
for (const cue of cues) {
  const name = createHash("sha256").update(`${voice}\n${model}\n${cue.text}`).digest("hex");
  const file = join(cache, `${name.slice(0, 16)}.mp3`);
  if (!existsSync(file)) {
    const res = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`,
      {
        method: "POST",
        headers: { "xi-api-key": key, "content-type": "application/json" },
        body: JSON.stringify({
          text: cue.text,
          model_id: model,
          voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0.15 },
        }),
      },
    );
    if (!res.ok) throw new Error(`ElevenLabs said ${res.status}: ${await res.text()}`);
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    console.log(`spoken: ${cue.text.slice(0, 60)}`);
  }
  clips.push(file);
}

/**
 * Starts each line with its caption, or just after the line before if that one is still going.
 * A line is sped up by a tenth at most to end before the next caption; past that it runs on,
 * and the next line waits for it.
 */
let free = 0;
const parts = cues.map((cue, i) => {
  const start = Math.max(cue.start, free);
  const room = (cues[i + 1]?.start ?? total) - start - 150;
  const said = length(clips[i]);
  const tempo = Math.min(1.1, Math.max(1, said / room));
  free = start + said / tempo + 150;
  if (start > cue.start + 50)
    console.log(`starts ${Math.round(start - cue.start)} ms late: ${cue.text}`);
  return `[${i + 1}:a]atempo=${tempo.toFixed(3)},adelay=${Math.round(start)}|${Math.round(start)}[a${i}]`;
});
const graph = [
  ...parts,
  `${cues.map((_, i) => `[a${i}]`).join("")}amix=inputs=${cues.length}:normalize=0,atempo=${speed}[voice]`,
  `[0:v]setpts=PTS/${speed},fps=30[video]`,
].join(";\n");
writeFileSync(join(dir, "voice-graph.txt"), graph);

const out = join(dir, "corridor-demo-voiced.mp4");
execFileSync(
  ffmpeg,
  [
    "-y",
    "-loglevel",
    "error",
    "-i",
    video,
    ...clips.flatMap((c) => ["-i", c]),
    "-filter_complex_script",
    join(dir, "voice-graph.txt"),
    "-map",
    "[video]",
    "-map",
    "[voice]",
    "-c:v",
    "libx264",
    "-preset",
    "slow",
    "-crf",
    "18",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    out,
  ],
  { stdio: "inherit" },
);
const stamp = (t: number) => {
  const r = Math.round(t);
  const pad = (n: number, w = 2) => String(Math.floor(n)).padStart(w, "0");
  return `${pad(r / 3_600_000)}:${pad((r / 60_000) % 60)}:${pad((r / 1000) % 60)},${pad(r % 1000, 3)}`;
};
writeFileSync(
  join(dir, "captions-voiced.srt"),
  cues
    .map((c, i) => `${i + 1}\n${stamp(c.start / speed)} --> ${stamp(c.end / speed)}\n${c.text}\n`)
    .join("\n"),
);
console.log(`${out}\nplays ${speed} times faster: ${(total / speed / 1000).toFixed(1)} s`);
