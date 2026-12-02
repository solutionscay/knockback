/**
 * The round card (#205), the pure part. The card before and between rounds keeps a fighter's portrait, name, mood,
 * one line, model badge and round pips. Everything else it used to carry (the last-round summary, the build, the
 * weapon wishes, the target, the stance tags, the rules and last round's rule counts) is a list of facts: the card
 * shows it behind key D, and the replay page shows it as one panel per fighter per round. No DOM here.
 */
import { buildLevels, buildShape, strategyBuild, type Build } from "../sim/build";
import type { Strategy } from "../sim/sim-types";
import { retaliateText, stanceText, targetText } from "./callouts";
import type { DetailRow } from "./hud-strip";

/** The name's size on the card, as a share of the full size: about 5 wide letters fit the card at full size. */
export const cardNameScale = (name: string): number => Math.max(0.3, Math.min(1, 5.2 / Math.max(1, name.length)));

/** The widths of Arial Black's capitals and digits (the card's name font), in em. */
const CAP_EM: Record<string, number> = {
  A: 0.78, B: 0.78, C: 0.78, D: 0.78, E: 0.72, F: 0.67, G: 0.83, H: 0.83, I: 0.39, J: 0.67, K: 0.83, L: 0.67, M: 0.94, N: 0.83, O: 0.83, P: 0.72, Q: 0.83,
  R: 0.78, S: 0.72, T: 0.72, U: 0.83, V: 0.78, W: 1, X: 0.78, Y: 0.78, Z: 0.72, " ": 0.33, "-": 0.33, ".": 0.33, _: 0.5, "!": 0.33,
};
/**
 * How wide a name is on the card, in em (#210): the sum of its capitals' widths. The card sets the name's size from
 * it (style.css: the room right of the portrait divided by this), so a name never runs off a narrow card. Never under
 * 2: a very short name is limited by the card's height, not its width.
 */
export function cardNameEms(name: string): number {
  let w = 0;
  for (const ch of name.toUpperCase()) w += CAP_EM[ch] ?? (ch >= "0" && ch <= "9" ? 0.67 : 0.83);
  return Math.max(2, +w.toFixed(2));
}

/**
 * The name's font size on a card W x H px (#210), the rule style.css applies: the full size (22 HUD units, less for
 * a long name), or less when the room right of the portrait is narrower than the name. `portrait`: the upright
 * layout (the words under the colour panel, across the card).
 */
export function cardNameSize(name: string, W: number, H: number, portrait = W <= H): number {
  const u = Math.min(H / 100, (W * 0.9) / 100);
  const room = portrait ? W - 10 * u : W * 0.555 - 6 * u;
  return Math.min((portrait ? 17 : 22) * u * cardNameScale(name), room / cardNameEms(name));
}

/**
 * The card's foot. "ROUND 2 NEXT" and the fighter's round pips show only in a match with more than one round; a
 * one-round match (every Arena round) has neither.
 */
export function cardFoot(round: number, rounds: { maxRounds: number; winsToTake: number }, wins: number): { next: string; pips: boolean[] } | null {
  if (rounds.maxRounds <= 1) return null;
  return { next: `ROUND ${round} NEXT`, pips: Array.from({ length: Math.max(1, rounds.winsToTake) }, (_, k) => k < wins) };
}

/** How often each of a fighter's `n` rules started in a round, from the round's recorded firings (#104). */
export function ruleFires(firings: readonly { fighter: number; rule: number; on: boolean }[], fighter: number, n: number): number[] {
  const out = Array.from({ length: Math.max(0, n) }, () => 0);
  for (const f of firings) if (f.on && f.fighter === fighter && f.rule >= 0 && f.rule < out.length) out[f.rule]!++;
  return out;
}

export interface CardFactsInput {
  /** the plan for the round ahead */
  strategy: Strategy;
  names: string[];
  /** last round in one line ("You dealt 40 and took 12..."); between rounds only */
  lastSummary?: string;
  /** last round's rules and how often each started; `fires` undefined: the record has no count */
  lastRules?: readonly { label: string; fires?: number }[];
  /** the agent's reason for this plan (#10) */
  why?: string;
  /** how the plan was made, when not by a house bot ("answered in 3.2 s", "timed out · bot plan") */
  madeBy?: string;
  /** how the fighter got its look, on the first card ("picked its own look") */
  look?: string;
}

const up = (s: string) => s.toUpperCase();
const safeBuild = (b: Build | undefined): Build | null => {
  try {
    return strategyBuild(b);
  } catch {
    return null; // a record is untrusted: an illegal build shows no build row
  }
};

/** The facts that left the card, one per row, in the order the old card had them. */
export function cardFacts(i: CardFactsInput): DetailRow[] {
  const s = i.strategy;
  const rows: DetailRow[] = [];
  if (i.lastSummary) rows.push({ k: "LAST ROUND", v: i.lastSummary });
  const b = safeBuild(s.build);
  if (b) {
    rows.push({ k: "BUILD", v: up(buildShape(b)), tone: "accent" });
    if (buildLevels(b) !== "BALANCED") rows.push({ k: "LEVELS", v: buildLevels(b) });
  }
  rows.push({ k: "PLAN", v: up(`${stanceText(s.stance)} · hit from behind: ${retaliateText(s.retaliate)}`) });
  rows.push({ k: "TARGET", v: `→ ${up(targetText(s, i.names))}` });
  rows.push(s.weapons?.length ? { k: "WANTS", v: up(s.weapons.join(" > ")) } : { k: "WANTS", v: "ANYTHING", tone: "dim" });
  if (s.rules?.length) rows.push({ k: "RULES", v: s.rules.map((r) => r.label).join(" · "), tone: "rule" });
  if (i.lastRules?.length) rows.push({ k: "LAST ROUND'S RULES", v: i.lastRules.map((r) => (r.fires === undefined ? r.label : `${r.label} ×${r.fires}`)).join(" · ") });
  if (i.why) rows.push({ k: "WHY", v: i.why });
  if (i.madeBy) rows.push({ k: "PLAN MADE", v: up(i.madeBy), tone: "dim" });
  if (i.look) rows.push({ k: "LOOK", v: up(i.look), tone: "dim" });
  return rows;
}

/** How long an open facts panel may hold the card (seconds): long enough to read, short enough not to stall a live match. */
export const FACTS_HOLD_S = 12;
