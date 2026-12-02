#!/bin/sh
# The big portrait (#210): the round card shows the fighter at the height of the screen, so its parts are rendered
# again at 6x the sprite scale (480 px per game meter: the body is about 850 px tall), then packed as WebP.
#   tools/art/render-portrait.sh OUT_DIR          render the parts (about 7 minutes), then pack into src/viewer/art/plush/portrait-hd
#   tools/art/render-portrait.sh OUT_DIR --pack   only pack what OUT_DIR already holds
# The same model, pose, camera, lights and hair as the sprite sheets (plush_sprites.py): only the scale changes.
# Machine safety: CPU only, 6 threads (KB_THREADS), nice 10, one Blender at a time.
set -e
cd "$(dirname "$0")/../.."
OUT="${1:?usage: tools/art/render-portrait.sh OUT_DIR [--pack]}"
BL="${BLENDER:-/Applications/Blender.app/Contents/MacOS/Blender}"
list() { pre=$1; shift; for x in "$@"; do printf "%s%s," "$pre" "$x"; done; }
if [ "$2" != "--pack" ]; then
  if pgrep -f "MacOS/Blender -b" >/dev/null; then echo "another headless Blender is running; wait for it" >&2; exit 2; fi
  nice -n 10 "$BL" -b -t "${KB_THREADS:-6}" --factory-startup --python-exit-code 1 \
    --python tools/art/plush_sprites.py -- --out "$OUT" --build balanced --portrait --ppm "${KB_PORTRAIT_PPM:-480}" --samples 48 \
    --sheets balanced-body-idle,balanced-bootl-idle,balanced-bootr-idle,balanced-fist-idle,$(list mark- headband antenna crown ears catears horns propeller mohawk halo beanie cape bow sprout tophat bolts scarf)
fi
python3 tools/art/plush_portrait_hd.py "$OUT"
