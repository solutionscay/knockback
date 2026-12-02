/**
 * The background grade (#204): scenery with little colour goes darker and cooler, so the fighters, pickups and hazards
 * (which keep their full colour) are what the eye finds. Pure: colours in, colours out.
 *
 * It is a grade of the scenery's own layers, not of the finished frame: the sky, the hills and the backdrop art take
 * `gradeColor` (or its tint), the ground and the platforms keep GROUND_KEEP of their brightness, and everything that
 * plays (fighters, pickups, props, shots, the zone, effects, health bars) is not touched at all.
 */

/** The ground and the platforms keep this share of their brightness, so the ground still reads. */
export const GROUND_KEEP = 0.8;
/** Chains (thin, low-colour scenery in front of the sky) keep this share. */
export const CHAIN_KEEP = 0.6;

const ch = (c: number, sh: number) => (c >> sh) & 255;
const pack = (r: number, g: number, b: number) => (Math.max(0, Math.min(255, Math.round(r))) << 16) | (Math.max(0, Math.min(255, Math.round(g))) << 8) | Math.max(0, Math.min(255, Math.round(b)));

/** Perceived brightness, 0 to 1. */
export const luma = (c: number): number => (0.299 * ch(c, 16) + 0.587 * ch(c, 8) + 0.114 * ch(c, 0)) / 255;

/** How much colour a colour has, 0 (grey) to 1 (pure). */
export function saturation(c: number): number {
  const max = Math.max(ch(c, 16), ch(c, 8), ch(c, 0));
  const min = Math.min(ch(c, 16), ch(c, 8), ch(c, 0));
  return max === 0 ? 0 : (max - min) / max;
}

/**
 * A scenery colour, graded: part of its colour goes (toward its own grey), it gets darker (a bright colour loses
 * more than a dark one, so a bright beach sky comes down further than the warehouse's night), and it leans cool.
 * A graded colour is never brighter than the colour it came from.
 */
export function gradeColor(c: number): number {
  const l = luma(c);
  const grey = l * 255;
  const keepColor = 0.55;
  // brightness kept: 0.62 for a near-black colour, down to 0.4 for a near-white one
  const keep = 0.62 - 0.22 * l;
  const r = (grey + (ch(c, 16) - grey) * keepColor) * keep * 0.92;
  const g = (grey + (ch(c, 8) - grey) * keepColor) * keep * 0.97;
  const b = (grey + (ch(c, 0) - grey) * keepColor) * keep * 1.08;
  return pack(Math.min(r, ch(c, 16)), Math.min(g, ch(c, 8)), Math.min(b, ch(c, 0)));
}

/**
 * The multiply tint that grades a sprite layer of about this colour (backdrop art cannot be recoloured pixel by pixel:
 * a tint only darkens and cools it). `base`: the layer's typical colour (the theme's sky).
 */
export function gradeTint(base: number): number {
  const keep = 0.62 - 0.22 * luma(base);
  return pack(255 * keep * 0.92, 255 * keep * 0.97, Math.min(255, 255 * keep * 1.08));
}

/** A grey multiply tint that keeps `share` of a layer's brightness. */
export const keepTint = (share: number): number => pack(255 * share, 255 * share, 255 * share);
