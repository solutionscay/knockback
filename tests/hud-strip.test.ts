/**
 * The in-round HUD (#204): what a viewer reads during a round. The strip's cards fit the screen and never overlap;
 * the big number is the damage taken; pips show only when there are rounds to count; the DETAILS layer shows one
 * fighter at a time; the knockout plate names who is out and who won; the camera keeps the strip's height clear.
 */
import { expect, test } from "bun:test";
import { ALL_BOTTOM_STRIP_M, viewAllTarget } from "../src/viewer/scene-camera";
import { burstAt, damagePct, damageTone, detailRows, detailsAfter, hudUnit, koAnim, koPlate, nameScale, starPoints, stripCards, stripLayout, STRIP, type DetailsInput } from "../src/viewer/hud-strip";

const SIZES: [number, number][] = [[1920, 1080], [1280, 720], [3840, 2160], [960, 540], [390, 844], [844, 390]];

test("the strip: 126 px high at 1080p, four cards side by side inside the screen, at every size", () => {
  expect(stripLayout(1920, 1080).height).toBe(126);
  for (const [W, H] of SIZES) {
    const l = stripLayout(W, H);
    expect(l.u).toBeCloseTo(hudUnit(W, H));
    // #210: a narrow screen's strip is at least STRIP.compactHeight px (the name sits above the number there)
    expect(l.height).toBe(Math.round(l.compact ? Math.max(STRIP.height * l.u, STRIP.compactHeight) : STRIP.height * l.u));
    expect(l.top).toBe(H - l.height);
    expect(l.cards).toHaveLength(4);
    expect(l.cards[0]!.x).toBeGreaterThanOrEqual(0);
    expect(l.cards[3]!.x + l.cards[3]!.w).toBeLessThanOrEqual(W + 1e-6);
    for (let i = 1; i < 4; i++) expect(l.cards[i]!.x).toBeGreaterThan(l.cards[i - 1]!.x + l.cards[i - 1]!.w); // a gap between cards
    for (const c of l.cards) expect(c.w).toBeGreaterThan(0);
    // the strip takes a small share of the screen: the fight keeps the rest
    expect(l.height / H).toBeLessThan(0.13);
  }
});

test("the big number is the damage taken: 100 minus health in percent", () => {
  expect(damagePct(100, 100)).toBe(0);
  expect(damagePct(91, 100)).toBe(9);
  expect(damagePct(12, 100)).toBe(88);
  // a build with more health: the number is a share of its own health
  expect(damagePct(60, 120)).toBe(50);
  // still standing never reads 100; out does
  expect(damagePct(0.2, 100)).toBe(99);
  expect(damagePct(0, 100)).toBe(100);
  // untrusted numbers stay in range
  expect(damagePct(150, 100)).toBe(0);
  expect(damagePct(-5, 100)).toBe(100);
  expect(damagePct(50, 0)).toBe(0);
  expect([damageTone(0), damageTone(39), damageTone(40), damageTone(69), damageTone(70)]).toEqual(["ok", "ok", "hurt", "hurt", "danger"]);
});

const four = [
  { id: 0, name: "Troo", color: 0x7cd957, hp: 100, maxHp: 100, alive: true },
  { id: 1, name: "Lug", color: 0xc8a8f0, hp: 91, maxHp: 100, alive: true },
  { id: 2, name: "Tav", color: 0xed7d6f, hp: 0, maxHp: 100, alive: false },
  { id: 3, name: "Piston", color: 0x2dc0de, hp: 12, maxHp: 100, alive: true },
];

test("cards: one per fighter in seat order; a fighter who is out says so", () => {
  const cards = stripCards(four, { wins: [1, 0, 0, 0], winsToTake: 2, maxRounds: 3 });
  expect(cards.map((c) => c.name)).toEqual(["Troo", "Lug", "Tav", "Piston"]);
  expect(cards.map((c) => c.pct)).toEqual([0, 9, 100, 88]);
  expect(cards.map((c) => c.out)).toEqual([false, false, true, false]);
  expect(cards[3]!.tone).toBe("danger");
  // a dead fighter's leftover health is not shown as damage: it is out
  expect(stripCards([{ ...four[2]!, hp: 30 }], { wins: [0], winsToTake: 2, maxRounds: 3 })[0]!.pct).toBe(100);
});

