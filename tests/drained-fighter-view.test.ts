// A swimmer swept into a drain (#173) strokes in the tick the drain takes its body out of the world: the viewer got a
// "jump" for a fighter with no body and asked for its position (a Rapier trap, which froze the live viewer and the
// teaser on LAN round arena-1609097537, forest).
import { beforeAll, expect, test } from "bun:test";
import { initPhysics, Sim } from "../src/sim";
import { removeFighterBody } from "../src/sim/sim-damage";
import { SceneEffects } from "../src/viewer/scene-effects";

beforeAll(initPhysics);

test("effects for a fighter whose body is gone draw nothing and do not touch the body", () => {
  const sim = new Sim(1);
  const f = sim.fighters[0]!;
  removeFighterBody(sim, f);
  const view = { recoil: 0, wingT: 0, sx: 1, sy: 1, flashT: 0 };
  const fighters = { get: () => view } as unknown as Parameters<SceneEffects["onEvent"]>[4];
  const fx = new SceneEffects();
  const run = (e: object) => fx.onEvent({ tick: 1, fighter: f.id, ...e } as Parameters<SceneEffects["onEvent"]>[0], sim, {} as never, {} as never, fighters, {} as never, {} as never);
  expect(() => run({ type: "jump", air: true })).not.toThrow();
  expect(() => run({ type: "land", speed: 12 })).not.toThrow();
  expect(() => run({ type: "power", power: "speed", on: true })).not.toThrow();
  expect(view.sx).toBe(1);
});
