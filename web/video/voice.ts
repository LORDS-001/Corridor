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

/** Starts each line with its caption; speeds it up, by a quarter at most, to end before the next. */
const parts = cues.map((cue, i) => {
  const room = (cues[i + 1]?.start ?? total) - cue.start - 150;
  const said = length(clips[i]);
  const tempo = Math.min(1.25, Math.max(1, said / room));
  if (said / tempo > room + 50)
    console.log(`runs ${Math.round(said / tempo - room)} ms long: ${cue.text}`);
  return `[${i + 1}:a]atempo=${tempo.toFixed(3)},adelay=${cue.start}|${cue.start}[a${i}]`;
});
const graph = [
  ...parts,
  `${cues.map((_, i) => `[a${i}]`).join("")}amix=inputs=${cues.length}:normalize=0,volume=1.0[voice]`,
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
    "0:v",
    "-map",
    "[voice]",
    "-c:v",
    "copy",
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
console.log(out);