test("round pips: only in a match with more than one round", () => {
  const multi = stripCards(four, { wins: [1, 0, 2, 0], winsToTake: 2, maxRounds: 3 });
  expect(multi[0]!.pips).toEqual([true, false]);
  expect(multi[1]!.pips).toEqual([false, false]);
  expect(multi[2]!.pips).toEqual([true, true]);
  // the Arena's one-round match: nothing to count, no pips
  for (const c of stripCards(four, { wins: [0, 0, 0, 0], winsToTake: 1, maxRounds: 1 })) expect(c.pips).toBeNull();
});

test("a long name is set smaller, never cut", () => {
  expect(nameScale("Troo")).toBe(1);
  expect(nameScale("Sko")).toBe(1);
  expect(nameScale("Quowick")).toBeLessThan(nameScale("Popnik"));
  expect(nameScale("Popnik")).toBeLessThan(1);
  expect(nameScale("A-very-long-agent-name")).toBe(0.55);
});

test("DETAILS: closed by default; D toggles; a tap opens that fighter; the same tap closes; arrows step", () => {
  let s = { open: false, seat: 0 };
  s = detailsAfter(s, { kind: "toggle" });
  expect(s).toEqual({ open: true, seat: 0 });
  s = detailsAfter(s, { kind: "tap", seat: 2 });
  expect(s).toEqual({ open: true, seat: 2 });
  s = detailsAfter(s, { kind: "step", by: 1 });
  expect(s).toEqual({ open: true, seat: 3 });
  s = detailsAfter(s, { kind: "step", by: 1 });
  expect(s).toEqual({ open: true, seat: 0 }); // wraps
  s = detailsAfter(s, { kind: "step", by: -1 });
  expect(s).toEqual({ open: true, seat: 3 });
  s = detailsAfter(s, { kind: "tap", seat: 3 });
  expect(s).toEqual({ open: false, seat: 3 });
  // D opens it again for the fighter last looked at
  expect(detailsAfter(s, { kind: "toggle" })).toEqual({ open: true, seat: 3 });
  // closed: the arrows do nothing; a bad seat does nothing
  expect(detailsAfter(s, { kind: "step", by: 1 })).toEqual(s);
  expect(detailsAfter(s, { kind: "tap", seat: 9 })).toEqual(s);
});

const plan: DetailsInput = { build: "Glass cannon", levels: "HP −2 · WGT 0 · PWR +2", stance: "hold high ground", retaliate: "turn and fight", target: "strongest", weapon: "fists", wants: ["sniper", "rifle", "rocket"], rules: [], autopilot: false, out: false };

test("DETAILS rows: what the old top chip said, one fact per row", () => {
  const rows = detailRows(plan);
  expect(rows.map((r) => r.k)).toEqual(["BUILD", "LEVELS", "PLAN", "TARGET", "WEAPON", "WANTS"]);
  expect(rows.find((r) => r.k === "PLAN")!.v).toBe("HOLD HIGH GROUND · TURN AND FIGHT");
  expect(rows.find((r) => r.k === "TARGET")!.v).toBe("→ STRONGEST");
  expect(rows.find((r) => r.k === "WEAPON")!.v).toBe("FISTS");
  expect(rows.find((r) => r.k === "WANTS")!.v).toBe("SNIPER > RIFLE > ROCKET");
  // a neutral build has no levels to list
  expect(detailRows({ ...plan, build: "Balanced", levels: "BALANCED" }).map((r) => r.k)).not.toContain("LEVELS");
});

