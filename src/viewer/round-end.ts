/**
 * The screens after a round (#211), the pure part: what the round-end card and the win screen say. They keep the
 * facts a viewer can take in while they are up: who won, why, the round score, the points. The round's detailed
 * numbers (damage dealt and taken, who hurt whom most) are not on these screens: the next round card has them behind
 * key D ("LAST ROUND") and the replay page lists them for every round. No DOM here.
 */

export interface RoundEndInput {
  /** the round that just ended (1-based) */
  round: number;
  /** how it ended ("time-out", else the last fighter standing) */
  reason: string;
  /** rounds won by each fighter, this round included */
  wins: readonly number[];
  winsToTake: number;
  maxRounds: number;
  /** this round decided the match */
  decided: boolean;
}

export interface RoundEndWords {
  /** the small line over the name: "ROUND 1 · LAST ONE STANDING"; a one-round match has no round number */
  kicker: string;
  /** under the name: "WINS THE ROUND", or "TAKES THE MATCH" when a match of several rounds is decided */
  verdict: string;
  /** "ONE ROUND LEFT · WINNER TAKES ALL" before a deciding last round, else empty */
  note: string;
}

export function roundEndWords(i: RoundEndInput): RoundEndWords {
  const why = i.reason === "time-out" ? "TIME!" : "LAST ONE STANDING";
  const many = i.maxRounds > 1;
  const decider = !i.decided && many && Math.max(0, ...i.wins) === i.winsToTake - 1 && i.round === i.maxRounds - 1;
  return {
    kicker: many ? `ROUND ${i.round} · ${why}` : why,
    verdict: i.decided && many ? "TAKES THE MATCH" : "WINS THE ROUND",
    note: decider ? "ONE ROUND LEFT · WINNER TAKES ALL" : "",
  };
}

export interface ScoreEntry {
  seat: number;
  name: string;
  /** one pip per round needed to take the match; true = a round won */
  pips: boolean[];
  /** no fighter has won more rounds (and this one has won at least one) */
  lead: boolean;
}

/** The round score: every fighter's pips, in seat order. Null in a one-round match: there is nothing to count. */
export function roundScore(names: readonly string[], wins: readonly number[], rounds: { winsToTake: number; maxRounds: number }): ScoreEntry[] | null {
  if (rounds.maxRounds <= 1) return null;
  const top = Math.max(0, ...wins);
  return names.map((name, seat) => {
    const w = wins[seat] ?? 0;
    return { seat, name, pips: Array.from({ length: Math.max(1, rounds.winsToTake) }, (_, k) => k < w), lead: w > 0 && w === top };
  });
}

/**
 * The win screen's line under the title: "2 ROUNDS TO 0", or "WON THE DECIDING ROUND · 3 ROUNDS"; a one-round
 * match (every Arena round) says "LAST ONE STANDING".
 */
export function winLine(i: { wins: readonly number[]; winner: number; rounds: number; maxRounds: number; decidedBy: "two-wins" | "decider" }): string {
  if (i.maxRounds <= 1) return "LAST ONE STANDING";
  if (i.decidedBy === "decider") return `WON THE DECIDING ROUND · ${i.rounds} ROUNDS`;
  const mine = i.wins[i.winner] ?? 0;
  const next = Math.max(0, ...i.wins.filter((_, k) => k !== i.winner));
  return `${mine} ROUND${mine === 1 ? "" : "S"} TO ${next}`;
}

/** A scoreboard row's small line: where this match's points came from ("2 ROUNDS +6 · 3 KO +3"); empty with none. */
export function pointsLine(wins: number, kos: number, points: { win: number; ko: number }): string {
  return [wins ? `${wins} ROUND${wins > 1 ? "S" : ""} +${wins * points.win}` : "", kos ? `${kos} KO +${kos * points.ko}` : ""].filter(Boolean).join(" · ");
}

/** The win screen's scoreboard order (#216): the match winner first, then the others in the session ranking's order. */
export function winnerFirst(ranking: readonly number[], winner: number): number[] {
  return ranking.includes(winner) ? [winner, ...ranking.filter((id) => id !== winner)] : [...ranking];
}
