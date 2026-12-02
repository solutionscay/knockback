/**
 * The replay page's plans, round by round (#205): one panel for each fighter for each round, with the facts that
 * left the round card: the last-round summary, the build, the plan, the target, the weapon wishes, the rules and
 * last round's rule counts. The rows are the same ones the card shows behind key D (viewer/round-card.ts). Each panel
 * ends with how the round went for the fighter (#211: the numbers that left the round-end card).
 */
import type { Identity } from "../sim/identity";
import { cardFacts, ruleFires } from "../viewer/round-card";
import type { DetailRow } from "../viewer/hud-strip";
import { colorVars } from "./bots";
import { html, type Raw } from "./dom";
import type { PlanRound } from "./plans";

export interface RoundPanel {
  round: number;
  fighters: { seat: number; name: string; rows: DetailRow[] }[];
}

/**
 * The panels' contents (pure). `rounds`: the record's rounds as the plan book read them; `summaries[r - 1]`: round
 * r's summary line for each fighter name (the match report), when the server has one.
 */
export function roundPanels(rounds: ReadonlyMap<number, PlanRound>, names: string[], summaries: readonly (Record<string, string | undefined> | undefined)[] = []): RoundPanel[] {
  const out: RoundPanel[] = [];
  for (const n of [...rounds.keys()].sort((a, b) => a - b)) {
    const r = rounds.get(n)!;
    if (!r.strategies.length) continue;
    const prev = rounds.get(n - 1);
    out.push({
      round: n,
      fighters: r.strategies.map((strategy, seat) => {
        const name = names[seat] ?? `Fighter ${seat + 1}`;
        const lastRules = prev?.strategies[seat]?.rules ?? [];
        // a record from before #104 has no firings: then the rules are listed without a count
        const fires = prev && prev.firings.length ? ruleFires(prev.firings, seat, lastRules.length) : null;
        const lastSummary = summaries[n - 2]?.[name];
        // #211: how this round went for the fighter (damage dealt and taken, who hurt it most, how it ended): the
        // numbers the round-end card showed as a table
        const own = summaries[n - 1]?.[name];
        return {
          seat,
          name,
          rows: [...cardFacts({
            strategy,
            names,
            ...(lastSummary ? { lastSummary } : {}),
            ...(lastRules.length ? { lastRules: lastRules.map((x, i) => ({ label: x.label, ...(fires ? { fires: fires[i]! } : {}) })) } : {}),
            ...(r.whys[seat] ? { why: r.whys[seat]! } : {}),
          }), ...(own ? [{ k: "THIS ROUND", v: own }] : [])],
        };
      }),
    });
  }
  return out;
}

/** The section's markup. html`` escapes every value: an agent's rule labels and reasons are text, never markup. */
export function roundFactsHtml(panels: readonly RoundPanel[], ids: readonly (Identity | undefined)[]): Raw {
  if (!panels.length) return html``;
  return html`<section class="rfacts" aria-label="Plans, round by round">
    <h2>Plans, round by round</h2>
    ${panels.map(
      (p) => html`<div class="rf-round">
        ${panels.length > 1 ? html`<h3>Round ${p.round}</h3>` : ""}
        <div class="rf-grid">
          ${p.fighters.map(
            (f) => html`<article class="rf" style="${colorVars(ids[f.seat]?.color)}">
              <h4>${f.name}</h4>
              <dl>${f.rows.map((row) => html`<div class="${row.tone ?? ""}"><dt>${row.k}</dt><dd>${row.v}</dd></div>`)}</dl>
            </article>`,
          )}
        </div>
      </div>`,
    )}
  </section>`;
}
