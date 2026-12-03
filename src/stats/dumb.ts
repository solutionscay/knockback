/**
 * Dumb-moments detector (#218): watches a fight and counts the seconds a spectator would call dumb. It reads only the
 * sim state and the sim's events (never the controller's own goal, target or stance), so the same measure scores any
 * controller: today's, or a rewrite.
 *
 * Counted per fighter while two or more fighters are alive and the round is not decided. The heavy checks run every
 * STEP ticks and credit STEP ticks. A tick can be in several categories; `dumb` is their union (each tick once).
 *
 *   unarmed   bare-handed, a weapon on the floor it can walk to (route cost up to WEAPON_COST, inside the zone), not
 *             in a fight (no fighter damage dealt or taken for FIGHT_TICKS), and no closer to any such weapon than
 *             PROGRESS_TICKS ago (PROGRESS_M)
 *   burning   on fire with water, slime or coolant it can reach in time (route cost up to WATER_COST), and no closer
 *             to it than BURN_PROGRESS_TICKS ago (not counted at the water itself, within AT_WATER: a flame lights a
 *             fighter again at the water's edge, and there is no closer to get)
 *   flamed    hit by a flamethrower in the last FLAME_TICKS, still inside its reach, no farther from the attacker than
 *             FLAME_PROGRESS_TICKS ago, and not hitting anyone back
 *   hop       HOPS or more takeoffs from the ground in HOP_TICKS with the feet in a box under HOP_W by HOP_H
 *   faceoff   a rival within FACEOFF_M, and this fighter has neither dealt nor taken fighter damage for QUIET_TICKS
 *   sight     a clear line to a rival inside the carried weapon's reach (beyond FACEOFF_M), and no shot or swing of
 *             its own for QUIET_TICKS
 *   idle      under STILL_MS for IDLE_TICKS or more with rivals alive and no shot or swing (not stunned, pinned,
 *             frozen, aiming a scope, charging a rail or sheltering in a force field)
 *   pace      over PACE_TICKS, out of a fight: the feet in a box under PACE_W wide, PACE_M or more walked, PACE_TURNS
 *             or more turns
 *   hazard    in lava or acid; outside the zone for more than ZONE_GRACE; on live ground; inside the blast radius of a
 *             lit fuse or an armed mine for more than FUSE_GRACE; on fire and standing still
 *   apart     no route to any rival, and neither fighter damage nor a shot or swing of its own for QUIET_TICKS (parked on
 *             its own ground while the fight is somewhere else, or nowhere)
 *   swim      in water, slime or coolant (afloat or standing in it) for more than SWIM_TICKS without a break
 *
 * Events (counts): selfKo (a knockout with no attacker: no rival hit it in the last SELF_KO_TICKS), zoneKo (the same,
 * outside the zone in the 2 s before), hazardEntry (into lava or acid with no hit taken in the last ENTRY_TICKS),
 * selfHit (damage from its own explosive), airSwing (a swing that hit nothing with no rival within AIR_M).
 *
 * Flagged samples that touch (a gap of at most EPISODE_GAP) merge into an episode per fighter and category: the
 * material for clips.
 */
import { weaponReach } from "../sim/controller-weapons";
import type { Fight } from "../sim/fight";
import { swimmable } from "../sim/grid";
import { hazardous } from "../sim/nav";
import { fieldAround } from "../sim/sim-field";
import { bodyLiquid } from "../sim/sim-liquid";
import { onLiveGround } from "../sim/sim-lightning";
import { isPickupWeapon, usesAmmo, type Fighter, type SimEvent } from "../sim/sim-types";

export const STEP = 6;
const WEAPON_COST = 60;
const PROGRESS_TICKS = 90;
const PROGRESS_M = 1;
const FIGHT_TICKS = 60;
const WATER_COST = 14;
const BURN_PROGRESS_TICKS = 30;
const AT_WATER = 1.5;
const FLAME_TICKS = 45;
const FLAME_PROGRESS_TICKS = 30;
const HOPS = 3;
const HOP_TICKS = 300;
const HOP_W = 1.5;
const HOP_H = 4.2;
const FACEOFF_M = 5;
const QUIET_TICKS = 180;
const STILL_MS = 0.6;
const IDLE_TICKS = 90;
const PACE_TICKS = 180;
const PACE_W = 2;
const PACE_M = 5;
const PACE_TURNS = 3;
const ZONE_GRACE = 60;
const FUSE_GRACE = 30;
const SWIM_TICKS = 300;
const SELF_KO_TICKS = 300;
const ENTRY_TICKS = 90;
const AIR_M = 3;
const EPISODE_GAP = 30;

