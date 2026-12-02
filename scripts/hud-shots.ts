/**
 * Stills of the in-round HUD (#204) from the real viewer, for before/after comparisons: a round card, the round in
 * full swing, the DETAILS layer open, each knockout. Needs a dev server (bun run dev); the browser draws on the CPU
 * (SwiftShader) unless KB_TEASER_GPU says otherwise.
 *
 *   bun scripts/hud-shots.ts <outdir> [--url http://localhost:5173] [--seed 42] [--record /records/x.json] [--size 1920x1080] [--only round]
 *
 * The same seed against two servers (main and a branch) gives the same match, so the stills line up.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launchViewerBrowser } from "./viewer-browser";

const args = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] ?? def) : def;
};
const out = args[0] && !args[0].startsWith("--") ? args[0] : "out/hud-shots";
const url = opt("url", "http://localhost:5173");
const seed = opt("seed", "42");
const record = opt("record", "");
const only = opt("only", "");
const [w, h] = opt("size", "1920x1080").split("x").map(Number) as [number, number];
mkdirSync(out, { recursive: true });

type Kb = { advance(dt: number, n?: number, draw?: boolean): void; settle(): Promise<boolean>; state(): { beat: string; tick: number; alive: boolean[]; finished: boolean; round: number } };
const browser = await launchViewerBrowser();
const page = await browser.newPage({ viewport: { width: w, height: h } });
const errs: string[] = [];
page.on("pageerror", (e) => errs.push(e.message));
await page.goto(`${url}/?${record ? `record=${encodeURIComponent(record)}` : `seed=${seed}`}&capture&sounds=off`);
await page.waitForFunction(() => (window as unknown as { __kb?: { ready: boolean } }).__kb?.ready, null, { timeout: 60000 });
const adv = (frames: number) =>
  page.evaluate(async (n) => {
    const kb = (window as unknown as { __kb: Kb }).__kb;
    kb.advance(1 / 60, n);
    await kb.settle();
    return kb.state();
  }, frames);
const tag = record ? "rec" : `seed${seed}`;
const shot = async (name: string) => {
  await page.screenshot({ path: join(out, `${tag}-${name}.png`) });
  console.log(`${tag}-${name}.png`);
};
const want = (name: string) => !only || only === name;

const got = new Set<string>();
let alive = 4;
let kos = 0;
for (let i = 0; i < 6000; i++) {
  const s = await adv(6);
  const n = s.alive.filter(Boolean).length;
  if (s.beat === "dialogue" && !got.has("card") && want("card")) {
    await adv(110);
    await shot("card");
    got.add("card");
  }
  if (s.beat === "fight" && s.round === 1 && s.tick >= 540 && n === 4 && !got.has("round")) {
    if (want("round")) await shot("round");
    got.add("round");
    if (want("details")) {
      // key D: the DETAILS layer, for the second fighter; again to close it
      await page.keyboard.press("d");
      await page.keyboard.press("ArrowRight");
      await adv(1);
      await shot("details");
      await page.keyboard.press("d");
    }
    if (only === "round") break;
  }
  if ((s.beat === "fight" || s.beat === "roundEnd") && n < alive && want("ko")) {
    // a knockout: the plate is up, the fight in slow motion
    await adv(16);
    await shot(`ko-${++kos}${n === 1 ? "-final" : ""}`);
  }
  alive = s.beat === "fight" || s.beat === "roundEnd" ? n : 4;
  if (s.beat === "roundEnd" && !got.has("round-end") && want("round-end")) {
    await adv(60);
    await shot("round-end");
    got.add("round-end");
    break;
  }
  if (s.finished) break;
}
await browser.close();
if (errs.length) {
  console.error(`viewer errors: ${errs.join(" | ")}`);
  process.exit(1);
}
