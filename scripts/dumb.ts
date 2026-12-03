/**
 * Dumb-moments score (#218), with the detector in src/stats/dumb.ts: the seconds a spectator would call dumb, per round
 * and in total, next to the balance numbers of the same rounds (ring-out share, median round, stuck time, seat wins).
 *
 *   bun scripts/dumb.ts sims [count=200] [first=1] [--themes all|a,b] [--ruleset preset|overrides.json] --out runs.json
 *       house bots in every seat, the souls rotated by seed, one round per seed on each theme (the theme is forced)
 *   bun scripts/dumb.ts records <file|dir>... [--sample N] --out runs.json
 *       replay match records' plans on the current sim (new Match(seed, { recorded })); a round that no longer reaches
 *       its recorded hash is still scored, and counted as moved
 *   bun scripts/dumb.ts plans [count=25] [first=1] [--plans all|a,b] [--themes all|a,b] --out runs.json
 *       forced-plan batches: one seat (seed % 4) plays a forced plan (FORCED_PLANS: every stance, and strict or stupid
 *       plans), the other three play their souls; only the forced fighter is scored
 *   bun scripts/dumb.ts report runs.json [after.json] [--md] [--top N]
 *       the score by category and by map, the balance numbers, plan adherence (src/stats/adherence.ts), and the longest
 *       episodes (the clips to cut)
 *   bun scripts/dumb.ts same a.json b.json
 *       do two runs of the same rounds end on the same hashes? (a change that must not move behaviour)
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exampleSouls, houseBrain, initPhysics, Match, RULE_STANCES, TICK_RATE, type Brain, type MatchRecord, type Strategy } from "../src/sim";
import type { Ruleset } from "../src/sim/ruleset";
import { THEMES, type Theme } from "../src/sim/themes";
import { ADH_PARTS, AdherenceDetector, type AdhFighter } from "../src/stats/adherence";
import { DUMB_CATS, DUMB_EVENTS, DumbDetector, type DumbEpisode, type DumbFighter } from "../src/stats/dumb";
import { StuckDetector } from "../src/stats/stuck";
import { batchRuleset, optionValue, seatOrder } from "./batch-options";
import { median } from "./batch-stats";

export interface DumbRow {
  src: string;
  seed: number;
  round: number;
  theme: string;
  ticks: number;
  winner: number;
  /** which soul sat in each seat */
  souls: string[];
  /** knockouts: all, and ring-outs */
  kos: number;
  ringOuts: number;
  /** ticks in #88 stuck episodes, all fighters */
  stuckTicks: number;
  /** a record's round that no longer reaches its recorded hash on this sim */
  moved?: boolean;
  fighters: DumbFighter[];
  episodes: DumbEpisode[];
  /** the round's final hash */
  hash?: string;
  /** plan adherence and play style per fighter, and ticks in #88 stuck episodes per fighter */
  adherence?: AdhFighter[];
  stuckBy?: number[];
  /** damage dealt per fighter */
  damage?: number[];
  /** a forced-plan round: the plan's name and the seat that played it (only that fighter is scored) */
  plan?: string;
  forced?: number;
  /** times the brain left the plan for one step (the never-idle ladder's last rung), per fighter; absent on a brain without it */
  unsticks?: number[];
}
interface RunFile {
  kind: "sims" | "records" | "plans";
  note: string;
  skipped: number;
  rows: DumbRow[];
}

/** Play the prepared round of `m` with both detectors on it. */
function watchRound(m: Match, src: string): DumbRow {
  const fight = m.fight!;
  const dumb = new DumbDetector(fight);
  const stuck = new StuckDetector(fight);
  const adh = new AdherenceDetector(fight);
  const prev = m.onEvent;
  m.onEvent = (e) => {
    dumb.event(e);
    stuck.event(e);
    adh.event(e);
    prev?.(e);
  };
  while (!m.step()) {
    dumb.tick();
    stuck.tick();
    adh.tick();
  }
  stuck.finish();
  m.onEvent = prev;
  const res = fight.result();
  const out = dumb.finish();
  return {
    src,
    seed: m.seed,
    round: m.round,
    theme: fight.sim.level.theme,
    ticks: res.ticks,
    winner: res.winner,
    souls: m.souls.map((s) => s.id),
    kos: res.koLog.length,
    ringOuts: res.koLog.filter((k) => k.cause === "ringout").length,
    stuckTicks: stuck.episodes.reduce((a, e) => a + e.end - e.start, 0),
    fighters: out.fighters,
    episodes: out.episodes,
    hash: fight.record.finalHash,
    adherence: adh.finish(),
    stuckBy: fight.sim.fighters.map((f) => stuck.episodes.filter((e) => e.fighter === f.id).reduce((a, e) => a + e.end - e.start, 0)),
    damage: res.damage.map((d) => Math.round(d * 10) / 10),
    ...((fight.controllers[0] as { unsticks?: number }).unsticks !== undefined ? { unsticks: fight.controllers.map((c) => (c as { unsticks?: number }).unsticks ?? 0) } : {}),
  };
}