export const DUMB_CATS = ["unarmed", "burning", "flamed", "hop", "faceoff", "sight", "idle", "pace", "hazard", "swim", "apart"] as const;
export type DumbCat = (typeof DUMB_CATS)[number];
export const DUMB_EVENTS = ["selfKo", "zoneKo", "hazardEntry", "selfHit", "airSwing"] as const;
export type DumbEvent = (typeof DUMB_EVENTS)[number];

export interface DumbEpisode {
  cat: DumbCat;
  fighter: number;
  start: number;
  end: number;
  /** where it started */
  x: number;
  y: number;
  /** the carried weapon at the start */
  weapon: string;
  /** fighters alive at the start */
  alive: number;
}

export interface DumbFighter {
  fighter: number;
  /** ticks alive with two or more alive, the round not decided */
  alive: number;
  /** ticks in any category (each tick once) */
  dumb: number;
  ticks: Record<DumbCat, number>;
  events: Record<DumbEvent, number>;
  /** context, not dumb in itself: bare-handed; bare-handed with a weapon in reach; on fire; on fire with water in reach */
  bare: number;
  bareReach: number;
  burn: number;
  burnWater: number;
}

export interface DumbRound {
  fighters: DumbFighter[];
  episodes: DumbEpisode[];
}

const zero = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;

interface Sample {
  tick: number;
  x: number;
  y: number;
}

export class DumbDetector {
  private readonly rows: DumbFighter[];
  private readonly episodes: DumbEpisode[] = [];
  private readonly open: Partial<Record<DumbCat, DumbEpisode>>[] = [{}, {}, {}, {}];
  private readonly wasGrounded = [true, true, true, true];
  private readonly takeoffs: number[][] = [[], [], [], []];
  private readonly trail: Sample[][] = [[], [], [], []];
  private readonly lastDealt = [-1e9, -1e9, -1e9, -1e9];
  private readonly lastTaken = [-1e9, -1e9, -1e9, -1e9];
  private readonly lastRivalHit = [-1e9, -1e9, -1e9, -1e9];
  private readonly lastAct = [-1e9, -1e9, -1e9, -1e9];
  private readonly flamedBy: { by: number; tick: number }[] = [0, 1, 2, 3].map(() => ({ by: -1, tick: -1e9 }));
  private readonly weaponCost: { tick: number; cost: number }[][] = [[], [], [], []];
  private readonly waterCost: { tick: number; cost: number }[][] = [[], [], [], []];
  private readonly flameDist: { tick: number; d: number }[][] = [[], [], [], []];
  private readonly stillSince = [-1, -1, -1, -1];
  private readonly swimSince = [-1, -1, -1, -1];
  private readonly fuseSince = [-1, -1, -1, -1];
  private readonly lastOutside = [-1e9, -1e9, -1e9, -1e9];
  private readonly inHazard = [false, false, false, false];

  constructor(private readonly fight: Fight) {
    this.rows = fight.sim.fighters.map((f) => ({ fighter: f.id, alive: 0, dumb: 0, ticks: zero(DUMB_CATS), events: zero(DUMB_EVENTS), bare: 0, bareReach: 0, burn: 0, burnWater: 0 }));
  }

