/**
 * One game flow (#206), the pure part: the screen to show, the viewer's pick (stored in the browser, locked when
 * the round starts, scored on the results screen), and the routes that must still resolve.
 */
import { expect, test } from "bun:test";
import { NO_RECORD, RESULTS_S, ROUTE_SCREEN, parsePick, parseRecord, pickAfter, pickFor, pickLine, pickOpen, recordAfter, scorePick, screenOf, type Pick, type RoundState } from "../src/site/flow";
import { route, SITE_PATHS } from "../src/site/route";

const M = "m_0123abcd";
const N = "m_89efcdab";
const thinking: RoundState = { match: M, phase: "thinking", sinceOverSec: 0 };
const fight: RoundState = { match: M, phase: "fight", sinceOverSec: 0 };
const over = (s: number): RoundState => ({ match: M, phase: "over", sinceOverSec: s });

test("the screens: entrance, then VS while the agents think, fight, results, next", () => {
  // the entrance is the front door, whatever the Arena does
  for (const r of [null, thinking, fight, over(1)]) expect(screenOf({ entered: false, connect: false }, r)).toBe("entrance");
  const in_ = { entered: true, connect: false };
  expect(screenOf(in_, null)).toBe("vs"); // nothing known yet: the line-up screen waits
  expect(screenOf(in_, thinking)).toBe("vs");
  expect(screenOf(in_, fight)).toBe("fight");
  expect(screenOf(in_, over(0))).toBe("results");
  expect(screenOf(in_, over(RESULTS_S - 0.1))).toBe("results");
  expect(screenOf(in_, over(RESULTS_S))).toBe("next");
  // the next round: back to VS
  expect(screenOf(in_, { match: N, phase: "thinking", sinceOverSec: 0 })).toBe("vs");
  // "Bring your agent" wins over the rest
  expect(screenOf({ entered: true, connect: true }, fight)).toBe("connect");
  expect(screenOf({ entered: false, connect: true }, null)).toBe("connect");
});

test("the old routes still resolve, and each has its place in the flow", () => {
  expect(route("/").page).toBe("lobby");
  expect(route("/lobby").page).toBe("lobby");
  expect(route("/lobby/").page).toBe("lobby");
  expect(route("/connect").page).toBe("connect");
  expect(route("/leaderboard").page).toBe("leaderboard");
  expect(route("/replays").page).toBe("replays");
  // one round live, one replay, one agent: unchanged
  expect(route("/watch/m_0123abcd")).toEqual({ page: "lobby", nav: "lobby", id: "m_0123abcd" });
  expect(route("/replay/m_0123abcd").page).toBe("replay");
  expect(route("/agent/Vanta").page).toBe("agent");
  for (const p of ["/lobby", "/connect", "/leaderboard", "/replays"]) {
    expect(SITE_PATHS as readonly string[]).toContain(p);
    expect(ROUTE_SCREEN[p]).toBeDefined();
    expect(route(p).page).not.toBe("unknown");
  }
  expect(ROUTE_SCREEN["/"]).toBe("entrance");
  expect(ROUTE_SCREEN["/lobby"]).toBe("entrance");
  expect(ROUTE_SCREEN["/connect"]).toBe("connect");
});

test("picks are open only while the agents think", () => {
  expect(pickOpen(thinking)).toBe(true);
  expect(pickOpen(fight)).toBe(false);
  expect(pickOpen(over(3))).toBe(false);
  expect(pickOpen(null)).toBe(false);
  expect(pickOpen({ match: null, phase: "thinking", sinceOverSec: 0 })).toBe(false);
});

test("a tap picks; another tap changes the pick; a tap on the picked fighter takes it back", () => {
  let p: Pick | null = null;
  p = pickAfter(p, { seat: 2, name: "Tav" }, thinking);
  expect(p).toEqual({ match: M, seat: 2, name: "Tav" });
  p = pickAfter(p, { seat: 0, name: "Troo" }, thinking);
  expect(p).toEqual({ match: M, seat: 0, name: "Troo" });
  p = pickAfter(p, { seat: 0, name: "Troo" }, thinking);
  expect(p).toBeNull();
  // a bad seat changes nothing
  expect(pickAfter(null, { seat: 4, name: "x" }, thinking)).toBeNull();
  expect(pickAfter(null, { seat: -1, name: "x" }, thinking)).toBeNull();
  expect(pickAfter(null, { seat: 1.5, name: "x" }, thinking)).toBeNull();
});

