/**
 * The in-round HUD on the page (#204): the bottom fighter strip, the DETAILS layer and chip, and the knockout plate
 * with its burst. hud-strip.ts decides what they say and where they sit; this file only writes the DOM.
 *
 * Nothing here runs on CSS time: the plate and the burst are sized from the game clock every frame, so a capture
 * that steps frames (bun run teaser) draws them exactly as a live viewer sees them.
 */
import { esc, hex } from "../html";
import { burstAt, compactNameScale, detailsAfter, koAnim, nameScale, shortName, starPoints, STRIP, type DetailRow, type DetailsState, type KoPlate, type StripCard } from "./hud-strip";

const KO_LIFE = 1.9;
const KO_LIFE_FINAL = 2.6;

function child(root: HTMLElement, id: string): HTMLElement {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement("div");
    el.id = id;
    root.appendChild(el);
  }
  return el;
}

export class HudStripView {
  /** which fighter's details show (closed by default) */
  details: DetailsState = { open: false, seat: 0 };
  /** video mode: no DETAILS chip, the layer stays closed */
  detailsAllowed = true;
  /** the DETAILS layer was opened or closed (the game shows or hides the plan callouts with it) */
  onDetails: (() => void) | null = null;
  private readonly strip: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly chip: HTMLElement;
  private readonly ko: HTMLElement;
  private cardKeys: string[] = [];
  private panelKey = "";
  private shown = false;
  private koAt = -1;
  private koLife = KO_LIFE;

  constructor(root: HTMLElement = document.getElementById("hud") ?? document.body) {
    this.ko = child(root, "ko");
    this.strip = child(root, "strip");
    this.panel = child(root, "details");
    this.chip = child(root, "details-chip");
    this.chip.innerHTML = `<button type="button" title="Plans, targets, weapons and rules (D)"><i>i</i>DETAILS · D</button>`;
    this.chip.addEventListener("click", () => this.act({ kind: "toggle" }));
    this.strip.addEventListener("click", (e) => {
      const c = (e.target as HTMLElement).closest<HTMLElement>("[data-seat]");
      if (c) this.act({ kind: "tap", seat: Number(c.dataset.seat) });
    });
    this.panel.addEventListener("click", () => this.act({ kind: "toggle" }));
  }

  /** Key D, the chip, a tap on a card, the arrow keys. */
  act(action: Parameters<typeof detailsAfter>[1]) {
    if (!this.detailsAllowed || !this.shown) return;
    const next = detailsAfter(this.details, action, Math.max(1, this.cardKeys.length || 4));
    if (next.open === this.details.open && next.seat === this.details.seat) return;
    this.details = next;
    this.panelKey = "";
    this.onDetails?.();
  }

  get visible() {
    return this.shown;
  }

  /** the plan callouts and word tags show over the fight only while the layer is open */
  get detailsOpen() {
    return this.shown && this.details.open && this.detailsAllowed;
  }

  /** ?details: open from the start (the layer still shows only while the strip does) */

  show(on: boolean) {
    if (on === this.shown) return;
    this.shown = on;
    this.strip.classList.toggle("show", on);
    this.chip.classList.toggle("show", on && this.detailsAllowed);
    if (!on) this.panel.classList.remove("show");
  }

  /** A new match or round: nothing left over from the last one. */
  reset() {
    this.cardKeys = [];
    this.panelKey = "";
    this.strip.innerHTML = "";
    this.koAt = -1;
    this.ko.className = "";
    this.ko.innerHTML = "";
  }

  /**
   * The cards (rewritten only when one changes). `portrait(id, out)`: the fighter's plush head as SVG.
   * `compact`: the narrow-screen card (#210: a short name above the portrait and the number). `badge(id)`: the
   * fighter's model badge (HTML, already escaped), under the name on a wide card.
   */
  render(cards: readonly StripCard[], portrait: (id: number, out: boolean) => string, compact = false, badge: (id: number) => string = () => "") {
    if (this.strip.children.length !== cards.length) {
      this.strip.innerHTML = cards.map((c) => `<div class="card" data-seat="${c.id}"></div>`).join("");
      this.cardKeys = cards.map(() => "");
    }
    this.strip.classList.toggle("compact", compact);
    cards.forEach((c, i) => {
      const sel = this.detailsOpen && this.details.seat === c.id;
      const mb = compact ? "" : badge(c.id);
      const head = `${c.name}|${c.color}|${c.out}|${compact}|${mb}`;
      const key = `${head}|${c.pct}|${c.pips?.map((p) => (p ? 1 : 0)).join("") ?? "-"}|${sel}`;
      if (this.cardKeys[i] === key) return;
      const fresh = this.cardKeys[i]!.split("|").slice(0, 5).join("|") !== head;
      this.cardKeys[i] = key;
      const el = this.strip.children[i] as HTMLElement;
      el.className = `card${c.out ? " out" : ""}${sel ? " sel" : ""}`;
      el.style.setProperty("--c", hex(c.color));
      const pips = c.pips ? `<span class="pips">${c.pips.map((on) => `<b class="${on ? "on" : ""}"></b>`).join("")}<em>ROUNDS</em></span>` : "";
      const num = c.out ? `<div class="num out">OUT</div>` : `<div class="num ${c.tone}">${c.pct}<i>%</i></div>`;
      // a compact card: the name above the rest, cut to the letters it has room for (fewer next to the round pips)
      const name = compact ? shortName(c.name, c.pips ? STRIP.compactName - 3 : STRIP.compactName) : c.name;
      const k = compact ? compactNameScale(name) : nameScale(name);
      // the portrait is the costly part (an SVG with its own filter): kept while only the number changes
      if (fresh || !el.querySelector(".pt")) el.innerHTML = `<div class="pt">${portrait(c.id, c.out)}</div><div class="who"><span class="nm" style="--k:${k.toFixed(3)}" title="${esc(c.name)}">${esc(name.toUpperCase())}</span>${mb ? `<span class="mb">${mb}</span>` : ""}${pips}</div>${num}`;
      else {
        el.querySelector(".num")!.outerHTML = num;
        const p = el.querySelector(".pips");
        if (p && pips) p.outerHTML = pips;
      }
    });
  }

