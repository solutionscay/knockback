/**
 * Stage 2 of the bot brain (#218): the needs layer. The plan decides what a fighter tries to do; only Survive
 * outranks it, briefly; pressure works inside the plan's stance; a strict plan never freezes its fighter.
 *
 * Generated rounds and hand-built flat levels. No real time, no network, no provider.
 */
import { expect, test } from "bun:test";
import { exampleSouls, Fight, Grid, initPhysics, Mat, Match, resolveRuleset, type LevelDef, type Strategy } from "../src/sim";
import { Brain, reactionTicks } from "../src/sim/brain";
import { CLASSIC, validateRuleset } from "../src/sim/ruleset";
import { DumbDetector } from "../src/stats/dumb";
import { seatOrder } from "../scripts/batch-options";

await initPhysics();

const B = CLASSIC.tactics.brain;
const plan = (over: Partial<Strategy> = {}): Strategy => ({ target: "nearest", stance: "rush", weapons: [], line: "", ...over });

/** A flat bedrock floor (feet at y 0) from -30 to 30. */
function flat(spawns = [-12, -4, 4, 12]): LevelDef {
  const minX = -30, width = 60;
  const grid = new Grid(width * 2, 40, minX, -5);
  grid.fillRect(grid.cx(minX), grid.cy(-5), grid.cx(minX + width - 0.01), grid.cy(-0.01), Mat.Bedrock);
  return {
    seed: 0, attempt: 0, theme: "warehouse", name: "test", width, minX, maxX: minX + width, grid, props: [],
    spawns: spawns.map((x) => ({ x, y: 0 })), pits: [], zoneCenter: 0, platforms: 0, towers: 0, bridges: 0,
  };
}

test("the stance played is the plan's, always: sudden death, the duel and a calm spell raise pressure instead", () => {
  const stances = ["cover", "hold", "overwatch", "distance", "flank", "item", "rush"] as const;
  for (const stance of stances) {
    const f = new Fight(7, [0, 1, 2, 3].map(() => plan({ stance })), { level: flat() });
    const sim = f.sim;
    const c = f.controllers[0]!;
    for (let i = 0; i < 30; i++) f.step();
    expect(c.stanceNow(sim)).toBe(stance);
    // two left, then sudden death: the stance stays, the pressure is what moves
    sim.fighters[2]!.alive = sim.fighters[3]!.alive = false;
    const before = c.pressure(sim);
    sim.suddenDeath = sim.tick;
    for (let i = 0; i < 30 && !f.over; i++) f.step();
    expect(c.stanceNow(sim)).toBe(stance);
    if (!f.over) expect(c.pressure(sim)).toBeGreaterThanOrEqual(before);
  }
});

test("pressure rises from 0 to 1 over the ramps; a hit drops a calm spell's pressure, not the endgame's", () => {
  const brain = new Brain(0, 1, B.reaction.base);
  const f = new Fight(7, [0, 1, 2, 3].map(() => plan({ stance: "cover" })), { level: flat() });
  const sim = f.sim;
  expect(brain.pressure(sim, "cover", 0, 0).p).toBe(0);
  // a calm spell: nobody hurt for the stance's calm time, then the ramp; the last rule waits pressAfter more
  sim.tick = 10_000;
  const calm = brain.pressure(sim, "cover", -1e9, -1e9);
  expect(calm.p).toBe(1);
  expect(calm.full).toBeGreaterThan(B.pressure.pressAfter);
  expect(brain.pressure(sim, "cover", sim.tick, -1e9).p).toBe(0);
  // a rusher has no calm spell to answer
  expect(brain.pressure(sim, "rush", -1e9, -1e9).p).toBe(0);
  // sudden death: half way up the ramp, then full; a hit does not drop it
  sim.suddenDeath = sim.tick;
  sim.tick += B.pressure.suddenRamp / 2;
  const half = brain.pressure(sim, "cover", sim.tick, sim.tick);
  expect(half.p).toBeGreaterThan(0.4);
  expect(half.p).toBeLessThan(0.6);
  expect(half.full).toBe(0);
  sim.tick += B.pressure.suddenRamp;
  expect(brain.pressure(sim, "cover", sim.tick, sim.tick).p).toBe(1);
});