test("the pick locks when the round starts: it cannot be made, changed or taken back", () => {
  const p: Pick = { match: M, seat: 2, name: "Tav" };
  for (const r of [fight, over(0), over(20)]) {
    expect(pickAfter(p, { seat: 0, name: "Troo" }, r)).toEqual(p); // no change
    expect(pickAfter(p, { seat: 2, name: "Tav" }, r)).toEqual(p); // no take-back
    expect(pickAfter(null, { seat: 1, name: "Lug" }, r)).toBeNull(); // no late pick
  }
});

test("a pick belongs to its round: it is not carried into the next one", () => {
  const old: Pick = { match: M, seat: 2, name: "Tav" };
  const next: RoundState = { match: N, phase: "thinking", sinceOverSec: 0 };
  expect(pickFor(old, M)).toEqual(old);
  expect(pickFor(old, N)).toBeNull();
  expect(pickFor(old, null)).toBeNull();
  // in the next round the old pick is gone, and a tap makes a new one
  expect(pickAfter(old, { seat: 9, name: "x" }, next)).toBeNull();
  expect(pickAfter(old, { seat: 2, name: "Zap" }, next)).toEqual({ match: N, seat: 2, name: "Zap" });
  expect(pickAfter(old, { seat: 1, name: "Lug" }, { match: N, phase: "fight", sinceOverSec: 0 })).toBeNull();
});

test("the pick is scored against the winner", () => {
  const p: Pick = { match: M, seat: 2, name: "Tav" };
  expect(scorePick(p, { match: M, winner: 2 })).toBe("won");
  expect(scorePick(p, { match: M, winner: 0 })).toBe("lost");
  expect(scorePick(p, { match: M, winner: -1 })).toBe("lost"); // no winner: nobody was right
  expect(scorePick(null, { match: M, winner: 2 })).toBe("none");
  expect(scorePick(p, { match: N, winner: 2 })).toBe("none"); // a pick for another round does not count
});

test("the viewer's record: each round scored once; a wrong pick ends the run", () => {
  let r = NO_RECORD;
  r = recordAfter(r, M, "won");
  expect(r).toEqual({ picks: 1, wins: 1, streak: 1, last: M });
  expect(recordAfter(r, M, "won")).toBe(r); // a reload on the results screen adds nothing
  expect(recordAfter(r, N, "none")).toBe(r); // no pick, no change
  r = recordAfter(r, N, "won");
  expect(r).toEqual({ picks: 2, wins: 2, streak: 2, last: N });
  r = recordAfter(r, "m_00000001", "lost");
  expect(r).toEqual({ picks: 3, wins: 2, streak: 0, last: "m_00000001" });
});

test("the results line", () => {
  const p: Pick = { match: M, seat: 2, name: "Tav" };
  expect(pickLine(p, "won", { picks: 1, wins: 1, streak: 1, last: M })).toBe("YOU PICKED TAV · RIGHT");
  expect(pickLine(p, "won", { picks: 3, wins: 3, streak: 3, last: M })).toBe("YOU PICKED TAV · RIGHT · 3 IN A ROW");
  expect(pickLine(p, "lost", NO_RECORD)).toBe("YOU PICKED TAV · WRONG");
  expect(pickLine(null, "none", NO_RECORD)).toBe("");
  expect(pickLine(p, "none", NO_RECORD)).toBe("");
});

test("what the browser stored is checked before it is used", () => {
  expect(parsePick(JSON.stringify({ match: M, seat: 3, name: "Piston" }))).toEqual({ match: M, seat: 3, name: "Piston" });
  for (const bad of [null, undefined, "", "{", "null", "[]", JSON.stringify({ match: "nope", seat: 1 }), JSON.stringify({ match: M, seat: 7 }), JSON.stringify({ match: M, seat: "1" }), JSON.stringify({ match: `${M}<script>`, seat: 1 })]) expect(parsePick(bad)).toBeNull();
  expect(parsePick(JSON.stringify({ match: M, seat: 1, name: "x".repeat(99) }))!.name).toHaveLength(24);
  expect(parsePick(JSON.stringify({ match: M, seat: 1 }))!.name).toBe("");
  expect(parseRecord(JSON.stringify({ picks: 5, wins: 3, streak: 2, last: M }))).toEqual({ picks: 5, wins: 3, streak: 2, last: M });
  for (const bad of [null, "", "{", JSON.stringify({ picks: 1, wins: 2, streak: 0 }), JSON.stringify({ picks: -1, wins: 0, streak: 0 }), JSON.stringify({ picks: 2, wins: 1, streak: 2 }), JSON.stringify({ picks: 1.5, wins: 1, streak: 1 })]) expect(parseRecord(bad)).toEqual(NO_RECORD);
  expect(parseRecord(JSON.stringify({ picks: 1, wins: 1, streak: 1, last: "bad" })).last).toBeNull();
});