  /** Every sim event of the fight (Fight.onEvent or Match.onEvent). */
  event(e: SimEvent) {
    if (e.type === "hit") {
      if (e.source >= 0 && e.source !== e.target) {
        this.lastDealt[e.source] = e.tick;
        this.lastTaken[e.target] = e.tick;
        this.lastRivalHit[e.target] = e.tick;
        if (e.cause === "flamethrower") this.flamedBy[e.target] = { by: e.source, tick: e.tick };
      } else if (e.source === e.target && (e.cause === "rocket" || e.cause === "grenade" || e.cause === "mine")) this.rows[e.target]!.events.selfHit++;
    } else if (e.type === "fire" || e.type === "shot" || e.type === "bolt" || e.type === "rail" || e.type === "grapple" || e.type === "railCharge" || e.type === "scope" || e.type === "shockwave") this.lastAct[e.fighter] = e.tick;
    else if (e.type === "swing") {
      this.lastAct[e.fighter] = e.tick;
      // a swing at a wall or a prop (digging, breaking debris) is work, not air: something within reach on its line
      if (!e.hit && this.nearestRival(e.fighter) > AIR_M) {
        const f = this.fight.sim.fighters[e.fighter]!;
        const p = this.fight.sim.pos(f);
        if (!this.fight.sim.raycast(p.x, p.y + 0.1, e.dx, e.dy, 1.8, f.entity.collider)) this.rows[e.fighter]!.events.airSwing++;
      }
    } else if (e.type === "ko") {
      const self = (e.by < 0 || e.by === e.fighter) && e.tick - this.lastRivalHit[e.fighter]! > SELF_KO_TICKS;
      // the last knockout of the round is counted too; a fall after the round was decided is not
      if (self && !this.decidedBefore(e.tick)) this.rows[e.fighter]!.events[e.tick - this.lastOutside[e.fighter]! <= 120 ? "zoneKo" : "selfKo"]++;
    }
  }

  private decidedAt = -1;
  private decidedBefore(tick: number): boolean {
    return this.decidedAt >= 0 && tick > this.decidedAt;
  }

  private nearestRival(i: number): number {
    const sim = this.fight.sim;
    const me = sim.fighters[i]!;
    if (me.removed) return Infinity;
    const p = sim.pos(me);
    let best = Infinity;
    for (const o of sim.fighters) {
      if (o.id === i || !o.alive || o.removed) continue;
      const q = sim.pos(o);
      best = Math.min(best, Math.hypot(q.x - p.x, q.y - p.y));
    }
    return best;
  }

  /** Call after every `fight.step()`. */
  tick() {
    const sim = this.fight.sim;
    const tick = sim.tick;
    const live = sim.alive().length > 1 && !sim.roundOver;
    if (!live && this.decidedAt < 0) this.decidedAt = tick;
    for (const f of sim.fighters) {
      const i = f.id;
      if (!f.alive || f.removed || !live) {
        this.closeAll(i);
        this.trail[i]!.length = 0;
        this.stillSince[i] = this.swimSince[i] = this.fuseSince[i] = -1;
        continue;
      }
      const v = sim.vel(f);
      if (this.wasGrounded[i] && !f.grounded && v.y > 2) this.takeoffs[i]!.push(tick);
      this.wasGrounded[i] = f.grounded;
      if (f.outsideZone) this.lastOutside[i] = tick;
      const liquid = bodyLiquid(sim, f);
      const hot = hazardous(liquid);
      if (hot && !this.inHazard[i] && tick - this.lastTaken[i]! > ENTRY_TICKS) this.rows[i]!.events.hazardEntry++;
      this.inHazard[i] = hot;
      if (tick % STEP === 0) this.sample(f, liquid, v);
    }
  }

