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
import type { Sim } from "../sim/sim";
import type { Strategy } from "../sim/sim-types";
import type { Decision } from "../sim/voice";
import { bestRule, type KoEvent, type RuleFiring } from "./callouts";
import { esc, hex } from "../html";
import { portraitSvg } from "../art/portrait";
import { modelBadgeHtml } from "./model-badge";
import { cardFacts, cardFoot, cardNameEms, cardNameScale } from "./round-card";
import { sizedPortrait } from "./portrait-pick";
import { pointsLine, roundEndWords, roundScore, winLine, winnerFirst } from "./round-end";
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

/** The round score (#211): each fighter's head, name and round pips; empty in a one-round match. */
export function scoreHtml(match: Match): string {
  const score = roundScore(match.names, match.wins, match.ruleset.round);
  if (!score) return "";
  return `<div class="score">${score.map((e) => {
    const c = match.identities[e.seat]!;
    return `<span class="sc${e.lead ? " lead" : ""}" style="--c:${hex(c.color)}"><i>${portraitSvg(c, e.lead ? "win" : "fight", "tiny")}</i><b>${esc(e.name.toUpperCase())}</b><span class="pp">${e.pips.map((on) => `<u class="${on ? "on" : ""}"></u>`).join("")}</span></span>`;
  }).join("")}</div>`;
}

/**
 * The round-end card (#211): the round's winner with its portrait, why it won and the round score. The round's
 * numbers (damage dealt and taken, who hurt whom most) are not here: the next round card has them behind key D and
 * the replay page lists them. One line stays for the best rule (#11): a rule that started and led to a knockout.
 * `labels`: who plays each seat (the model badge); `height`: the screen's height (CSS px), for the portrait's parts.
 */
export function roundEndHtml(match: Match, facts: RoundFacts, reason: string, firings: RuleFiring[], kos: KoEvent[], labels: (string | null)[] = [], height = 1080): string {
  const w = match.identities[facts.winner]!;
  const r = match.ruleset.round;
  const words = roundEndWords({ round: facts.round, reason, wins: match.wins, winsToTake: r.winsToTake, maxRounds: r.maxRounds, decided: match.over });
  const br = bestRule(firings, kos);
  const brRule = br ? match.record.rounds[facts.round - 1]?.strategies[br.fighter]?.rules?.[br.rule] : undefined;
  const best = br && brRule ? `<div class="best" style="--c:${hex(match.identities[br.fighter]!.color)}">BEST RULE · <b>${esc(match.names[br.fighter]!)}</b> '${esc(brRule.label)}' → knocked out ${esc(match.names[br.victim]!)}</div>` : "";
  return `<div class="re" style="--c:${hex(w.color)}">
      <div class="who">
        <div class="pt">${sizedPortrait(w, "win", "tiny", height * 0.24)}</div>
        <div class="tx">
          <span class="kick">${esc(words.kicker)}</span>
          <div class="nm" style="--w:${cardNameEms(w.name)}">${esc(w.name.toUpperCase())}</div>
          <div class="sub"><span class="verdict">${words.verdict}</span>${modelBadgeHtml(labels[facts.winner] ?? null, "md")}</div>
        </div>
      </div>
      ${scoreHtml(match)}${words.note ? `<div class="note">${words.note}</div>` : ""}${best}
    </div>`;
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

/**
 * The win screen (#211): the winner's portrait at the height of the screen on a panel in its colour, as on the round
 * card; the title, sized to its room so the scoreboard never covers it; the model badge, the result and the round
 * score; and the session scoreboard: rank, name, points, points gained, with the match winner first (#216). Everything sits on the card's dark ground,
 * so the arena does not show through the words. `height`: the screen's height (CSS px), for the portrait's parts.
 */
export function celebrateHtml(match: Match, tally: Tally, matchPoints: number[], matchesPlayed: number, autopilot: boolean[] = [], labels: (string | null)[] = [], height = 1080): string {
  const m = match;
  const w = match.identities[m.winner]!;
  const why = winLine({ wins: m.wins, winner: m.winner, rounds: m.round, maxRounds: m.ruleset.round.maxRounds, decidedBy: m.decidedBy() });
  const rows = winnerFirst(tally.ranking(), m.winner)
    .map((id, rank) => {
      const c = match.identities[id]!;
      const gained = matchPoints[id]!;
      const parts = pointsLine(m.wins[id]!, m.kos[id]!, POINTS);
      return `<div class="row${id === m.winner ? " champ" : ""}" style="--c:${hex(c.color)}">
          <span class="rank">${rank + 1}</span><i>${portraitSvg(c, id === m.winner ? "win" : "fight", "tiny")}</i>
          <span class="who"><span class="name">${esc(c.name)}</span>${modelBadgeHtml(labels[id] ?? null, "xs")}</span>
          <span class="why">${parts}${autopilot[id] ? `${parts ? " · " : ""}<b class="autopilot">finished on autopilot</b>` : ""}</span>
          <span class="pts">${tally.points[id]}</span>${gained ? `<em>+${gained}</em>` : `<em class="zero">+0</em>`}</div>`;
    })
    .join("");
  const title = `${w.name.toUpperCase()} WINS`;
  return `
      <div class="ws" style="--c:${hex(w.color)}">
        <div class="side"><div class="portrait">${sizedPortrait(w, "win", "full", height)}</div></div>
        <div class="main">
          <div class="top">
            <span class="tag">WINNER</span>
            <div class="big" style="--w:${cardNameEms(title)}">${esc(title)}</div>
            <div class="meta"><span class="model">${modelBadgeHtml(labels[m.winner] ?? null, "lg")}</span><span class="why">${why}</span></div>
            ${scoreHtml(match)}
          </div>
          <div class="board">
            <div class="head">SCOREBOARD <span>${matchesPlayed + 1} match${matchesPlayed === 0 ? "" : "es"} this session · round win ${POINTS.win} · knockout ${POINTS.ko}</span></div>
            ${rows}
            <button class="next" type="button">NEXT MATCH <span class="auto"></span></button>
          </div>
        </div>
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
