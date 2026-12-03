/**
 * The dumb-moments score (#218) is a measure, so it must be the same number every time: the detector reads only the
 * sim, a round scored twice gives the same counts, and scoring a round does not change it.
 */
import { expect, test } from "bun:test";
import { exampleSouls, initPhysics, Match } from "../src/sim";
import { CLASSIC, type Ruleset } from "../src/sim/ruleset";
import { DUMB_CATS, DumbDetector, STEP } from "../src/stats/dumb";

await initPhysics();
const ruleset: Ruleset = { ...CLASSIC, arena: { ...CLASSIC.arena, enabledThemes: ["warehouse"] }, round: { ...CLASSIC.round, maxRounds: 1, winsToTake: 1 } };

function play(watch: boolean) {
  const m = new Match(7, { souls: exampleSouls(), ruleset });
  m.prepareRound();
  const det = watch ? new DumbDetector(m.fight!) : null;
  m.onEvent = (e) => det?.event(e);
  while (!m.step()) det?.tick();
  return { hash: m.fight!.record.finalHash, round: det?.finish() ?? null };
}

test("the same round gives the same score, and scoring does not change the round", () => {
  const a = play(true), b = play(true), bare = play(false);
  expect(a.hash).toBe(bare.hash);
  expect(JSON.stringify(a.round)).toBe(JSON.stringify(b.round));
  const r = a.round!;
  for (const f of r.fighters) {
    expect(f.alive % STEP).toBe(0);
    expect(f.dumb).toBeLessThanOrEqual(f.alive);
    // the union is at least the largest category and at most their sum
    expect(f.dumb).toBeGreaterThanOrEqual(Math.max(...DUMB_CATS.map((c) => f.ticks[c])));
    expect(f.dumb).toBeLessThanOrEqual(DUMB_CATS.reduce((n, c) => n + f.ticks[c], 0));
  }
  for (const e of r.episodes) expect(e.end).toBeGreaterThanOrEqual(e.start);
}, 30_000);