/**
 * Forced plans (#218): every stance on its own, and plans that are strict or stupid on purpose. A bad plan must still
 * be played (adherence), and must never freeze the bot (dumb, idle and stuck time). `plan` gets the soul's own plan.
 */
export const FORCED_PLANS: Record<string, (own: Strategy, seat: number) => Strategy> = {
  ...Object.fromEntries(RULE_STANCES.map((st) => [`stance-${st}`, (own: Strategy) => ({ ...own, stance: st, rules: [] })])),
  // hide all game: cover, never turns on an attacker, no weapon wishes, no rules
  "hide-only": (own) => ({ ...own, stance: "cover", target: "nearest", retaliate: "ignore", weapons: [], rules: [] }),
  // one weapon only, and a power weapon that may never be on the map
  "one-weapon": (own) => ({ ...own, weapons: ["railgun"], rules: [{ when: "item_near", item: "railgun", do: "seek", doItem: "railgun", label: "railgun only" }] }),
  // never turns on an attacker, and goes for the strongest whatever happens
  "retaliate-off": (own) => ({ ...own, target: "strongest", retaliate: "ignore", rules: [] }),
  // keep away from anyone in the open and anyone who is not badly hurt: nearly everybody, nearly always
  "avoid-all": (own) => ({ ...own, rules: [{ when: "in_open", who: "enemy", do: "avoid", label: "avoid whoever sees me" }, { when: "health_below", who: "enemy", value: 90, do: "avoid", label: "avoid the hurt" }] }),
};

