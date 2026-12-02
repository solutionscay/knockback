import { initPlushArt, plushSettle } from "./plush-bot";
import { levelSettle } from "./level-art";
import { initWorldArt } from "./world-art";
import { PickPanel } from "./picks";
import { Application } from "pixi.js";
import { initPhysics } from "../sim/sim";
import { SoundDirector } from "./audio/director";
import { AudioEngine, packManifestUrl, type LoggedCue } from "./audio/engine";
import { mountSoundControls } from "./audio/ui";
import { Game } from "./game";
import { liveStreamUrl } from "./live-url";
import { enableVideoMode, setVideoCaption, setVideoTag, TimelineLog, type Timeline } from "./video";
import { sanitizeEntrances, sanitizeIdentities, sanitizeRecord, sanitizeRuleset, sanitizeSouls, sanitizeSuitUp } from "./sanitize";
import { portraitSettle } from "./portrait-pick";
import { EmbedBridge, posOfBeat } from "./embed";

declare global {
  interface Window {
    __kb?: {
      ready: boolean;
      /** step the game; render = false skips drawing (fast-forward) */
      advance: (dt: number, frames?: number, render?: boolean) => void;
      /**
       * wait for the art still loading (the plush sheets a round needs), then redraw the frame;
       * true if it had to wait. Capture scripts call it before taking a frame. Nothing to wait for: resolves at once.
       */
      settle: () => Promise<boolean>;
      /** video mode: every beat change and the sim tick at every frame since load */
      timeline: () => Timeline;
      /** video mode: the caption box (null hides it) */
      caption: (c: { kind: "start" | "end"; title?: string; text: string } | null) => void;
      /** video mode: the "2×" tag over a sped-up quiet stretch */
      tag: (on: boolean) => void;
      newMatch: (seed: number) => void;
      loadRecord: (url: string) => Promise<void>;
      setCamera: (mode: { kind: "auto" } | { kind: "all" } | { kind: "follow"; id: number }) => void;
      state: () => { beat: string; beatIndex: number; finished: boolean; over: boolean; hash: string; tally: number[]; camera: string; alive: boolean[]; hp: number[]; round: number; wins: number[]; dialoguePhase: string; tick: number; heldSeconds: number; view: { cx: number; cy: number; s: number; shx: number; shy: number } | null; soles: ([number, number] | null)[]; items: { type: string; x: number; y: number }[]; fighters: { x: number; y: number; grounded: boolean; alive: boolean }[] };
      drainMoments: () => { time: number; kind: string; weight: number }[];
      /** sound (#12): the cues since the last call, with game time, pan and gain (scripts/sound-mix.ts renders them) */
      drainSounds: () => LoggedCue[];
      /** callouts over the fight (#10, #11): on screen now, the most ever at once, all shown so far */
      callouts: () => { visible: { kind: string; fighter: number; text: string }[]; peak: number; shown: { kind: string; fighter: number; text: string }[] };
      /** the HUD strip's cards (plain text: "TROO 12%", "LUG OUT") and the open DETAILS panel's rows (#204) */
      strip: () => { cards: string[]; details: string[] };
      /** the feet-contact check: one layer group's alpha as drawn this frame (base64, one byte per pixel) */
      mask: (kind: "surface" | "feet" | "bodies", except?: number) => { width: number; height: number; alpha: string };
    };
  }
}

const params = new URLSearchParams(location.search);
const capture = params.has("capture");
const randomSeed = () => (Math.random() * 1e9) >>> 0;

await initPhysics();
const app = new Application();
await app.init({
  background: 0x0f1424,
  resizeTo: window,
  antialias: true,
  resolution: Math.min(2, window.devicePixelRatio || 1),
  autoDensity: true,
  preference: "webgl",
});
document.getElementById("app")!.appendChild(app.canvas);
await initPlushArt(); // the fighters' sprite format (the sheets load per round)
await initWorldArt(); // the world sprites (pickups, props, projectiles): small, loaded once
if (capture) document.body.classList.add("capture");
// Site pages (#22) show the viewer in an iframe with ?embed: no seed line or match buttons, playback reported to the page
const embedded = params.has("embed") && !capture;
if (embedded) document.body.classList.add("embed");
let replayAgain: (() => void) | null = null;

