/**
 * Knockback simulation core. Pure TypeScript + Rapier (deterministic build).
 * No rendering, no wall clock, no Math.random: same seed + same inputs =
 * same state, in Bun and in the browser.
 *
 * The level is procedurally generated from the seed (levelgen.ts) and almost
 * all of it can be destroyed (terrain.ts). Trig is only done through the
 * polynomial dsin/dcos (dmath.ts), so the JS side does not drift between engines.
 */
import RAPIER from "@dimforge/rapier2d-deterministic-compat";
import { DT, G, groups, type Blast } from "./constants";
import { Mat, type Grid } from "./grid";
import { generateLevel, type LevelDef } from "./levelgen";
import { type PropKind } from "./level-config";
import { NavGraph } from "./nav";
import { strategyBuild, type Build } from "./build";
import { CLASSIC, themedRuleset, type Ruleset } from "./ruleset";
import { addTeleportLinks, useTeleportPad } from "./teleport-pads";
import { LiquidState, riseFlood, updateLiquids } from "./sim-liquid";
import { oneWayHooks, updateOneWay } from "./sim-oneway";
import { Rng } from "./rng";
import { explode } from "./sim-blast";
import { damageFighter, knockOut, removeFighterBody } from "./sim-damage";
import { EntityStore } from "./sim-entities";
import { clearOutsideWeapons } from "./weapon-spots";
import { applyItem, checkPickups, items, randomPower, setPrefs, spawnItem, skyDrop, stockArmory, supplyDrop, tickPowers, wantsWeapon } from "./sim-items";
import { addFighter, applyInput, checkGrounded } from "./sim-movement";
import { addProp, dangers, updateObjects } from "./sim-objects";
import { crumbleUnder, flushTerrain } from "./sim-terrain";
import { buildChains, updateChains, type Chain } from "./sim-chains";
import { updateFire } from "./sim-fire";
import { type CellFire } from "./sim-ignite";
import { ALL_WEAPONS, AMMO_WEAPONS, NO_INPUT, SEAT_LOOKS, type Entity, type ExplosionKind, type Fighter, type ForceField, type Input, type ItemType, type LiveGround, type Mine, type Rocket, type SimEvent, type Weapon } from "./sim-types";
import { type Look } from "./identity";
import { updateLiveGround } from "./sim-lightning";
import { updateMines } from "./sim-mines";
import { updateFields } from "./sim-field";
import { updateRockets } from "./sim-weapons";
import { SimZone, zonePush } from "./sim-zone";
import { bodyHeights, TacticalMap } from "./tactical";
import { Terrain } from "./terrain";


let rapierReady: Promise<void> | null = null;
export function initPhysics(): Promise<void> {
  if (!rapierReady) rapierReady = RAPIER.init();
  return rapierReady;
}

const ALL = 0xffff;
const SHOT_FILTER = groups(ALL, G.TERRAIN | G.FIGHTER | G.PROP);

/** The seat that acts k-th (inputs, then pickups) at `tick`, of n: the first seat turns with the tick, so no seat is
 * always first in a trade of blows or a race for an item (#159) */
export const actSeat = (tick: number, k: number, n: number) => (tick + k) % n;

