import type { Entrance } from "../sim/entrance";
import type { Identity } from "../sim/identity";
import type { ControlView } from "./autopilot";
import { ENTRANCE_AT } from "./entrance-timing";
import { formatSeconds } from "../format";
import type { Beat } from "../flow/beats";
import { POINTS, Tally } from "../flow/score";
import { TICK_RATE } from "../sim/constants";
import { type Match } from "../sim/match";
import type { MoraleState, RoundFacts } from "../sim/morale";
import { behindHitText, topDamager } from "../sim/roundstats";
import type { Sim } from "../sim/sim";
import type { Strategy } from "../sim/sim-types";
import type { Decision } from "../sim/voice";
import { bestRule, type KoEvent, type RuleFiring } from "./callouts";
import { esc, hex } from "../html";
import { portraitSvg } from "../art/portrait";
import { modelBadgeHtml } from "./model-badge";
import { cardFacts, cardFoot, cardNameEms, cardNameScale } from "./round-card";
import { sizedPortrait } from "./portrait-pick";
import type { DetailRow } from "./hud-strip";
import type { CamMode } from "./scene-camera";

const TALLY_KEY = "knockback.tally.v1";
const CAM_KEY = "knockback.camera.v1";

export interface Hud {
  clock: HTMLElement;
  intro: HTMLElement;
  lineup: HTMLElement;
  count: HTMLElement;
  callout: HTMLElement;
  celebrate: HTMLElement;
  cam: HTMLElement;
  dialogue: HTMLElement;
}


const MOOD_LABEL: Record<MoraleState, string> = { cocky: "COCKY", confident: "CONFIDENT", rattled: "RATTLED", furious: "FURIOUS", desperate: "DESPERATE" };
const MOOD_COLOR: Record<MoraleState, string> = { cocky: "#ffd84a", confident: "#7dffa0", rattled: "#9fe0ff", furious: "#ff5a6a", desperate: "#d59bff" };

export function loadTally(): Tally {
  try {
    return Tally.from(JSON.parse(sessionStorage.getItem(TALLY_KEY) ?? "null"));
  } catch {
    return new Tally();
  }
}

export function saveTally(tally: Tally) {
  try {
    sessionStorage.setItem(TALLY_KEY, JSON.stringify(tally));
  } catch {
    /* private mode etc: the tally still lives for this page */
  }
}

export function loadCamera(): CamMode {
  try {
    const v = JSON.parse(sessionStorage.getItem(CAM_KEY) ?? "null");
    if (v?.kind === "auto") return { kind: "auto" };
    if (v?.kind === "follow" && Number.isInteger(v.id) && v.id >= 0 && v.id < 4) return { kind: "follow", id: v.id };
  } catch {
    /* ignore */
  }
  // default: everyone on screen (the operator's preference for watching)
  return { kind: "all" };
}

export function saveCamera(mode: CamMode) {
  try {
    sessionStorage.setItem(CAM_KEY, JSON.stringify(mode));
  } catch {
    /* private mode: still works for this page */
  }
}

export function renderCamBar(el: HTMLElement, m: CamMode, sim?: Sim) {
  const chips = (sim?.fighters ?? [])
    .map((f) => {
      const on = m.kind === "follow" && m.id === f.id;
      return `<button type="button" class="f${on ? " on" : ""}${f.alive ? "" : " out"}" data-follow="${f.id}" style="--c:${hex(f.color)}" title="Follow ${esc(f.name)} (${f.id + 1})"><i></i>${esc(f.name)}</button>`;
    })
    .join("");
  el.innerHTML = `<span class="lbl">CAMERA</span>
    <button type="button" data-cam="auto" class="${m.kind === "auto" ? "on" : ""}" title="Auto: frame the action (A)">Auto</button>
    <button type="button" data-cam="all" class="${m.kind === "all" ? "on" : ""}" title="View all fighters (V)">View all</button>
    <span class="sep"></span>${chips}`;
}

export function pipsHtml(match: Match, size: "small" | "big"): string {
  // #204: round pips only count rounds: a one-round match (every Arena round) has none
  if (match.ruleset.round.maxRounds <= 1) return "";
  const pips = match.identities.map((c, i) => {
    const w = match.wins[i]!;
    const dots = Array.from({ length: match.ruleset.round.winsToTake }, (_, k) => `<b class="${k < w ? "on" : ""}"></b>`).join("");
    // the big line (round end, the winner's card) shows each fighter's plush head; the clock's small one a dot
    const face = size === "big" ? portraitSvg(c, w > 0 && w >= Math.max(...match.wins) ? "win" : "fight", "tiny") : "";
    return `<span class="pip" style="--c:${hex(c.color)}"><i>${face}</i>${size === "big" ? esc(c.name) : ""}${dots}</span>`;
  }).join("");
  return `<span class="pips pips-${size}">${pips}</span>`;
}

