/**
 * Getting out of bad terrain (#100). A house bot standing in a pocket (a blast crater, a carved hole, a box under a
 * fallen ledge): the floor its plan can reach, in all, is under ESCAPE.trappedFloor meters (a crater's ragged walls are
 * one-cell steps the nav graph cannot use) for ESCAPE.confirmTicks. It then heads for the nearest open floor it cannot
 * reach (ESCAPE.lookUp meters above its feet at most): walks and hops up the steps toward it; facing a wall too tall to
 * hop onto (no step within ESCAPE.wallH), or making no progress for ESCAPE.stallTicks, it digs at the rim up and
 * ahead with ESCAPE.digWith: digging punches (Input.dig: arena.terrain.dig, a carve at arm's length; no ammo spent).
 * Not the bat or hammer, whose wide carve takes the floor under the bot too, and no blast at point blank. The swings cycle flat, steep and near straight up: a staircase. Then it climbs
 * again. It hops only onto a step, never in place; in the air against a wall it wall-jumps (#100), so a narrow pit
 * is climbed wall to wall. It stops once it stands at the exit's height, or after
 * ESCAPE.giveUpTicks (and waits ESCAPE.restTicks before trying again).
 *
 * Deterministic (no RNG); it only reads the sim. The controller hands it the round's input when it is not shooting.
 */
import type { NavGraph } from "./nav";
import { wallToKick } from "./sim-movement";
import type { Sim } from "./sim";
import type { Fighter, Input, Weapon } from "./sim-types";

export const ESCAPE = {
  /** reachable floor (total width of the surfaces the plan reaches) below this: trapped */
  trappedFloor: 8,
  /** how often the floor is measured, and how long trapped before acting */
  checkTicks: 15,
  confirmTicks: 30,
  /** a wall in front at least this tall (m above the feet, solid all the way) is dug, not hopped */
  wallH: 2.6,
  /** the open floor to head for: at least this wide, at most lookUp m above the feet and lookDown below */
  minFloor: 2,
  lookUp: 6,
  lookDown: 1,
  /** climbing with no progress (0.3 m closer) this long: dig */
  stallTicks: 30,
  /** one round of digging, then climb again */
  digTicks: 70,
  giveUpTicks: 1200,
  /** what it digs with, the first it holds (fists always): digging punches (#95: every weapon's ammo is precious) */
  digWith: ["fist"] as Weapon[],
  restTicks: 120,
};

/** The total width of the surfaces a fighter's plan reaches from `surface` at x (#100: the trapped measure). */
export function reachableFloor(sim: Sim, surface: number, x: number): { floor: number; plan: ReturnType<NavGraph["plan"]> } {
  const plan = sim.nav.fighterPlan(sim.grid, surface, x);
  let floor = 0;
  sim.nav.surfaces.forEach((s, i) => {
    if (plan.cost[i] !== Infinity) floor += s.x1 - s.x0;
  });
  return { floor, plan };
}

interface Exit { x: number; y: number }

export class Escape {
  private trappedSince = -1;
  private nextCheck = 0;
  private active = false;
  private started = 0;
  private restUntil = -1;
  private exit: Exit | null = null;
  private best = Infinity;
  private bestTick = 0;
  private digUntil = -1;
  /** for tests and stats: ticks spent escaping, digs started */
  escapeTicks = 0;
  digs = 0;
  /** each escape: when it started and ended, where from, how many digs, and whether the plan reached open floor */
  readonly log: { start: number; end: number; x: number; y: number; digs: number; out: boolean }[] = [];

  constructor(id: number) {
    this.nextCheck = id * 3; // the seats measure on different ticks
  }

  get escaping() {
    return this.active;
  }

  /** In a round of digging now (the skill report says which half of the escape this is). */
  digging(sim: Sim): boolean {
    return sim.tick < this.digUntil;
  }

  /** The escape that ended on `tick`, if one did (the skill report: out, or gave up). */
  ended(tick: number): { out: boolean } | null {
    const last = this.log[this.log.length - 1];
    return last && last.end === tick ? { out: last.out } : null;
  }

  /** Re-measure every checkTicks (staggered by seat); true while trapped for confirmTicks. */
  private trapped(sim: Sim, me: Fighter): boolean {
    if (sim.tick < this.nextCheck) return this.trappedSince >= 0 && sim.tick - this.trappedSince >= ESCAPE.confirmTicks;
    this.nextCheck = sim.tick + ESCAPE.checkTicks;
    if (!me.grounded || me.surface < 0) return this.trappedSince >= 0 && sim.tick - this.trappedSince >= ESCAPE.confirmTicks;
    const { floor, plan } = reachableFloor(sim, me.surface, sim.pos(me).x);
    if (floor >= ESCAPE.trappedFloor) {
      this.trappedSince = -1;
      return false;
    }
    if (this.trappedSince < 0) this.trappedSince = sim.tick;
    if (!this.active) this.exit = this.findExit(sim, me, plan);
    return sim.tick - this.trappedSince >= ESCAPE.confirmTicks;
  }

  /** The nearest open floor the plan does not reach: wide enough, not far above or below the feet. */
  private findExit(sim: Sim, me: Fighter, plan: ReturnType<NavGraph["plan"]> | null): Exit | null {
    const p = sim.pos(me);
    const feet = sim.feetY(me);
    let best: Exit | null = null;
    let bestScore = Infinity;
    sim.nav.surfaces.forEach((s, i) => {
      if ((plan && plan.cost[i] !== Infinity) || s.x1 - s.x0 < ESCAPE.minFloor || s.liquid) return;
      if (s.y > feet + ESCAPE.lookUp || s.y < feet - ESCAPE.lookDown) return;
      const x = Math.max(s.x0 + 0.6, Math.min(s.x1 - 0.6, p.x));
      // #218: an exit inside the zone before one outside it
      const score = Math.abs(x - p.x) + Math.max(0, s.y - feet) * 2.5 + (x < sim.zone.lo || x > sim.zone.hi ? 10 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = { x, y: s.y };
      }
    });
    return best;
  }

