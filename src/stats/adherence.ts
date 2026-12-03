/**
 * Plan adherence (#218): the share of time a fighter's behaviour matches the plan it was given. The agent's plan must
 * dominate what a bot does, so this is measured next to the dumb-moments score. Like that score it reads only the sim
 * state, the sim's events and the plan itself (the strategy and its rule firings), never the controller's own goal,
 * target or need: one ruler for today's brain and any rewrite.
 *
 * Sampled every STEP ticks per fighter, while two or more are alive and the round is not decided. Four parts; each is
 * judged only on the samples where it can be (`n`), and matches on `ok` of them:
 *
 *   stance    the body is where and how the stance says (a fired stance rule replaces the plan's stance while on)
 *       rush       within the carried weapon's reach of the nearest rival (RUSH_M at least), or in a fight (FOUGHT_TICKS),
 *                  or CLOSE_M closer to it than WINDOW ago, or bare-handed and closer to a weapon
 *       distance   DISTANCE_M or more from the nearest rival, or CLOSE_M farther from it than WINDOW ago
 *       cover      in cover from the nearest rival (tactical.inCover); or a shot or swing within PEEK_TICKS of being in
 *                  cover; or moving (MOVING_MS) and in cover again within COVER_AHEAD (moving between covers)
 *       item       closer (PROGRESS_M) to a pickup in reach (ITEM_COST) than WINDOW ago, or took one in the last
 *                  TOOK_TICKS; not judged with no pickup in reach
 *       overwatch  on high ground or HIGH_M above the nearest rival, OVERWATCH_M or more from it; or with a long gun
 *                  LONG_M or more from it; or CLIMB_M higher than WINDOW ago
 *       flank      on the side the nearest rival faces away from, or OFF_LEVEL_M above or below it, or in a fight
 *       hold       within the hold radius (+1 m) of the spot it spent the most time at (judged at the end; samples
 *                  after the zone took that spot are not judged)
 *   target    the rival it aims at (within AIM_COS of its aim, AIM_M) is one the plan allows: the plan's pick (with a
 *             tolerance), a fired target rule's fighter, or one that hit it in the last HIT_TICKS when retaliate is not
 *             "ignore"; never a fighter a fired avoid rule names. Not judged with one rival left or nobody in its aim.
 *   weapons   it carries a weapon on the plan's list; or it is closer (PROGRESS_M) to a listed weapon in reach
 *             (WEAPON_COST) than WINDOW ago. Not judged with an empty list or with no listed weapon carried or in reach.
 *   rules     for each fired rule (the first of each kind): target aims at that fighter; avoid keeps AVOID_M away or
 *             moves away, and does not aim at it; seek closes on the item; use and swap hold that weapon in hand; drop
 *             has dropped within DROP_TICKS. Stance and retaliate rules are judged in the stance and target parts.
 *
 * Adherence of a sample is the mean over its judged parts; of a fighter, the mean over its samples with any.
 *
 * Next to it, how the fighter played (to check that different plans give different play): mean distance to the
 * nearest rival, and the share of samples in cover, on high ground, moving, and bare-handed.
 */
import type { Fight } from "../sim/fight";
import { weaponReach } from "../sim/controller-weapons";
import { isPickupWeapon, usesAmmo, type Fighter, type Rule, type SimEvent, type Stance, type Strategy } from "../sim/sim-types";
import { hasLongGun, inCover, onHighGround } from "../sim/tactical";

export const STEP = 6;
const WINDOW = 90;
const CLOSE_M = 0.75;
const RUSH_M = 3;
const FOUGHT_TICKS = 120;
const DISTANCE_M = 6;
const PEEK_TICKS = 120;
const MOVING_MS = 1.5;
const COVER_AHEAD = 150;
const ITEM_COST = 60;
const WEAPON_COST = 40;
const PROGRESS_M = 1;
const TOOK_TICKS = 120;
const HIGH_M = 1.5;
const OVERWATCH_M = 4;
const LONG_M = 8;
const CLIMB_M = 1;
const OFF_LEVEL_M = 1.5;
const AIM_COS = 0.9;
const AIM_M = 30;
const HIT_TICKS = 180;
const AVOID_M = 8;
const DROP_TICKS = 60;
const HOLD_CELL = 1;