export class Sim {
  readonly level: LevelDef;
  readonly grid: Grid;
  /** The level's navigation graph: every fighter has the same mobility, so one graph serves them all. */
  nav: NavGraph;
  /** Cover spots, high ground and sightlines (#38): rebuilt with the nav graph when terrain breaks. */
  tactical: TacticalMap;
  /** Highest walkable surface at the start of the round (#41: soft ceiling and jetpack ceiling are measured from it). */
  readonly topY: number;
  navVersion = 0;
  private lastNavTick = -999;
  readonly rng: Rng;
  /** the sky drops' own stream of the round seed (#16) */
  private readonly skyRng: Rng;
  /** the force field drop's own stream of the round seed (#40): the other drops stay as they were */
  readonly fieldRng: Rng;
  readonly world: RAPIER.World;
  readonly terrain: Terrain;
  tick = 0;
  fighters: Fighter[] = [];
  readonly entityStore: EntityStore;
  get entities() {
    return this.entityStore.entities;
  }
  rockets: Rocket[] = [];
  mines: Mine[] = [];
  /** platform chains (#34), grid scan order */
  readonly chains: Chain[];
  /** static anchor cell index -> its chain */
  readonly chainByCell = new Map<number, Chain>();
  /** burning static cells (#33): grid index -> fire */
  readonly fires = new Map<number, CellFire>();
  /** live ground (#72): floor strips electrified by lightning bolts, in the order they were made */
  liveGround: LiveGround[] = [];
  /** deployed force fields (#40), in the order they went up */
  fields: ForceField[] = [];
  events: SimEvent[] = [];
  /** the safe zone: its edges lo..hi (#156: each stops where a fighter can hold it, so not always centred on the
   * level's zoneCenter), their middle and half-width, and the half-width it starts at */
  zone: { lo: number; hi: number; center: number; half: number; startHalf: number };
  /** Sandbox switch (tests): when false the zone neither shrinks nor pushes. */
  zoneEnabled = true;
  /** The round is decided (set by the fight once one fighter or none is left): the walls stop, no more supply drops. */
  roundOver = false;
  private supplyCount = 0;
  /** where weapons were picked up lately (#95: new weapons keep away from them), pruned as spots are chosen */
  recentPickups: { x: number; y: number; tick: number }[] = [];
  /** last tick a fighter damaged another fighter (anti-stalemate clock) */
  lastClashTick: number;
  /** tick sudden death started this round, or -1 */
  suddenDeath = -1;
  private readonly zoneBehavior = new SimZone();
  readonly initialCells: number;
  stats = {
    blocksDestroyed: 0,
    cratesDestroyed: 0,
    barrelsExploded: 0,
    tntExploded: 0,
    gasLaunched: 0,
    glassShattered: 0,
    weightsDropped: 0,
    bounces: 0,
    chainBarrels: 0,
    barrelToBarrel: 0,
    explosions: 0,
    propsDropped: 0,
    cellsDestroyed: 0,
    cellsDetached: 0,
    piecesFallen: 0,
    platformsFallen: 0,
    chainsBroken: 0,
    platformsSwung: 0,
    platformsDropped: 0,
    firesStarted: 0,
    cellsIgnited: 0,
    cellsBurnedDown: 0,
    cellsBurnedOut: 0,
    propsIgnited: 0,
    propsBurnedOff: 0,
    fightersIgnited: 0,
    flamePulses: 0,
    /** #100 */
    wallJumps: 0,
    digPunches: 0,
    platformDrops: 0,
  };

  /** The round's ruleset: the match's, with the theme's physics applied (#94; the same object when they are 1). */
  readonly ruleset: Ruleset;
  /** #100: per seat, whether jump-through platforms hold the fighter this tick (sim-oneway.ts) */
  readonly oneWayLand: boolean[] = [true, true, true, true];
  private readonly hooks = oneWayHooks(this);
  private readonly eventQueue = new RAPIER.EventQueue(false);
  /** #94: liquids, sand, mud and ice (inactive on a level with none) */
  readonly liquids: LiquidState;

