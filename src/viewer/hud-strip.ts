/**
 * The in-round HUD (#204), the pure part: the bottom fighter strip (one card per fighter: portrait, name, one big
 * number, pips), the DETAILS layer behind key D (the plan text that sat on the old top chips) and the knockout plate.
 * No DOM, no Pixi: the layout, the numbers and the words, so they can be tested. hud-strip-view.ts draws them.
 */

/** Sizes in HUD units (style.css `--u`: 1% of the screen height on a landscape screen; the width limits it on a narrow one). */
export const STRIP = {
  /** the strip's height: 126 px at 1080p */
  height: 11.67,
  /** space left and right of the cards, and between two cards */
  pad: 2.2,
  gap: 1.5,
  /** the portrait is taller than the card: it stands this far over the strip's top edge */
  portraitRise: 2.6,
  /**
   * #210: a screen this narrow or narrower (px: the site's stage on a phone), and every upright frame (a phone, a
   * 1080x1920 video), gets the compact strip. A card is then too narrow for a name next to the portrait and the
   * number: the name goes above them, and the strip is at least `compactHeight` px tall so both rows fit.
   * style.css has the same rule (`@media (max-width: 640px), (max-aspect-ratio: 1/1)`).
   */
  compactWidth: 640,
  compactHeight: 46,
  /** the letters a compact card's name row has room for */
  compactName: 10,
} as const;

/** True on a screen that gets the compact strip (#210): a narrow one, or one taller than wide. */
export const stripCompact = (W: number, H = 0): boolean => W <= STRIP.compactWidth || W <= H;

/** The portrait box's height on a strip card (px), the same as style.css `#strip .pt`. */
export const stripPortraitHeight = (W: number, H: number): number => (stripCompact(W, H) ? Math.max(27, 7 * hudUnit(W, H)) : 11.6 * hudUnit(W, H));

/** One HUD unit in px (the same rule as style.css `--u: min(1vh, 0.9vw)`). */
export const hudUnit = (W: number, H: number): number => Math.min(H / 100, (W * 0.9) / 100);

export interface StripLayout {
  /** px per HUD unit */
  u: number;
  /** the strip's height (px): the camera keeps this much clear under the lowest fighter */
  height: number;
  /** the strip's top edge (px from the top of the screen) */
  top: number;
  /** each card's left edge and width (px), in seat order */
  cards: { x: number; w: number }[];
  /** the narrow-screen layout: the name above the portrait and the number */
  compact: boolean;
}

/** Where the strip and its `n` cards sit on a W x H screen. The cards share the width evenly and never overlap. */
export function stripLayout(W: number, H: number, n = 4): StripLayout {
  const u = hudUnit(W, H);
  const compact = stripCompact(W, H);
  const height = Math.round(compact ? Math.max(STRIP.height * u, STRIP.compactHeight) : STRIP.height * u);
  const pad = STRIP.pad * u;
  const gap = STRIP.gap * u;
  const w = Math.max(0, (W - 2 * pad - (n - 1) * gap) / Math.max(1, n));
  return { u, height, top: H - height, cards: Array.from({ length: n }, (_, i) => ({ x: pad + i * (w + gap), w })), compact };
}

/**
 * The big number: damage taken this round, 100 minus the fighter's health in percent (0 = untouched). No sim value:
 * it is read from the health the viewer already shows. A fighter still standing never reads 100.
 */
export function damagePct(hp: number, maxHp: number): number {
  if (!(maxHp > 0)) return 0;
  const p = Math.round(100 * (1 - Math.max(0, Math.min(maxHp, hp)) / maxHp));
  return hp > 0 ? Math.min(99, p) : 100;
}

/**
 * A name's size on its card, as a share of the full size: a card has room for about 5 wide letters next to the
 * portrait and a two-digit number, so a longer name is set smaller instead of being cut ("POPN…").
 */
export const nameScale = (name: string): number => Math.max(0.55, Math.min(1, 5.2 / Math.max(1, name.length)));

/**
 * A name cut to at most `max` letters for a narrow card (#210). A name that fits stays whole. A longer one is cut at
 * its last break (space, hyphen, underscore, dot) when that keeps at least 4 letters, else after `max - 1` letters;
 * the cut shows as "…", so "Sprocketeer-9000" reads "SPROCKETE…" and "Claude-Haiku-Bot" reads "CLAUDE…".
 */
export function shortName(name: string, max: number = STRIP.compactName): string {
  const n = name.trim();
  if (n.length <= max) return n;
  const head = n.slice(0, Math.max(1, max - 1));
  const cut = Math.max(head.lastIndexOf(" "), head.lastIndexOf("-"), head.lastIndexOf("_"), head.lastIndexOf("."));
  return `${(cut >= 4 ? head.slice(0, cut) : head).replace(/[\s\-_.]+$/, "")}…`;
}

