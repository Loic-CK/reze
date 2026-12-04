#!/usr/bin/env python3
"""Procedural GoldSrc IDSP v2 sprite generator for ReZE Native 3D Boss UI.

Generates two small VP_PARALLEL sprites directly into `<output_sprites_dir>`
during deployment and CI packaging so no binary `.spr` assets need to be
tracked in Git:
  - `reze_boss_hp.spr`    (64x16, 21 frames, SPR_ALPHTEST)
  - `reze_dmg_digits.spr` (16x16, 12 frames: '0'..'9', '!', 'K', SPR_ADDITIVE)
"""

import math
import os
import struct
import sys

IDSPRITEHEADER = b"IDSP"
SPRITE_VERSION = 2
SPR_VP_PARALLEL = 2
SPR_ADDITIVE = 1
SPR_ALPHTEST = 3
SPR_SINGLE = 0
ST_RAND = 1


def pack_sprite(width, height, tex_format, palette_rgb, frames):
    """Serialize a GoldSrc IDSP v2 sprite buffer."""
    assert len(palette_rgb) == 256, "palette must have exactly 256 RGB tuples"
    bounding_radius = math.hypot(width * 0.5, height * 0.5)
    out = bytearray()
    out += struct.pack(
        "<4siiifiiifi",
        IDSPRITEHEADER,
        SPRITE_VERSION,
        SPR_VP_PARALLEL,
        tex_format,
        bounding_radius,
        width,
        height,
        len(frames),
        0.0,
        ST_RAND,
    )
    out += struct.pack("<H", 256)
    for r, g, b in palette_rgb:
        out += struct.pack("<BBB", r, g, b)

    ox = -(width // 2)
    oy = height // 2
    expected_pixels = width * height
    for pixels in frames:
        assert len(pixels) == expected_pixels, f"frame size {len(pixels)} != {expected_pixels}"
        out += struct.pack("<i", SPR_SINGLE)
        out += struct.pack("<iiii", ox, oy, width, height)
        out += bytes(pixels)
    return bytes(out)


def build_boss_hp_sprite():
    """Build 64x16, 21-frame framed Boss HP bar (0%..100% in 5% steps)."""
    w, h = 64, 16
    # Fixed palette: index 255 is transparent for SPR_ALPHTEST
    palette = [(0, 0, 0)] * 256
    IDX_TRANS = 255
    IDX_BORDER_OUT = 1
    IDX_BORDER_IN = 2
    IDX_BG = 3
    IDX_BG_TICK = 4
    IDX_RED_HI, IDX_RED_MID, IDX_RED_LO = 10, 11, 12
    IDX_AMB_HI, IDX_AMB_MID, IDX_AMB_LO = 20, 21, 22
    IDX_GRN_HI, IDX_GRN_MID, IDX_GRN_LO = 30, 31, 32

    palette[IDX_BORDER_OUT] = (175, 190, 205)
    palette[IDX_BORDER_IN] = (28, 34, 42)
    palette[IDX_BG] = (18, 22, 28)
    palette[IDX_BG_TICK] = (52, 60, 72)

    palette[IDX_RED_HI] = (255, 115, 100)
    palette[IDX_RED_MID] = (232, 48, 44)
    palette[IDX_RED_LO] = (165, 24, 24)

    palette[IDX_AMB_HI] = (255, 222, 110)
    palette[IDX_AMB_MID] = (245, 168, 36)
    palette[IDX_AMB_LO] = (180, 108, 16)

    palette[IDX_GRN_HI] = (140, 250, 175)
    palette[IDX_GRN_MID] = (62, 212, 108)
    palette[IDX_GRN_LO] = (32, 148, 68)
    palette[IDX_TRANS] = (0, 0, 255)

    inner_x0, inner_x1 = 2, w - 3  # 2..61 -> 60 px wide
    inner_y0, inner_y1 = 3, h - 4  # 3..12 -> 10 px tall
    inner_w = inner_x1 - inner_x0 + 1
    tick_xs = {
        inner_x0 + inner_w // 4,
        inner_x0 + inner_w // 2,
        inner_x0 + (inner_w * 3) // 4,
    }

    frames = []
    for f in range(21):
        fill_px = round((f / 20.0) * inner_w)
        if f <= 5:
            c_hi, c_mid, c_lo = IDX_RED_HI, IDX_RED_MID, IDX_RED_LO
        elif f <= 11:
            c_hi, c_mid, c_lo = IDX_AMB_HI, IDX_AMB_MID, IDX_AMB_LO
        else:
            c_hi, c_mid, c_lo = IDX_GRN_HI, IDX_GRN_MID, IDX_GRN_LO

        px = bytearray([IDX_TRANS] * (w * h))
        for y in range(h):
            for x in range(w):
                # Transparent 1px outer margin + beveled corners for clean silhouette
                if y < 1 or y >= h - 1 or x < 0 or x >= w:
                    continue
                if (x == 0 or x == w - 1) and (y <= 1 or y >= h - 2):
                    continue
                if x == 0 or x == w - 1 or y == 1 or y == h - 2:
                    px[y * w + x] = IDX_BORDER_OUT
                elif x == 1 or x == w - 2 or y == 2 or y == h - 3:
                    px[y * w + x] = IDX_BORDER_IN
                elif inner_x0 <= x <= inner_x1 and inner_y0 <= y <= inner_y1:
                    rel_x = x - inner_x0
                    if rel_x < fill_px:
                        if y <= inner_y0 + 1:
                            col = c_hi
                        elif y >= inner_y1 - 1:
                            col = c_lo
                        else:
                            col = c_mid
                        # Subtle vertical segment divider at 25/50/75%
                        if x in tick_xs and y == inner_y0:
                            col = IDX_BORDER_IN
                        px[y * w + x] = col
                    else:
                        px[y * w + x] = IDX_BG_TICK if x in tick_xs else IDX_BG
        frames.append(px)

    return pack_sprite(w, h, SPR_ALPHTEST, palette, frames)


GLYPHS_5X7 = {
    "0": [
        "01110",
        "10001",
        "10011",
        "10101",
        "11001",
        "10001",
        "01110",
    ],
    "1": [
        "00100",
        "01100",
        "00100",
        "00100",
        "00100",
        "00100",
        "01110",
    ],
    "2": [
        "01110",
        "10001",
        "00001",
        "00110",
        "01000",
        "10000",
        "11111",
    ],
    "3": [
        "11110",
        "00001",
        "00001",
        "01110",
        "00001",
        "00001",
        "11110",
    ],
    "4": [
        "00010",
        "00110",
        "01010",
        "10010",
        "11111",
        "00010",
        "00010",
    ],
    "5": [
        "11111",
        "10000",
        "11110",
        "00001",
        "00001",
        "10001",
        "01110",
    ],
    "6": [
        "01110",
        "10000",
        "11110",
        "10001",
        "10001",
        "10001",
        "01110",
    ],
    "7": [
        "11111",
        "00001",
        "00010",
        "00100",
        "01000",
        "01000",
        "01000",
    ],
    "8": [
        "01110",
        "10001",
        "10001",
        "01110",
        "10001",
        "10001",
        "01110",
    ],
    "9": [
        "01110",
        "10001",
        "10001",
        "01111",
        "00001",
        "00001",
        "01110",
    ],
    "!": [
        "00100",
        "00100",
        "00100",
        "00100",
        "00100",
        "00000",
        "00100",
    ],
    "K": [
        "10001",
        "10010",
        "10100",
        "11000",
        "10100",
        "10010",
        "10001",
    ],
}


def build_damage_digits_sprite():
    """Build 16x16, 12-frame additive digit sprite ('0'..'9', '!', 'K')."""
    w, h = 16, 16
    # Grayscale ramp 0..255 so SPR_ADDITIVE tints cleanly via entity rendercolor
    palette = [(i, i, i) for i in range(256)]
    order = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "!", "K"]
    frames = []

    for ch in order:
        bitmap = GLYPHS_5X7[ch]
        core = [[False] * w for _ in range(h)]
        # 5x7 scaled 2x -> 10x14, centered at (x0=3, y0=1)
        for gy, row in enumerate(bitmap):
            for gx, bit in enumerate(row):
                if bit != "1":
                    continue
                for dy in (0, 1):
                    for dx in (0, 1):
                        core[1 + gy * 2 + dy][3 + gx * 2 + dx] = True

        px = bytearray(w * h)
        for y in range(h):
            for x in range(w):
                if core[y][x]:
                    px[y * w + x] = 255
                else:
                    # Subtle 1px halo so additive digits pop cleanly against bright maps
                    near = False
                    for ny in range(max(0, y - 1), min(h, y + 2)):
                        for nx in range(max(0, x - 1), min(w, x + 2)):
                            if core[ny][nx]:
                                near = True
                                break
                        if near:
                            break
                    px[y * w + x] = 64 if near else 0
        frames.append(px)

    return pack_sprite(w, h, SPR_ADDITIVE, palette, frames)


def generate_sprites(output_dir):
    """Write both generated HUD sprites below ``output_dir`` and return path-size pairs."""
    os.makedirs(output_dir, exist_ok=True)
    targets = {
        "reze_boss_hp.spr": build_boss_hp_sprite(),
        "reze_dmg_digits.spr": build_damage_digits_sprite(),
    }
    written = []
    for name, payload in targets.items():
        path = os.path.join(output_dir, name)
        with open(path, "wb") as fh:
            fh.write(payload)
        written.append((path, len(payload)))
    return written


def main(argv):
    """Generate sprites from a one-path CLI invocation and return an exit status."""
    if len(argv) != 2 or argv[1] in ("-h", "--help"):
        print("Usage: generate_hud_sprites.py <output_sprites_dir>", file=sys.stderr)
        return 2 if len(argv) != 2 else 0
    written = generate_sprites(argv[1])
    for path, size in written:
        print(f"[sprites] Generated {path} ({size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
