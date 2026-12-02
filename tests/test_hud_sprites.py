#!/usr/bin/env python3
"""Unit tests for procedural GoldSrc IDSP v2 HUD / 3D Boss UI sprite generation."""

import os
import struct
import sys
import tempfile
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "scripts"))

import generate_hud_sprites as gen  # noqa: E402


def parse_sprite(path):
    with open(path, "rb") as fh:
        data = fh.read()
    ident, ver, stype, tex_fmt, brad, w, h, nframes, blen, sync = struct.unpack(
        "<4siiifiiifi", data[:40]
    )
    pal_count, = struct.unpack("<H", data[40:42])
    offset = 42 + pal_count * 3
    palette = [
        tuple(data[42 + i * 3 : 42 + (i + 1) * 3]) for i in range(pal_count)
    ]
    frames = []
    for _ in range(nframes):
        ftype, = struct.unpack("<i", data[offset : offset + 4])
        ox, oy, fw, fh = struct.unpack("<iiii", data[offset + 4 : offset + 20])
        offset += 20
        pixels = data[offset : offset + fw * fh]
        offset += fw * fh
        frames.append((ftype, ox, oy, fw, fh, pixels))
    return {
        "ident": ident,
        "version": ver,
        "type": stype,
        "tex_format": tex_fmt,
        "bounding_radius": brad,
        "width": w,
        "height": h,
        "numframes": nframes,
        "beamlength": blen,
        "synctype": sync,
        "palette_count": pal_count,
        "palette": palette,
        "frames": frames,
        "consumed": offset,
        "total_bytes": len(data),
    }


class HudSpriteGeneratorTests(unittest.TestCase):
    def test_generates_valid_idsp_sprites(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            written = gen.generate_sprites(tmpdir)
            self.assertEqual(len(written), 2)

            hp_path = os.path.join(tmpdir, "reze_boss_hp.spr")
            dmg_path = os.path.join(tmpdir, "reze_dmg_digits.spr")
            self.assertTrue(os.path.isfile(hp_path))
            self.assertTrue(os.path.isfile(dmg_path))

            hp = parse_sprite(hp_path)
            self.assertEqual(hp["ident"], b"IDSP")
            self.assertEqual(hp["version"], 2)
            self.assertEqual(hp["type"], 2)  # SPR_VP_PARALLEL
            self.assertEqual(hp["tex_format"], 3)  # SPR_ALPHTEST
            self.assertEqual((hp["width"], hp["height"]), (64, 16))
            self.assertEqual(hp["numframes"], 21)
            self.assertEqual(hp["palette_count"], 256)
            self.assertEqual(hp["consumed"], hp["total_bytes"])
            for ftype, ox, oy, fw, fh, pixels in hp["frames"]:
                self.assertEqual(ftype, 0)
                self.assertEqual((ox, oy), (-32, 8))
                self.assertEqual((fw, fh), (64, 16))
                self.assertEqual(len(pixels), 64 * 16)
            # Frame 0 (0%) should have fewer filled pixels than Frame 20 (100%)
            self.assertNotEqual(hp["frames"][0][5], hp["frames"][20][5])

            dmg = parse_sprite(dmg_path)
            self.assertEqual(dmg["ident"], b"IDSP")
            self.assertEqual(dmg["version"], 2)
            self.assertEqual(dmg["type"], 2)
            self.assertEqual(dmg["tex_format"], 1)  # SPR_ADDITIVE
            self.assertEqual((dmg["width"], dmg["height"]), (16, 16))
            self.assertEqual(dmg["numframes"], 12)
            self.assertEqual(dmg["palette_count"], 256)
            self.assertEqual(dmg["consumed"], dmg["total_bytes"])
            self.assertEqual(dmg["palette"][0], (0, 0, 0))
            self.assertEqual(dmg["palette"][255], (255, 255, 255))
            for ftype, ox, oy, fw, fh, pixels in dmg["frames"]:
                self.assertEqual(ftype, 0)
                self.assertEqual((ox, oy), (-8, 8))
                self.assertEqual((fw, fh), (16, 16))
                self.assertEqual(len(pixels), 16 * 16)
                self.assertIn(255, pixels)


if __name__ == "__main__":
    unittest.main()