const el = (id: string) => document.getElementById(id)!;
const game = new Game(app, {
  clock: el("clock"),
  intro: el("intro"),
  lineup: el("lineup"),
  count: el("count"),
  callout: el("callout"),
  celebrate: el("celebrate"),
  cam: el("cam"),
  dialogue: el("dialogue"),
});
el("dialogue").addEventListener("click", () => game.advanceDialogue());
// camera bar + lineup chips: click to switch modes / follow a fighter
document.getElementById("hud")!.addEventListener("click", (e) => {
  const t = (e.target as HTMLElement).closest<HTMLElement>("[data-cam],[data-follow]");
  if (!t) return;
  if (t.dataset.cam) game.setCamera({ kind: t.dataset.cam === "all" ? "all" : "auto" });
  else if (t.dataset.follow) game.toggleFollow(Number(t.dataset.follow));
});
// Sound (#12): generated sounds, on by default (they start as soon as the browser allows: at once on a site the
// person has used, else at the first click or key press, here or on the site page around the embedded viewer). A private
// sample pack may replace them, only when asked: ?sounds=<manifest url> (no request without it, see packManifestUrl).
const manifestUrl = packManifestUrl(params.get("sounds"));
const audio = new AudioEngine({ capture, manifestUrl });
game.sound = new SoundDirector(audio);
audio.unlockOn(window);
// the site page forwards its gestures (a click on the lobby is a click for the viewer's sound too)
addEventListener("message", (e) => {
  if (e.origin === location.origin && e.data && typeof e.data === "object" && (e.data as { kb?: string }).kb === "unlock") audio.unlock();
});
mountSoundControls(audio, document.getElementById("controls"));
// After the celebrate beat the next match starts by itself; ?hold waits for the button.
game.autoNext = params.has("hold") || capture ? null : 6;
// Video mode (bun run teaser, docs/video.md): View all the whole time, no zooms, a clean screen, no DETAILS layer.
const video = capture && params.has("video");
// #204: a knockout shows in full everywhere (live and match videos) unless the URL asks for the light one (?ko=lite, the
// montage: no slow motion and no plate, because its cuts are 2 to 4 s long and its vertical cut crops the frame)
game.koFull = params.get("ko") !== "lite";
// ?details or ?details=<seat 1-4>: the DETAILS layer open from the start (stills, capture scripts)
if (params.has("details") && !video) game.openDetails(Math.max(0, Math.min(3, (Number(params.get("details")) || 1) - 1)));
// a capture steps frames: an open plan-and-rules panel never holds its card there. ?facts opens the panel (stills)
game.factsHold = !capture;
if (params.has("facts") && !video) game.setCardFacts(true);
if (video) {
  enableVideoMode();
  game.videoMode = true;
  game.strip.detailsAllowed = false;
  game.scene.camera.camMode = { kind: "all" }; // not saved: the viewer's own choice stays as it was
}
const timeline = new TimelineLog();
let mutedSound: SoundDirector | null = null;
const bridge = embedded
  ? new EmbedBridge({
      pos: () => (game.flow && game.shown ? posOfBeat(game.flow.beat, game.shown.sim.tick, game.match.results.length) : null),
      step: (dt) => game.update(dt),
      restart: () => replayAgain?.(),
      // no sounds while fast-forwarding (the player's own mute setting stays as it is)
      mute: (on) => {
        if (on) mutedSound = game.sound ?? mutedSound;
        game.sound = on ? null : mutedSound;
      },
      follow: () => {
        const m = game.scene.camera.camMode;
        return m.kind === "follow" ? m.id : -1;
      },
      setFollow: (id) => game.setCamera(id >= 0 ? { kind: "follow", id } : { kind: "auto" }),
    })
  : null;
// the plans column (#104): rule starts/stops and knockouts, as they play
if (bridge)
  game.onSimEvent = (e) => {
    const round = game.match?.round ?? 0;
    if (e.type === "rule") bridge.event(round, { type: "rule", tick: e.tick, fighter: e.fighter, rule: e.rule, on: e.on, subject: e.subject });
    else if (e.type === "ko") bridge.event(round, { type: "ko", tick: e.tick, fighter: e.fighter, by: e.by });
  };

const seedEl = document.getElementById("seed")!;
function start(seed: number) {
  const u = new URL(location.href);
  u.searchParams.set("seed", String(seed));
  history.replaceState(null, "", u);
  seedEl.textContent = `seed ${seed}`;
  game.newMatch(seed);
}
game.onNeedNewMatch = () => start(randomSeed());
document.getElementById("new")!.addEventListener("click", () => start(randomSeed()));
document.getElementById("reset")!.addEventListener("click", () => game.resetTally());
window.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === " " || e.key === "Enter") {
    e.preventDefault();
    game.advanceDialogue();
  }
  if (e.key === "s" || e.key === "S" || e.key === "Escape") game.skipDialogue();
  if (e.key === "d" || e.key === "D") game.toggleDetails();
  if (e.key === "ArrowRight") game.stepDetails(1);
  if (e.key === "ArrowLeft") game.stepDetails(-1);
  if (e.key === "a" || e.key === "A") game.setCamera({ kind: "auto" });
  if (e.key === "v" || e.key === "V") game.setCamera({ kind: "all" });
  if (e.key >= "1" && e.key <= "4") game.toggleFollow(Number(e.key) - 1);
  if (e.key === "n" || e.key === "N") start(randomSeed());
});

