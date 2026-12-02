/**
 * Short clips of dumb moments (#218), cut by the teaser's capture pipeline (the real viewer in video mode, each frame's
 * sound cues mixed offline): View all, game sound, a caption drawn by the viewer, and a yellow box on the fighter the
 * clip is about. A review tool: `bun scripts/dumb.ts report` lists the episodes to cut.
 *
 *   bun scripts/dumb-clips.ts clips.json --out <dir> [--workers 2] [--gpu swiftshader] [--work <dir>]
 *
 * clips.json: [{ "name": "01-unarmed", "theme": "beach", "seed": 2, "fighter": 1, "from": 26, "to": 35, "caption": "..." }]
 *   theme + seed: a house-bot round as `dumb.ts sims` plays it; or "record": "<file>" with "round" (1-based).
 *   from / to: fight seconds. Out: <name>.mp4 (1280x720, 60 fps, H.264 + AAC), <name>.jpg (the middle frame),
 *   contact-sheet.jpg and clips.md.
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { exampleSouls, initPhysics, Match, TICK_RATE, type MatchRecord } from "../src/sim";
import { CLASSIC, type Ruleset } from "../src/sim/ruleset";
import type { Theme } from "../src/sim/themes";
import { wavBytes } from "../src/viewer/audio/offline";
import { optionValue, seatOrder } from "./batch-options";
import { segmentSound, SR } from "./montage/audio";
import { cutFrames } from "./montage/cuts";
import { captureFrames, launch, scanTimeline, serveViewer } from "./teaser/capture";
import { ffmpeg } from "./teaser/media";
import { beatRanges, type Plan } from "./teaser/plan";
import { resolveGpu, webglRenderer } from "./viewer-browser";

interface Clip {
  name: string;
  theme?: Theme;
  seed?: number;
  record?: string;
  round?: number;
  fighter: number;
  from: number;
  to: number;
  caption: string;
}

const FPS = 60;
const SIZE = { w: 1280, h: 720 };
const argv = process.argv.slice(2);
const listFile = argv.find((a) => a.endsWith(".json") && argv[argv.indexOf(a) - 1] !== "--out");
const out = optionValue(argv, "--out");
if (!listFile || !out) {
  console.error("usage: bun scripts/dumb-clips.ts clips.json --out <dir> [--workers 2] [--gpu swiftshader] [--work <dir>]");
  process.exit(1);
}
const workers = Number(optionValue(argv, "--workers") ?? 2);
const gpu = resolveGpu(optionValue(argv, "--gpu"));
const work = join(optionValue(argv, "--work") ?? tmpdir(), `dumb-clips-${process.pid}`);
const clips = JSON.parse(readFileSync(listFile, "utf8")) as Clip[];
mkdirSync(out, { recursive: true });
mkdirSync(work, { recursive: true });
await initPhysics();

/** The match record of a clip, and where its fighter is at every tick of the clip's round. */
function source(c: Clip): { rec: MatchRecord; round: number; path: Map<number, { x: number; y: number }>; names: string[]; key: string } {
  let m: Match;
  let round = 1;
  let key: string;
  if (c.record) {
    const rec = JSON.parse(readFileSync(c.record, "utf8")) as MatchRecord;
    m = new Match(rec.seed, { recorded: rec });
    round = c.round ?? 1;
    key = `${resolve(c.record)}`;
  } else {
    const souls = exampleSouls();
    const ruleset: Ruleset = { ...CLASSIC, arena: { ...CLASSIC.arena, enabledThemes: [c.theme!] }, round: { ...CLASSIC.round, maxRounds: 1, winsToTake: 1 } };
    m = new Match(c.seed!, { souls: seatOrder(c.seed!).map((i) => souls[i]!), ruleset });
    key = `${c.theme}:${c.seed}`;
  }
  const path = new Map<number, { x: number; y: number }>();
  while (!m.over) {
    m.prepareRound();
    const sim = m.fight!.sim;
    while (!m.step()) {
      const f = sim.fighters[c.fighter]!;
      if (m.round === round && f.alive && !f.removed) path.set(sim.tick, sim.pos(f));
    }
    m.finishRound();
  }
  return { rec: m.record, round, path, names: m.names, key };
}

