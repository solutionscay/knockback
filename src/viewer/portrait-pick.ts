/**
 * Portraits at the size they are drawn (#210). The small set of parts (src/art/portraits.ts, inside the script) is
 * enough for chips and lists; a portrait drawn larger (the round card: the fighter at the height of the screen)
 * takes the big set (art/plush/portrait-hd.ts: WebP files, loaded when first needed). portraitDetail (pure,
 * src/art/portrait.ts) picks.
 */
import { portraitDetail, portraitImages, portraitSvg, type Mood, type PortraitParts } from "../art/portrait";
import type { Lod } from "../art/bot";
import type { Identity } from "../sim/identity";
import { PORTRAIT_HD } from "./art/plush/portrait-hd";

const HD: PortraitParts = PORTRAIT_HD;
const done = new Set<string>();
const pending = new Map<string, Promise<void>>();

function load(url: string) {
  if (done.has(url) || pending.has(url) || typeof Image === "undefined") return;
  const img = new Image();
  img.src = url;
  // a failed image is not retried every frame: the portrait then shows without that layer
  const p = img.decode().catch(() => {}).then(() => {
    done.add(url);
    pending.delete(url);
  });
  pending.set(url, p);
}

/** Fetch the big parts of these fighters ahead of their cards (a match start), so a card never shows a blank panel. */
export function warmPortraits(ids: readonly Pick<Identity, "mark" | "minor">[]) {
  for (const id of ids) for (const url of portraitImages(id, HD)) load(url);
}

/** Wait until no big portrait part is loading; true if something was (capture: a frame is taken only after this). */
export async function portraitSettle(): Promise<boolean> {
  if (!pending.size) return false;
  while (pending.size) await Promise.all([...pending.values()]);
  return true;
}

/** A fighter's portrait for a box `cssHeight` px tall: the big parts when the small ones would look soft. */
export function sizedPortrait(id: Identity, mood: Mood, lod: Lod, cssHeight: number, t?: number): string {
  const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  if (portraitDetail(cssHeight, dpr, lod) === "sd") return portraitSvg(id, mood, lod, t);
  warmPortraits([id]);
  return portraitSvg(id, mood, lod, t, HD);
}
