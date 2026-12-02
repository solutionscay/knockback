import { beforeAll, expect, test } from "bun:test";
import { checkRule, Grid, initPhysics, Mat, NO_INPUT, Sim, validateRuleset, type LevelDef } from "../src/sim";
import { Controller } from "../src/sim/controller";
import { Liquid } from "../src/sim/grid";

beforeAll(initPhysics);

function shore(themes: string[]) {
  const grid = new Grid(60, 32, -15, -4);
  grid.fillRect(1, 0, 58, 7, Mat.Bedrock);
  grid.set(3, 8, Mat.Rock);
  grid.liq[grid.idx(4, 8)] = Liquid.Oil;
  const level: LevelDef = { seed: 1, attempt: 0, name: "shore", theme: "beach", grid, minX: -15, maxX: 15,
    width: 30, towers: 0, walls: [], zoneCenter: 0, bridges: 0, platforms: 0, pits: [],
    spawns: [-8, -4, 4, 8].map(x => ({ x, y: 0 })), props: [] };
  const rules = validateRuleset({ arena: { flood: { themes, firstTick: 2, intervalTicks: 3, riseRows: 2 } } });
  return new Sim(1, level, undefined, rules);
}

test("two incoming tides fill low ground on schedule and keep pits, solids, and oil intact", () => {
  const play = () => {
    const sim = shore(["beach"]);
    const inputs = Array(4).fill(NO_INPUT);
    for (let i = 0; i < 2; i++) sim.step(inputs);
    expect(sim.liquids.floodHeight).toBeNull();
    sim.step(inputs);
    expect(sim.liquids.floodHeight).toBe(0.5);
    expect(sim.grid.liqAt(10, 8)).toBe(Liquid.Water);
    expect(sim.grid.liqAt(0, 8)).toBe(Liquid.None);
    expect(sim.grid.liqAt(3, 8)).toBe(Liquid.None);
    expect(sim.grid.liqAt(4, 8)).toBe(Liquid.Oil);
    for (let i = 0; i < 10; i++) sim.step(inputs);
    expect(sim.liquids.floodHeight).toBe(1);
    expect(sim.events.filter(e => e.type === "floodRise").map(e => e.tick)).toEqual([2, 5]);
    return sim.hash();
  };
  expect(play()).toBe(play());
});

test("maps outside the flood rotation stay dry and the ruleset controls the plan trigger", () => {
  const sim = shore([]);
  for (let i = 0; i < 12; i++) sim.step(Array(4).fill(NO_INPUT));
  expect(sim.liquids.floodHeight).toBeNull();
  const rule = { when: "flood_rising", do: "stance", stance: "overwatch", label: "take high ground" } as const;
  expect(checkRule(rule, 0, sim.ruleset)).toBeTruthy();
  expect(checkRule(rule, 0)).toBeNull();
  for (const patch of [{ themes: ["ocean"] }, { intervalTicks: 0 }, { riseRows: 0 }, { riseRows: 1.5 }, { firstTick: 1.5 }, { startHeight: 500 }, { wetGoalCost: -1 }])
    expect(() => validateRuleset({ arena: { flood: patch } })).toThrow();
});


test("a shared-controller plan switches stance when the tide arrives", () => {
  const sim = shore(["beach"]);
  const ctl = new Controller(0, 0);
  ctl.setStrategy({ ...ctl.strategy, rules: [{ when: "flood_rising", do: "stance", stance: "overwatch", label: "high ground" }] }, sim);
  for (let i = 0; i <= sim.ruleset.tactics.ruleEval.everyTicks; i++) {
    ctl.rules.evaluate(sim, ctl, sim.fighters[0]!);
    if (i <= 2) expect(ctl.rules.stance()).toBeNull();
    sim.step(Array(4).fill(NO_INPUT));
  }
  expect(ctl.rules.stance()).toBe("overwatch");
});