const browser = await launch(gpu);
console.log(`browser GPU: ${gpu} (WebGL: ${await webglRenderer(browser)})`);
const rows: string[] = [];
try {
  for (const c of clips) {
    const t0 = performance.now();
    const src = source(c);
    const server = serveViewer(JSON.stringify(src.rec));
    try {
      const tl = await scanTimeline(browser, server.url);
      const fight = beatRanges(tl).filter((b) => b.kind === "fight")[src.round - 1];
      if (!fight) throw new Error(`${c.name}: no fight ${src.round} in this match`);
      const cut = cutFrames(tl.ticks, fight, { from: Math.round(c.from * TICK_RATE), to: Math.round(c.to * TICK_RATE) });
      const frames: Plan["frames"] = [];
      for (let f = cut.from; f <= cut.to; f++) frames.push({ src: f, out: frames.length, caption: "start", tag: false });
      const plan: Plan = { segments: [], length: frames.length / FPS, fps: FPS, frames };
      const dir = join(work, c.name);
      const cap = await captureFrames(browser, server.url, plan, SIZE, workers, dir, `${src.names[c.fighter]}: ${c.caption}`);
      // the sound of these frames
      const snd = segmentSound(cap.cues, cut.from, cut.to, FPS);
      let peak = 0;
      for (const ch of [snd.left, snd.right]) for (const v of ch) peak = Math.max(peak, Math.abs(v));
      const wav = join(work, `${c.name}.wav`);
      writeFileSync(wav, wavBytes({ left: snd.left, right: snd.right, sampleRate: SR, played: 0, dropped: 0, peak }));
      // the box on the fighter: its screen place in every frame (the camera of each drawn frame, the sim's own path)
      const cmds: string[] = [];
      const BOX = 96;
      for (const fr of frames) {
        const v = cap.views.get(fr.src);
        const p = src.path.get(tl.ticks[fr.src - 1] ?? -1);
        const t = (fr.out / FPS).toFixed(4);
        if (!v || !p) {
          cmds.push(`${t} drawbox x -500;`);
          continue;
        }
        const sx = SIZE.w / 2 + (p.x - v.cx - v.shx) * v.s;
        const sy = SIZE.h / 2 - (p.y - v.cy - v.shy) * v.s;
        cmds.push(`${t} drawbox x ${Math.round(sx - BOX / 2)}, drawbox y ${Math.round(sy - BOX / 2)};`);
      }
      const cmdFile = join(work, `${c.name}.cmd`);
      writeFileSync(cmdFile, cmds.join("\n"));
      const mp4 = join(out, `${c.name}.mp4`);
      const enc = (vf: string[]) => ffmpeg(["-framerate", String(FPS), "-i", join(dir, "%06d.jpg"), "-i", wav, ...vf, "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-profile:v", "high", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-shortest", "-movflags", "+faststart", mp4]);
      let boxed = true;
      try {
        await enc(["-vf", `sendcmd=f='${cmdFile.replace(/'/g, "")}',drawbox=x=-500:y=-500:w=${BOX}:h=${BOX}:color=yellow@0.9:t=3`]);
      } catch (e) {
        boxed = false;
        console.log(`  (no box: ${(e as Error).message.split("\n")[0]})`);
        await enc([]);
      }
      await ffmpeg(["-ss", (plan.length / 2).toFixed(2), "-i", mp4, "-frames:v", "1", "-q:v", "3", join(out, `${c.name}.jpg`)]);
      rmSync(dir, { recursive: true, force: true });
      rows.push(`| ${c.name}.mp4 | ${src.key} | ${src.round} | ${c.from.toFixed(1)}-${c.to.toFixed(1)} s | ${src.names[c.fighter]} (seat ${c.fighter}) | ${c.caption} |`);
      console.log(`${c.name}: ${frames.length} frames, ${plan.length.toFixed(1)} s${boxed ? "" : ", no box"}, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
    } finally {
      server.stop();
    }
  }
} finally {
  await browser.close();
}
// the contact sheet: each clip's middle frame
const cols = Math.min(4, clips.length);
const list = join(work, "stills.txt");
writeFileSync(list, clips.map((c) => `file '${resolve(out, `${c.name}.jpg`)}'\nduration 1`).join("\n"));
await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-vf", `scale=640:-1,tile=${cols}x${Math.ceil(clips.length / cols)}:padding=6:color=black`, "-frames:v", "1", "-q:v", "3", join(out, "contact-sheet.jpg")]);
writeFileSync(join(out, "clips.md"), ["| clip | source | round | fight time | fighter (yellow box) | what it shows |", "|---|---|---:|---|---|---|", ...rows, ""].join("\n"));
copyFileSync(listFile, join(out, "clips.json"));
rmSync(work, { recursive: true, force: true });
console.log(`done: ${out}`);
