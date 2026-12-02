/**
 * Stage 1 of the bot brain (#218): senses, skill reports and the route cache. None of them changes what a bot does
 * (the golden hashes in determinism.test.ts and the engine stamp say so); these tests say what they report.
 */
import { expect, test } from "bun:test";
import { Fight, initPhysics } from "../src/sim";
import { SkillLog } from "../src/sim/skills";

await initPhysics();

test("the route cache answers the same search once while held, and searches again after", () => {
  const f = new Fight(1001);
  const { nav, grid } = f.sim;
  const me = f.sim.fighters[0]!;
  const x = f.sim.pos(me).x;
  for (let i = 0; i < 30; i++) f.step();
  const s = f.sim.fighters[0]!.surface;
  expect(s).toBeGreaterThanOrEqual(0);
  const free = f.sim.nav.fighterPlan(grid, s, x);
  expect(f.sim.nav.fighterPlan(grid, s, x)).not.toBe(free);
  f.sim.nav.hold();
  const held = f.sim.nav.fighterPlan(grid, s, x);
  expect(f.sim.nav.fighterPlan(grid, s, x)).toBe(held);
  expect(f.sim.nav.fighterPlan(grid, s, x, false)).not.toBe(held);
  expect(held).toEqual(free);
  f.sim.nav.release();
  expect(f.sim.nav.fighterPlan(grid, s, x)).not.toBe(held);
  expect(nav).toBe(f.sim.nav);
});

test("senses: the route, the rivals nearest first, the pickups cheapest first, and the threats", () => {
  const f = new Fight(1001);
  for (let i = 0; i < 60; i++) f.step();
  const sim = f.sim;
  const me = sim.fighters[1]!;
  const senses = f.controllers[1]!.senses;
  senses.begin(sim, me);
  const route = senses.route!;
  expect(route).toEqual(sim.nav.fighterPlan(sim.grid, me.surface, sim.pos(me).x));
  expect(senses.route).toBe(route);
  const rivals = senses.rivals;
  expect(rivals.map((r) => r.fighter.id).sort()).toEqual([0, 2, 3]);
  for (let i = 1; i < rivals.length; i++) expect(rivals[i]!.dist).toBeGreaterThanOrEqual(rivals[i - 1]!.dist);
  const picks = senses.pickups;
  expect(picks.length).toBe(sim.items().length);
  for (let i = 1; i < picks.length; i++) expect(picks[i]!.cost).toBeGreaterThanOrEqual(picks[i - 1]!.cost);
  expect(senses.weapons.every((p) => p.type !== "health")).toBe(true);
  expect(senses.threats.map((t) => t.kind)).toEqual([]);

  // on fire, and in a flame: both are threats, and each remembers when it started
  me.burning = 60;
  senses.noteHit(0, "flamethrower", sim.tick);
  sim.tick++;
  senses.begin(sim, me);
  expect(senses.threats.map((t) => t.kind)).toEqual(["flame", "fire"]);
  expect(senses.threats[0]!.by).toBe(0);
  const since = senses.threats[1]!.since;
  sim.tick++;
  senses.begin(sim, me);
  expect(senses.threats[1]!.since).toBe(since);
  me.burning = 0;
  sim.tick += 60;
  senses.begin(sim, me);
  expect(senses.threats.map((t) => t.kind)).toEqual([]);
  me.outsideZone = true;
  sim.tick++;
  senses.begin(sim, me);
  expect(senses.threats.map((t) => t.kind)).toEqual(["zone"]);
});

test("skills report running, done and failed; a failure is counted once however long it lasts", () => {
  const log = new SkillLog();
  log.set("goto", "running", "", 1);
  log.set("goto", "failed", "blocked: ledge", 2);
  log.set("goto", "running", "", 3);
  log.set("goto", "failed", "blocked: ledge", 3);
  log.set("goto", "failed", "blocked: ledge", 4);
  expect(log.failures).toEqual({ "goto: blocked: ledge": 1 });
  expect(log.failed("goto", 4)).toBe("blocked: ledge");
  expect(log.failed("goto", 5)).toBeNull();
  log.set("goto", "failed", "blocked: ledge", 10);
  expect(log.failures["goto: blocked: ledge"]).toBe(2);

  // in a real fight the go-to skill reports every tick it steers, and the fight leaves the route cache released
  const f = new Fight(1001);
  const states = new Set<string>();
  while (!f.step()) for (const c of f.controllers) if (c.skills.goto.tick >= 0) states.add(c.skills.goto.state);
  expect(states.has("running")).toBe(true);
  expect(states.has("done")).toBe(true);
  const failures = f.controllers.flatMap((c) => Object.keys(c.skills.failures));
  expect(failures.length).toBeGreaterThan(0);
  for (const k of failures) expect(k).toMatch(/^(goto|attack|escape): /);
  const sim = f.sim;
  const s = sim.fighters.find((x) => x.alive)!;
  expect(sim.nav.fighterPlan(sim.grid, Math.max(0, s.surface), 0)).not.toBe(sim.nav.fighterPlan(sim.grid, Math.max(0, s.surface), 0));
}, 30_000);
