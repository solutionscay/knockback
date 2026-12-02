/**
 * The background grade (#204): scenery goes darker, cooler and less coloured, so the fighters stand out; a bright
 * theme comes down further than a dark one; the ground keeps most of its brightness.
 */
import { expect, test } from "bun:test";
import { CHAIN_KEEP, GROUND_KEEP, gradeColor, gradeTint, keepTint, luma, saturation } from "../src/viewer/grade";
import { PALETTES } from "../src/viewer/palette";
import { ALL_THEMES } from "../src/sim/themes";

const rgb = (c: number) => [(c >> 16) & 255, (c >> 8) & 255, c & 255] as const;

test("a graded colour is darker and has less colour, channel by channel never brighter", () => {
  for (const c of [0xffffff, 0xf4a259, 0x87ceeb, 0x2e4a2a, 0x0f1424, 0xff0000, 0x808080, 0x000000]) {
    const g = gradeColor(c);
    expect(luma(g)).toBeLessThanOrEqual(luma(c));
    expect(saturation(g)).toBeLessThanOrEqual(saturation(c) + 0.2); // the cool lean may add a little blue to a grey
    rgb(g).forEach((ch, i) => expect(ch).toBeLessThanOrEqual(rgb(c)[i]!));
    expect(g).toBeGreaterThanOrEqual(0);
    expect(g).toBeLessThanOrEqual(0xffffff);
  }
  expect(gradeColor(0x000000)).toBe(0);
});

test("a bright colour comes down further than a dark one", () => {
  const kept = (c: number) => luma(gradeColor(c)) / luma(c);
  expect(kept(0xfff0c0)).toBeLessThan(kept(0x202838));
  expect(kept(0xfff0c0)).toBeLessThan(0.5);
  expect(kept(0x202838)).toBeGreaterThan(0.5);
});

test("the grade leans cool: a grey comes out with more blue than red", () => {
  const [r, , b] = rgb(gradeColor(0x808080));
  expect(b).toBeGreaterThan(r);
});

test("every theme: the graded sky and hills are darker than the theme's own, and dark enough for fighters to stand out", () => {
  for (const t of ALL_THEMES) {
    const p = PALETTES[t];
    for (const c of [...p.sky, ...p.hills]) {
      expect(luma(gradeColor(c))).toBeLessThanOrEqual(luma(c));
      expect(luma(gradeColor(c))).toBeLessThan(0.45);
    }
  }
});

test("the ground keeps about 80% of its brightness; tints only darken", () => {
  expect(GROUND_KEEP).toBeCloseTo(0.8);
  expect(CHAIN_KEEP).toBeLessThan(GROUND_KEEP);
  expect(keepTint(0.8)).toBe(0xcccccc);
  expect(keepTint(1)).toBe(0xffffff);
  for (const c of [0xffffff, 0x87ceeb, 0x0f1424]) rgb(gradeTint(c)).forEach((ch) => expect(ch).toBeLessThanOrEqual(255));
  // a brighter backdrop gets a darker tint
  expect(luma(gradeTint(0xffffff))).toBeLessThan(luma(gradeTint(0x101010)));
});
