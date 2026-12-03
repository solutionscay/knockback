/**
 * Senses (#218): what a fighter knows about the world when it decides, worked out once and shared by everything that
 * decides. Each value is computed the first time it is asked for in a tick and kept for that tick, so a decision that
 * never asks about water never pays for it.
 *
 *   threats   what is hurting the fighter now: on fire, in a flamethrower's flame, inside a lit fuse's blast, outside
 *             the zone, in lava or acid, on live ground, off the route graph and not moving
 *   chances   the weapons on the floor with their route cost, the nearest water with its route cost, each rival with
 *             route cost, distance, line of sight and whether the carried weapon reaches it
 *   me        the route plan from where it stands (one search per tick: NavGraph's cache), what it carries
 *
 * Reads the sim only, and the hits the controller reports (who flamed it). Deterministic: no RNG, fixed orders.
 */
import { weaponReach } from "./controller-weapons";
import { swimmable } from "./grid";
import { hazardous, type NavGraph } from "./nav";
import type { Sim } from "./sim";
import { bodyLiquid } from "./sim-liquid";
import { onLiveGround } from "./sim-lightning";
import { isPickupWeapon, usesAmmo, type Fighter, type ItemType, type Weapon } from "./sim-types";
import { lineClear } from "./tactical";

export type Route = ReturnType<NavGraph["plan"]>;

/** a flamethrower hit counts as "in the flame" this long */
export const FLAME_TICKS = 45;
/** off the graph or wedged: this many ticks without moving */
export const STUCK_TICKS = 45;
const STILL_MS = 0.3;

export type ThreatKind = "fire" | "flame" | "blast" | "zone" | "liquid" | "ground" | "stuck";
export interface Threat {
  kind: ThreatKind;
  /** the tick it started (it has lasted since then without a break) */
  since: number;
  /** flame: who holds the flamethrower; blast: where the fuse is */
  by?: number;
  x?: number;
  y?: number;
  r?: number;
}

export interface RivalSense {
  fighter: Fighter;
  dx: number;
  dy: number;
  dist: number;
  /** route cost to where it stands (Infinity: no route, or one of us is off the graph) */
  cost: number;
  /** a clear line from my aim point to its body (terrain and props block it) */
  los: boolean;
  /** inside the carried weapon's reach (min to max), with ammo */
  reaches: boolean;
}

export interface PickupSense {
  id: number;
  type: ItemType;
  x: number;
  y: number;
  surface: number;
  /** route cost to it (Infinity: no route) */
  cost: number;
}

export class Senses {
  private sim!: Sim;
  private me!: Fighter;
  private tick = -1;
  private routeMemo: Route | null | undefined;
  private rivalsMemo: RivalSense[] | undefined;
  private pickupsMemo: PickupSense[] | undefined;
  private waterMemo: { cost: number; x: number; surface: number } | null | undefined;
  private threatsMemo: Threat[] | undefined;
  /** who last flamed this fighter, and when (from the controller's hit reports) */
  private flamed = { by: -1, tick: -1e9 };
  /** ticks in a row without moving */
  private still = 0;
  /** when each threat that is present started */
  private readonly since = new Map<ThreatKind, number>();

  /** Start a tick: forget the tick's values, keep the memory (flames, how long each threat has lasted). */
  begin(sim: Sim, me: Fighter) {
    if (sim.tick === this.tick && me === this.me) return;
    this.sim = sim;
    this.me = me;
    this.tick = sim.tick;
    this.routeMemo = this.rivalsMemo = this.pickupsMemo = this.waterMemo = this.threatsMemo = undefined;
    if (me.alive && !me.removed) {
      const v = sim.vel(me);
      this.still = Math.abs(v.x) < STILL_MS && Math.abs(v.y) < STILL_MS ? this.still + 1 : 0;
    }
  }

  /** A hit this fighter took (the controller passes every one on). */
  noteHit(src: number, cause: string, tick: number) {
    if (cause === "flamethrower") this.flamed = { by: src, tick };
  }

  /** The route plan from where the fighter stands; null off the route graph. */
  get route(): Route | null {
    if (this.routeMemo === undefined) this.routeMemo = this.me.surface >= 0 ? this.sim.nav.fighterPlan(this.sim.grid, this.me.surface, this.sim.pos(this.me).x) : null;
    return this.routeMemo;
  }

  /** Route cost to a spot on a surface (Infinity: none). */
  costTo(surface: number, x: number): number {
    const r = this.route;
    if (!r || surface < 0 || r.cost[surface] === undefined || r.cost[surface] === Infinity) return Infinity;
    return r.cost[surface]! + Math.abs(r.arriveX[surface]! - x);
  }

  /** Standing on something the route graph does not know (a pit's floor, a one-cell ledge): `surface` is stale there. */
  get offGraph(): boolean {
    const { sim, me } = this;
    return me.grounded && (me.surface < 0 || !sim.nav.surfaceAt(sim.pos(me).x, sim.feetY(me)));
  }