/** A compact card's name size, as a share of the full size: up to 6 letters at full size, 10 letters at the smallest. */
export const compactNameScale = (name: string): number => Math.max(0.62, Math.min(1, 6.2 / Math.max(1, name.length)));

export type DamageTone = "ok" | "hurt" | "danger";
/** The number's colour: white, then amber from 40, then red from 70. */
export const damageTone = (pct: number): DamageTone => (pct >= 70 ? "danger" : pct >= 40 ? "hurt" : "ok");

export interface StripFighter {
  id: number;
  name: string;
  color: number;
  hp: number;
  maxHp: number;
  alive: boolean;
}

export interface StripCard {
  id: number;
  name: string;
  color: number;
  out: boolean;
  pct: number;
  tone: DamageTone;
  /** round pips (true = a round won); null in a one-round match, where there is nothing to count */
  pips: boolean[] | null;
}

/** The cards' contents. `rounds`: the match's rounds (wins per fighter, wins that take the match, the most rounds). */
export function stripCards(fighters: readonly StripFighter[], rounds: { wins: readonly number[]; winsToTake: number; maxRounds: number }): StripCard[] {
  return fighters.map((f) => {
    const pct = damagePct(f.alive ? f.hp : 0, f.maxHp);
    const won = rounds.wins[f.id] ?? 0;
    return {
      id: f.id,
      name: f.name,
      color: f.color,
      out: !f.alive,
      pct,
      tone: damageTone(pct),
      pips: rounds.maxRounds > 1 ? Array.from({ length: Math.max(1, rounds.winsToTake) }, (_, k) => k < won) : null,
    };
  });
}

// ------------------------------------------------------------------ the DETAILS layer

export interface DetailsState {
  open: boolean;
  /** the fighter whose details show */
  seat: number;
}

/**
 * The DETAILS layer shows one fighter at a time. Key D (or the chip) opens it for the fighter last looked at, or
 * closes it; a tap on a card opens it for that fighter, and a tap on the open fighter's card closes it.
 * `seats`: how many fighters there are.
 */
export function detailsAfter(s: DetailsState, action: { kind: "toggle" } | { kind: "tap"; seat: number } | { kind: "step"; by: 1 | -1 }, seats = 4): DetailsState {
  const ok = (seat: number) => Number.isInteger(seat) && seat >= 0 && seat < seats;
  switch (action.kind) {
    case "toggle":
      return { open: !s.open, seat: ok(s.seat) ? s.seat : 0 };
    case "tap":
      if (!ok(action.seat)) return s;
      return s.open && s.seat === action.seat ? { open: false, seat: s.seat } : { open: true, seat: action.seat };
    case "step":
      return s.open ? { open: true, seat: (((ok(s.seat) ? s.seat : 0) + action.by) % seats + seats) % seats } : s;
  }
}

export interface DetailsInput {
  /** the build's shape and levels ("GLASS CANNON", "HP −2 · WGT 0 · PWR +2") */
  build: string;
  levels?: string;
  stance: string;
  retaliate: string;
  target: string;
  /** a rule that sets the target or the stance now (#11) */
  targetRule?: string;
  stanceRule?: string;
  /** the weapon in hand; ammo: shots left of a full load */
  weapon: string;
  ammo?: { left: number; full: number; low: boolean };
  wants: readonly string[];
  /** what the fighter is doing now and why (#218): its need (Survive, Position, Arm, Fight, Unstick) and the reason */
  doing?: { need: string; why: string };
  /** the fighter's rules; `on` marks the ones in force now */
  rules: readonly { label: string; on: boolean }[];
  autopilot: boolean;
  out: boolean;
}

export interface DetailRow {
  k: string;
  v: string;
  /** accent = the build's or weapon's colour; rule = set by a rule now; low = low ammo; dim = nothing to say */
  tone?: "accent" | "rule" | "low" | "dim";
}

const up = (s: string) => s.toUpperCase();