  /** builds: each seat's build for the round (#79); a missing one is neutral */
  constructor(seed: number, level?: LevelDef, looks: Look[] = SEAT_LOOKS, readonly baseRuleset: Ruleset = CLASSIC, builds: readonly (Build | undefined)[] = []) {
    const ruleset = baseRuleset;
    this.lastClashTick = ruleset.zone.suddenDeath.graceTicks > 0 ? -1 : 0;
    this.level = level ?? generateLevel(seed, undefined, ruleset);
    this.ruleset = themedRuleset(baseRuleset, this.level.theme);
    this.grid = this.level.grid.clone();
    this.rng = new Rng(seed);
    this.skyRng = new Rng((seed ^ 0x2545f491) >>> 0);
    this.fieldRng = new Rng((seed ^ 0x5f3759df) >>> 0);
    this.world = new RAPIER.World({ x: 0, y: -this.ruleset.combat.gravity });
    this.world.timestep = DT;
    this.entityStore = new EntityStore(this.world);
    this.terrain = new Terrain(this.world, this.grid);
    this.liquids = new LiquidState(this.grid, this.terrain.version);
    this.chains = buildChains(this);
    for (const ch of this.chains) this.chainByCell.set(this.grid.idx(ch.cx, ch.cy), ch);
    this.nav = NavGraph.fromGrid(this.grid, 2, this.ruleset);
    addTeleportLinks(this);
    this.tactical = new TacticalMap(this.grid, this.nav, this.ruleset.tactics.stances.map, bodyHeights(this.ruleset));
    this.topY = this.nav.surfaces.reduce((top, s) => Math.max(top, s.y), 0);
    this.navVersion = this.terrain.version;
    this.initialCells = this.grid.countSolid() - this.grid.countMat(Mat.Bedrock);
    const startHalf = this.level.width / 2 - this.ruleset.zone.boundary.edgeInset;
    const c = this.level.zoneCenter;
    this.zone = { lo: c - startHalf, hi: c + startHalf, center: c, half: startHalf, startHalf };
    this.zoneBehavior.init(this);
    for (const p of this.level.props) this.addProp(p.kind, p.x, p.y, p);
    // two power-ups waiting up high: a reason to climb
    const high = this.nav.surfaces.filter((s) => s.y > 3.5 && s.x1 - s.x0 >= 2 && Math.abs((s.x0 + s.x1) / 2 - this.zone.center) < 18);
    for (let i = 0; i < 2 && high.length; i++) {
      const s = high.splice(this.rng.int(0, high.length - 1), 1)[0]!;
      const power = randomPower(this.rng, this.ruleset);
      if (power) this.spawnItem(power, (s.x0 + s.x1) / 2, s.y + 0.4);
    }
    // seat order is shuffled by seed so no seat owns a spawn
    const spawns = this.rng.shuffle(this.level.spawns.slice());
    for (let i = 0; i < 4; i++) addFighter(this, i, looks[i] ?? SEAT_LOOKS[i]!, spawns[i]!.x, spawns[i]!.y, strategyBuild(builds[i]));
    stockArmory(this, spawns);
  }

  addProp(kind: PropKind, x: number, yBottom: number, spec?: { ax?: number; ay?: number; len?: number }): Entity {
    return addProp(this, kind, x, yBottom, spec);
  }

  setPrefs(id: number, prefs: readonly Weapon[]) {
    setPrefs(this, id, prefs);
  }

  /** `ammo`: the loose item's count (none = a full one). */
  wantsWeapon(f: Fighter, w: Weapon, ammo?: number): boolean {
    return wantsWeapon(f, w, this.ruleset, ammo);
  }

  spawnItem(type: ItemType, x: number, y: number, vx = 0, vy = 0): Entity {
    return spawnItem(this, type, x, y, vx, vy);
  }

  /** `ammo`: a weapon's count (none = a full one, #95). */
  applyItem(f: Fighter, item: ItemType, ammo?: number) {
    return applyItem(this, f, item, ammo);
  }

  items(): Entity[] {
    return items(this);
  }

  explode(x: number, y: number, spec: Blast, kind: ExplosionKind, owner: number, depth: number, chainFrom: string | null) {
    explode(this, x, y, spec, kind, owner, depth, chainFrom);
  }

  damageFighter(f: Fighter, dmg: number, source: number, kbx: number, kby: number, cause: string, hx: number, hy: number) {
    damageFighter(this, f, dmg, source, kbx, kby, cause, hx, hy);
  }

  dangers(): { x: number; y: number; r: number }[] {
    return dangers(this);
  }

  /** The zone `ticks` from now (sudden death included), as [lo, hi]: where to stand. */
  zoneAhead(ticks: number): [number, number] {
    return this.zoneBehavior.ahead(this, ticks);
  }

  // ----------------------------------------------------------------- queries

  /** After the opening grace and quiet window, push for contact without announcing sudden death. */
  get openingPressure(): boolean {
    const sd = this.ruleset.zone.suddenDeath;
    return this.zoneEnabled && this.lastClashTick < 0 && this.tick >= sd.graceTicks + sd.quietTicks;
  }

  alive(): Fighter[] {
    return this.fighters.filter((f) => f.alive);
  }

  pos(f: Fighter): { x: number; y: number } {
    const t = f.entity.body.translation();
    return { x: t.x, y: t.y };
  }

  vel(f: Fighter): { x: number; y: number } {
    const v = f.entity.body.linvel();
    return { x: v.x, y: v.y };
  }

  feetY(f: Fighter): number {
    return f.entity.body.translation().y - this.ruleset.combat.fighter.halfHeight - this.ruleset.combat.fighter.radius;
  }