  /** The carried weapon when it can still fire (fists otherwise). */
  get weapon(): Weapon {
    const w = this.me.weapons[1];
    return w !== "fist" && (!usesAmmo(w) || this.me.ammo[w] > 0) ? w : "fist";
  }

  /** The living rivals, nearest first (ties to the lower seat). */
  get rivals(): RivalSense[] {
    if (this.rivalsMemo) return this.rivalsMemo;
    const { sim, me } = this;
    const p = sim.pos(me);
    const reach = weaponReach(sim.ruleset, me, this.weapon);
    const out: RivalSense[] = [];
    for (const o of sim.fighters) {
      if (o.id === me.id || !o.alive || o.removed) continue;
      const q = sim.pos(o);
      const dx = q.x - p.x, dy = q.y - p.y;
      const dist = Math.hypot(dx, dy);
      out.push({ fighter: o, dx, dy, dist, cost: o.surface >= 0 ? this.costTo(o.surface, q.x) : Infinity, los: lineClear(sim, me, o), reaches: dist >= reach.min && dist <= reach.max });
    }
    out.sort((a, b) => a.dist - b.dist || a.fighter.id - b.fighter.id);
    return (this.rivalsMemo = out);
  }

  /** Every pickup on the floor, cheapest route first (ties to the lower entity id). */
  get pickups(): PickupSense[] {
    if (this.pickupsMemo) return this.pickupsMemo;
    const { sim } = this;
    const out: PickupSense[] = [];
    for (const it of sim.items()) {
      const t = it.body.translation();
      const s = sim.nav.surfaceAt(t.x, t.y + 0.3, 0.2);
      out.push({ id: it.id, type: it.itemType!, x: t.x, y: t.y, surface: s ? s.id : -1, cost: s ? this.costTo(s.id, t.x) : Infinity });
    }
    out.sort((a, b) => a.cost - b.cost || a.id - b.id);
    return (this.pickupsMemo = out);
  }

  /** The weapons among the pickups. */
  get weapons(): PickupSense[] {
    return this.pickups.filter((p) => isPickupWeapon(p.type));
  }

  /** The nearest water, slime or coolant by route (cost 0: in it now); null when none can be reached. */
  get water(): { cost: number; x: number; surface: number } | null {
    if (this.waterMemo !== undefined) return this.waterMemo;
    const { sim, me } = this;
    const p = sim.pos(me);
    if (swimmable(bodyLiquid(sim, me))) return (this.waterMemo = { cost: 0, x: p.x, surface: me.surface });
    const r = this.route;
    let best: { cost: number; x: number; surface: number } | null = null;
    if (r)
      for (const s of sim.nav.surfaces) {
        const c = r.cost[s.id]!;
        if (!swimmable(s.liquid) || c === Infinity) continue;
        if (!best || c < best.cost) best = { cost: c, x: Math.max(s.x0 + 0.3, Math.min(s.x1 - 0.3, r.arriveX[s.id]!)), surface: s.id };
      }
    return (this.waterMemo = best);
  }

  /** What is hurting the fighter now, the most urgent first. */
  get threats(): Threat[] {
    if (this.threatsMemo) return this.threatsMemo;
    const { sim, me, tick } = this;
    const p = sim.pos(me);
    const out: Threat[] = [];
    const seen = new Set<ThreatKind>();
    const add = (kind: ThreatKind, more: Partial<Threat> = {}) => {
      seen.add(kind);
      if (!this.since.has(kind)) this.since.set(kind, tick);
      out.push({ kind, since: this.since.get(kind)!, ...more });
    };
    if (hazardous(bodyLiquid(sim, me))) add("liquid");
    const flamer = this.flamed.by >= 0 ? sim.fighters[this.flamed.by] : undefined;
    if (flamer && flamer.alive && !flamer.removed && tick - this.flamed.tick <= FLAME_TICKS) add("flame", { by: flamer.id });
    if (me.burning > 0) add("fire");
    for (const d of sim.dangers())
      if (Math.abs(p.x - d.x) < d.r && Math.abs(p.y - d.y) < d.r) {
        add("blast", { x: d.x, y: d.y, r: d.r });
        break;
      }
    if (me.outsideZone) add("zone");
    if (me.grounded && sim.liveGround.length && onLiveGround(sim, p.x, sim.feetY(me))) add("ground");
    if (this.still >= STUCK_TICKS && me.stun === 0 && me.pinned === 0 && (this.offGraph || !me.grounded) && !swimmable(bodyLiquid(sim, me))) add("stuck");
    for (const k of [...this.since.keys()]) if (!seen.has(k)) this.since.delete(k);
    return (this.threatsMemo = out);
  }
}
