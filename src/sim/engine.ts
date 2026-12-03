/**
 * The engine stamp (#88, #146): which engine a match was played on. A sim change that moves the golden hashes leaves
 * older records unreplayable; the server keeps them (training data) but never shows or re-simulates them.
 *
 * The stamp is worked out, not bumped by hand: one reference round on EVERY theme in the registry (ALL_THEMES, so a
 * new theme is covered the day it is added), each forced to its theme (house bots in every seat, the example souls,
 * Classic, one full round: its pools, coolant, slime, mud banks and low gravity all play). The stamp folds every
 * round's final hash into one: a change to the sim, the house bots or one theme's rules that moves any of those
 * rounds moves the stamp. (Before this, one round on one map, which happened to be the junkyard, made the stamp; water
 * and space changes left it alone.) A change that still leaves every reference round alone is caught where it
 * matters: a record that no longer reaches its stored hash is marked older at that point (recordEngine, and the
 * server's replay of a stored round).
 *
 * The final duel too: each theme has a second reference round, on a seed whose last two fighters end up bare-handed
 * (DUEL_SEEDS). Seed 88 never reaches that phase on any map, so #213 (pickup or opponent in an unarmed duel) changed
 * how about 3% of LAN rounds replay and left the stamp alone. The engine-stamp test checks each duel round still
 * reaches a bare-handed duel; when a change moves one off it, pick the next seed that does.
 *
 * Needs initPhysics() first. Worked out once per process (about 6 s on an M-series Mac, CPU).
 */
import { exampleSouls } from "./souls";
import type { FightRecord } from "./fight";
import { Match, type MatchRecord } from "./match";
import { CLASSIC, type Ruleset } from "./ruleset";
import { ALL_THEMES, type Theme } from "./themes";

/** The stamp of a match whose engine was not the current one when it was checked (a record from before stamps). */
export const OLDER_ENGINE = "older";

const REFERENCE_SEED = 88;
/** Per theme, a seed whose Classic reference round ends in a bare-handed duel of the last two (the final duel). */
export const DUEL_SEEDS: Readonly<Record<Theme, number>> = {
  warehouse: 26, rooftop: 48, junkyard: 32, construction: 57, beach: 12, forest: 30, cave: 48, space: 2, testbed: 23,
};
let stamp: string | null = null;

/** Ticks of a round's final duel: two fighters left, neither holding a weapon. */
const duelTicks = new WeakMap<FightRecord, number>();
export function finalDuelTicks(f: FightRecord): number {
  return duelTicks.get(f) ?? 0;
}

/** One reference round on a theme: `base` with only that theme enabled, one round, played to the end. */
export function referenceRound(theme: Theme, base: Ruleset = CLASSIC, seed = REFERENCE_SEED): FightRecord {
  const ruleset: Ruleset = { ...base, arena: { ...base.arena, enabledThemes: [theme] }, round: { ...base.round, maxRounds: 1, winsToTake: 1 } };
  const m = new Match(seed, { souls: exampleSouls(), ruleset });
  m.prepareRound();
  const sim = m.fight!.sim;
  let duel = 0;
  while (!m.step()) {
    const live = sim.alive();
    if (live.length === 2 && live.every((f) => f.weapons.every((w) => w === "fist"))) duel++;
  }
  m.finishRound();
  const r = m.record.rounds[0]!;
  if (r.fight.level.theme !== theme) throw new Error(`engine stamp: the ${theme} reference round played on ${r.fight.level.theme}`);
  duelTicks.set(r.fight, duel);
  return r.fight;
}

/** A theme's reference round's final hash. */
export function referenceHash(theme: Theme, base: Ruleset = CLASSIC): string {
  return referenceRound(theme, base).finalHash;
}

let rounds: Record<Theme, FightRecord> | null = null;
let duels: Record<Theme, FightRecord> | null = null;

/** This engine's reference rounds on Classic, one per theme in the registry (in registry order; played once per process). */
export function referenceRounds(): Readonly<Record<Theme, FightRecord>> {
  return (rounds ??= Object.fromEntries(ALL_THEMES.map((t) => [t, referenceRound(t)])) as Record<Theme, FightRecord>);
}

/** This engine's final-duel reference rounds on Classic, one per theme (DUEL_SEEDS; played once per process). */
export function duelRounds(): Readonly<Record<Theme, FightRecord>> {
  return (duels ??= Object.fromEntries(ALL_THEMES.map((t) => [t, referenceRound(t, CLASSIC, DUEL_SEEDS[t])])) as Record<Theme, FightRecord>);
}

/** Every reference hash the stamp folds: `theme` for the seed-88 round, `theme:duel` for the final-duel round. */
export function referenceHashes(): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(referenceRounds()).map(([t, f]) => [t, f.finalHash])),
    ...Object.fromEntries(Object.entries(duelRounds()).map(([t, f]) => [`${t}:duel`, f.finalHash])),
  };
}

/** The stamp for a set of reference hashes: `e-` and an FNV-1a fold of every `theme:hash` (any one moving moves it). */
export function stampOf(hashes: Readonly<Record<string, string>>): string {
  let h = 0x811c9dc5;
  for (const [t, v] of Object.entries(hashes)) for (const ch of `${t}:${v};`) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return `e-${h.toString(16).padStart(8, "0")}`;
}

/** The current engine's stamp (worked out once per process). */
export function engineStamp(): string {
  return (stamp ??= stampOf(referenceHashes()));
}

/** A record as saved, with the engine stamp new records carry (absent on records from before stamps). */
export type StampedRecord = MatchRecord & { engine?: string };

/**
 * Was this record made on the current engine? Another engine's stamp answers at once (older). A record with this
 * engine's stamp, or with none (from before stamps), is replayed: current only if every round reaches its recorded
 * hash (a sim change the reference round missed is caught here). For offline scripts (training, stats, the #88 detector).
 */
export function recordEngine(rec: StampedRecord): "current" | "older" {
  if (typeof rec.engine === "string" && rec.engine !== engineStamp()) return "older";
  try {
    if (!rec.rounds?.length) return "older";
    const m = new Match(rec.seed, { recorded: rec });
    while (!m.over && m.round < rec.rounds.length) m.playRound();
    return m.diverged < 0 && m.round === rec.rounds.length ? "current" : "older";
  } catch {
    return "older";
  }
}
