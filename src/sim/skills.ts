/**
 * Skill reports (#218). A skill is something the body knows how to do: go to a place, attack, escape a pocket. Each
 * tick it runs, it says how it is going: running, done, or failed with a reason. The layer that decides reads the
 * report; a failed jump or a walk a safety limit stopped is no longer invisible.
 *
 * Reasons are short fixed strings, so they can be counted and shown.
 */
export type SkillState = "running" | "done" | "failed";
export type SkillName = "goto" | "attack" | "escape";

export interface SkillReport {
  state: SkillState;
  /** why it failed (or what it is doing); "" when there is nothing to say */
  reason: string;
  /** the tick this was reported */
  tick: number;
}

/** A skill that has not run. */
export const IDLE_REPORT: SkillReport = { state: "done", reason: "", tick: -1 };

/** The last report of each skill, and how often each failure reason came up this fight (stats, tests). */
export class SkillLog {
  goto: SkillReport = IDLE_REPORT;
  attack: SkillReport = IDLE_REPORT;
  escape: SkillReport = IDLE_REPORT;
  readonly failures: Record<string, number> = {};
  private readonly lastFailure: Record<string, number> = {};

  set(skill: SkillName, state: SkillState, reason: string, tick: number) {
    if (state === "failed") {
      // a failure is counted once: when it starts, not on every tick it lasts
      const key = `${skill}: ${reason}`;
      if (tick - (this.lastFailure[key] ?? -1e9) > 1) this.failures[key] = (this.failures[key] ?? 0) + 1;
      this.lastFailure[key] = tick;
    }
    this[skill] = { state, reason, tick };
  }

  /** Did `skill` report a failure on this tick? */
  failed(skill: SkillName, tick: number): string | null {
    const r = this[skill];
    return r.state === "failed" && r.tick === tick ? r.reason : null;
  }
}
