/**
 * The decision layer (#218): the one place that says what a fighter is doing now, and why.
 *
 * The plan decides what the bot is trying to do: stance, target, weapons, retaliate and rules come from the plan and
 * nowhere else. The needs below are only ways to carry the plan out:
 *
 *   Survive    something is hurting the fighter now (fire, a flame, a blast, the zone, bad ground, stuck). The only
 *              need that outranks the plan. Narrow and brief: when the danger ends, the next decision is the plan's,
 *              and the stance's chosen spots are kept, so the bot goes back to them.
 *   Arm        get a weapon the plan can use
 *   Fight      hurt the plan's target, from the stance's ground
 *   Position   be where the stance wants the fighter
 *   Unstick    the plan produced nothing for a while: one short step off it, then the plan again
 *
 * Pressure (sudden death, two left, opening pressure, a calm spell) is a number that changes the stance's own values.
 * It never swaps the stance.
 *
 * A new threat is noticed late, by the soul's reaction delay plus a seeded jitter (its own stream, in a fixed order:
 * the same seed gives the same fight).
 *
 * The thought (need and reason) is what the viewer shows behind DETAILS. It is never hashed.
 */
import { Rng } from "./rng";
import type { Ruleset } from "./ruleset";
import type { Senses, Threat, ThreatKind } from "./senses";
import type { Sim } from "./sim";
import type { Fighter, Stance } from "./sim-types";

export type Need = "Survive" | "Arm" | "Fight" | "Position" | "Unstick";

export interface Thought {
  need: Need;
  reason: string;
  /** the tick it was last set */
  tick: number;
}

/** What Survive does about the threat it acts on. */
export type SurviveMode = "water" | "leave" | "hit back" | "move on" | "into zone" | "step off" | "jump out" | "free";

export class Brain {
  thought: Thought = { need: "Position", reason: "", tick: -1 };
  /** the threat Survive acts on now (noticed, the most urgent), or null: the plan drives */
  threat: Threat | null = null;
  /** flame: hit the attacker back instead of leaving (the carried weapon reaches it now) */
  fightBack = -1;
  /** the last rung of the never-idle ladder: walking this way until this tick */
  unstickUntil = -1;
  unstickDir: 1 | -1 = 1;
  /** times the plan was left for one step this fight (stats: a plan that needs it often shows up) */
  unsticks = 0;
  /** ticks Survive drove this fight (stats: it must stay brief) */
  surviveTicks = 0;
  private readonly rng: Rng;
  private readonly noticeAt = new Map<ThreatKind, number>();
  private nextLook: number;
  /** stall watch: where and when the plan last produced something */
  private anchor: { x: number; y: number } | null = null;
  private lastUseful = 0;
  /** pressure: when two were first left, and when opening pressure was first seen */
  private duelSince = -1;
  private openingSince = -1;

  constructor(readonly fighterId: number, seed: number, private readonly reactionTicks: number) {
    this.rng = new Rng((Math.imul(seed ^ 0x2f6b1d35, 0x9e3779b1) ^ (fighterId * 0x85ebca6b)) >>> 0);
    this.nextLook = fighterId;
  }

  /** Say what the fighter is doing. Survive and Unstick are not overwritten by the plan's needs on the same tick. */
  think(need: Need, reason: string, tick: number) {
    const t = this.thought;
    if (t.tick === tick && (t.need === "Survive" || t.need === "Unstick") && need !== "Survive" && need !== "Unstick") return;
    this.thought = { need, reason, tick };
  }

  /** The thought as one line: `Arm (cover): shotgun 6 m`. */
  line(stance: Stance): string {
    const t = this.thought;
    if (!t.reason) return t.need;
    return t.need === "Survive" || t.need === "Unstick" ? `${t.need}: ${t.reason}` : `${t.need} (${stance}): ${t.reason}`;
  }