test("DETAILS rows: ammo, a rule in force, autopilot, out", () => {
  const armed = detailRows({ ...plan, weapon: "rocket", ammo: { left: 1, full: 8, low: true } });
  expect(armed.find((r) => r.k === "WEAPON")).toEqual({ k: "WEAPON", v: "ROCKET 1/8", tone: "low" });
  const ruled = detailRows({ ...plan, targetRule: "Lug", stanceRule: "take cover", rules: [{ label: "bat them off", on: true }, { label: "patch up", on: false }] });
  expect(ruled.find((r) => r.k === "TARGET")).toEqual({ k: "TARGET", v: "→ LUG", tone: "rule" });
  expect(ruled.find((r) => r.k === "PLAN")!.v).toBe("TAKE COVER · TURN AND FIGHT");
  expect(ruled.find((r) => r.k === "RULE ON")).toEqual({ k: "RULE ON", v: "BAT THEM OFF", tone: "rule" });
  // rules, none in force: listed dim
  expect(detailRows({ ...plan, rules: [{ label: "patch up", on: false }] }).find((r) => r.k === "RULES")!.tone).toBe("dim");
  expect(detailRows({ ...plan, autopilot: true }).find((r) => r.k === "PLAN")!.v).toContain("AUTOPILOT");
  expect(detailRows({ ...plan, out: true }).map((r) => r.k)).toEqual(["STATUS", "BUILD"]);
});

test("DETAILS rows: what the fighter is doing and why (#218), under the plan; Survive and Unstick stand out", () => {
  const rows = detailRows({ ...plan, doing: { need: "Position", why: "to the next cover from Lug" } });
  expect(rows.map((r) => r.k)).toEqual(["BUILD", "LEVELS", "PLAN", "DOING", "TARGET", "WEAPON", "WANTS"]);
  expect(rows.find((r) => r.k === "DOING")).toEqual({ k: "DOING", v: "POSITION · TO THE NEXT COVER FROM LUG" });
  expect(detailRows({ ...plan, doing: { need: "Survive", why: "outside the zone: back in" } }).find((r) => r.k === "DOING")).toEqual({ k: "DOING", v: "SURVIVE · OUTSIDE THE ZONE: BACK IN", tone: "low" });
  expect(detailRows({ ...plan, doing: { need: "Unstick", why: "plan stalled 3.0 s: one step to the middle" } }).find((r) => r.k === "DOING")!.tone).toBe("low");
  // nothing thought yet, or out: no row
  expect(detailRows(plan).map((r) => r.k)).not.toContain("DOING");
  expect(detailRows({ ...plan, out: true, doing: { need: "Fight", why: "x" } }).map((r) => r.k)).toEqual(["STATUS", "BUILD"]);
});

test("the knockout plate: who is out; the winner only when it ends the round", () => {
  const names = ["Lugy", "Tiktron", "Zaply", "Pluton"];
  // alive as the sim has it when the event fires or just after: the plate does not depend on which
  expect(koPlate({ fighter: 1, cause: "hp" }, names, [true, true, true, true])).toEqual({ title: "K.O.", line: "TIKTRON IS OUT", fighter: 1, final: false });
  expect(koPlate({ fighter: 1, cause: "hp" }, names, [true, false, true, true]).final).toBe(false);
  const last = koPlate({ fighter: 0, cause: "ringout" }, names, [true, false, false, true]);
  expect(last).toEqual({ title: "RING OUT!", line: "LUGY IS OUT · PLUTON WINS THE ROUND", fighter: 0, final: true });
  expect(koPlate({ fighter: 0, cause: "ringout" }, names, [false, false, false, true]).line).toBe(last.line);
  // the last two go out together: nobody is named the winner
  expect(koPlate({ fighter: 0, cause: "hp" }, names, [false, false, false, false]).final).toBe(false);
});

test("the burst sits on the frame's edge where the fighter left, above the strip, and points back in", () => {
  const W = 1920, H = 1080, strip = 126;
  // fell out of the bottom: on the strip's top edge, pointing up
  const down = burstAt(1200, 1500, W, H, strip);
  expect(down).toMatchObject({ x: 1200, y: H - strip, edge: true });
  expect(Math.sin(down.angle)).toBeLessThan(0);
  // flew out on the left: on the left edge, pointing right
  const left = burstAt(-300, 400, W, H, strip);
  expect(left).toMatchObject({ x: 0, y: 400, edge: true });
  expect(Math.cos(left.angle)).toBeGreaterThan(0);
  // a knockout inside the frame stays where it is
  expect(burstAt(900, 500, W, H, strip)).toEqual({ x: 900, y: 500, angle: -Math.PI / 2, edge: false });
});