  /** The DETAILS panel of the open fighter, above its card. `head`: the model badge (HTML, already escaped). */
  renderDetails(name: string, color: number, head: string, rows: readonly DetailRow[]) {
    const on = this.detailsOpen;
    if (this.panel.classList.contains("show") !== on) this.panel.classList.toggle("show", on);
    if (!on || !rows.length) return;
    const key = `${this.details.seat}|${name}|${color}|${head}|${rows.map((r) => `${r.k}=${r.v}=${r.tone ?? ""}`).join("|")}`;
    if (key === this.panelKey) return;
    this.panelKey = key;
    const n = Math.max(1, this.strip.children.length);
    this.panel.style.setProperty("--c", hex(color));
    // above its card: the panel's middle over the card's, kept inside the screen
    this.panel.style.setProperty("--at", String((this.details.seat + 0.5) / n));
    this.panel.innerHTML = `<div class="dh"><b>${esc(name.toUpperCase())}</b><span>DETAILS</span>${head}</div>${rows.map((r) => `<div class="dr${r.tone ? ` ${r.tone}` : ""}"><span>${esc(r.k)}</span><b>${esc(r.v)}</b></div>`).join("")}<div class="df">D CLOSES · ← → NEXT FIGHTER</div>`;
  }

  /**
   * A knockout: the plate (who is out, who won; null: no plate) and a burst in the fighter's colour where it left the screen.
   * (sx, sy): where it happened on screen (px); `bottom`: the strip's height.
   */
  knockout(plate: KoPlate | null, color: number, sx: number, sy: number, W: number, H: number, bottom: number, clock: number) {
    const at = burstAt(sx, sy, W, H, bottom);
    const r = Math.min(W, H) * (at.edge ? 0.44 : 0.24);
    // the plate sits in the half of the screen away from the burst, so neither covers the other
    const px = at.x < W / 2 ? 66 : 34;
    const py = at.y < (H - bottom) / 2 ? 58 : 36;
    this.koAt = clock;
    this.koLife = plate?.final ? KO_LIFE_FINAL : KO_LIFE;
    this.ko.style.setProperty("--c", hex(color));
    this.ko.innerHTML = `<div class="vig"></div>
      <svg class="burst" style="left:${at.x.toFixed(1)}px;top:${at.y.toFixed(1)}px" viewBox="${-r} ${-r} ${2 * r} ${2 * r}" width="${2 * r}" height="${2 * r}" aria-hidden="true">
        <g transform="rotate(${((at.angle * 180) / Math.PI + 90).toFixed(1)})"><polygon points="${starPoints(11, r * 0.42, r)}" fill="${hex(color)}"/><polygon points="${starPoints(11, r * 0.3, r * 0.72)}" fill="#fff"/><polygon points="${starPoints(9, r * 0.16, r * 0.4)}" fill="#ffd23f"/></g>
      </svg>
      ${plate ? `<div class="plate${plate.final ? " final" : ""}" style="left:${px}%;top:${py}%"><b>${esc(plate.title)}</b><span>${esc(plate.line)}</span></div>` : ""}`;
    this.update(clock);
  }

  /** Every frame: the plate's and the burst's size and opacity at this clock time. */
  update(clock: number) {
    if (this.koAt < 0) return;
    const a = koAnim(clock - this.koAt, this.koLife);
    if (!a.show) {
      this.koAt = -1;
      this.ko.className = "";
      this.ko.innerHTML = "";
      return;
    }
    this.ko.className = "show";
    this.ko.style.opacity = a.alpha.toFixed(3);
    const plate = this.ko.querySelector<HTMLElement>(".plate");
    if (plate) plate.style.transform = `translate(-50%, -50%) rotate(-4deg) scale(${a.scale.toFixed(3)})`;
    const burst = this.ko.querySelector<HTMLElement>(".burst");
    if (burst) burst.style.transform = `translate(-50%, -50%) scale(${a.burst.toFixed(3)})`;
  }
}