/** The rows of the DETAILS panel: what the old top chip and the callouts said, as five to six short lines. */
export function detailRows(d: DetailsInput): DetailRow[] {
  if (d.out) return [{ k: "STATUS", v: "OUT", tone: "dim" }, { k: "BUILD", v: up(d.build), tone: "accent" }];
  const rows: DetailRow[] = [{ k: "BUILD", v: up(d.build), tone: "accent" }];
  if (d.levels && up(d.levels) !== up(d.build)) rows.push({ k: "LEVELS", v: up(d.levels) });
  if (d.autopilot) rows.push({ k: "PLAN", v: "AUTOPILOT · THE HOUSE BOT PLAYS", tone: "dim" });
  else rows.push({ k: "PLAN", v: up(`${d.stanceRule ?? d.stance} · ${d.retaliate}`), ...(d.stanceRule ? { tone: "rule" as const } : {}) });
  // Survive and Unstick are the only times the plan is not what moves the fighter: they stand out
  if (d.doing) rows.push({ k: "DOING", v: up(`${d.doing.need} · ${d.doing.why}`), ...(d.doing.need === "Survive" || d.doing.need === "Unstick" ? { tone: "low" as const } : {}) });
  rows.push({ k: "TARGET", v: `→ ${up(d.targetRule ?? d.target)}`, ...(d.targetRule ? { tone: "rule" as const } : {}) });
  rows.push({ k: "WEAPON", v: d.ammo ? `${up(d.weapon)} ${d.ammo.left}/${d.ammo.full}` : up(d.weapon), tone: d.ammo?.low ? "low" : "accent" });
  rows.push(d.wants.length ? { k: "WANTS", v: up(d.wants.join(" > ")) } : { k: "WANTS", v: "ANYTHING", tone: "dim" });
  const on = d.rules.filter((r) => r.on);
  if (d.rules.length) rows.push(on.length ? { k: "RULE ON", v: up(on.map((r) => r.label).join(" · ")), tone: "rule" } : { k: "RULES", v: up(d.rules.map((r) => r.label).join(" · ")), tone: "dim" });
  return rows;
}

// ------------------------------------------------------------------ the knockout plate

export interface KoPlate {
  title: "RING OUT!" | "K.O.";
  /** "LUGY IS OUT · PLUTON WINS THE ROUND" */
  line: string;
  /** the fighter who is out: the plate and the burst take its colour */
  fighter: number;
  /** true when this knockout ends the round */
  final: boolean;
}

/**
 * What a knockout says. `alive`: who still stands after it (the round ends with one left). A fighter out by its own
 * doing has no "by"; the line names the winner only when the round is over.
 */
export function koPlate(e: { fighter: number; cause: string }, names: readonly string[], alive: readonly boolean[]): KoPlate {
  const left = alive.map((a, i) => (a && i !== e.fighter ? i : -1)).filter((i) => i >= 0);
  const final = left.length === 1;
  const who = up(names[e.fighter] ?? "?");
  return {
    title: e.cause === "ringout" ? "RING OUT!" : "K.O.",
    line: final ? `${who} IS OUT · ${up(names[left[0]!] ?? "?")} WINS THE ROUND` : `${who} IS OUT`,
    fighter: e.fighter,
    final,
  };
}

/**
 * Where the burst sits: the point on the frame's edge nearest to where the fighter left (screen px), and the angle
 * (radians, screen axes) that points from there back into the frame. A point inside the frame (a K.O. on the
 * ground) stays where it is and points up. `bottom`: the height of the strip, the frame's bottom edge for this.
 */
export function burstAt(sx: number, sy: number, W: number, H: number, bottom = 0): { x: number; y: number; angle: number; edge: boolean } {
  const y1 = H - bottom;
  const x = Math.max(0, Math.min(W, sx));
  const y = Math.max(0, Math.min(y1, sy));
  const edge = x !== sx || y !== sy || x <= 0 || x >= W || y <= 0 || y >= y1;
  if (!edge) return { x, y, angle: -Math.PI / 2, edge: false };
  return { x, y, angle: Math.atan2(y1 / 2 - y, W / 2 - x), edge: true };
}

/** A spiky star as SVG polygon points around (0, 0): `n` spikes between radius r0 (valleys) and r1 (tips), tips uneven but fixed. */
export function starPoints(n: number, r0: number, r1: number): string {
  const pts: string[] = [];
  for (let i = 0; i < n * 2; i++) {
    const a = (Math.PI * i) / n - Math.PI / 2;
    const tip = i % 2 === 0;
    // uneven tips, the same every time (no randomness: a capture must draw the same frame twice)
    const r = tip ? r1 * (0.78 + 0.22 * Math.abs(Math.sin(i * 2.7 + 1))) : r0;
    pts.push(`${(Math.cos(a) * r).toFixed(1)},${(Math.sin(a) * r).toFixed(1)}`);
  }
  return pts.join(" ");
}

/** The plate's and the burst's size and opacity `t` seconds after the knockout (driven by the game clock, not CSS time). */
export function koAnim(t: number, life: number): { show: boolean; scale: number; alpha: number; burst: number } {
  if (t < 0 || t >= life) return { show: false, scale: 1, alpha: 0, burst: 0 };
  const pop = t < 0.14 ? 0.55 + (t / 0.14) * 0.6 : Math.max(1, 1.15 - (t - 0.14) * 1.5);
  const alpha = Math.min(1, t / 0.06, (life - t) / 0.35);
  const burst = t < 0.18 ? 0.3 + (t / 0.18) * 0.8 : Math.max(1, 1.1 - (t - 0.18) * 0.6);
  return { show: true, scale: pop, alpha, burst };
}