/** Short round recap: damage dealt/taken and who hurt each fighter most (from round stats). */
/** Short round recap: damage dealt/taken and who hurt each fighter most (from round stats); `labels`: who plays each seat. */
export function recapHtml(match: Match, facts: RoundFacts, firings: RuleFiring[], kos: KoEvent[], labels: (string | null)[] = []): string {
  const st = facts.stats;
  const rows = match.identities.map((c, i) => {
    const dealt = st.damage[i]!.reduce((a, s, j) => a + (j === i ? 0 : s.damage), 0);
    const took = st.damage.reduce((a, row, j) => a + (j === i ? 0 : row[i]!.damage), 0);
    const worst = topDamager(st, i);
    const w = worst >= 0 ? st.damage[worst]![i]! : null;
    const hurt = w && w.damage >= 8 ? `${esc(match.identities[worst]!.name)} ${Math.round(w.damage)}${behindHitText(w, 1)}` : "";
    return `<div class="rr" style="--c:${hex(c.color)}"><i>${portraitSvg(c, "fight", "tiny")}</i><b>${esc(c.name)}</b>${modelBadgeHtml(labels[i] ?? null, "xs")}<span>dealt ${Math.round(dealt)}</span><span>took ${Math.round(took)}</span><em>${hurt ? `hurt most by ${hurt}` : ""}</em></div>`;
  }).join("");
  // best rule (#11): a rule firing followed within 5 s by a knockout by the same fighter
  const br = bestRule(firings, kos);
  const brRule = br ? match.record.rounds[facts.round - 1]?.strategies[br.fighter]?.rules?.[br.rule] : undefined;
  const best = br && brRule ? `<div class="best" style="--c:${hex(match.identities[br.fighter]!.color)}">BEST RULE · <b>${esc(match.names[br.fighter]!)}</b> '${esc(brRule.label)}' → knocked out ${esc(match.names[br.victim]!)}</div>` : "";
  return `<div class="recap">${rows}${best}</div>`;
}

/** The facts that left the round card (#205), for the fighter of dialogue beat `b`: the card's panel behind key D. */
export function dialogueFacts(match: Match, decision: Decision, b: Extract<Beat, { kind: "dialogue" }>): DetailRow[] {
  const between = b.phase === "between";
  const meta = match.record.rounds[b.round - 1]?.meta?.[b.fighter];
  const lastRules = between ? match.record.rounds[b.round - 2]?.strategies[b.fighter]?.rules : undefined;
  const lastFired = between ? match.facts[b.round - 2]?.stats.rules?.[b.fighter] : undefined;
  const suit = between ? undefined : match.record.suitUp?.find((e) => e.seat === b.fighter);
  const madeBy = !meta || meta.outcome === "house" ? undefined : meta.outcome === "ok" ? `answered in ${formatSeconds(meta.ms)}` : `${meta.outcome === "fallback-timeout" ? "timed out" : meta.outcome === "fallback-error" ? "error" : "bad answer"} · ${meta.aiLine ? "bot plan" : "bot line"}`;
  const look = !suit ? undefined : suit.outcome === "ok" || suit.outcome === "partial" ? `${suit.by === "ai" ? "picked its own look" : "its agent picked the look"}${suit.outcome === "partial" ? " · partly taken" : ""}` : `random look · ${suit.outcome === "fallback-timeout" ? "timed out" : suit.outcome === "fallback-error" ? "error" : "bad answer"}`;
  return cardFacts({
    strategy: decision.strategy,
    names: match.names,
    ...(between && match.facts[b.round - 2]?.stats.summary[b.fighter] ? { lastSummary: match.facts[b.round - 2]!.stats.summary[b.fighter]! } : {}),
    ...(lastRules?.length ? { lastRules: lastRules.map((r, i) => ({ label: r.label, fires: lastFired?.[i]?.fires ?? 0 })) } : {}),
    ...(meta?.why ? { why: meta.why } : {}),
    ...(madeBy ? { madeBy } : {}),
    ...(look ? { look } : {}),
  });
}

/**
 * The round card (#205): the fighter's portrait at the height of the screen on a panel in its colour, its name, its
 * mood, one line, the model badge and (in a match with more than one round) the round pips. The plan and the rules
 * are behind the chip (key D): `facts`. `label`: who plays this fighter ("claude/haiku", "house"): the model badge.
 * `height`: the card's height (CSS px): the portrait takes the big parts when it is drawn large (#210).
 */
