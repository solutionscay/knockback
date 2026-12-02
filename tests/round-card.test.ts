/**
 * The round card (#205): the card keeps the portrait, the name, the mood, one line, the model badge and the pips;
 * everything else is a list of facts behind key D and on the replay page, one panel per fighter per round.
 */
import { expect, test } from "bun:test";
import { initPhysics, Match } from "../src/sim";
import { CLASSIC } from "../src/sim/ruleset";
import type { Strategy } from "../src/sim/sim-types";
import { PlanBook } from "../src/site/plans";
import { roundFactsHtml, roundPanels } from "../src/site/round-facts";
import { dialogueFacts, dialogueHtml } from "../src/viewer/game-hud";
import { cardFacts, cardFoot, cardNameScale, ruleFires } from "../src/viewer/round-card";

const names = ["Troo", "Lug", "Tav", "Piston"];
const plan: Strategy = { target: "strongest", stance: "cover", weapons: ["grenade", "rocket", "shotgun"], retaliate: "attacker", build: { health: 2, weight: -1, power: -1 } } as Strategy;

test("the foot: ROUND n NEXT and pips only in a match with more than one round", () => {
  expect(cardFoot(2, { maxRounds: 3, winsToTake: 2 }, 1)).toEqual({ next: "ROUND 2 NEXT", pips: [true, false] });
  expect(cardFoot(1, { maxRounds: 3, winsToTake: 2 }, 0)).toEqual({ next: "ROUND 1 NEXT", pips: [false, false] });
  expect(cardFoot(5, { maxRounds: 5, winsToTake: 3 }, 2)!.pips).toEqual([true, true, false]);
  // the Arena's one-round match: no pips, no "ROUND n NEXT"
  expect(cardFoot(1, { maxRounds: 1, winsToTake: 1 }, 0)).toBeNull();
});

test("a long name is set smaller, never cut", () => {
  expect(cardNameScale("Troo")).toBe(1);
  expect(cardNameScale("Popnik")).toBeLessThan(1);
  expect(cardNameScale("Quowick")).toBeLessThan(cardNameScale("Popnik"));
  expect(cardNameScale("A-very-long-agent-name-indeed")).toBe(0.3);
});

test("rule counts come from the round's recorded firings", () => {
  const firings = [
    { fighter: 0, rule: 0, on: true },
    { fighter: 0, rule: 0, on: false },
    { fighter: 0, rule: 0, on: true },
    { fighter: 0, rule: 1, on: true },
    { fighter: 1, rule: 0, on: true },
    { fighter: 0, rule: 7, on: true }, // not one of its rules: ignored
  ];
  expect(ruleFires(firings, 0, 2)).toEqual([2, 1]);
  expect(ruleFires(firings, 1, 1)).toEqual([1]);
  expect(ruleFires(firings, 2, 2)).toEqual([0, 0]);
  expect(ruleFires(firings, 0, 0)).toEqual([]);
});

test("the facts: every item the old card carried, one per row", () => {
  const rows = cardFacts({
    strategy: { ...plan, rules: [{ label: "patch up" }, { label: "light the barrel" }] } as Strategy,
    names,
    lastSummary: "You dealt 40 damage.",
    lastRules: [{ label: "patch up", fires: 2 }, { label: "light the barrel", fires: 0 }],
    why: "Lug has the rocket.",
    madeBy: "answered in 3.2 s",
    look: "picked its own look",
  });
  expect(rows.map((r) => r.k)).toEqual(["LAST ROUND", "BUILD", "LEVELS", "PLAN", "TARGET", "WANTS", "RULES", "LAST ROUND'S RULES", "WHY", "PLAN MADE", "LOOK"]);
  const v = (k: string) => rows.find((r) => r.k === k)!.v;
  expect(v("LAST ROUND")).toBe("You dealt 40 damage.");
  expect(v("BUILD")).toBe("TANK");
  expect(v("LEVELS")).toBe("HP +2 · WGT −1 · PWR −1");
  expect(v("PLAN")).toBe("TAKE COVER · HIT FROM BEHIND: CHASE THE ATTACKER");
  expect(v("TARGET")).toBe("→ STRONGEST");
  expect(v("WANTS")).toBe("GRENADE > ROCKET > SHOTGUN");
  expect(v("RULES")).toBe("patch up · light the barrel");
  expect(v("LAST ROUND'S RULES")).toBe("patch up ×2 · light the barrel ×0");
  expect(v("WHY")).toBe("Lug has the rocket.");
});

test("the facts: a plain plan has only its own rows; a grudge names the fighter; a bad build shows no build", () => {
  const rows = cardFacts({ strategy: { target: "grudge", grudge: 1, stance: "rush", weapons: [] } as unknown as Strategy, names });
  expect(rows.map((r) => r.k)).toEqual(["BUILD", "PLAN", "TARGET", "WANTS"]);
  expect(rows.find((r) => r.k === "BUILD")!.v).toBe("BALANCED");
  expect(rows.find((r) => r.k === "TARGET")!.v).toBe("→ LUG");
  expect(rows.find((r) => r.k === "WANTS")).toEqual({ k: "WANTS", v: "ANYTHING", tone: "dim" });
  // a record is untrusted: an illegal build does not throw
  const bad = cardFacts({ strategy: { ...plan, build: { health: 9, weight: 9, power: 9 } } as Strategy, names });
  expect(bad.map((r) => r.k)).not.toContain("BUILD");
  // a record without firing counts lists last round's rules without a count
  expect(cardFacts({ strategy: plan, names, lastRules: [{ label: "patch up" }] }).find((r) => r.k === "LAST ROUND'S RULES")!.v).toBe("patch up");
});

