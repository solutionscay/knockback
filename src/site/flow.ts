/**
 * One game flow (#206), the pure part: which of the six screens shows, and the viewer's pick. No DOM, no network.
 *
 *   entrance -> (bring your agent) -> vs -> fight -> results -> next -> vs ...
 *
 * The viewer's pick is per viewer: it lives in this browser (localStorage), it is never sent to the server, and
 * there is no shared tally. It locks when the round starts and is scored on the results screen.
 */

// ------------------------------------------------------------------ the screens

export type Screen = "entrance" | "connect" | "vs" | "fight" | "results" | "next";

/** What the page knows about the Arena round on now (from the stream and GET /api/queue). */
export interface RoundState {
  /** the round's match id, or null before the first round is known */
  match: string | null;
  /** thinking: the agents plan (about 30 s); fight: the round plays; over: it has a winner and playback reached it */
  phase: "thinking" | "fight" | "over";
  /** seconds since playback reached the result (the results screen, then the next screen) */
  sinceOverSec: number;
}

/** How long the results screen stays before the "next fight" screen (s). */
export const RESULTS_S = 8;

/**
 * The screen to show. `entered`: the visitor pressed "Watch the fight" (or came by a link to one round); until then
 * the entrance is up, over the live arena. `connect`: the visitor opened "Bring your agent" (the /connect route).
 */
export function screenOf(view: { entered: boolean; connect: boolean }, round: RoundState | null): Screen {
  if (view.connect) return "connect";
  if (!view.entered) return "entrance";
  if (!round || !round.match) return "vs";
  if (round.phase === "thinking") return "vs";
  if (round.phase === "fight") return "fight";
  return round.sinceOverSec < RESULTS_S ? "results" : "next";
}

/** Where each old page went: the screen its route opens. Every old route still resolves (route.ts). */
export const ROUTE_SCREEN: Readonly<Record<string, Screen | "champions" | "replays">> = {
  "/": "entrance",
  "/lobby": "entrance",
  "/connect": "connect",
  "/leaderboard": "champions",
  "/replays": "replays",
};

// ------------------------------------------------------------------ the viewer's pick

export interface Pick {
  /** the round's match id */
  match: string;
  /** the seat picked, 0-3 */
  seat: number;
  /** the fighter's name then (for the results line, if the page reloads) */
  name: string;
}

export const PICK_KEY = "knockback.pick.v1";
export const PICK_RECORD_KEY = "knockback.pick-record.v1";
const SEATS = 4;
const MATCH_RE = /^m_[0-9a-f]{8}$/;

/** Picks are open only while the agents think: from the round's start no pick can be made or changed. */
export const pickOpen = (round: RoundState | null): boolean => !!round?.match && round.phase === "thinking";

/**
 * The pick after the viewer taps a fighter. While picks are open a tap picks that fighter, a tap on another fighter
 * changes the pick, and a tap on the picked fighter takes the pick back. Once the round has started, or for another
 * round than the one on now, nothing changes.
 */
export function pickAfter(current: Pick | null, tap: { seat: number; name: string }, round: RoundState | null): Pick | null {
  const mine = current && round?.match === current.match ? current : null;
  if (!pickOpen(round)) return mine;
  if (!Number.isInteger(tap.seat) || tap.seat < 0 || tap.seat >= SEATS) return mine;
  if (mine?.seat === tap.seat) return null;
  return { match: round!.match!, seat: tap.seat, name: tap.name.slice(0, 24) };
}

/** The pick that counts for a round: only one made for that round. A pick for an older round is not carried over. */
export const pickFor = (current: Pick | null, match: string | null): Pick | null => (current && match && current.match === match ? current : null);

export type PickResult = "won" | "lost" | "none";

/** The pick scored against the round's winner (seat; -1: no winner). No pick: "none". */
export function scorePick(pick: Pick | null, result: { match: string; winner: number }): PickResult {
  if (!pick || pick.match !== result.match) return "none";
  return pick.seat === result.winner ? "won" : "lost";
}

/** The viewer's own record, kept in the browser: picks scored, picks won, the run of wins, and the last round scored. */
export interface PickRecord {
  picks: number;
  wins: number;
  streak: number;
  last: string | null;
}

export const NO_RECORD: PickRecord = { picks: 0, wins: 0, streak: 0, last: null };

/** The record after a round is scored. A round is scored once (a reload on the results screen adds nothing). */
export function recordAfter(rec: PickRecord, match: string, result: PickResult): PickRecord {
  if (result === "none" || rec.last === match) return rec;
  const won = result === "won";
  return { picks: rec.picks + 1, wins: rec.wins + (won ? 1 : 0), streak: won ? rec.streak + 1 : 0, last: match };
}

/** "YOU PICKED TROO · RIGHT · 3 IN A ROW" (the results screen's line; "" with no pick). */
export function pickLine(pick: Pick | null, result: PickResult, rec: PickRecord): string {
  if (!pick || result === "none") return "";
  const head = `YOU PICKED ${pick.name.toUpperCase()}`;
  if (result === "lost") return `${head} · WRONG`;
  return `${head} · RIGHT${rec.streak > 1 ? ` · ${rec.streak} IN A ROW` : ""}`;
}

// ------------------------------------------------------------------ storage (localStorage holds text; treat it as untrusted)

export function parsePick(raw: string | null | undefined): Pick | null {
  try {
    const o = JSON.parse(raw ?? "null") as Partial<Pick> | null;
    if (!o || typeof o.match !== "string" || !MATCH_RE.test(o.match)) return null;
    if (!Number.isInteger(o.seat) || o.seat! < 0 || o.seat! >= SEATS) return null;
    return { match: o.match, seat: o.seat!, name: typeof o.name === "string" ? o.name.slice(0, 24) : "" };
  } catch {
    return null;
  }
}

export function parseRecord(raw: string | null | undefined): PickRecord {
  try {
    const o = JSON.parse(raw ?? "null") as Partial<PickRecord> | null;
    const n = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1e6 ? v : null);
    const picks = n(o?.picks);
    const wins = n(o?.wins);
    const streak = n(o?.streak);
    if (picks === null || wins === null || streak === null || wins > picks || streak > wins) return NO_RECORD;
    return { picks, wins, streak, last: typeof o!.last === "string" && MATCH_RE.test(o!.last) ? o!.last : null };
  } catch {
    return NO_RECORD;
  }
}