test("the plate and the burst are drawn from the clock: the same time gives the same frame", () => {
  expect(koAnim(-0.1, 2).show).toBe(false);
  expect(koAnim(2, 2).show).toBe(false);
  const a = koAnim(0.5, 2);
  expect(a).toEqual(koAnim(0.5, 2));
  expect(a).toMatchObject({ show: true, alpha: 1 });
  expect(a.scale).toBeCloseTo(1);
  expect(koAnim(0.14, 2).scale).toBeGreaterThan(1); // it pops past its size, then settles
  expect(koAnim(1.9, 2).alpha).toBeLessThan(0.5); // and fades at the end
  expect(starPoints(11, 40, 100)).toBe(starPoints(11, 40, 100));
  expect(starPoints(11, 40, 100).split(" ")).toHaveLength(22);
});

// ------------------------------------------------------------------ the camera and the strip

const feetY = (y: number) => y - 0.84; // a fighter's centre to its soles (m)
const screenY = (y: number, t: { cy: number; s: number }, viewH: number) => viewH / 2 + (t.cy - y) * t.s;

test("View all keeps the strip's height clear under the lowest fighter", () => {
  for (const [W, H] of [[1920, 1080], [1280, 720], [3840, 2160]] as const) {
    const strip = stripLayout(W, H).height;
    const viewH = H - strip;
    const layouts = [
      [{ x: -20, y: 0 }, { x: -4, y: 0.5 }, { x: 9, y: 6 }, { x: 22, y: 1 }],
      [{ x: -3, y: 0 }, { x: 0, y: 0 }, { x: 2, y: 0 }, { x: 4, y: 0 }],
      [{ x: -10, y: -5 }, { x: 0, y: 12 }, { x: 5, y: 3 }, { x: 12, y: 20 }],
      [{ x: -26, y: 2 }, { x: 26, y: 2 }],
    ];
    for (const pts of layouts) {
      const t = viewAllTarget(pts.map((p) => ({ ...p, frame: true })), W, viewH, H);
      const low = Math.min(...pts.map((p) => p.y));
      // the lowest fighter's soles, and some ground under them, are above the strip's top edge
      expect(screenY(feetY(low), t, viewH)).toBeLessThan(viewH - 0.8 * t.s);
      expect(screenY(low, t, viewH)).toBeCloseTo(viewH - ALL_BOTTOM_STRIP_M * t.s, 0);
      // everyone is inside the frame from side to side
      for (const p of pts) {
        const x = W / 2 + (p.x - t.cx) * t.s;
        expect(x).toBeGreaterThan(0);
        expect(x).toBeLessThan(W);
      }
    }
  }
});

test("View all: fighters are about 1/10 of the screen height or more when the map allows it", () => {
  const W = 1920, H = 1080;
  const viewH = H - stripLayout(W, H).height;
  const bodyM = 1.68;
  const px = (pts: { x: number; y: number }[]) => viewAllTarget(pts.map((p) => ({ ...p, frame: true })), W, viewH, H).s * bodyM;
  // four fighters within 24 m of each other (16:9): a body is at least 1/10 of the screen
  expect(px([{ x: -12, y: 0 }, { x: -2, y: 4 }, { x: 5, y: 0 }, { x: 12, y: 2 }])).toBeGreaterThanOrEqual(H / 10);
  // close together: larger, up to the zoom limit (the limit is a share of the whole screen, strip or not)
  expect(px([{ x: -1, y: 0 }, { x: 1, y: 0 }])).toBeCloseTo((H / 11) * bodyM);
  // spread over the whole arena: everyone still in frame, so smaller (the map does not allow more)
  const wide = px([{ x: -27, y: 0 }, { x: 27, y: 0 }]);
  expect(wide).toBeLessThan(H / 10);
  expect(wide).toBeGreaterThan(H / 46);
  // tighter side margins than before #204 (3.5 m): the same spread comes out larger
  expect(viewAllTarget([{ x: -20, y: 0, frame: true }, { x: 20, y: 0, frame: true }], W, viewH, H).s).toBeGreaterThan(W / 47);
});

test("without a strip the framing's bottom margin is as before", () => {
  const t = viewAllTarget([{ x: -5, y: 0, frame: true }, { x: 5, y: 0, frame: true }], 1920, 1080);
  expect(screenY(0, t, 1080)).toBeCloseTo(1080 - 3.2 * t.s, 0);
});