  private sample(f: Fighter, liquid: number, v: { x: number; y: number }) {
    const sim = this.fight.sim;
    const tick = sim.tick;
    const i = f.id;
    const row = this.rows[i]!;
    const p = sim.pos(f);
    const feet = sim.feetY(f);
    row.alive += STEP;
    const flags = new Set<DumbCat>();
    const fought = Math.max(this.lastDealt[i]!, this.lastTaken[i]!);
    const rivals = sim.fighters.filter((o) => o.id !== i && o.alive && !o.removed);
    const plan = f.surface >= 0 ? sim.nav.fighterPlan(sim.grid, f.surface, p.x) : null;
    const [zl, zr] = [sim.zone.lo, sim.zone.hi];

    // --- unarmed, a weapon in reach, no progress toward one
    if (f.weapons[1] === "fist") {
      row.bare += STEP;
      let best = Infinity;
      if (plan)
        for (const it of sim.items()) {
          if (!isPickupWeapon(it.itemType)) continue;
          const t = it.body.translation();
          if (t.x < zl || t.x > zr) continue;
          const s = sim.nav.surfaceAt(t.x, t.y + 0.3, 0.2);
          if (!s) continue;
          const c = plan.cost[s.id]! + Math.abs(plan.arriveX[s.id]! - t.x);
          if (c < best) best = c;
        }
      const hist = this.weaponCost[i]!;
      if (best <= WEAPON_COST) {
        row.bareReach += STEP;
        hist.push({ tick, cost: best });
        while (hist.length && tick - hist[0]!.tick > PROGRESS_TICKS) hist.shift();
        const waited = tick - hist[0]!.tick >= PROGRESS_TICKS - STEP;
        if (waited && hist[0]!.cost - best < PROGRESS_M && tick - fought > FIGHT_TICKS) flags.add("unarmed");
      } else hist.length = 0;
    } else this.weaponCost[i]!.length = 0;

    // --- on fire with water in reach, not going for it
    if (f.burning > 0) {
      row.burn += STEP;
      let best = swimmable(liquid) ? 0 : Infinity;
      if (plan)
        for (const s of sim.nav.surfaces) {
          if (!swimmable(s.liquid) || plan.cost[s.id] === Infinity) continue;
          best = Math.min(best, plan.cost[s.id]!);
        }
      const hist = this.waterCost[i]!;
      if (best <= WATER_COST) {
        row.burnWater += STEP;
        hist.push({ tick, cost: best });
        while (hist.length && tick - hist[0]!.tick > BURN_PROGRESS_TICKS) hist.shift();
        // at the water (AT_WATER) there is no closer to get: lit again there by a flame, it is not "not going"
        if (tick - hist[0]!.tick >= BURN_PROGRESS_TICKS - STEP && hist[0]!.cost - best < 0.5 && best >= AT_WATER) flags.add("burning");
      } else hist.length = 0;
      if (Math.hypot(v.x, v.y) < STILL_MS && f.stun === 0 && f.pinned === 0) flags.add("hazard");
    } else this.waterCost[i]!.length = 0;

    // --- in a flamethrower's flame, not getting out of it
    const fl = this.flamedBy[i]!;
    const flamer = fl.by >= 0 ? sim.fighters[fl.by] : undefined;
    if (flamer && flamer.alive && !flamer.removed && tick - fl.tick <= FLAME_TICKS) {
      const q = sim.pos(flamer);
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      const hist = this.flameDist[i]!;
      hist.push({ tick, d });
      while (hist.length && tick - hist[0]!.tick > FLAME_PROGRESS_TICKS) hist.shift();
      if (tick - hist[0]!.tick >= FLAME_PROGRESS_TICKS - STEP && d - hist[0]!.d < 0.5 && d <= sim.ruleset.weapons.table.flamethrower.range + 1 && tick - this.lastDealt[i]! > FLAME_TICKS && f.stun === 0 && f.pinned === 0) flags.add("flamed");
    } else this.flameDist[i]!.length = 0;

    // --- the trail: hops and pacing
    const trail = this.trail[i]!;
    trail.push({ tick, x: p.x, y: feet });
    while (trail.length && tick - trail[0]!.tick > HOP_TICKS) trail.shift();
    const jumps = this.takeoffs[i]!;
    while (jumps.length && tick - jumps[0]! > HOP_TICKS) jumps.shift();
    const box = (span: number) => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, path = 0, turns = 0, dir = 0, n = 0;
      for (let k = 0; k < trail.length; k++) {
        const s = trail[k]!;
        if (tick - s.tick > span) continue;
        x0 = Math.min(x0, s.x);
        x1 = Math.max(x1, s.x);
        y0 = Math.min(y0, s.y);
        y1 = Math.max(y1, s.y);
        if (n++ > 0) {
          const dx = s.x - trail[k - 1]!.x;
          path += Math.abs(dx);
          if (Math.abs(dx) > 0.05) {
            const d = Math.sign(dx);
            if (dir && d !== dir) turns++;
            dir = d;
          }
        }
      }
      return { w: x1 - x0, h: y1 - y0, path, turns, full: n >= span / STEP };
    };
    if (jumps.length >= HOPS) {
      const b = box(HOP_TICKS);
      if (b.full && b.w < HOP_W && b.h < HOP_H) flags.add("hop");
    }
    if (tick - fought > PACE_TICKS) {
      const b = box(PACE_TICKS);
      if (b.full && b.w < PACE_W && b.path >= PACE_M && b.turns >= PACE_TURNS) flags.add("pace");
    }

