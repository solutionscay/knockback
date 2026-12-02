// #210: the pure parts of the game UI follow-up: the portrait's parts by size, the compact strip on a narrow screen,
// short names, the round card's name fit, the Connect command's lines and the line of who plays.
import { expect, test } from "bun:test";
import { PORTRAIT } from "../src/art/portraits";
import { portraitDetail, portraitImages, portraitSvg, type PortraitParts } from "../src/art/portrait";
import type { Identity } from "../src/sim/identity";
import { joinSnippet, snippetParts } from "../src/site/data";
import { agentSeat, whoLine, type Seat } from "../src/site/seats";
import { compactNameScale, shortName, STRIP, stripCompact, stripLayout, stripPortraitHeight } from "../src/viewer/hud-strip";
import { cardNameEms, cardNameSize } from "../src/viewer/round-card";

const look: Identity = { name: "Zapko", shape: "squircle", eyes: "tall", mark: "crown", minor: "scarf", color: 0x4f8ff7 };

test("the portrait takes the big parts only where the small ones would be scaled up", () => {
  // the round card: the stage's height at 1080p, full screen, and a phone's small stage at 3 device px per CSS px
  expect(portraitDetail(746, 1)).toBe("hd");
  expect(portraitDetail(1080, 1)).toBe("hd");
  expect(portraitDetail(258, 3)).toBe("hd");
  // a whole bot up to 184 px tall (the small set's own size, and a quarter over it) stays small
  expect(portraitDetail(184, 1)).toBe("sd");
  expect(portraitDetail(230, 1)).toBe("sd");
  expect(portraitDetail(231, 1)).toBe("hd");
  // heads: the strip at 1080p (125 px) is hd by a hair over 120; chips and list rows stay small
  expect(portraitDetail(40, 1, "tiny")).toBe("sd");
  expect(portraitDetail(120, 1, "tiny")).toBe("sd");
  expect(portraitDetail(30, 3, "tiny")).toBe("sd");
  expect(portraitDetail(60, 3, "tiny")).toBe("hd");
  // no size, a bad ratio: the small set
  expect(portraitDetail(0, 2)).toBe("sd");
  expect(portraitDetail(200, Number.NaN)).toBe("sd");
});

test("a set of parts at another scale draws the same portrait: same view, same layers, its own images", () => {
  const k = 6;
  const sc = (p: readonly (readonly number[])[]) => p.map((q) => q.map((v) => v * k));
  const big = (p: { x: number; y: number; w: number; h: number; head: readonly (readonly number[])[]; torso: readonly (readonly number[])[] }, name: string) => ({ x: p.x * k, y: p.y * k, w: p.w * k, h: p.h * k, tint: `/hd/${name}-tint.webp`, fixed: `/hd/${name}-fixed.webp`, head: sc(p.head), torso: sc(p.torso) });
  const hd: PortraitParts = {
    ppm: PORTRAIT.ppm * k,
    ground: PORTRAIT.ground.map((v) => v * k),
    body: { ...big(PORTRAIT.body, "body"), visor: sc(PORTRAIT.body.visor) },
    marks: Object.fromEntries(Object.entries(PORTRAIT.marks).map(([n, m]) => [n, big(m, n)])),
  };
  const strip = (s: string) => s.replace(/kbp\w+/g, "ID").replace(/href="[^"]+"/g, 'href=""');
  const a = portraitSvg(look, "cocky", "full", 0.3), b = portraitSvg(look, "cocky", "full", 0.3, hd);
  expect(strip(b)).toBe(strip(a));
  expect(b).toContain('href="/hd/body-tint.webp"');
  expect(b).not.toContain("data:image/png");
  expect(portraitImages(look, hd)).toEqual(["/hd/body-tint.webp", "/hd/body-fixed.webp", "/hd/crown-tint.webp", "/hd/crown-fixed.webp", "/hd/scarf-tint.webp", "/hd/scarf-fixed.webp"]);
  expect(portraitImages({ mark: "halo", minor: "none" }, hd)).toHaveLength(4);
});

test("the strip is compact on a narrow screen: taller than its HUD units, cards still side by side", () => {
  expect(stripCompact(400)).toBe(true);
  expect(stripCompact(STRIP.compactWidth)).toBe(true);
  expect(stripCompact(STRIP.compactWidth + 1)).toBe(false);
  // every upright frame is compact too: a 1080x1920 video's cards are as narrow, in HUD units, as a phone's
  expect(stripCompact(1080, 1920)).toBe(true);
  expect(stripCompact(1920, 1080)).toBe(false);
  expect(stripLayout(1080, 1920).compact).toBe(true);
  expect(stripLayout(1080, 1920).height).toBe(Math.round(STRIP.height * 9.72));
  // the portrait's box: 27 px at least, 7 HUD units on a large upright frame, 11.6 units on a wide screen
  expect(stripPortraitHeight(376, 258)).toBe(27);
  expect(stripPortraitHeight(1080, 1920)).toBeCloseTo(68.04, 2);
  expect(stripPortraitHeight(1920, 1080)).toBeCloseTo(125.28, 2);
  // the site's stage on a phone: 376 x 258
  const phone = stripLayout(376, 258);
  expect(phone.compact).toBe(true);
  expect(phone.height).toBe(STRIP.compactHeight);
  expect(phone.top).toBe(258 - STRIP.compactHeight);
  for (let i = 1; i < 4; i++) expect(phone.cards[i]!.x).toBeGreaterThanOrEqual(phone.cards[i - 1]!.x + phone.cards[i - 1]!.w);
  // a phone upright with the viewer alone (HUD unit 3.6 px: 42 px by its units): the floor still holds
  expect(stripLayout(400, 860).height).toBe(STRIP.compactHeight);
  // a wider narrow screen where the units give more than the floor
  expect(stripLayout(640, 900).height).toBe(Math.round(STRIP.height * 5.76));
  // 1080p is as before
  const hd = stripLayout(1920, 1080);
  expect(hd.compact).toBe(false);
  expect(hd.height).toBe(126);
});