function runPlans(count: number, first: number, names: string[], themes: readonly Theme[], base: Ruleset): RunFile {
  const souls = exampleSouls();
  const rows: DumbRow[] = [];
  for (const name of names) {
    const force = FORCED_PLANS[name];
    if (!force) throw new Error(`no forced plan "${name}" (${Object.keys(FORCED_PLANS).join(", ")})`);
    const t0 = performance.now();
    for (const theme of themes) {
      const ruleset: Ruleset = { ...base, arena: { ...base.arena, enabledThemes: [theme] }, round: { ...base.round, maxRounds: 1, winsToTake: 1 } };
      for (let k = 0; k < count; k++) {
        const seed = first + k;
        const forced = seed % 4;
        const brains: Brain[] = [0, 1, 2, 3].map((seat) => (ctx) => {
          const d = houseBrain(ctx);
          return seat === forced ? { ...d, strategy: { ...force(d.strategy, seat), line: d.strategy.line, ...(d.strategy.build ? { build: d.strategy.build } : {}) } } : d;
        });
        const m = new Match(seed, { souls: seatOrder(seed).map((i) => souls[i]!), ruleset, brains });
        m.prepareRound();
        rows.push({ ...watchRound(m, `plan:${name}:${theme}:${seed}`), plan: name, forced });
        m.finishRound();
      }
    }
    console.error(`  ${name}: ${count * themes.length} rounds, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  }
  return { kind: "plans", note: `forced plans (${names.join(", ")}): seeds ${first}..${first + count - 1} on ${themes.join(", ")}, one seat forced (seed % 4), the others on their souls`, skipped: 0, rows };
}

function runSims(count: number, first: number, themes: readonly Theme[], base: Ruleset): RunFile {
  const souls = exampleSouls();
  const rows: DumbRow[] = [];
  for (const theme of themes) {
    const ruleset: Ruleset = { ...base, arena: { ...base.arena, enabledThemes: [theme] }, round: { ...base.round, maxRounds: 1, winsToTake: 1 } };
    const t0 = performance.now();
    for (let k = 0; k < count; k++) {
      const seed = first + k;
      const m = new Match(seed, { souls: seatOrder(seed).map((i) => souls[i]!), ruleset });
      m.prepareRound();
      rows.push(watchRound(m, `sim:${theme}:${seed}`));
      m.finishRound();
    }
    console.error(`  ${theme}: ${count} rounds, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  }
  return { kind: "sims", note: `seeds ${first}..${first + count - 1} on ${themes.join(", ")}, one round each, house bots, souls rotated`, skipped: 0, rows };
}

function recordFiles(paths: string[]): string[] {
  const out: string[] = [];
  for (const p of paths) {
    if (statSync(p).isDirectory()) out.push(...recordFiles(readdirSync(p).map((f) => join(p, f))));
    else if (/\.json$/.test(p) && !/\.(prompts|checkins)\.json$/.test(p)) out.push(p);
  }
  return out.sort();
}

function runRecords(paths: string[], sample: number): RunFile {
  let files = recordFiles(paths);
  // an even sample over the sorted names (the names carry the date): the same files every run
  if (sample > 0 && files.length > sample) files = Array.from({ length: sample }, (_, k) => files[Math.floor((k * files.length) / sample)]!);
  const rows: DumbRow[] = [];
  let skipped = 0;
  for (const file of files) {
    try {
      const rec = JSON.parse(readFileSync(file, "utf8")) as MatchRecord;
      if (!rec.rounds?.length) throw new Error("no rounds");
      const m = new Match(rec.seed, { recorded: rec });
      const mine: DumbRow[] = [];
      while (!m.over && m.round < rec.rounds.length) {
        m.prepareRound();
        const row = watchRound(m, file);
        const want = rec.rounds[m.round - 1]?.fight.finalHash;
        m.finishRound();
        if (want && want !== m.fight!.record.finalHash) row.moved = true;
        mine.push(row);
      }
      rows.push(...mine);
    } catch {
      skipped++;
    }
  }
  return { kind: "records", note: `${files.length} record files (plans replayed on the current sim)`, skipped, rows };
}

// ------------------------------------------------------------------ report

const S = (ticks: number) => ticks / TICK_RATE;
interface Sum {
  rounds: number;
  alive: number;
  dumb: number;
  ticks: Record<string, number>;
  events: Record<string, number>;
  bare: number;
  bareReach: number;
  burn: number;
  burnWater: number;
  kos: number;
  ringOuts: number;
  stuck: number;
  seconds: number[];
  seatWins: number[];
  soulWins: Record<string, number>;
  timeouts: number;
}
function sum(rows: DumbRow[]): Sum {
  const s: Sum = { rounds: rows.length, alive: 0, dumb: 0, ticks: {}, events: {}, bare: 0, bareReach: 0, burn: 0, burnWater: 0, kos: 0, ringOuts: 0, stuck: 0, seconds: [], seatWins: [0, 0, 0, 0], soulWins: {}, timeouts: 0 };
  for (const r of rows) {
    s.kos += r.kos;
    s.ringOuts += r.ringOuts;
    s.stuck += r.stuckTicks;
    s.seconds.push(S(r.ticks));
    if (r.winner >= 0) {
      s.seatWins[r.winner]!++;
      const soul = r.souls[r.winner] ?? "?";
      s.soulWins[soul] = (s.soulWins[soul] ?? 0) + 1;
    }
    for (const f of r.fighters) {
      s.alive += f.alive;
      s.dumb += f.dumb;
      s.bare += f.bare;
      s.bareReach += f.bareReach;
      s.burn += f.burn;
      s.burnWater += f.burnWater;
      for (const c of DUMB_CATS) s.ticks[c] = (s.ticks[c] ?? 0) + f.ticks[c];
      for (const e of DUMB_EVENTS) s.events[e] = (s.events[e] ?? 0) + f.events[e];
    }
  }
  return s;
}
/** seconds per fighter-minute alive */
const rate = (ticks: number, alive: number) => (alive ? (60 * ticks) / alive : 0);
const f1 = (n: number) => n.toFixed(1);
const f2 = (n: number) => n.toFixed(2);
function chi2(wins: number[]): number {
  const n = wins.reduce((a, b) => a + b, 0);
  const e = n / wins.length;
  return e ? wins.reduce((a, w) => a + ((w - e) * (w - e)) / e, 0) : 0;
}

function table(head: string[], rows: string[][]): string {
  return [`| ${head.join(" | ")} |`, `|${head.map((_, i) => (i ? "---:" : "---")).join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
}

interface Adh {
  n: number;
  sum: number;
  parts: Record<string, { ok: number; n: number }>;
  samples: number;
  nearSum: number;
  cover: number;
  high: number;
  moving: number;
  bare: number;
  alive: number;
  dumb: number;
  idle: number;
  hop: number;
  hazard: number;
  stuck: number;
  damage: number;
  wins: number;
  rounds: number;
  unsticks: number;
  hasUnsticks: boolean;
}
/** Adherence, play style and dumb time of the fighters `pick` selects (a forced plan's seat, or a stance's fighters). */
function adhSum(rows: DumbRow[], pick: (r: DumbRow, a: AdhFighter) => boolean): Adh {
  const s: Adh = { n: 0, sum: 0, parts: Object.fromEntries(ADH_PARTS.map((k) => [k, { ok: 0, n: 0 }])), samples: 0, nearSum: 0, cover: 0, high: 0, moving: 0, bare: 0, alive: 0, dumb: 0, idle: 0, hop: 0, hazard: 0, stuck: 0, damage: 0, wins: 0, rounds: 0, unsticks: 0, hasUnsticks: false };
  for (const r of rows)
    for (const a of r.adherence ?? []) {
      if (!pick(r, a)) continue;
      const d = r.fighters[a.fighter]!;
      s.rounds++;
      s.n += a.n;
      s.sum += a.sum;
      for (const k of ADH_PARTS) {
        s.parts[k]!.ok += a.parts[k].ok;
        s.parts[k]!.n += a.parts[k].n;
      }
      s.samples += a.samples;
      s.nearSum += a.nearSum;
      s.cover += a.cover;
      s.high += a.high;
      s.moving += a.moving;
      s.bare += a.bare;
      s.alive += d.alive;
      s.dumb += d.dumb;
      s.idle += d.ticks.idle + d.ticks.pace;
      s.hop += d.ticks.hop;
      s.hazard += d.ticks.hazard;
      s.stuck += r.stuckBy?.[a.fighter] ?? 0;
      s.damage += r.damage?.[a.fighter] ?? 0;
      if (r.winner === a.fighter) s.wins++;
      if (r.unsticks) {
        s.hasUnsticks = true;
        s.unsticks += r.unsticks[a.fighter] ?? 0;
      }
    }
  return s;
}
const pc = (a: number, b: number) => (b ? `${f1((100 * a) / b)}%` : "-");
const ADH_HEAD = ["adherence", ...ADH_PARTS, "dumb s/min", "idle+pace s/min", "hop s/min", "stuck (#88)", "unsticks/min"];
const adhCells = (s: Adh) => [pc(s.sum, s.n), ...ADH_PARTS.map((k) => pc(s.parts[k]!.ok, s.parts[k]!.n)), f2(rate(s.dumb, s.alive)), f2(rate(s.idle, s.alive)), f2(rate(s.hop, s.alive)), pc(s.stuck, s.alive), s.hasUnsticks ? f2((s.unsticks * 60 * TICK_RATE) / Math.max(1, s.alive)) : "-"];
const STYLE_HEAD = ["rounds", "near rival (m)", "in cover", "high ground", "moving", "bare-handed", "damage/min", "wins"];
const styleCells = (s: Adh) => [String(s.rounds), f1(s.nearSum / Math.max(1, s.samples)), pc(s.cover, s.samples), pc(s.high, s.samples), pc(s.moving, s.samples), pc(s.bare, s.samples), f1((s.damage * 60 * TICK_RATE) / Math.max(1, s.alive)), pc(s.wins, s.rounds)];

/** Plan adherence: by forced plan (a plans run) or by the plan's stance (house bots on their souls' plans). */
function adherenceReport(file: RunFile, after: RunFile | null): string[] {
  if (!file.rows.some((r) => r.adherence)) return [];
  const out: string[] = [];
  const forcedRun = file.kind === "plans";
  const groups = forcedRun ? [...new Set(file.rows.map((r) => r.plan!))] : [...RULE_STANCES];
  const of = (f: RunFile, g: string) => adhSum(f.rows, forcedRun ? (r, a) => r.plan === g && a.fighter === r.forced : (_r, a) => a.stance === g);
  const allOf = (f: RunFile) => adhSum(f.rows, forcedRun ? (r, a) => a.fighter === r.forced : () => true);
  const label = forcedRun ? "forced plan" : "plan's stance";
  out.push("", `Plan adherence (share of time the behaviour matches the plan), by ${label}${forcedRun ? "; the forced fighter only" : ""}:`, "");
  const rows: string[][] = [];
  for (const g of groups) {
    rows.push([g, ...adhCells(of(file, g))]);
    if (after) rows.push([`${g}, after`, ...adhCells(of(after, g))]);
  }
  rows.push(["**all**", ...adhCells(allOf(file)).map((c) => `**${c}**`)]);
  if (after) rows.push(["all, after", ...adhCells(allOf(after))]);
  out.push(table([label, ...ADH_HEAD], rows));
  out.push("", `How each ${label} plays (different plans must give different play):`, "");
  const style: string[][] = [];
  for (const g of groups) {
    style.push([g, ...styleCells(of(file, g))]);
    if (after) style.push([`${g}, after`, ...styleCells(of(after, g))]);
  }
  out.push(table([label, ...STYLE_HEAD], style));
  return out;
}

/** Do two runs of the same rounds end on the same hashes? */
function same(a: RunFile, b: RunFile): string {
  const key = (r: DumbRow) => `${r.src}#${r.round}`;
  const hb = new Map(b.rows.map((r) => [key(r), r.hash]));
  let eq = 0, moved = 0, missing = 0;
  const first: string[] = [];
  for (const r of a.rows) {
    const h = hb.get(key(r));
    if (h === undefined || r.hash === undefined) missing++;
    else if (h === r.hash) eq++;
    else {
      moved++;
      if (first.length < 5) first.push(key(r));
    }
  }
  return `${a.rows.length} rounds: ${eq} on the same hash, ${moved} moved, ${missing} not in both${first.length ? ` (first moved: ${first.join(", ")})` : ""}`;
}

function report(file: RunFile, after: RunFile | null, top: number): string {
  const out: string[] = [];
  const all = sum(file.rows);
  const aft = after ? sum(after.rows) : null;
  out.push(`## Dumb-moments score: ${file.note}`, "");
  out.push(`${all.rounds} rounds, ${f1(S(all.alive) / 60)} fighter-minutes alive${file.kind === "records" ? `, ${file.rows.filter((r) => r.moved).length} rounds moved off their recorded hash, ${file.skipped} files skipped` : ""}.`, "");
  out.push(`**Score: ${f2(rate(all.dumb, all.alive))} dumb seconds per fighter-minute** (${f1((100 * all.dumb) / Math.max(1, all.alive))}% of the time alive)${aft ? `, after: **${f2(rate(aft.dumb, aft.alive))}**` : ""}.`, "");
  const themes = [...new Set(file.rows.map((r) => r.theme))];
  const by = themes.map((t) => ({ t, s: sum(file.rows.filter((r) => r.theme === t)) }));
  out.push("Seconds per fighter-minute alive, by category and map:", "");
  out.push(table(["map", "score", ...DUMB_CATS], [...by.map(({ t, s }) => [t, f2(rate(s.dumb, s.alive)), ...DUMB_CATS.map((c) => f2(rate(s.ticks[c]!, s.alive)))]), ["**all**", `**${f2(rate(all.dumb, all.alive))}**`, ...DUMB_CATS.map((c) => `**${f2(rate(all.ticks[c]!, all.alive))}**`)], ...(aft ? [["after", f2(rate(aft.dumb, aft.alive)), ...DUMB_CATS.map((c) => f2(rate(aft.ticks[c]!, aft.alive)))]] : [])]));
  out.push("", "Totals in seconds, and how many rounds have at least 3 s of it:", "");
  out.push(table(["category", "seconds", "per round", "rounds with 3 s+", "longest episode (s)"], DUMB_CATS.map((c) => {
    const eps = file.rows.flatMap((r) => r.episodes.filter((e) => e.cat === c));
    const rounds = file.rows.filter((r) => r.fighters.some((f) => f.ticks[c] >= 3 * TICK_RATE)).length;
    return [c, f1(S(all.ticks[c]!)), f2(S(all.ticks[c]!) / all.rounds), `${rounds} (${f1((100 * rounds) / all.rounds)}%)`, f1(S(Math.max(0, ...eps.map((e) => e.end - e.start))))];
  })));
  out.push("", "Context and events:", "");
  out.push(table(["measure", "value"], [
    ["bare-handed, share of time alive", `${f1((100 * all.bare) / all.alive)}%`],
    ["bare-handed with a weapon in reach, share of time alive", `${f1((100 * all.bareReach) / all.alive)}%`],
    ["of that, no progress toward a weapon (the unarmed category)", `${f1((100 * all.ticks.unarmed!) / Math.max(1, all.bareReach))}%`],
    ["on fire, seconds", f1(S(all.burn))],
    ["on fire with water in reach, seconds", f1(S(all.burnWater))],
    ["of that, not going for the water (the burning category)", `${f1((100 * all.ticks.burning!) / Math.max(1, all.burnWater))}%`],
    ...DUMB_EVENTS.map((e) => [`${e}, per 100 rounds`, f1((100 * all.events[e]!) / all.rounds)]),
  ]));
  out.push("", "Balance of the same rounds:", "");
  out.push(table(["map", "rounds", "ring-out share of KOs", "median round (s)", "stuck time (#88)", "seat wins", "seat chi2", "soul wins"], [...by, { t: "**all**", s: all }].map(({ t, s }) => [
    t, String(s.rounds), `${f1((100 * s.ringOuts) / Math.max(1, s.kos))}%`, f1(median(s.seconds)), `${f2((100 * s.stuck) / Math.max(1, s.alive))}%`, s.seatWins.join("/"), f2(chi2(s.seatWins)),
    Object.entries(s.soulWins).sort().map(([k, v]) => `${k} ${v}`).join(", "),
  ])));
  out.push(...adherenceReport(file, after));
  out.push("", `Longest episodes (top ${top} per category):`, "");
  const eps = file.rows.flatMap((r) => r.episodes.map((e) => ({ ...e, src: r.src, round: r.round, theme: r.theme, seed: r.seed })));
  const rowsTop: string[][] = [];
  for (const c of DUMB_CATS) for (const e of eps.filter((x) => x.cat === c).sort((a, b) => b.end - b.start - (a.end - a.start)).slice(0, top)) rowsTop.push([c, f1(S(e.end - e.start)), e.src.replace(/^.*\//, ""), String(e.round), e.theme, String(e.fighter), `${f1(S(e.start))}-${f1(S(e.end))}`, e.weapon, String(e.alive), `${e.x}, ${e.y}`]);
  out.push(table(["category", "seconds", "source", "round", "map", "seat", "fight time (s)", "carried", "alive", "at"], rowsTop));
  return out.join("\n");
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const mode = argv[0];
  const outFile = optionValue(argv, "--out");
  const flagged = new Set(["--out", "--themes", "--ruleset", "--sample", "--top", "--plans"].flatMap((f) => (argv.includes(f) ? [argv.indexOf(f), argv.indexOf(f) + 1] : [])));
  const pos = argv.slice(1).filter((a, i) => !a.startsWith("--") && !flagged.has(i + 1));
  if (mode === "sims" || mode === "records" || mode === "plans") {
    await initPhysics();
    let run: RunFile;
    const t = optionValue(argv, "--themes") ?? "all";
    const themes = t === "all" ? THEMES : (t.split(",") as Theme[]);
    if (mode === "sims") run = runSims(Number(pos[0] ?? 200), Number(pos[1] ?? 1), themes, await batchRuleset(optionValue(argv, "--ruleset")));
    else if (mode === "plans") {
      const names = optionValue(argv, "--plans") ?? "all";
      run = runPlans(Number(pos[0] ?? 25), Number(pos[1] ?? 1), names === "all" ? Object.keys(FORCED_PLANS) : names.split(","), themes, await batchRuleset(optionValue(argv, "--ruleset")));
    } else run = runRecords(pos, Number(optionValue(argv, "--sample") ?? 0));
    if (outFile) writeFileSync(outFile, JSON.stringify(run));
    console.log(report(run, null, 3));
  } else if (mode === "report") {
    const read = (f: string) => JSON.parse(readFileSync(f, "utf8")) as RunFile;
    console.log(report(read(pos[0]!), pos[1] ? read(pos[1]) : null, Number(optionValue(argv, "--top") ?? 5)));
  } else if (mode === "same") {
    const read = (f: string) => JSON.parse(readFileSync(f, "utf8")) as RunFile;
    const line = same(read(pos[0]!), read(pos[1]!));
    console.log(line);
    if (!/ 0 moved, 0 not in both/.test(line)) process.exit(1);
  } else {
    console.error("usage: bun scripts/dumb.ts sims [count] [first] [--themes all|a,b] --out runs.json | plans [count] [first] [--plans all|a,b] --out runs.json | records <file|dir>... [--sample N] --out runs.json | report runs.json [after.json] [--top N] | same a.json b.json");
    process.exit(1);
  }
}