  weapon(f: Fighter): Weapon {
    return f.weapons[f.slot];
  }

  entityOf(c: RAPIER.Collider): Entity | undefined {
    return this.entityStore.entityOf(c);
  }

  /** First thing hit by a ray. entity null + terrain true = static level cells. */
  raycast(x: number, y: number, dx: number, dy: number, maxDist: number, exclude?: RAPIER.Collider) {
    const ray = new RAPIER.Ray({ x, y }, { x: dx, y: dy });
    const hit = this.world.castRay(ray, maxDist, true, undefined, SHOT_FILTER, exclude);
    if (!hit) return null;
    const entity = this.entityOf(hit.collider) ?? null;
    return { dist: hit.timeOfImpact, entity, terrain: !entity };
  }

  /** Share of the original destructible cells destroyed or knocked loose. */
  destroyedShare(): number {
    return (this.stats.cellsDestroyed + this.stats.cellsDetached) / Math.max(1, this.initialCells);
  }

  // -------------------------------------------------------------------- step

  step(inputs: readonly Input[]) {
    const tick = this.tick;
    const z = this.zone;
    if (this.zoneEnabled && !this.roundOver) {
      this.zoneBehavior.update(this, tick);
    }
    const opening = this.ruleset.pickups.armory.spread;
    if (!this.roundOver && opening.enabled && opening.skyDrops > 0 && tick === opening.skyDropTicks) skyDrop(this, this.skyRng);
    clearOutsideWeapons(this);
    if (!this.roundOver && tick >= this.ruleset.pickups.supply.firstTick && (tick - this.ruleset.pickups.supply.firstTick) % this.ruleset.pickups.supply.interval === 0) supplyDrop(this, this.supplyCount++);

    // the fighters act in an order that turns with the tick (#159): in seat order, seat 0's swing landed first in every
    // trade of blows and won the rounds' close duels more often
    const n = this.fighters.length;
    for (let k = 0; k < n; k++) {
      const f = this.fighters[actSeat(tick, k, n)]!;
      if (!f.alive) continue;
      tickPowers(this, f);
      applyInput(this, f, inputs[f.id] ?? NO_INPUT);
      if (!this.roundOver) zonePush(this, f);
      else {
        // the walls stopped: nobody is outside any more (a winner caught outside at the decision included)
        f.outsideZone = false;
        f.outsideTicks = 0;
      }
    }
    this.softCeiling();
    updateRockets(this);
    updateMines(this);
    updateFields(this);
    updateObjects(this);
    updateChains(this);
    updateFire(this);
    if (!this.roundOver && this.ruleset.arena.flood.themes.includes(this.level.theme)) riseFlood(this);
    if (this.liquids.on) updateLiquids(this);
    updateLiveGround(this);
    flushTerrain(this);
    updateOneWay(this);

    const pre: { x: number; y: number }[] = this.fighters.map((f) => (f.removed ? { x: 0, y: 0 } : this.vel(f)));
    // Rapier runs the contact filter only with an event queue (nothing raises events: it stays empty)
    this.world.step(this.eventQueue, this.hooks);

    for (const f of this.fighters) {
      if (f.removed) continue;
      const p = this.pos(f);
      if (!f.alive) {
        if (p.y < this.ruleset.combat.fighter.ringOutY - 6 || tick - f.koTick > 150) removeFighterBody(this, f);
        continue;
      }
      const v = this.vel(f);
      const wasGrounded = f.grounded;
      f.grounded = checkGrounded(this, f);
      if (f.grounded) {
        f.airJumped = false;
        f.wallSide = 0;
        const s = this.nav.surfaceAt(p.x, this.feetY(f));
        if (s) f.surface = s.id;
        if (!wasGrounded && pre[f.id]!.y < -4) this.events.push({ type: "land", tick, fighter: f.id, speed: -pre[f.id]!.y });
        crumbleUnder(this, f, p.x);
      }
      const ex = pre[f.id]!.x;
      const ey = pre[f.id]!.y - this.ruleset.combat.gravity * DT;
      const dv = Math.sqrt((v.x - ex) * (v.x - ex) + (v.y - ey) * (v.y - ey));
      if (dv > this.ruleset.combat.fighter.impactThreshold) {
        const dmg = (dv - this.ruleset.combat.fighter.impactThreshold) * this.ruleset.combat.fighter.impactDamagePerMs;
        const src = tick - f.lastHitTick < this.ruleset.combat.attributionTicks ? f.lastHitBy : -1;
        this.events.push({ type: "impact", tick, fighter: f.id, damage: dmg, x: p.x, y: p.y });
        this.damageFighter(f, dmg, src, 0, 0, "impact", p.x, p.y);
        if (!f.alive) continue;
      }
      const ringX = this.level.width / 2 + this.ruleset.combat.fighter.ringOutMargin;
      if (p.y < this.ruleset.combat.fighter.ringOutY || p.x < -ringX || p.x > ringX) {
        knockOut(this, f, "ringout", p.x, p.y);
        continue;
      }
    }
    // pickups: two fighters on one item in the same tick, the first checked gets it. In seat order, seat 0 won every
    // such race (#159: a seat bias, once sudden-death drops landed where both survivors run for them); the order turns
    // with the tick
    for (let k = 0; k < n; k++) {
      const f = this.fighters[actSeat(tick, k, n)]!;
      if (f.removed || !f.alive) continue;
      if (this.level.teleportPads) useTeleportPad(this, f);
      const here = this.pos(f);
      checkPickups(this, f, here.x, here.y);
    }
    // world-out and debris cleanup
    for (const e of [...this.entities.values()]) {
      if (e.dead || e.kind === "fighter") continue;
      const t = e.body.translation();
      if (t.y < -25 || t.x < -70 || t.x > 70) {
        this.entityStore.remove(e);
        continue;
      }
      if (e.kind === "chunk" && e.cells!.length <= this.ruleset.arena.terrain.debris.smallCells && tick - e.born > this.ruleset.arena.terrain.debris.smallTicks) {
        this.events.push({ type: "break", tick, entity: e.id, kind: "chunk", x: t.x, y: t.y, hw: e.hw, hh: e.hh });
        this.entityStore.remove(e);
      }
    }
    if (this.terrain.version !== this.navVersion && tick - this.lastNavTick >= 20) this.rebuildNav();
    this.tick++;
  }