const isRecordUrl = (url: unknown): url is string => typeof url === "string" && /^\/records\/[\w.-]+\.json$/.test(url);
const viewerLabels = (labels: unknown) => Array.isArray(labels) ? labels.slice(0, 4).map((label) => String(label).slice(0, 80)) : undefined;

async function fetchRecord(url: string) {
  const raw = await (await fetch(url)).json();
  return { raw, rec: sanitizeRecord(raw) };
}

const seedParam = params.get("seed");
// only same-origin saved records: /records/<file>.json
const recordParam = params.get("record");
const recordUrl = isRecordUrl(recordParam) ? recordParam : null;
let lastRecord: string | null = recordUrl;
if (params.has("live")) {
  // Live AI match: the ai-match server streams each round's decisions.
  game.autoNext = null;
  game.onNeedNewMatch = () => {
    if (lastRecord && !embedded) location.href = `/?record=${encodeURIComponent(lastRecord)}`; // embedded: the page picks what comes next
  };
  // spectator picks (#35): the pick cards before the lock, the crowd tally, the split on the win screen
  const picks = new PickPanel();
  game.crowd = picks;
  const es = new EventSource(liveStreamUrl(params));
  es.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    bridge?.live(msg);
    if (typeof msg.matchId === "string" && (msg.type === "match" || msg.type === "lineup")) void picks.setMatch(msg.matchId);
    if (msg.type === "picks") picks.onPicks(msg);
    else if (msg.type === "picksLocked") picks.onLocked(msg);
    else if (msg.type === "match") {
      seedEl.textContent = `seed ${msg.seed} · live AI match`;
      const ruleset = sanitizeRuleset(msg.ruleset);
      if (!ruleset) return;
      game.newMatch(Number(msg.seed) >>> 0, { live: true, ruleset, souls: sanitizeSouls(msg.souls), identities: sanitizeIdentities(msg.identities), suitUp: sanitizeSuitUp(msg.suitUp), entrances: sanitizeEntrances(msg.entrances, Number(msg.seed) >>> 0), labels: viewerLabels(msg.labels) });
    } else if (msg.type === "decisions") game.pushDecisions(msg.round, msg.decisions, msg.meta, msg.checkinTicks);
    else if (msg.type === "control") game.pushControl(msg); // an agent dropped or came back (#22)
    else if (msg.type === "checkin") game.pushCheckin(msg.round, msg.tick, msg.seats); // a mid-round check-in opened (#9)
    else if (msg.type === "planUpdate") game.pushPlanUpdate(msg.round, msg.update); // ...and an answer changed a plan (#8)
    else if (msg.type === "checkinEnd") game.pushCheckinEnd(msg.round, msg.tick, msg.seat);
    else if (msg.type === "fightTick") game.pushFightTick(msg.round, msg.tick, msg.leadTicks); // how far the server's sim is
    else if (msg.type === "checkinsDone") game.pushCheckinsDone(msg.round);
    else if (msg.type === "done") {
      lastRecord = isRecordUrl(msg.record) ? msg.record : null;
      seedEl.textContent += ` · replay: ?record=${msg.record}`;
    }
  };
} else if (recordUrl) {
  // Replay a saved match exactly (every decision from the record).
  game.autoNext = null;
  game.onNeedNewMatch = () => location.reload();
  const { raw, rec } = await fetchRecord(recordUrl);
  if (!rec) {
    // refuse clearly, on screen
    const why = "not a Knockback match record";
    seedEl.textContent = `can't replay: ${why}`;
    const box = document.createElement("div");
    box.id = "refused";
    box.textContent = `Can't replay this record: ${why}.`;
    box.style.cssText = "position:absolute;inset:40% 10% auto;text-align:center;font:600 3vh system-ui;color:#ffb347;background:#0b0d14cc;padding:3vh;border-radius:1vh";
    document.body.appendChild(box);
    throw new Error(`can't replay: ${why}`);
  } else {
    const labels = viewerLabels(raw.labels);
    seedEl.textContent = `seed ${rec.seed} · replay`;
    game.newMatch(rec.seed, { recorded: rec, labels, control: raw.control });
    replayAgain = () => game.newMatch(rec.seed, { recorded: rec, labels, control: raw.control });
    // the stored crowd split (#35), read-only; a record from a server without picks has none
    const picks = new PickPanel();
    game.crowd = picks;
    void picks.setRecord(recordUrl);
  }
} else start(seedParam !== null && seedParam !== "" ? Number(seedParam) >>> 0 : randomSeed());

