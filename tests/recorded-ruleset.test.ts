import { describe, expect, test } from "bun:test";
import { CLASSIC, recordedRuleset, type Ruleset } from "../src/sim/ruleset";

/** A saved ruleset as an older engine wrote it: drop the flood section, the current section, or both. */
function saved(opts: { flood: boolean; current: boolean }): Ruleset {
  const r = JSON.parse(JSON.stringify(CLASSIC));
  if (!opts.flood) delete r.arena.flood;
  if (!opts.current) delete r.liquids.current;
  return r;
}

describe("recordedRuleset replay rules (#172, #173)", () => {
  test("a record from before both features turns both off", () => {
    const r = recordedRuleset(saved({ flood: false, current: false }));
    expect(r.arena.flood.themes).toEqual([]);
    expect(r.liquids.current.enabled).toBe(false);
  });
  test("a record with only the flood keeps the flood", () => {
    const r = recordedRuleset(saved({ flood: true, current: false }));
    expect(r.arena.flood.themes).toEqual(CLASSIC.arena.flood.themes);
    expect(r.liquids.current.enabled).toBe(false);
  });
  test("a record with only currents keeps currents", () => {
    const r = recordedRuleset(saved({ flood: false, current: true }));
    expect(r.arena.flood.themes).toEqual([]);
    expect(r.liquids.current.enabled).toBe(true);
  });
  test("a current record keeps both", () => {
    const r = recordedRuleset(saved({ flood: true, current: true }));
    expect(r.arena.flood.themes.length).toBeGreaterThan(0);
    expect(r.liquids.current.enabled).toBe(true);
  });
});