export function dialogueHtml(match: Match, facts: readonly DetailRow[], label: string | null, b: Extract<Beat, { kind: "dialogue" }>, height = 1080): string {
  const c = match.identities[b.fighter]!;
  const m = match.morale[b.fighter]!;
  const meta = match.record.rounds[b.round - 1]?.meta?.[b.fighter];
  const badge = modelBadgeHtml(label ?? meta?.provider ?? null, "lg");
  const intro = b.phase === "intro";
  const foot = cardFoot(b.round, match.ruleset.round, match.wins[b.fighter] ?? 0);
  return `
      <div class="rc" style="--c:${hex(c.color)}">
        <div class="side"><div class="portrait${intro ? " boot" : ""}">${sizedPortrait(c, m.state, "full", height)}${intro ? `<i class="bootscan"></i><em class="bootlabel">ONLINE</em>` : ""}</div></div>
        <div class="body">
          <span class="mood" style="--m:${MOOD_COLOR[m.state]}">${MOOD_LABEL[m.state]}</span>
          <div class="name" style="--k:${cardNameScale(c.name).toFixed(3)};--w:${cardNameEms(c.name)}">${esc(c.name.toUpperCase())}</div>
          <div class="who">${badge}</div>
          <div class="line"><span class="typed"></span><span class="caret"></span></div>
        </div>
        <div class="foot">${foot ? `<span class="next">${foot.next}</span><span class="pips">${foot.pips.map((on) => `<b class="${on ? "on" : ""}"></b>`).join("")}</span>` : ""}</div>
        <button type="button" class="more" title="This fighter's plan and rules (D)"><i>i</i>PLAN<span> AND RULES · D</span></button>
        <div class="facts"><div class="dh"><b>${esc(c.name.toUpperCase())}</b><span>${intro ? "PLAN AND RULES" : `PLAN AND RULES · ROUND ${b.round}`}</span></div>${facts.map((r) => `<div class="dr${r.tone ? ` ${r.tone}` : ""}"><span>${esc(r.k)}</span><b>${esc(r.v)}</b></div>`).join("")}<div class="df">D CLOSES</div></div>
        <div class="ctl"><button type="button" class="skip" title="Skip the dialogue">SKIP ▸▸</button><div class="hint">SPACE ▸</div></div>
      </div>`;
}

export function celebrateHtml(match: Match, tally: Tally, matchPoints: number[], matchesPlayed: number, autopilot: boolean[] = [], labels: (string | null)[] = []): string {
  const m = match;
  const w = match.identities[m.winner]!;
  // an Arena round is a whole fight on its own (one round): no "rounds to" score
  const single = m.ruleset.round.maxRounds === 1;
  const why = single ? "last one standing" : m.decidedBy() === "two-wins" ? `${m.wins[m.winner]} rounds to ${Math.max(...m.wins.filter((_, i) => i !== m.winner))}` : "won the deciding round";
  const best = Math.max(1, ...tally.points);
  const rows = tally
    .ranking()
    .map((id, rank) => {
      const c = match.identities[id]!;
      const gained = matchPoints[id]!;
      const wins = m.wins[id]!;
      const kos = m.kos[id]!;
      const parts = [wins ? `${wins} ROUND${wins > 1 ? "S" : ""} +${wins * POINTS.win}` : "", kos ? `${kos} KO +${kos * POINTS.ko}` : ""].filter(Boolean).join(" · ");
      return `<div class="row${id === m.winner ? " champ" : ""}" style="--c:${hex(c.color)};--w:${(100 * tally.points[id]!) / best}%">
          <span class="rank">${rank + 1}</span><i>${portraitSvg(c, id === m.winner ? "win" : "fight", "tiny")}</i><span class="name">${esc(c.name)}</span>
          <span class="bar"><span></span></span><span class="pts">${tally.points[id]}</span>${gained ? `<em>+${gained}</em>` : `<em class="zero">+0</em>`}<span class="mdl">${modelBadgeHtml(labels[id] ?? null, "sm")}</span><span class="why">${parts}${autopilot[id] ? `${parts ? " · " : ""}<b class="autopilot">finished on autopilot</b>` : ""}</span></div>`;
    })
    .join("");
  return `
      <div class="winner" style="--c:${hex(w.color)}">
        <div class="big">${esc(w.name.toUpperCase())} WINS</div>
        <div class="model">${modelBadgeHtml(labels[m.winner] ?? null, "xl")}</div>
        <div class="why">${single ? why : `${why} · ${m.round} rounds`}</div>
        ${pipsHtml(match, "big")}
      </div>
      <div class="board">
        <div class="head">SCOREBOARD <span>${matchesPlayed + 1} match${matchesPlayed === 0 ? "" : "es"} this session · round win ${POINTS.win} · knockout ${POINTS.ko}</span></div>
        ${rows}
        <button class="next" type="button">NEXT MATCH <span class="auto"></span></button>
      </div>`;
}

