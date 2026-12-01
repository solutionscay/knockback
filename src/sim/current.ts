import { CELL, Liquid } from "./grid";
import type { LevelDef } from "./levelgen";
import type { Fighter } from "./sim-types";
import type { Sim } from "./sim";

export interface Drain {
  x0: number;
  x1: number;
  top: number;
  x: number;
  y: number;
  direction: number;
}

/** Fit an intake in the bottom cell at the end nearest the arena edge. No layout draws. */
export function poolDrains(pools: NonNullable<LevelDef["pools"]>): Drain[] {
  return pools.filter(p => p.liquid === Liquid.Water).map(p => {
    const direction = p.x0 + p.x1 < 0 ? -1 : 1;
    return {
      x0: p.x0, x1: p.x1, top: p.y, direction,
      x: direction < 0 ? p.x0 + CELL / 2 : p.x1 - CELL / 2,
      y: p.y - p.depth * CELL + CELL / 2,
    };
  });
}

/** Sample the live grid: freezing, spilling or carving the basin changes where there is a current. */
export function currentAt(sim: Sim, x: number, y: number) {
  if (!sim.level.drains || !sim.ruleset.liquids.current.enabled || sim.grid.liquidAt(x, y) !== Liquid.Water) return undefined;
  return sim.level.drains.find(d => x >= d.x0 && x < d.x1 && y <= d.top && y >= d.y - CELL / 2);
}

export function fighterCurrent(sim: Sim, f: Fighter) {
  if (!sim.level.drains) return undefined;
  const p = sim.pos(f);
  return currentAt(sim, p.x, sim.feetY(f) + 0.15) ?? currentAt(sim, p.x, p.y);
}
