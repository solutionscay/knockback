/**
 * Stills of the round card (#205) from the real viewer: the card before round 1, the card between rounds, and each
 * with its plan-and-rules panel open (key D). Needs a dev server (bun run dev); the browser draws on the CPU
 * (SwiftShader) unless KB_TEASER_GPU says otherwise.
 *
 *   bun scripts/card-shots.ts <outdir> [--url http://localhost:5173] [--seed 42] [--record /records/x.json] [--size 1920x1080] [--facts]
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
const out = args[0] && !args[0].startsWith("--") ? args[0] : "out/card-shots";
const url = opt("url", "http://localhost:5173");
const seed = opt("seed", "42");
const record = opt("record", "");
const facts = args.includes("--facts");
const [w, h] = opt("size", "1920x1080").split("x").map(Number) as [number, number];
mkdirSync(out, { recursive: true });

type Kb = { advance(dt: number, n?: number, draw?: boolean): void; settle(): Promise<boolean>; state(): { beat: string; beatIndex: number; finished: boolean; round: number; dialoguePhase: string } };
const browser = await launchViewerBrowser();
const page = await browser.newPage({ viewport: { width: w, height: h } });
const errs: string[] = [];
page.on("pageerror", (e) => errs.push(e.message));
await page.goto(`${url}/?${record ? `record=${encodeURIComponent(record)}` : `seed=${seed}`}&capture&sounds=off`);
await page.waitForFunction(() => (window as unknown as { __kb?: { ready: boolean } }).__kb?.ready, null, { timeout: 60000 });
const adv = (frames: number, draw = true) =>
  page.evaluate(
    async ([n, d]) => {
      const kb = (window as unknown as { __kb: Kb }).__kb;
      kb.advance(1 / 60, n as number, d as boolean);
      await kb.settle();
      return kb.state();
    },
    [frames, draw] as const,
  );
const tag = `${record ? "rec" : `seed${seed}`}${w === 1920 ? "" : `-${w}x${h}`}`;
const shot = async (name: string) => {
  await page.screenshot({ path: join(out, `${tag}-${name}.png`) });
  console.log(`${tag}-${name}.png`);
};

const got = new Set<string>();
let lastBeat = -1;
for (let i = 0; i < 20000 && got.size < 2; i++) {
  const s = await adv(6, false);
  if (s.finished) break;
  if (s.beat !== "dialogue" || s.beatIndex === lastBeat) continue;
  lastBeat = s.beatIndex;
  const name = s.dialoguePhase === "intro" ? "card-intro" : "card-between";
  if (got.has(name)) continue;
  got.add(name);
  // the line is typed out and the boot-up is over
  await adv(114);
  await shot(name);
  if (facts) {
    await page.keyboard.press("d");
    await adv(1);
    await shot(`${name}-facts`);
    await page.keyboard.press("d");
  }
}
if (errs.length) console.log("page errors:", errs);
await browser.close();