/** Re-trigger CSS entrance animations. */
export function restart(el: HTMLElement, cls: string) {
  el.className = "";
  void el.offsetWidth;
  el.className = cls;
}

/** Type the line out over time; returns how many characters show (sound: dialogue blips). */
export function renderDialogueLine(el: HTMLElement, line: string, elapsed: number, duration: number): number {
  const typed = el.querySelector<HTMLElement>(".typed");
  const n = Math.floor(line.length * Math.min(1, Math.max(0, (elapsed - 0.2) / Math.min(1.6, duration * 0.5))));
  if (typed && typed.textContent!.length !== n) typed.textContent = line.slice(0, n);
  return n;
}

/** The fight's one clock: the time left (#109). A one-round match (every Arena round) has no round number to show. */
export function renderRoundClock(el: HTMLElement, match: Match, tick: number) {
  const left = Math.max(0, (match.ruleset.round.fightTicks - tick) / TICK_RATE);
  const round = match.ruleset.round.maxRounds > 1 ? `<span class="r">ROUND ${match.round}</span>` : "";
  // #204: the round pips are on the fighters' cards (the bottom strip), not under the clock
  const txt = `${round}${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")}`;
  if (el.innerHTML !== txt) el.innerHTML = txt;
  el.className = left < 10 ? "show low" : "show";
}

function hudElement(id: string): HTMLElement {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement("div");
    el.id = id;
    (document.getElementById("hud") ?? document.body).appendChild(el);
  }
  return el;
}

export function hideControl() {
  document.getElementById("autopilot-callout")?.classList.remove("show");
}

export function showControl(e: ControlView, color: number | undefined) {
  const el = hudElement("autopilot-callout");
  if (color !== undefined) el.style.setProperty("--c", hex(color));
  el.innerHTML = `<small>${e.mode === "autopilot" ? "AUTOPILOT" : "BACK IN CONTROL"}</small>${esc(e.line)}`;
  restart(el, "show");
}

export function hideEntranceBanner() {
  const el = document.getElementById("entrance");
  if (el) {
    el.className = "";
    el.style.opacity = "";
  }
}

/** The entrance banner: who enters, its shout, who is out. Its parts show as the beat reaches them (renderEntrance). */
export function showEntranceBanner(e: Entrance, who: Identity, label: string, waiting: boolean) {
  const el = hudElement("entrance");
  el.style.setProperty("--c", hex(who.color));
  if (e.evicted) el.style.setProperty("--k", hex(e.evicted.color));
  el.innerHTML = `
    <div class="ent-kicker">AN AGENT TAKES SEAT ${e.seat + 1}</div>
    <div class="ent-name">${esc(who.name.toUpperCase())}<span class="ent-model">${modelBadgeHtml(label, "lg")}</span></div>
    <div class="ent-shout">${esc(e.line)}</div>
    ${e.evicted ? `<div class="ent-out"><b>${esc(e.evicted.name.toUpperCase())}</b> · HOUSE BOT · KICKED OUT</div>` : ""}
    ${waiting ? `<div class="ent-thinking thinking">the fighters are thinking</div>` : ""}`;
  el.className = "show";
}

/** Each frame of the entrance: the banner's parts by the beat's clock (not CSS time: a capture steps frames). */
export function renderEntrance(u: number, duration: number, kickOnLand: boolean, waiting: boolean) {
  const el = document.getElementById("entrance");
  if (!el) return;
  const A = ENTRANCE_AT;
  const part = (sel: string, from: number, pop: number) => {
    const p = el.querySelector<HTMLElement>(sel);
    if (!p) return;
    const k = Math.max(0, Math.min(1, (u - from) / pop));
    const over = k < 1 ? 1 + (1 - k) * (1 - k) * 1.6 : 1;
    p.style.opacity = String(k > 0 ? 1 : 0);
    p.style.transform = `scale(${over.toFixed(3)})`;
  };
  part(".ent-kicker", 0, 0.2);
  part(".ent-name", 0.2, 0.25); // after the kicker has settled
  part(".ent-shout", A.shout, 0.18);
  part(".ent-out", kickOnLand ? A.land : A.kick, 0.2);
  part(".ent-thinking", A.step + 0.7, 0.3);
  el.style.opacity = u > duration - 0.25 && !waiting ? String(Math.max(0, (duration - u) / 0.25)) : "1";
}
