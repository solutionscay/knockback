// #211: the screens after a round: what the round-end card and the win screen say, and where the round's numbers went.
import { expect, test } from "bun:test";
import { POINTS, Tally } from "../src/flow/score";
import { initPhysics, Match } from "../src/sim";
import { roundPanels } from "../src/site/round-facts";
import { PlanBook } from "../src/site/plans";
import { celebrateHtml, roundEndHtml } from "../src/viewer/game-hud";
import { pointsLine, roundEndWords, roundScore, winLine, winnerFirst } from "../src/viewer/round-end";

test("the round-end card's words: the round and why, who won what, and the note before a decider", () => {
  const base = { reason: "last-standing", winsToTake: 2, maxRounds: 3 };
  expect(roundEndWords({ ...base, round: 1, wins: [0, 1, 0, 0], decided: false })).toEqual({ kicker: "ROUND 1 · LAST ONE STANDING", verdict: "WINS THE ROUND", note: "" });
  expect(roundEndWords({ ...base, round: 2, wins: [0, 2, 0, 0], decided: true })).toEqual({ kicker: "ROUND 2 · LAST ONE STANDING", verdict: "TAKES THE MATCH", note: "" });
  // one round each after two rounds: the last round decides
  expect(roundEndWords({ ...base, round: 2, wins: [1, 1, 0, 0], decided: false }).note).toBe("ONE ROUND LEFT · WINNER TAKES ALL");
  expect(roundEndWords({ ...base, round: 1, reason: "time-out", wins: [1, 0, 0, 0], decided: false }).kicker).toBe("ROUND 1 · TIME!");
  // a one-round match (every Arena round): no round number, and the round is the whole fight
  expect(roundEndWords({ reason: "last-standing", winsToTake: 1, maxRounds: 1, round: 1, wins: [0, 0, 1, 0], decided: true })).toEqual({ kicker: "LAST ONE STANDING", verdict: "WINS THE ROUND", note: "" });
});

test("the round score: pips per fighter, the leaders marked; none in a one-round match", () => {
  const s = roundScore(["A", "B", "C", "D"], [1, 0, 1, 0], { winsToTake: 2, maxRounds: 3 })!;
  expect(s.map((e) => e.pips)).toEqual([[true, false], [false, false], [true, false], [false, false]]);
  expect(s.map((e) => e.lead)).toEqual([true, false, true, false]);
  expect(roundScore(["A", "B", "C", "D"], [0, 0, 0, 0], { winsToTake: 2, maxRounds: 3 })!.some((e) => e.lead)).toBe(false);
  expect(roundScore(["A", "B", "C", "D"], [0, 1, 0, 0], { winsToTake: 1, maxRounds: 1 })).toBeNull();
});

test("the win screen's line and a scoreboard row's points line", () => {
  expect(winLine({ wins: [0, 2, 0, 0], winner: 1, rounds: 2, maxRounds: 3, decidedBy: "two-wins" })).toBe("2 ROUNDS TO 0");
  expect(winLine({ wins: [1, 2, 0, 0], winner: 1, rounds: 3, maxRounds: 3, decidedBy: "two-wins" })).toBe("2 ROUNDS TO 1");
  expect(winLine({ wins: [1, 1, 1, 0], winner: 2, rounds: 3, maxRounds: 3, decidedBy: "decider" })).toBe("WON THE DECIDING ROUND · 3 ROUNDS");
  expect(winLine({ wins: [0, 0, 1, 0], winner: 2, rounds: 1, maxRounds: 1, decidedBy: "two-wins" })).toBe("LAST ONE STANDING");
  expect(pointsLine(2, 3, POINTS)).toBe(`2 ROUNDS +${2 * POINTS.win} · 3 KO +${3 * POINTS.ko}`);
  expect(pointsLine(1, 0, POINTS)).toBe(`1 ROUND +${POINTS.win}`);
  expect(pointsLine(0, 0, POINTS)).toBe("");
});

test("the win screen's scoreboard: the match winner first, then the session order, ties included (#216)", () => {
  const t = new Tally();
  // points 9, 5, 9, 2: fighters 0 and 2 tie on points, fighter 2 has more wins
  t.points = [9, 5, 9, 2];
  t.wins = [1, 0, 2, 0];
  expect(t.ranking()).toEqual([2, 0, 1, 3]);
  // the winner has fewer points than two others: first all the same, the rest keep their order
  expect(winnerFirst(t.ranking(), 1)).toEqual([1, 2, 0, 3]);
  expect(winnerFirst(t.ranking(), 3)).toEqual([3, 2, 0, 1]);
  // the winner in a tie: the other fighter of the tie stays in its place among the rest
  expect(winnerFirst(t.ranking(), 0)).toEqual([0, 2, 1, 3]);
  // already the leader: no change
  expect(winnerFirst(t.ranking(), 2)).toEqual([2, 0, 1, 3]);
  // full ties on points and wins: id order behind the winner
  t.points = [4, 4, 4, 4];
  t.wins = [1, 1, 1, 1];
  expect(winnerFirst(t.ranking(), 2)).toEqual([2, 0, 1, 3]);
});

