/** Aim noise (perpendicular offset per meter of range): the same for everyone. */
export const AIM_NOISE = 0.07;

/**
 * Anti-stalemate behavior (see also STALEMATE in constants.ts):
 *   calmTicks      fighters in any stance but rush who neither dealt nor took damage this long close in (rush);
 *                  overwatch and hold have their own (tactics.stances)
 *   stuckTicks     no progress toward the movement goal this long = stuck: drop the planned jump,
 *                  avoid that surface for avoidTicks, and dig toward the goal for digTicks
 *   linkTicks      a planned jump still "in flight" after this long is abandoned (bounce pads)
 *   unreachTicks   a target with no path and no line of sight this long is skipped for skipTicks
 *   breachAfter    standing still with no line of sight to a target within breachRange this long:
 *                  blast/bash straight through the terrain between us (floors, walls)
 *   pressAfter     in sudden death or the final duel, not having hurt anyone this long: press -
 *                  circle to the target's other side every pressFlip ticks and fire straight at it
 */
export const PATIENCE = { calmTicks: 330, stuckTicks: 110, avoidTicks: 300, digTicks: 90, linkTicks: 100, unreachTicks: 180, skipTicks: 360, breachAfter: 90, breachRange: 12, pressAfter: 240, pressFlip: 180 };

/**
 * Pickup hunting (path cost in meters-ish). Unarmed fighters go a long way
 * for any weapon; armed ones detour only for a better one, or for anything
 * when their stance is "item". #95: lowAmmoShare: carrying this share of a full load or less is "low" -
 * any weapon with more ammo is worth taking, and the nearest one within rearmLimit is worth a trip; a low weapon not
 * fired for dropIdleTicks (house bots) is dropped, so the fighter goes as far as an unarmed one (unarmedLimit) to
 * re-arm; a weapon given up on (giveUpTicks) is tried again after rearmSkipTicks, not skipTicks. One slot: a fighter
 * that has fired nothing for noShotTicks with its target within noShotReach (a rocket in a rival's face) closes in
 * with fists until it lands one. saveShotsReach: low on ammo, a rival this close is fought with fists (the last shots kept for range).
 * fightReach (#109): bare-handed, a rival this close (or a fight in the last half second) is fought with fists; else a
 * weapon comes first, whatever the stance.
 */
export const PICKUP = { unarmedLimit: 70, upgradeLimit: 14, itemStanceLimit: 34, rankCost: 3, healthBelowHp: 50, healthLimit: 16, jetpackLimit: 11, giveUpTicks: 100, skipTicks: 420, seekLimit: 60, lowAmmoShare: 0.25, rearmLimit: 40, dropIdleTicks: 480, saveShotsReach: 1.3, rearmSkipTicks: 150, noShotTicks: 240, noShotReach: 4.5, fightReach: 3 };

export const WALL_PURSUIT = { routeTicks: 48, attackTicks: 88, retargetTicks: 175, flankTicks: 174, flankPeriod: 150, flankFor: 85 };
export const RULE_EVAL = { everyTicks: 12, minOnTicks: 60, minOffTicks: 60, ledgeM: 2, barrelM: 3, chaseTicks: 180, hitTicks: 180, itemCost: 12 };

/**
 * The decision layer (#218, brain.ts). The plan says what the bot is trying to do; these values are how it carries the
 * plan out, how it keeps moving, and the one thing that outranks the plan (Survive).
 *   decideTicks    how often the threats are looked at (seats on different ticks)
 *   reaction       a new threat is noticed this many ticks late, by the soul's temperament (0.15 s to 0.4 s);
 *                  `base` without a soul (a bare Fight); each event adds up to `jitter` ticks either way, seeded
 *   pressure       the stance is never swapped for "rush"; pressure (0 to 1) changes the stance's own numbers instead.
 *                  calmRamp: ticks past the stance's calm time to reach 1; duelStart / duelRamp: with two left it
 *                  starts here and rises this long while the fighter hurts nobody; suddenRamp: the same in sudden
 *                  death and under opening pressure; pressAfter: at 1 this long without hurting anyone, the fighter
 *                  closes to its weapon's range on the target (the one rule every stance shares); avoidNear: an avoid
 *                  rule's distance shrinks from 12 m to this at pressure 1; holdGrow: the held area's radius grows by
 *                  this factor; targetNear: how much more the distance counts when ranking targets; peekShare: the
 *                  share of its time a hider peeks at pressure 1 (it stays a hider)
 *   restTicks      standing still this long with no shot uses a spot up: the next spot the stance scores best
 *                  (the next cover, the next perch, the other edge of a held area); tiredTicks / tiredRadius: for how
 *                  long, and how near to it counts as the same spot
 *   stallTicks     the plan produced nothing (no stallMove m covered, no shot) this long: one step off the plan, at
 *                  most unstickTicks long, toward the middle of the zone; then the plan again with a clean memory
 *   hops / hopTicks / hopBox   this many jumps in hopTicks inside hopBox m: the go-to skill reports "jump goes nowhere";
 *                  linkFailTicks: the jump link it kept taking is left out of its route search this long;
 *                  poolStallTicks: afloat this long within 1 m of one spot, the way out it swims for failed
 *   flameMargin    leaving a flame: this far past its reach
 *   waterSpeed     on fire: water is worth going for when its route cost is under the burn time left times this (m/s)
 */
export const BRAIN = {
  decideTicks: 6,
  reaction: { nervous: 9, calm: 13, confident: 18, cocky: 24, base: 15, jitter: 2 },
  pressure: { calmRamp: 120, duelStart: 0.3, duelRamp: 120, suddenRamp: 120, pressAfter: 120, avoidNear: 5, holdGrow: 2, targetNear: 1.2, peekShare: 0.5 },
  restTicks: 60, tiredTicks: 300, tiredRadius: 2.5,
  stallTicks: 180, stallMove: 1.5, unstickTicks: 60,
  hops: 3, hopTicks: 240, hopBox: 1, linkFailTicks: 600, poolStallTicks: 75,
  flameMargin: 1.5, waterSpeed: 5,
};