test("reaction delay: the soul's temperament sets it (0.15 to 0.4 s), with a seeded jitter that replays", () => {
  expect(reactionTicks(CLASSIC, "nervous")).toBe(9);
  expect(reactionTicks(CLASSIC, "calm")).toBe(13);
  expect(reactionTicks(CLASSIC, "confident")).toBe(18);
  expect(reactionTicks(CLASSIC, "cocky")).toBe(24);
  expect(reactionTicks(CLASSIC, undefined)).toBe(B.reaction.base);
  const noticed = (seed: number) => {
    const f = new Fight(seed, [0, 1, 2, 3].map(() => plan({ stance: "hold" })), { level: flat(), reaction: [24, 24, 24, 24] });
    const sim = f.sim;
    sim.zoneEnabled = false;
    for (let i = 0; i < 30; i++) f.step();
    const me = sim.fighters[0]!;
    const start = sim.tick;
    for (let t = 0; t < 120; t++) {
      me.burning = 200;
      f.step();
      if (f.controllers[0]!.brain.threat?.kind === "fire") return sim.tick - start;
    }
    return -1;
  };
  const a = noticed(5);
  expect(a).toBeGreaterThanOrEqual(24 - B.reaction.jitter);
  expect(a).toBeLessThanOrEqual(24 + B.reaction.jitter + B.decideTicks + 1);
  expect(noticed(5)).toBe(a);
});

test("Survive: a fighter outside the zone comes back in, whatever its plan says, and says so", () => {
  for (const stance of ["hold", "cover", "overwatch"] as const) {
    const f = new Fight(3, [0, 1, 2, 3].map(() => plan({ stance })), { level: flat([-26, -4, 4, 12]) });
    const sim = f.sim;
    for (const it of sim.items()) sim.entityStore.remove(it);
    for (let i = 0; i < 10; i++) f.step();
    // the zone has closed to -15..15: fighter 0 (at -26) is outside
    sim.zone.lo = -15;
    sim.zone.hi = 15;
    const me = sim.fighters[0]!;
    let said = false, outside = 0;
    for (let t = 0; t < 300 && me.alive; t++) {
      sim.zone.lo = -15;
      sim.zone.hi = 15;
      f.step();
      if (me.outsideZone) outside++;
      const th = f.controllers[0]!.brain.thought;
      if (th.need === "Survive" && /zone/.test(th.reason)) said = true;
      if (sim.pos(me).x > -14) break;
    }
    // (the zone also pushes: back in before the reaction delay is over, there was nothing to say)
    const noticed = said || outside <= B.reaction.base + B.reaction.jitter + B.decideTicks;
    expect({ stance, alive: me.alive, in: sim.pos(me).x > -15, noticed }).toEqual({ stance, alive: true, in: true, noticed: true });
  }
});

test("a strict plan never freezes its fighter: a hider with no weapon wanted keeps moving, and stays a hider", () => {
  const base = validateRuleset({ arena: { enabledThemes: ["warehouse"] }, round: { maxRounds: 1, winsToTake: 1 } });
  const m = new Match(5, { souls: exampleSouls(), ruleset: base });
  m.prepareRound();
  const f = m.fight!;
  const sim = f.sim;
  const c = f.controllers[1]!;
  c.setStrategy(plan({ stance: "cover", retaliate: "ignore", weapons: [] }), sim);
  const me = sim.fighters[1]!;
  let still = 0, longest = 0, last = sim.pos(me).x;
  while (!m.step() && sim.tick < 1800 && me.alive) {
    expect(c.stanceNow(sim)).toBe("cover");
    if (sim.tick % 30 === 0) {
      const x = sim.pos(me).x;
      still = Math.abs(x - last) < 0.3 && me.stun === 0 ? still + 1 : 0;
      longest = Math.max(longest, still);
      last = x;
    }
  }
  // never more than 4 s on one spot
  expect(longest).toBeLessThan(8);
}, 30_000);

test("a jump that goes nowhere fails its goal: no hopping in place (warehouse seed 72, the review's worst case)", () => {
  const base = validateRuleset({ arena: { enabledThemes: ["warehouse"] }, round: { maxRounds: 1, winsToTake: 1 } });
  const souls = exampleSouls();
  const m = new Match(72, { souls: seatOrder(72).map((i) => souls[i]!), ruleset: base });
  m.prepareRound();
  const det = new DumbDetector(m.fight!);
  m.onEvent = (e) => det.event(e);
  while (!m.step()) det.tick();
  // before: fighter 1 hopped at the step at x = -25 from 5.3 s to 8.8 s and from 15.6 s to 18.2 s
  const hops = det.finish().episodes.filter((e) => e.cat === "hop");
  expect(hops.reduce((a, e) => a + (e.end - e.start), 0)).toBeLessThan(60);
}, 30_000);