test("the win screen's markup: the winner's row is rank 1 and the champ, the points unchanged (#216)", async () => {
  const { m, win } = await play(7);
  const t = new Tally();
  // the winner trails the session
  t.points = [0, 0, 0, 0].map((_, id) => (id === m.winner ? 1 : 10 + id));
  const html = celebrateHtml(m, t, [0, 0, 0, 0], 3, [], ["", "", "", ""]);
  const ranks = [...html.matchAll(/<div class="row( champ)?"[\s\S]*?<span class="rank">(\d)<\/span>[\s\S]*?<span class="pts">(\d+)<\/span>/g)].map((r) => [!!r[1], r[2], r[3]]);
  expect(ranks[0]).toEqual([true, "1", "1"]);
  expect(ranks.map((r) => r[1])).toEqual(["1", "2", "3", "4"]);
  expect(ranks.slice(1).map((r) => r[0])).toEqual([false, false, false]);
  // the others in points order: highest first
  expect(ranks.slice(1).map((r) => Number(r[2]))).toEqual([...ranks.slice(1).map((r) => Number(r[2]))].sort((a, b) => b - a));
  expect(win).toContain('class="row champ"');
});

/** A whole house-bot match, played to the end; the markup of each round-end card and of the win screen. */
async function play(seed: number) {
  await initPhysics();
  const m = new Match(seed);
  const tally = new Tally();
  const points = [0, 0, 0, 0];
  const ends: string[] = [];
  const house = ["house", "house", "house", "house"];
  while (!m.over) {
    const facts = m.playRound();
    const res = m.results[m.results.length - 1]!;
    for (const sc of tally.add(res)) points[sc.fighter]! += sc.total;
    ends.push(roundEndHtml(m, facts, res.reason, [], [], house));
  }
  return { m, ends, win: celebrateHtml(m, tally, points, 0, [], house) };
}

test("the screens' markup: the winner, the result and the score, and no stats table", async () => {
  const { m, ends, win } = await play(42);
  const first = ends[0]!;
  expect(first).toContain("ROUND 1 · ");
  expect(first).toContain(`>${m.names[m.results[0]!.winner]!.toUpperCase()}</div>`);
  expect(first).toContain("WINS THE ROUND");
  expect(first).toContain('class="score"');
  expect(first).toContain("kb-mb");
  expect(ends[ends.length - 1]!).toContain("TAKES THE MATCH");
  // the round's numbers are not on the card
  for (const e of ends) for (const word of ["dealt ", "took ", "hurt most by"]) expect(e).not.toContain(word);
  const w = m.names[m.winner]!.toUpperCase();
  expect(win).toContain(`${w} WINS</div>`);
  expect(win).toContain(winLine({ wins: m.wins, winner: m.winner, rounds: m.round, maxRounds: m.ruleset.round.maxRounds, decidedBy: m.decidedBy() }));
  expect(win.match(/class="row/g)!.length).toBe(4);
  expect(win).toContain("NEXT MATCH");
  expect(win).not.toContain('class="bar"');
});

test("the round's numbers are on the replay page: every round's panel ends with how the round went", async () => {
  await initPhysics();
  const m = new Match(42);
  m.playToEnd();
  const book = new PlanBook();
  book.record(JSON.parse(JSON.stringify(m.record)));
  const summaries = m.facts.map((f) => Object.fromEntries(m.names.map((n, seat) => [n, f.stats.summary[seat]])));
  const panels = roundPanels(book.rounds, m.names, summaries);
  expect(panels.length).toBe(m.facts.length);
  for (const p of panels)
    for (const f of p.fighters) {
      const last = f.rows[f.rows.length - 1]!;
      expect(last).toEqual({ k: "THIS ROUND", v: m.facts[p.round - 1]!.stats.summary[f.seat]! });
    }
  // the last round's numbers are there too (no later round card carries them)
  expect(panels[panels.length - 1]!.fighters[m.winner]!.rows.some((r) => r.k === "THIS ROUND")).toBe(true);
  // a record without a report: no row
  expect(roundPanels(book.rounds, m.names).every((p) => p.fighters.every((f) => !f.rows.some((r) => r.k === "THIS ROUND")))).toBe(true);
});
