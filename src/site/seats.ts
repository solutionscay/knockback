/**
 * Who plays, in one line under the fight (/lobby, /replay/:id) (#210). The viewer's strip shows every fighter once
 * (portrait, name, model badge, damage), so the page does not repeat them as cards. What the strip cannot do stays
 * here: an agent's name is a link to its page, a tap on it opens its plan card, and AUTOPILOT marks a seat the
 * autopilot plays. House bots are counted, not listed: a round with house bots only has no line.
 */
import { badge } from "./badge";
import { colorVars } from "./bots";
import { html, mount, raw } from "./dom";
import type { Identity } from "../sim/identity";
import { modelOf } from "../stats/models";

export interface Seat {
  name: string;
  id: Identity;
  label: string;
  autopilot: boolean;
  agent: string | null;
}

/** A seat an agent plays: it has an agent page, a model label that is not the house's, or the autopilot on. */
export const agentSeat = (s: Pick<Seat, "label" | "autopilot" | "agent">): boolean => !!s.agent || s.autopilot || (!!s.label && modelOf(s.label).provider !== "house");

/** The line's parts (pure): the agents' seats in seat order, and how many house bots fill the rest. */
export function whoLine(seats: readonly Seat[], winner = -1): { agents: { seat: number; name: string; agent: string | null; label: string; autopilot: boolean; won: boolean; color: number }[]; house: number } {
  const agents = seats.flatMap((s, i) => (agentSeat(s) ? [{ seat: i, name: s.name, agent: s.agent, label: s.label, autopilot: s.autopilot, won: i === winner, color: s.id.color }] : []));
  return { agents, house: seats.length - agents.length };
}

export function renderSeats(el: HTMLElement, seats: Seat[], winner = -1) {
  const w = whoLine(seats, winner);
  if (!w.agents.length) return mount(el, html``);
  mount(
    el,
    html`<span class="wl">Playing</span>${w.agents.map((s) => {
        const name = s.agent ? html`<a class="sn" href="/agent/${encodeURIComponent(s.agent)}">${s.name}</a>` : html`<span class="sn">${s.name}</span>`;
        return html`<span class="seat${s.won ? " won" : ""}${s.autopilot ? " auto" : ""}" data-seat="${s.seat}" style="${colorVars(s.color)}"><i class="dot"></i>${name}${s.autopilot ? raw('<span class="tag">AUTOPILOT</span>') : badge(s.label)}</span>`;
      })}${w.house ? html`<span class="wh">+ ${w.house} house bot${w.house === 1 ? "" : "s"}</span>` : html``}`,
  );
}

/** The place for the fighters' plans under the line (the bot-plans work fills it; empty, it takes no room). */
export const PLAN_SLOT = '<div class="planslot" id="plan-slot" aria-live="polite"></div>';