  /** #41: above the soft ceiling, upward speed decays (air drag) instead of hitting a wall. */
  private softCeiling() {
    const launch = this.ruleset.combat.launch;
    if (launch.ceilingDrag <= 0) return;
    const keep = Math.max(0, 1 - launch.ceilingDrag * DT);
    const ceiling = this.topY + launch.ceilingAbove;
    for (const f of this.fighters) {
      if (f.removed) continue;
      const v = f.entity.body.linvel();
      if (v.y > 0 && this.feetY(f) > ceiling) f.entity.body.setLinvel({ x: v.x, y: v.y * keep }, true);
    }
  }

  private rebuildNav() {
    this.nav = NavGraph.fromGrid(this.grid, 2, this.ruleset);
    addTeleportLinks(this);
    this.tactical = new TacticalMap(this.grid, this.nav, this.ruleset.tactics.stances.map, bodyHeights(this.ruleset));
    this.navVersion = this.terrain.version;
    this.lastNavTick = this.tick;
    for (const f of this.fighters) {
      if (!f.alive) continue;
      const p = this.pos(f);
      const s = this.nav.surfaceAt(p.x, this.feetY(f), 1);
      f.surface = s ? s.id : -1;
    }
  }

  // -------------------------------------------------------------------- hash

  /** FNV-1a over the Rapier snapshot, the grid, and all game state. */
  hash(): string {
    let h = 0x811c9dc5;
    const mix = (b: number) => {
      h ^= b & 0xff;
      h = Math.imul(h, 0x01000193) >>> 0;
    };
    const snap = this.world.takeSnapshot();
    for (let i = 0; i < snap.length; i++) mix(snap[i]!);
    const g = this.grid;
    for (let i = 0; i < g.mat.length; i++) mix(g.mat[i]!);
    const hb = new Uint8Array(g.hp.buffer);
    for (let i = 0; i < hb.length; i += 8) for (let k = 0; k < 8; k++) mix(hb[i + k]!);
    const buf = new DataView(new ArrayBuffer(8));
    const num = (n: number) => {
      buf.setFloat64(0, n);
      for (let i = 0; i < 8; i++) mix(buf.getUint8(i));
    };
    num(this.tick);
    for (const d of this.level.drains ?? []) { num(d.x0); num(d.x1); num(d.top); num(d.x); num(d.y); num(d.direction); }
    for (const pad of this.level.teleportPads ?? []) { num(pad.x); num(pad.y); }
    if (this.liquids.floodHeight !== null) num(this.liquids.floodHeight);
    num(this.suddenDeath);
    num(this.lastClashTick);
    for (const f of this.fighters) {
      num(f.hp);
      num(f.alive ? 1 : 0);
      num(f.stun);
      num(f.slot);
      num(ALL_WEAPONS.indexOf(f.weapons[0]) * 10 + ALL_WEAPONS.indexOf(f.weapons[1]));
      for (const w of ALL_WEAPONS) num(f.cooldown[w]);
      num(f.power.shield + f.power.speed * 1e3 + f.power.heavy * 1e6 + f.power.damage * 1e9 + f.power.jump * 1e12);
      num(f.power.jetpack);
      num(f.jetting ? 1 : 0);
      num(f.aimX);
      num(f.aimY);
      num(f.burning);
      num(f.burnBy);
      num(f.railCharge);
      num(f.scope);
      num(f.pinned);
      num(f.chilled);
      num(f.shockCd);
      num(f.teleportLocked ? 1 : 0);
      num(f.teleportReadyAt);
      num(f.dropTicks * 4 + f.wallSide + 1);
      num(f.forceField);
      for (const weapon of AMMO_WEAPONS) num(f.ammo[weapon]);
    }
    for (const r of this.rockets) {
      num(r.x);
      num(r.y);
      num(r.vx);
      num(r.vy);
    }
    for (const m of this.mines) {
      for (const value of [m.id, m.owner, m.x, m.y, m.vx, m.vy, m.born, m.armedAt]) num(value);
      if (m.mount?.kind === "terrain") {
        num(1); num(m.mount.cx); num(m.mount.cy);
      } else if (m.mount?.kind === "entity") {
        num(2); num(m.mount.id); num(m.mount.x); num(m.mount.y);
      } else num(0);
    }
    for (const e of this.entities.values()) {
      num(e.id);
      if (e.kind === "waterTank" || e.kind === "oilTank") num(e.kind === "waterTank" ? 1 : 2);
      num(e.ammo ?? -1);
      num(e.hp);
      num(e.fuse ?? -1);
      num(e.thrust ?? -1);
      num(e.burn ?? 0);
      if (e.cells) for (const c of e.cells) num(c.hp + (c.burn ?? 0) * 1e3 + (c.charred ? 1e6 : 0));
    }
    for (const [i, fire] of [...this.fires.entries()].sort((a, b) => a[0] - b[0])) {
      num(i);
      num(fire.burn);
      num(fire.by);
    }
    for (const strip of this.liveGround) {
      for (const value of [strip.id, strip.owner, strip.born, strip.ticks, strip.points.length]) num(value);
      for (const p of strip.points) {
        num(p.x);
        num(p.y);
      }
    }
    for (const fl of this.fields) for (const value of [fl.id, fl.owner, fl.x, fl.y, fl.r, fl.born, fl.ticks, fl.hp, fl.stopped.length]) num(value);
    for (let i = 0; i < g.flags.length; i++) if (g.flags[i]) num(i * 8 + g.flags[i]!);
    // #94: only a level with liquids, sand, mud or ice hashes them (every other level's hash is as before)
    num(this.liquids.on ? 1 : 0); // a burst can activate liquid flow on dry ground
    if (this.liquids.on) {
      for (let i = 0; i < g.liq.length; i++) if (g.liq[i]) num(i * 8 + g.liq[i]!);
      for (const [i, fire] of [...this.liquids.oilFires.entries()].sort((a, b) => a[0] - b[0])) {
        num(i);
        num(fire.t);
        num(fire.by);
      }
    }
    for (const ch of this.chains) {
      num(ch.hp);
      num(ch.piece);
    }
    for (const s of this.rng.state()) num(s);
    for (const s of this.skyRng.state()) num(s);
    for (const s of this.fieldRng.state()) num(s);
    return h.toString(16).padStart(8, "0");
  }
}