if (capture) {
  // Deterministic frame stepping for video capture: the page only moves when told to.
  app.ticker.stop();
  window.__kb = {
    ready: true,
    advance(dt, frames = 1, render = true) {
      for (let i = 0; i < frames; i++) {
        game.update(dt);
        if (game.flow && game.shown) timeline.record(game.flow.beat as { kind: string; value?: number; fighter?: number }, game.flow.index, game.match.round, game.shown.sim.tick);
      }
      if (render) app.renderer.render(app.stage);
    },
    async settle() {
      const art = await Promise.all([plushSettle(), levelSettle(), portraitSettle()]); // fighter sheets, the theme's terrain, the cards' big portraits
      if (!art.some(Boolean)) return false;
      game.update(0); // place the sprites that just arrived (no time passes)
      app.renderer.render(app.stage);
      return true;
    },
    timeline: () => timeline,
    caption: (c) => setVideoCaption(c),
    tag: (on) => setVideoTag(on),
    newMatch: (seed) => start(seed),
    loadRecord: async (url: string) => {
      if (!isRecordUrl(url)) throw new Error("records must be /records/<file>.json");
      const { raw, rec } = await fetchRecord(url);
      if (!rec) throw new Error("not a Knockback match record");
      game.newMatch(rec.seed, { recorded: rec, labels: viewerLabels(raw.labels) });
    },
    setCamera: (mode) => game.setCamera(mode),
    state: () => ({
      beat: game.flow.beat.kind,
      beatIndex: game.flow.index,
      finished: game.flow.done,
      over: game.match.over,
      hash: game.match.over ? game.match.record.rounds.map((r) => r.fight.finalHash).join(",") : "",
      round: game.match.round,
      wins: game.match.wins.slice(),
      dialoguePhase: game.flow.beat.kind === "dialogue" ? (game.flow.beat as { phase: string }).phase : "",
      tally: game.tally.points.slice(),
      camera: JSON.stringify(game.scene.camera.camMode),
      alive: game.shown.sim.fighters.map((f) => f.alive),
      hp: game.shown.sim.fighters.map((f) => f.hp),
      // for screenshot scripts: the shown fight's tick and where each fighter is (world meters, y up)
      tick: game.shown.sim.tick,
      heldSeconds: game.heldSeconds,
      view: game.scene.lastFrame,
      soles: game.scene.soles(),
      // for screenshot scripts: the pickups lying in the arena (world meters, y up)
      items: [...game.shown.sim.entities.values()].filter((e) => e.kind === "item" && !e.dead).map((e) => ({ type: e.itemType ?? "", x: e.body.translation().x, y: e.body.translation().y })),
      fighters: game.shown.sim.fighters.map((f) => (f.removed ? { x: 0, y: -99, grounded: false, alive: false } : { x: f.entity.body.translation().x, y: f.entity.body.translation().y, grounded: f.grounded, alive: f.alive })), // a removed fighter has no body any more
    }),
    callouts: () => ({
      visible: game.callouts.visible.map((c) => ({ kind: c.kind, fighter: c.fighter, text: c.text })),
      peak: game.callouts.peak,
      shown: game.callouts.shownLog.map((c) => ({ kind: c.kind, fighter: c.fighter, text: c.text })),
    }),
    // the feet-contact check: one layer group's alpha as drawn this frame (base64, one byte per pixel)
    mask: (kind: "surface" | "feet" | "bodies", except?: number) => {
      const m = game.scene.maskAlpha(kind, except);
      let s = "";
      for (let i = 0; i < m.alpha.length; i += 0x8000) s += String.fromCharCode(...m.alpha.subarray(i, i + 0x8000));
      return { width: m.width, height: m.height, alpha: btoa(s) };
    },
    strip: () => ({
      cards: [...document.querySelectorAll<HTMLElement>("#strip .card")].map((e) => `${e.querySelector(".nm")?.textContent ?? ""} ${e.querySelector(".num")?.textContent ?? ""}`),
      details: [...document.querySelectorAll<HTMLElement>("#details.show .dr")].map((e) => `${e.querySelector("span")?.textContent ?? ""}: ${e.querySelector("b")?.textContent ?? ""}`),
    }),
    drainSounds() {
      const out = audio.log!.splice(0);
      return out;
    },
    drainMoments() {
      const m = game.moments;
      game.moments = [];
      return m;
    },
  };
} else {
  app.ticker.add((t) => {
    const dt = Math.min(0.1, t.deltaMS / 1000);
    const d = bridge ? bridge.frame(dt) : dt;
    if (d > 0) game.update(d);
  });
}
