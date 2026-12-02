/**
 * Plan adherence (#218) is a measure: the same round gives the same numbers, measuring does not change the round, and
 * it reads the plan the fighter was given (a forced plan is judged as that plan).
 */
import { expect, test } from "bun:test";
import { exampleSouls, houseBrain, initPhysics, Match, type Brain } from "../src/sim";
import { CLASSIC, type Ruleset } from "../src/sim/ruleset";
import { ADH_PARTS, AdherenceDetector } from "../src/stats/adherence";
import { FORCED_PLANS } from "../scripts/dumb";

await initPhysics();
const ruleset: Ruleset = { ...CLASSIC, arena: { ...CLASSIC.arena, enabledThemes: ["warehouse"] }, round: { ...CLASSIC.round, maxRounds: 1, winsToTake: 1 } };

function play(watch: boolean, plan?: string) {
  const brains: Brain[] = [0, 1, 2, 3].map((seat) => (ctx) => {
    const d = houseBrain(ctx);
    return plan && seat === 1 ? { ...d, strategy: { ...FORCED_PLANS[plan]!(d.strategy, seat), line: d.strategy.line } } : d;
  });
  const m = new Match(7, { souls: exampleSouls(), ruleset, brains });
  m.prepareRound();
  const det = watch ? new AdherenceDetector(m.fight!) : null;
  m.onEvent = (e) => det?.event(e);
  while (!m.step()) det?.tick();
  return { hash: m.fight!.record.finalHash, rows: det?.finish() ?? null };
}

test("the same round gives the same adherence, and measuring does not change the round", () => {
  const a = play(true), b = play(true), bare = play(false);
  expect(a.hash).toBe(bare.hash);
  expect(JSON.stringify(a.rows)).toBe(JSON.stringify(b.rows));
  for (const f of a.rows!) {
    expect(f.sum).toBeGreaterThanOrEqual(0);
    expect(f.sum).toBeLessThanOrEqual(f.n);
    expect(f.n).toBeLessThanOrEqual(f.samples);
    for (const k of ADH_PARTS) expect(f.parts[k].ok).toBeLessThanOrEqual(f.parts[k].n);
    expect(f.cover + f.high).toBeLessThanOrEqual(2 * f.samples);
  }
}, 30_000);

test("a forced plan is judged as that plan", () => {
  const hide = play(true, "hide-only").rows![1]!;
  expect(hide.stance).toBe("cover");
  // no weapon list and no rules: nothing to judge there
  expect(hide.parts.weapons.n).toBe(0);
  expect(hide.parts.rules.n).toBe(0);
  expect(hide.parts.stance.n).toBeGreaterThan(0);
  const one = play(true, "one-weapon").rows![1]!;
  expect(Object.keys(FORCED_PLANS)).toContain("stance-hold");
  expect(one.samples).toBeGreaterThan(0);
}, 30_000);