export const ADH_PARTS = ["stance", "target", "weapons", "rules"] as const;
export type AdhPart = (typeof ADH_PARTS)[number];

export interface AdhFighter {
  fighter: number;
  /** the plan's stance at the round start */
  stance: Stance;
  /** samples with at least one judged part, and the sum of their adherence (0..1 each) */
  n: number;
  sum: number;
  parts: Record<AdhPart, { ok: number; n: number }>;
  /** how it played: samples alive, and of those the sum of the distance to the nearest rival, and counts */
  samples: number;
  nearSum: number;
  cover: number;
  high: number;
  moving: number;
  bare: number;
}

interface Hist {
  tick: number;
  v: number;
}
/** the value WINDOW ago (the oldest kept), or null before a full window */
function ago(h: Hist[], tick: number, v: number): number | null {
  h.push({ tick, v });
  while (h.length && tick - h[0]!.tick > WINDOW) h.shift();
  return tick - h[0]!.tick >= WINDOW - STEP ? h[0]!.v : null;
}

export class AdherenceDetector {
  private readonly rows: AdhFighter[];
  private readonly lastDealt = [-1e9, -1e9, -1e9, -1e9];
  private readonly lastTaken = [-1e9, -1e9, -1e9, -1e9];
  private readonly lastAct = [-1e9, -1e9, -1e9, -1e9];
  private readonly lastTook = [-1e9, -1e9, -1e9, -1e9];
  private readonly coverAt = [-1e9, -1e9, -1e9, -1e9];
  /** hitBy[victim][attacker]: the last tick */
  private readonly hitBy = [0, 1, 2, 3].map(() => [-1e9, -1e9, -1e9, -1e9]);
  /** fired rules per fighter: rule index -> the subject and the carried weapon when it started */
  private readonly fired: Map<number, { subject: number; since: number; held: string }>[] = [new Map(), new Map(), new Map(), new Map()];
  private readonly near: Hist[][] = [[], [], [], []];
  private readonly feet: Hist[][] = [[], [], [], []];
  private readonly armCost: Hist[][] = [[], [], [], []];
  private readonly listCost: Hist[][] = [[], [], [], []];
  private readonly itemCost: Hist[][] = [[], [], [], []];
  private readonly seekCost: Hist[][] = [[], [], [], []];
  private readonly avoidDist: Hist[][] = [[], [], [], []];
  /** cover: moving samples waiting to see whether cover is reached, with the other parts' result so far */
  private readonly pending: { tick: number; others: number; judged: number }[][] = [[], [], [], []];
  /** hold: every hold-stance sample, settled at the end */
  private readonly holdSamples: { x: number; y: number; lo: number; hi: number; others: number; judged: number }[][] = [[], [], [], []];

  constructor(private readonly fight: Fight) {
    this.rows = fight.sim.fighters.map((f) => ({
      fighter: f.id, stance: fight.strategies[f.id]!.stance, n: 0, sum: 0,
      parts: { stance: { ok: 0, n: 0 }, target: { ok: 0, n: 0 }, weapons: { ok: 0, n: 0 }, rules: { ok: 0, n: 0 } },
      samples: 0, nearSum: 0, cover: 0, high: 0, moving: 0, bare: 0,
    }));
  }

  /** The plan a fighter plays now (a mid-round update replaces it). */
  private plan(i: number): Strategy {
    return this.fight.controllers[i]!.strategy;
  }

  event(e: SimEvent) {
    if (e.type === "hit") {
      if (e.source >= 0 && e.source !== e.target) {
        this.lastDealt[e.source] = e.tick;
        this.lastTaken[e.target] = e.tick;
        this.hitBy[e.target]![e.source] = e.tick;
      }
    } else if (e.type === "fire" || e.type === "shot" || e.type === "bolt" || e.type === "rail" || e.type === "grapple" || e.type === "swing" || e.type === "shockwave") this.lastAct[e.fighter] = e.tick;
    else if (e.type === "pickup") this.lastTook[e.fighter] = e.tick;
    else if (e.type === "rule") {
      if (e.on) this.fired[e.fighter]!.set(e.rule, { subject: e.subject, since: e.tick, held: this.fight.sim.fighters[e.fighter]!.weapons[1] });
      else this.fired[e.fighter]!.delete(e.rule);
    } else if (e.type === "plan") this.fired[e.fighter]!.clear();
  }

