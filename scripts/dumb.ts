/**
 * Dumb-moments score (#218), with the detector in src/stats/dumb.ts: the seconds a spectator would call dumb, per round
 * and in total, next to the balance numbers of the same rounds (ring-out share, median round, stuck time, seat wins).
 *
 *   bun scripts/dumb.ts sims [count=200] [first=1] [--themes all|a,b] [--ruleset preset|overrides.json] --out runs.json
 *       house bots in every seat, the souls rotated by seed, one round per seed on each theme (the theme is forced)
 *   bun scripts/dumb.ts records <file|dir>... [--sample N] --out runs.json
 *       replay match records' plans on the current sim (new Match(seed, { recorded })); a round that no longer reaches
 *       its recorded hash is still scored, and counted as moved
 *   bun scripts/dumb.ts report runs.json [after.json] [--md] [--top N]
 *       the score by category and by map, the balance numbers, and the longest episodes (the clips to cut)
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exampleSouls, initPhysics, Match, TICK_RATE, type MatchRecord } from "../src/sim";
import type { Ruleset } from "../src/sim/ruleset";
import { THEMES, type Theme } from "../src/sim/themes";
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
}
interface RunFile {
  kind: "sims" | "records";
  note: string;
  skipped: number;
  rows: DumbRow[];
}

/** Play the prepared round of `m` with both detectors on it. */
function watchRound(m: Match, src: string): DumbRow {
  const fight = m.fight!;
  const dumb = new DumbDetector(fight);
  const stuck = new StuckDetector(fight);
  const prev = m.onEvent;
  m.onEvent = (e) => {
    dumb.event(e);
    stuck.event(e);
    prev?.(e);
  };
  while (!m.step()) {
    dumb.tick();
    stuck.tick();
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
  };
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
  const flagged = new Set(["--out", "--themes", "--ruleset", "--sample", "--top"].flatMap((f) => (argv.includes(f) ? [argv.indexOf(f), argv.indexOf(f) + 1] : [])));
  const pos = argv.slice(1).filter((a, i) => !a.startsWith("--") && !flagged.has(i + 1));
  if (mode === "sims" || mode === "records") {
    await initPhysics();
    let run: RunFile;
    if (mode === "sims") {
      const t = optionValue(argv, "--themes") ?? "all";
      const themes = t === "all" ? THEMES : (t.split(",") as Theme[]);
      run = runSims(Number(pos[0] ?? 200), Number(pos[1] ?? 1), themes, await batchRuleset(optionValue(argv, "--ruleset")));
    } else run = runRecords(pos, Number(optionValue(argv, "--sample") ?? 0));
    if (outFile) writeFileSync(outFile, JSON.stringify(run));
    console.log(report(run, null, 3));
  } else if (mode === "report") {
    const read = (f: string) => JSON.parse(readFileSync(f, "utf8")) as RunFile;
    console.log(report(read(pos[0]!), pos[1] ? read(pos[1]) : null, Number(optionValue(argv, "--top") ?? 5)));
  } else {
    console.error("usage: bun scripts/dumb.ts sims [count] [first] [--themes all|a,b] --out runs.json | records <file|dir>... [--sample N] --out runs.json | report runs.json [after.json] [--top N]");
    process.exit(1);
  }
}