  /**
   * Look at the threats (every decideTicks, and every tick while one is acted on) and pick the one Survive acts on:
   * the most urgent that has been present for the reaction delay. Null: nothing hurts, or not noticed yet.
   */
  look(sim: Sim, me: Fighter, senses: Senses): Threat | null {
    const tuning = sim.ruleset.tactics.brain;
    if (!me.alive || me.removed) return (this.threat = null);
    if (sim.tick < this.nextLook && !this.threat) return null;
    this.nextLook = sim.tick + tuning.decideTicks;
    const threats = senses.threats;
    for (const k of [...this.noticeAt.keys()]) if (!threats.some((t) => t.kind === k)) this.noticeAt.delete(k);
    let pick: Threat | null = null;
    for (const t of threats) {
      let at = this.noticeAt.get(t.kind);
      if (at === undefined) {
        // one draw per new threat, in the order the senses list them
        at = t.since + Math.max(0, this.reactionTicks + this.rng.int(-tuning.reaction.jitter, tuning.reaction.jitter));
        this.noticeAt.set(t.kind, at);
      }
      if (!pick && sim.tick >= at) pick = t;
    }
    return (this.threat = pick);
  }

  /**
   * Pressure, 0 to 1 (#218): what the forced "rush" became. A calm spell past the stance's calm time, two left,
   * sudden death and opening pressure each raise it over time; hurting someone drops it, except in the endgame. `full`: ticks it has been 1.
   */
  pressure(sim: Sim, stance: Stance, lastDealt: number, lastTaken: number): { p: number; full: number } {
    const t = sim.ruleset.tactics;
    const pr = t.brain.pressure;
    const tick = sim.tick;
    let p = 0, full = -Infinity;
    const rise = (elapsed: number, ramp: number, start = 0) => {
      const v = Math.min(1, start + ((1 - start) * Math.max(0, elapsed)) / ramp);
      p = Math.max(p, v);
      full = Math.max(full, elapsed - ramp);
    };
    // the endgame (two left, sudden death): the pressure rises from its start and stays; a hit does not drop it, and
    // the last rule (close to weapon range) follows pressAfter later whatever happens: the endgame is there to end the
    // round (the old brain rushed from its first tick)
    const endgame = (since: number, ramp: number, start = 0) => {
      const elapsed = tick - since;
      p = Math.max(p, Math.min(1, start + ((1 - start) * Math.max(0, elapsed)) / ramp));
      if (elapsed >= ramp) full = Math.max(full, elapsed - ramp);
    };
    if (stance !== "rush") {
      const calm = stance === "overwatch" ? t.stances.overwatch.calmTicks : stance === "hold" ? t.stances.hold.calmTicks : t.patience.calmTicks;
      rise(tick - Math.max(lastDealt, lastTaken) - calm, pr.calmRamp);
    }
    if (sim.alive().length === 2) {
      if (this.duelSince < 0) this.duelSince = tick;
      endgame(this.duelSince, pr.duelRamp, pr.duelStart);
    } else this.duelSince = -1;
    if (sim.suddenDeath >= 0) endgame(sim.suddenDeath, pr.suddenRamp);
    if (sim.openingPressure) {
      if (this.openingSince < 0) this.openingSince = tick;
      rise(tick - Math.max(lastDealt, this.openingSince), pr.suddenRamp);
    } else this.openingSince = -1;
    return { p, full: p >= 1 ? Math.max(0, full) : 0 };
  }

  /**
   * The stall watch, with each tick's outcome: the plan is producing something when the fighter covers ground, shoots,
   * or cannot act. True on the tick the last rung starts (the caller clears the failure memory).
   */
  watchStall(sim: Sim, me: Fighter, useful: boolean, tuning: Ruleset["tactics"]["brain"]): boolean {
    const p = sim.pos(me);
    const tick = sim.tick;
    if (this.threat) this.surviveTicks++;
    if (!this.anchor || useful || this.threat || tick < this.unstickUntil) {
      this.anchor = { x: p.x, y: p.y };
      this.lastUseful = tick;
      return false;
    }
    if (Math.hypot(p.x - this.anchor.x, p.y - this.anchor.y) >= tuning.stallMove) {
      this.anchor = { x: p.x, y: p.y };
      this.lastUseful = tick;
      return false;
    }
    if (tick - this.lastUseful < tuning.stallTicks) return false;
    this.unstickUntil = tick + tuning.unstickTicks;
    this.unstickDir = sim.zone.center >= p.x ? 1 : -1;
    this.unsticks++;
    this.lastUseful = tick;
    return true;
  }
}

/** The reaction delay of a soul's temperament, in ticks. */
export function reactionTicks(ruleset: Ruleset, temperament: string | undefined): number {
  const r = ruleset.tactics.brain.reaction as Record<string, number>;
  return (temperament !== undefined ? r[temperament] : undefined) ?? r.base!;
}