  /** Call after every `fight.step()`. */
  tick() {
    const sim = this.fight.sim;
    if (sim.tick % STEP !== 0 || sim.alive().length < 2 || sim.roundOver) return;
    for (const f of sim.fighters) if (f.alive && !f.removed) this.sample(f);
  }

  private firstFired(i: number, kinds: Rule["do"][]): { rule: Rule; subject: number; since: number; held: string } | null {
    const rules = this.plan(i).rules ?? [];
    for (let k = 0; k < rules.length; k++) {
      const st = this.fired[i]!.get(k);
      if (st && kinds.includes(rules[k]!.do)) return { rule: rules[k]!, ...st };
    }
    return null;
  }

  private sample(f: Fighter) {
    const sim = this.fight.sim;
    const tick = sim.tick;
    const i = f.id;
    const row = this.rows[i]!;
    const plan = this.plan(i);
    const p = sim.pos(f);
    const feet = sim.feetY(f);
    const v = sim.vel(f);
    const rivals = sim.fighters.filter((o) => o.id !== i && o.alive && !o.removed);
    const dist = (o: Fighter) => Math.hypot(sim.pos(o).x - p.x, sim.pos(o).y - p.y);
    let near = rivals[0]!;
    for (const o of rivals) if (dist(o) < dist(near)) near = o;
    const d = dist(near);
    const held = f.weapons[1];
    const fought = tick - Math.max(this.lastDealt[i]!, this.lastTaken[i]!) <= FOUGHT_TICKS;
    const speed = Math.hypot(v.x, v.y);
    const covered = inCover(sim, f);
    if (covered) this.coverAt[i] = tick;

    row.samples++;
    row.nearSum += d;
    if (covered) row.cover++;
    if (onHighGround(sim, f)) row.high++;
    if (speed > MOVING_MS) row.moving++;
    if (held === "fist") row.bare++;

    // routes: the cheapest weapon, the cheapest listed weapon, the cheapest pickup, the cheapest sought item
    const seek = this.firstFired(i, ["seek"]);
    const list = plan.weapons ?? [];
    const route = f.surface >= 0 ? sim.nav.fighterPlan(sim.grid, f.surface, p.x) : null;
    let anyW = Infinity, listW = Infinity, anyItem = Infinity, sought = Infinity;
    if (route)
      for (const it of sim.items()) {
        const t = it.body.translation();
        if (t.x < sim.zone.lo || t.x > sim.zone.hi) continue;
        const s = sim.nav.surfaceAt(t.x, t.y + 0.3, 0.2);
        if (!s) continue;
        const c = route.cost[s.id]! + Math.abs(route.arriveX[s.id]! - t.x);
        if (c < anyItem) anyItem = c;
        if (seek && it.itemType === seek.rule.doItem && c < sought) sought = c;
        if (!isPickupWeapon(it.itemType)) continue;
        if (c < anyW) anyW = c;
        if ((list as readonly string[]).includes(it.itemType) && c < listW) listW = c;
      }
    const closer = (h: Hist[], c: number, limit: number): boolean | null => {
      if (c > limit) {
        h.length = 0;
        return null;
      }
      const was = ago(h, tick, c);
      return was === null ? true : was - c >= PROGRESS_M || c < 1.5;
    };

    // the rival in its aim
    let aimed: Fighter | null = null, bestCos = AIM_COS;
    for (const o of rivals) {
      const q = sim.pos(o);
      const l = Math.hypot(q.x - p.x, q.y - p.y);
      if (l > AIM_M || l < 0.01) continue;
      const cos = ((q.x - p.x) * f.aimX + (q.y - p.y) * f.aimY) / l;
      if (cos > bestCos) {
        bestCos = cos;
        aimed = o;
      }
    }

    const parts: Partial<Record<AdhPart, boolean>> = {};

    // --- target
    const avoided = new Set<number>();
    (plan.rules ?? []).forEach((r, k) => {
      const st = this.fired[i]!.get(k);
      if (st && r.do === "avoid" && st.subject >= 0) avoided.add(st.subject);
    });
    const tRule = this.firstFired(i, ["target", "avoid"]);
    if (aimed && rivals.length > 1) {
      const retaliate = this.firstFired(i, ["retaliate"])?.rule.retaliate ?? plan.retaliate ?? "turn";
      const dmin = d;
      const nearest = (o: Fighter) => dist(o) <= dmin * 1.3 + 2;
      const score = (o: Fighter) => o.damageDealt + o.kos * 40;
      let pick: (o: Fighter) => boolean;
      switch (plan.target) {
        case "weakest": pick = (o) => o.hp <= Math.min(...rivals.map((r) => r.hp)) + 10; break;
        case "strongest": pick = (o) => o.hp >= Math.max(...rivals.map((r) => r.hp)) - 10; break;
        case "leader": pick = (o) => score(o) >= Math.max(...rivals.map(score)) - 10; break;
        case "rocket":
        case "shotgun": {
          const w = plan.target;
          pick = rivals.some((r) => r.weapons.includes(w)) ? (o) => o.weapons.includes(w) : nearest;
          break;
        }
        case "grudge": pick = rivals.some((r) => r.id === plan.grudge) ? (o) => o.id === plan.grudge : nearest; break;
        default: pick = nearest;
      }
      if (avoided.has(aimed.id)) parts.target = false;
      else if (tRule && tRule.rule.do === "target" && tRule.subject >= 0 && sim.fighters[tRule.subject]?.alive) parts.target = aimed.id === tRule.subject;
      else parts.target = pick(aimed) || (retaliate !== "ignore" && tick - this.hitBy[i]![aimed.id]! <= HIT_TICKS);
    }

    // --- weapons
    if (list.length) {
      if ((list as readonly string[]).includes(held)) parts.weapons = true;
      else {
        const c = closer(this.listCost[i]!, listW, WEAPON_COST);
        if (c !== null) parts.weapons = c;
      }
    }
    const arming = held === "fist" ? closer(this.armCost[i]!, anyW, ITEM_COST) : null;

    // --- rules
    {
      let ok = 0, n = 0;
      const judge = (b: boolean) => {
        n++;
        if (b) ok++;
      };
      if (tRule && tRule.subject >= 0 && rivals.length > 1 && sim.fighters[tRule.subject]?.alive) {
        const s = sim.fighters[tRule.subject]!;
        if (tRule.rule.do === "target") {
          if (aimed) judge(aimed.id === s.id);
        } else {
          const sd = dist(s);
          const was = ago(this.avoidDist[i]!, tick, sd);
          judge((sd >= AVOID_M || (was !== null && sd - was >= 0.5)) && aimed?.id !== s.id);
        }
      } else this.avoidDist[i]!.length = 0;
      if (seek) {
        const c = closer(this.seekCost[i]!, sought, ITEM_COST);
        if (c !== null) judge(c);
      } else this.seekCost[i]!.length = 0;
      const hand = this.firstFired(i, ["swap"]) ?? this.firstFired(i, ["use"]);
      if (hand && (hand.rule.doItem === "fist" || (isPickupWeapon(hand.rule.doItem) && f.weapons.includes(hand.rule.doItem)))) judge(sim.weapon(f) === hand.rule.doItem);
      const drop = this.firstFired(i, ["drop"]);
      if (drop && drop.held !== "fist" && tick - drop.since <= DROP_TICKS && (!drop.rule.doItem || drop.rule.doItem === drop.held)) judge(held !== drop.held);
      if (n) parts.rules = ok === n;
    }

    // --- stance
    const stance = this.firstFired(i, ["stance"])?.rule.stance ?? plan.stance;
    const wasNear = ago(this.near[i]!, tick, d);
    const wasFeet = ago(this.feet[i]!, tick, feet);
    const others = () => {
      let ok = 0, n = 0;
      for (const k of ADH_PARTS) if (parts[k] !== undefined) {
        n++;
        if (parts[k]) ok++;
      }
      return { ok, n };
    };
    let late = false;
    switch (stance) {
      case "rush": {
        const reach = held !== "fist" && (!usesAmmo(held) || f.ammo[held] > 0) ? weaponReach(sim.ruleset, f, held).max : 0;
        parts.stance = d <= Math.max(reach, RUSH_M) || fought || (wasNear !== null && wasNear - d >= CLOSE_M) || arming === true;
        break;
      }
      case "distance":
        parts.stance = d >= DISTANCE_M || (wasNear !== null && d - wasNear >= CLOSE_M);
        break;
      case "cover":
        if (covered) {
          parts.stance = true;
          // the moving samples before this one were on the way to cover
          for (const w of this.pending[i]!) this.settle(row, w.others + (tick - w.tick <= COVER_AHEAD ? 1 : 0), w.judged + 1, tick - w.tick <= COVER_AHEAD);
          this.pending[i]!.length = 0;
        } else if (tick - this.lastAct[i]! <= 30 && tick - this.coverAt[i]! <= PEEK_TICKS) parts.stance = true;
        else if (speed > MOVING_MS) late = true;
        else parts.stance = false;
        break;
      case "item": {
        const c = closer(this.itemCost[i]!, anyItem, ITEM_COST);
        if (tick - this.lastTook[i]! <= TOOK_TICKS) parts.stance = true;
        else if (c !== null) parts.stance = c;
        break;
      }
      case "overwatch":
        parts.stance = ((onHighGround(sim, f) || feet - sim.feetY(near) >= HIGH_M) && d >= OVERWATCH_M) || (hasLongGun(sim, f) && d >= LONG_M) || (wasFeet !== null && feet - wasFeet >= CLIMB_M);
        break;
      case "flank":
        parts.stance = near.facing * (p.x - sim.pos(near).x) < 0 || Math.abs(feet - sim.feetY(near)) >= OFF_LEVEL_M || fought;
        break;
      case "hold":
        late = true;
        break;
    }
    if (stance !== "item") this.itemCost[i]!.length = 0;

    if (late) {
      const o = others();
      if (stance === "hold") this.holdSamples[i]!.push({ x: p.x, y: feet, lo: sim.zone.lo, hi: sim.zone.hi, others: o.ok, judged: o.n });
      else {
        const q = this.pending[i]!;
        q.push({ tick, others: o.ok, judged: o.n });
        while (q.length && tick - q[0]!.tick > COVER_AHEAD) {
          const w = q.shift()!;
          this.settle(row, w.others, w.judged + 1, false);
        }
      }
      for (const k of ADH_PARTS) if (k !== "stance" && parts[k] !== undefined) {
        row.parts[k].n++;
        if (parts[k]) row.parts[k].ok++;
      }
      return;
    }
    const o = others();
    for (const k of ADH_PARTS) if (parts[k] !== undefined) {
      row.parts[k].n++;
      if (parts[k]) row.parts[k].ok++;
    }
    if (o.n) {
      row.n++;
      row.sum += o.ok / o.n;
    }
  }