  /** Steer `input` out of the pocket; false when not trapped (the controller plays on as usual). */
  act(sim: Sim, me: Fighter, input: Input): boolean {
    if (!me.alive || me.stun > 0 || me.pinned > 0) return false;
    if (this.active) {
      // out once it stands at the exit's height (a route the plan sees from a half-dug ledge is not out yet)
      if (me.grounded && this.exit && sim.feetY(me) >= this.exit.y - 0.3) return this.stop(sim, 0);
    }
    const trapped = this.active || this.trapped(sim, me);
    if (!this.active) {
      // #159: never starts in the air (a stale measure from the ledge it left: it drove a drop's flight into the pit)
      if (!trapped || sim.tick < this.restUntil || !this.exit || !me.grounded) return false;
      this.active = true;
      this.started = sim.tick;
      const p = sim.pos(me);
      this.log.push({ start: sim.tick, end: -1, x: Math.round(p.x * 10) / 10, y: Math.round(sim.feetY(me) * 10) / 10, digs: 0, out: false });
      this.best = Infinity;
      this.bestTick = sim.tick;
      this.digUntil = -1;
    }
    if (sim.tick - this.started > ESCAPE.giveUpTicks || !this.exit) return this.stop(sim, ESCAPE.restTicks);
    this.escapeTicks++;
    const p = sim.pos(me);
    const feet = sim.feetY(me);
    const exit = this.exit;
    const dir: 1 | -1 = exit.x >= p.x ? 1 : -1;
    const d = Math.abs(exit.x - p.x) + Math.max(0, exit.y - feet);
    if (d < this.best - 0.3) {
      this.best = d;
      this.bestTick = sim.tick;
    }
    input.move = 0;
    input.jump = false;
    input.fire = false;
    input.thrust = false;
    if (sim.tick < this.digUntil) {
      this.dig(sim, me, input, dir, exit, feet);
      return true;
    }
    // the column in front: a wall, and a step on it to land on (solid, with room for the body above, within a jump)
    const g = sim.grid;
    const ahead = g.cx(p.x + dir * 0.7);
    const base = g.cy(feet + 0.1);
    const wall = g.solid(ahead, base) || g.solid(ahead, base + 1) || g.solid(ahead, base + 2);
    let step = false;
    for (let cy = base; cy <= g.cy(feet + ESCAPE.wallH); cy++) {
      if (g.solid(ahead, cy) && !g.solid(ahead, cy + 1) && !g.solid(ahead, cy + 2) && !g.solid(ahead, cy + 3)) {
        step = true;
        break;
      }
    }
    const tall = wall && !step;
    if (me.grounded && (sim.tick - this.bestTick > ESCAPE.stallTicks || (tall && Math.abs(exit.x - p.x) > 0.8))) {
      this.digUntil = sim.tick + ESCAPE.digTicks;
      this.bestTick = sim.tick + ESCAPE.digTicks; // climbing gets its own time after the dig
      this.digs++;
      const cur = this.log[this.log.length - 1];
      if (cur) cur.digs++;
      this.dig(sim, me, input, dir, exit, feet);
      return true;
    }
    // climb: walk at the exit, hop whatever stands in front of the body; in the air with no wall ahead and nothing under
    // the way to the exit, no push over the drop (#159: an exit across a pit pulled a fighter off its ledge into it)
    input.move = !me.grounded && !wall && sim.nav.fallBelow(g, p.x + dir * 0.7, feet) === Infinity ? 0 : dir;
    input.aimX = dir;
    input.aimY = 0;
    // hop only onto a step; on open ground it walks (no hopping in place)
    if (me.grounded && me.jumpCd === 0 && wall && step) input.jump = true;
    if (!me.grounded && me.jumpCd > 0) input.jump = true; // hold: a fuller jump
    // #100: near the top of a jump against a wall: kick off it (a narrow pit is climbed wall to wall)
    if (!me.grounded && me.jumpCd === 0 && sim.vel(me).y < 2.5 && wallToKick(sim, me, input.move)) input.jump = true;
    return true;
  }

  /** Swing (or shoot) at the rim up and ahead: a ramp toward the exit. */
  dig(sim: Sim, me: Fighter, input: Input, dir: 1 | -1, exit: Exit, feet: number) {
    const w = ESCAPE.digWith.find((x) => x === "fist" || me.weapons.includes(x)) ?? "fist";
    input.weapon = w;
    // up the wall when the exit is above: a staircase, cycling the swing flat (the next step), steep and near straight
    // up (the room over it); straight ahead otherwise
    const AIMS: readonly [number, number][] = [[1, 0.2], [0.6, 0.8], [0.3, 0.95]];
    const [ax, ay] = exit.y > feet + 0.5 ? AIMS[(sim.tick >> 5) % 3]! : [1, 0.1];
    const l = Math.sqrt(ax * ax + ay * ay);
    input.aimX = (dir * ax) / l;
    input.aimY = ay / l;
    input.move = 0;
    input.fire = (sim.weapon(me) === w || w === "fist") && me.swap === 0 && me.cooldown[w] === 0;
    input.dig = w === "fist";
  }

  private stop(sim: Sim, rest: number): false {
    const cur = this.log[this.log.length - 1];
    if (cur && cur.end < 0) {
      cur.end = sim.tick;
      cur.out = rest === 0;
    }
    this.active = false;
    this.exit = null;
    this.digUntil = -1;
    this.restUntil = sim.tick + rest;
    return false;
  }
}