test("the card's markup: portrait, name, mood, line, badge, pips and the chip; the facts only in the closed panel", async () => {
  await initPhysics();
  const m = new Match(42);
  const decisions = m.prepareRound();
  const beat = { kind: "dialogue", fighter: 2, phase: "intro", round: 1, duration: 2 } as const;
  const facts = dialogueFacts(m, decisions[2]!, beat);
  const html = dialogueHtml(m, facts, "house", beat);
  const card = html.slice(0, html.indexOf('<div class="facts">'));
  expect(card).toContain(`<div class="name"`);
  expect(card).toContain(m.names[2]!.toUpperCase());
  expect(card).toContain('class="mood"');
  expect(card).toContain('class="typed"');
  expect(card).toContain("kb-mb");
  expect(card).toContain("<svg");
  expect(card).toContain("ROUND 1 NEXT");
  expect(card.match(/<span class="pips">(.*?)<\/span>/)![1]!.split("<b").length - 1).toBe(m.ruleset.round.winsToTake);
  // #210: the chip's text in two parts (a small card shows "PLAN" only)
  expect(card).toContain("PLAN<span> AND RULES · D</span>");
  // nothing else on the card itself: the plan text is in the panel
  for (const word of ["WANTS", "TARGET", "BUILD", "RULES<", "LAST ROUND"]) expect(card).not.toContain(word);
  const panel = html.slice(html.indexOf('<div class="facts">'));
  for (const row of facts) expect(panel).toContain(`<span>${row.k}</span>`);
});

test("a one-round match: the card has no pips and no ROUND n NEXT", async () => {
  await initPhysics();
  const m = new Match(3, { ruleset: { ...CLASSIC, round: { ...CLASSIC.round, maxRounds: 1, winsToTake: 1 } } });
  const decisions = m.prepareRound();
  const beat = { kind: "dialogue", fighter: 0, phase: "intro", round: 1, duration: 2 } as const;
  const html = dialogueHtml(m, dialogueFacts(m, decisions[0]!, beat), "house", beat);
  expect(html).not.toContain("NEXT<");
  expect(html).not.toContain('class="pips"');
  expect(html).toContain('<div class="foot"></div>');
});

test("between rounds the facts carry last round's summary and rule counts", async () => {
  await initPhysics();
  const m = new Match(42);
  m.prepareRound();
  while (!m.step()) {
    /* round 1 */
  }
  m.finishRound();
  const decisions = m.prepareRound();
  const beat = { kind: "dialogue", fighter: 0, phase: "between", round: 2, duration: 2 } as const;
  const facts = dialogueFacts(m, decisions[0]!, beat);
  expect(facts[0]).toEqual({ k: "LAST ROUND", v: m.facts[0]!.stats.summary[0]! });
  const last = m.record.rounds[0]!.strategies[0]!.rules ?? [];
  if (last.length) expect(facts.find((r) => r.k === "LAST ROUND'S RULES")!.v).toBe(last.map((r, i) => `${r.label} ×${m.facts[0]!.stats.rules[0]![i]!.fires}`).join(" · "));
});

test("the replay page: one panel for each fighter for each round, from the record and the report", async () => {
  await initPhysics();
  const m = new Match(42);
  m.playToEnd();
  const rec = JSON.parse(JSON.stringify(m.record));
  const book = new PlanBook();
  book.record(rec);
  const summaries = m.facts.map((f) => Object.fromEntries(m.names.map((n, s) => [n, f.stats.summary[s]])));
  const panels = roundPanels(book.rounds, m.names, summaries);
  expect(panels.map((p) => p.round)).toEqual(rec.rounds.map((_: unknown, i: number) => i + 1));
  for (const p of panels) {
    expect(p.fighters.map((f) => f.name)).toEqual(m.names);
    for (const f of p.fighters) {
      const keys = f.rows.map((r) => r.k);
      // every panel: the build, the plan (stance tags), the target and the weapon wishes
      for (const k of ["BUILD", "PLAN", "TARGET", "WANTS"]) expect(keys).toContain(k);
      // from round 2 on: last round's summary, and its rule counts where the fighter had rules
      expect(keys.includes("LAST ROUND")).toBe(p.round > 1);
      if (p.round > 1) {
        expect(f.rows.find((r) => r.k === "LAST ROUND")!.v).toBe(m.facts[p.round - 2]!.stats.summary[f.seat]!);
        const last = rec.rounds[p.round - 2].strategies[f.seat].rules ?? [];
        expect(keys.includes("LAST ROUND'S RULES")).toBe(last.length > 0);
        // the counts read from the record's firings are the sim's own counts
        if (last.length && rec.rounds[p.round - 2].firings?.length) expect(f.rows.find((r) => r.k === "LAST ROUND'S RULES")!.v).toBe(last.map((r: { label: string }, i: number) => `${r.label} ×${m.facts[p.round - 2]!.stats.rules[f.seat]![i]!.fires}`).join(" · "));
      }
      if ((rec.rounds[p.round - 1].strategies[f.seat].rules ?? []).length) expect(keys).toContain("RULES");
    }
  }
  // the same rows the card shows behind key D (the card adds only how the plan was made and the look)
  const html = roundFactsHtml(panels, m.identities).s;
  expect(html.split('<article class="rf"').length - 1).toBe(panels.length * 4);
  expect(html).toContain("Round 2");
});

test("the replay page escapes what agents wrote", () => {
  const book = new PlanBook();
  book.record({ rounds: [{ strategies: [{ target: "nearest", stance: "rush", weapons: ["<img src=x>"], rules: [{ label: "<script>alert(1)</script>" }] }], meta: [{ why: "<b>because</b>" }] }] });
  const html = roundFactsHtml(roundPanels(book.rounds, ["<i>Evil</i>"]), []).s;
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<b>because");
  expect(html).not.toContain("<i>Evil");
});