  /** A sample whose stance part was judged late: `ok` of `judged` parts matched, the stance part being `stance`. */
  private settle(row: AdhFighter, ok: number, judged: number, stance: boolean) {
    row.parts.stance.n++;
    if (stance) row.parts.stance.ok++;
    row.n++;
    row.sum += ok / judged;
  }

  finish(): AdhFighter[] {
    const radius = this.fight.sim.ruleset.tactics.stances.hold.radius + 1;
    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i]!;
      for (const w of this.pending[i]!) this.settle(row, w.others, w.judged + 1, false);
      this.pending[i]!.length = 0;
      const hs = this.holdSamples[i]!;
      if (!hs.length) continue;
      // the held spot: the cell with the most samples within the radius of it
      const cells = new Map<string, { x: number; y: number }>();
      for (const s of hs) {
        const x = Math.round(s.x / HOLD_CELL) * HOLD_CELL, y = Math.round(s.y / HOLD_CELL) * HOLD_CELL;
        cells.set(`${x},${y}`, { x, y });
      }
      let spot = { x: hs[0]!.x, y: hs[0]!.y }, best = -1;
      for (const c of cells.values()) {
        let n = 0;
        for (const s of hs) if (Math.hypot(s.x - c.x, s.y - c.y) <= radius) n++;
        if (n > best) {
          best = n;
          spot = c;
        }
      }
      for (const s of hs) {
        if (spot.x < s.lo || spot.x > s.hi) {
          // the zone took the spot: the stance cannot be judged; the other parts still count
          if (s.judged) {
            row.n++;
            row.sum += s.others / s.judged;
          }
          continue;
        }
        const ok = Math.hypot(s.x - spot.x, s.y - spot.y) <= radius;
        this.settle(row, s.others + (ok ? 1 : 0), s.judged + 1, ok);
      }
      hs.length = 0;
    }
    return this.rows;
  }
}