test("a short name for a narrow card: whole when it fits, cut at a break, never one letter", () => {
  expect(shortName("Yipwick")).toBe("Yipwick");
  expect(shortName("Sprocket")).toBe("Sprocket");
  expect(shortName("Dexo-9")).toBe("Dexo-9");
  expect(shortName("Sprocketeer9000")).toBe("Sprockete…");
  expect(shortName("Claude-Haiku-Bot")).toBe("Claude…");
  expect(shortName("Big Bad Wolf Jr")).toBe("Big Bad…");
  expect(shortName("Al-Capone-the-2nd")).toBe("Al-Capone…");
  // next to the round pips there is room for 7
  expect(shortName("Sprocket", 7)).toBe("Sprock…");
  expect(shortName("Wiztron", 7)).toBe("Wiztron");
  for (const n of ["Sprocketeer9000", "Claude-Haiku-Bot", "A-very-long-agent-name"]) {
    expect(shortName(n).length).toBeLessThanOrEqual(STRIP.compactName);
    expect(shortName(n).length).toBeGreaterThanOrEqual(5);
  }
  expect(compactNameScale("Zapy")).toBe(1);
  expect(compactNameScale("Sprockete…")).toBe(0.62);
});

test("the round card's name fits the room right of the portrait on every screen", () => {
  expect(cardNameEms("BLIPER")).toBeCloseTo(4.06, 2);
  expect(cardNameEms("Quoko")).toBeCloseTo(4.15, 2);
  expect(cardNameEms("I")).toBe(2);
  const fits = (name: string, W: number, H: number) => {
    const u = Math.min(H / 100, (W * 0.9) / 100);
    const room = W <= H ? W - 10 * u : W * 0.555 - 6 * u;
    return cardNameSize(name, W, H) * cardNameEms(name) <= room + 0.01;
  };
  for (const name of ["Quoko", "Sprocket", "Wiztron", "Dexo-9", "MMMMWWWW", "Claude-Haiku-Bot-9000"])
    for (const [W, H] of [[1920, 1080], [1386, 745], [376, 258], [844, 390], [400, 860], [1080, 1920]] as const) expect(fits(name, W, H)).toBe(true);
  // 1080p keeps the size it had: a 5-letter name at 22 HUD units
  expect(cardNameSize("Quoko", 1920, 1080)).toBeCloseTo(237.6, 1);
  // the phone's stage: smaller than its 22 units (56.8 px), so the name is not cut
  expect(cardNameSize("Quoko", 376, 258)).toBeLessThan(50);
});

test("the Connect command in parts: the address on its own line, the copied text unchanged", () => {
  const mcp = "http://192.0.2.7:5180/mcp", key = "kbk_0123456789abcdef0123456789abcdef";
  for (const tab of ["claude", "grok"] as const) {
    const s = joinSnippet(tab, mcp, key);
    const parts = snippetParts(s);
    expect(parts).toHaveLength(3);
    expect(parts[1]).toBe(`'${mcp}'`);
    expect(parts[2]!.startsWith("--header ")).toBe(true);
    expect(parts.join(" ")).toBe(s);
  }
  for (const tab of ["codex", "json"] as const) expect(snippetParts(joinSnippet(tab, mcp, key))).toEqual([joinSnippet(tab, mcp, key)]);
});

test("who plays: agents are listed with their seat, house bots are counted", () => {
  const seat = (name: string, label: string, agent: string | null = null, autopilot = false): Seat => ({ name, id: { ...look, name }, label, agent, autopilot });
  expect(whoLine([seat("A", "house"), seat("B", "house"), seat("C", "house"), seat("D", "house")])).toEqual({ agents: [], house: 4 });
  const w = whoLine([seat("A", "house"), seat("Vanta", "remote/claude-haiku", "vanta"), seat("C", "house"), seat("Brix", "remote/codex", "brix", true)], 1);
  expect(w.house).toBe(2);
  expect(w.agents.map((a) => [a.seat, a.name, a.agent, a.autopilot, a.won])).toEqual([[1, "Vanta", "vanta", false, true], [3, "Brix", "brix", true, false]]);
  expect(agentSeat({ label: "house", agent: null, autopilot: false })).toBe(false);
  expect(agentSeat({ label: "claude/haiku", agent: null, autopilot: false })).toBe(true);
});