    // --- face-offs
    const held = f.weapons[1];
    const reach = held !== "fist" && (!usesAmmo(held) || f.ammo[held] > 0) ? weaponReach(sim.ruleset, f, held) : null;
    let close = false, sight = false;
    for (const o of rivals) {
      const q = sim.pos(o);
      const dx = q.x - p.x, dy = q.y - p.y;
      const d = Math.hypot(dx, dy);
      if (d <= FACEOFF_M) close = true;
      else if (reach && d >= reach.min && d <= reach.max && d > 0.1) {
        const l = Math.hypot(dx, dy - 0.25);
        const hit = sim.raycast(p.x, p.y + 0.25, dx / l, (dy - 0.25) / l, l + 0.5, f.entity.collider);
        if (hit && hit.entity === o.entity) sight = true;
      }
    }
    const busy = f.stun > 0 || f.pinned > 0;
    if (close && tick - fought > QUIET_TICKS && !busy) flags.add("faceoff");
    if (!close && sight && tick - Math.max(this.lastAct[i]!, this.lastDealt[i]!) > QUIET_TICKS && !busy) flags.add("sight");

    // --- parked apart: no route to anyone, and nothing happening
    if (plan && rivals.length && rivals.every((o) => o.surface >= 0 && plan.cost[o.surface] === Infinity) && tick - Math.max(fought, this.lastAct[i]!) > QUIET_TICKS && !busy) flags.add("apart");

    // --- idle
    const sheltered = sim.fields.length > 0 && !!fieldAround(sim, f);
    const still = Math.hypot(v.x, v.y) < STILL_MS && !busy && f.scope === 0 && f.railCharge === 0 && !sheltered && rivals.length > 0;
    if (!still || this.lastAct[i]! > tick - STEP) this.stillSince[i] = -1;
    else if (this.stillSince[i]! < 0) this.stillSince[i] = tick;
    if (this.stillSince[i]! >= 0 && tick - this.stillSince[i]! >= IDLE_TICKS) flags.add("idle");

    // --- hazards
    if (hazardous(liquid)) flags.add("hazard");
    if (f.outsideZone && f.outsideTicks > ZONE_GRACE) flags.add("hazard");
    if (f.grounded && sim.liveGround.length && onLiveGround(sim, p.x, feet) && f.stun === 0) flags.add("hazard");
    let fused = false;
    for (const d of sim.dangers()) if (Math.abs(p.x - d.x) < d.r && Math.abs(p.y - d.y) < d.r) fused = true;
    if (!fused) this.fuseSince[i] = -1;
    else if (this.fuseSince[i]! < 0) this.fuseSince[i] = tick;
    else if (tick - this.fuseSince[i]! > FUSE_GRACE && f.stun === 0 && f.pinned === 0) flags.add("hazard");

    // --- treading water
    if (!swimmable(liquid)) this.swimSince[i] = -1;
    else if (this.swimSince[i]! < 0) this.swimSince[i] = tick;
    else if (tick - this.swimSince[i]! > SWIM_TICKS) flags.add("swim");

    if (flags.size) row.dumb += STEP;
    for (const cat of DUMB_CATS) {
      const ep = this.open[i]![cat];
      if (flags.has(cat)) {
        row.ticks[cat] += STEP;
        if (ep) ep.end = tick;
        else this.open[i]![cat] = { cat, fighter: i, start: tick, end: tick, x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, weapon: held, alive: rivals.length + 1 };
      } else if (ep && tick - ep.end > EPISODE_GAP) this.close(i, cat);
    }
  }

  private close(i: number, cat: DumbCat) {
    const ep = this.open[i]![cat];
    if (!ep) return;
    this.episodes.push(ep);
    delete this.open[i]![cat];
  }

  private closeAll(i: number) {
    for (const cat of DUMB_CATS) this.close(i, cat);
  }

  /** Close the open episodes and return the round's counts. */
  finish(): DumbRound {
    for (let i = 0; i < this.rows.length; i++) this.closeAll(i);
    return { fighters: this.rows, episodes: this.episodes.slice().sort((a, b) => a.start - b.start || a.fighter - b.fighter) };
  }
}
