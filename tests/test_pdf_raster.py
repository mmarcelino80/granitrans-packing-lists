import io
import json
import shutil
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

try:
    import fitz
    from PIL import Image, ImageFont, ImageOps
except ImportError:
    fitz = None


ROOT = Path(__file__).resolve().parents[1]
DPI = 288
ROWS = (
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "abcdefghijklmnopqrstuvwxyz",
    "0123456789",
    "ÀÁÂÃÄÆÇÉÈÊËÍÎÏÑ",
    "ÓÔÕÖŒÙÚÛÜŸ",
    "àáâãäæçéèêëíîïñ",
    "óôõöœùúûüÿ",
    "¿¡²ªº«»€",
)
FONT_SIZES = (("Bold", 19), ("Regular", 10.7))
PDF_COMMAND = r"""
import { readFileSync } from 'node:fs';
import { packingPDF } from './packing-pdf.mjs';
const rows = JSON.parse(readFileSync(0, 'utf-8'));
const assets = './assets/';
const regular = readFileSync(assets + 'NotoSans-Regular.ttf');
const bold = readFileSync(assets + 'NotoSans-Bold.ttf');
// Keep the title glyph boxes clear of ascenders on the next line.
const sheet = rows.map(row => Array.from(row).join(' ')).join('\n\n');
process.stdout.write(await packingPDF(sheet, sheet, {
  logo: readFileSync(assets + 'granitrans-logo.png'), fonts: [regular, bold],
}));
"""


def binary_ink(image):
    return image.point(lambda value: 255 if value > 110 else 0)


@unittest.skipUnless(fitz and shutil.which("pdftoppm") and shutil.which("pdftotext"),
                     "O teste gráfico requer Poppler, PyMuPDF e Pillow.")
class PDFRasterTests(unittest.TestCase):
    def test_poppler_and_mupdf_draw_each_latin_glyph(self):
        pdf = subprocess.run(
            ["node", "--input-type=module", "-e", PDF_COMMAND],
            cwd=ROOT, input=json.dumps(ROWS).encode(), capture_output=True, check=True,
        ).stdout
        bounds = subprocess.run(
            ["pdftotext", "-bbox-layout", "-", "-"],
            input=pdf, capture_output=True, check=True,
        ).stdout
        pages = ET.fromstring(bounds).findall(".//{*}page")
        self.assertEqual(len(pages), 1)
        glyph_boxes = sorted(pages[0].findall(".//{*}word"), key=lambda box: (
            round(float(box.get("yMin")), 1), float(box.get("xMin")),
        ))
        expected = [(glyph, weight, size) for weight, size in FONT_SIZES for row in ROWS for glyph in row]
        self.assertEqual([box.text for box in glyph_boxes], [glyph for glyph, _, _ in expected])

        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "poppler"
            subprocess.run(
                ["pdftoppm", "-r", str(DPI), "-png", "-singlefile", "-", str(target)],
                input=pdf, capture_output=True, check=True,
            )
            with Image.open(target.with_suffix(".png")) as rendered:
                poppler = rendered.convert("L")
        with fitz.open(stream=pdf, filetype="pdf") as document:
            pixmap = document[0].get_pixmap(dpi=DPI, colorspace=fitz.csGRAY)
            with Image.open(io.BytesIO(pixmap.tobytes("png"))) as rendered:
                mupdf = rendered.convert("L")
        fonts = {
            weight: ImageFont.truetype(str(ROOT / "assets" / f"NotoSans-{weight}.ttf"), round(size * DPI / 72))
            for weight, size in FONT_SIZES
        }

        for name, raster in (("Poppler", poppler), ("MuPDF", mupdf)):
            for box, (glyph, weight, _) in zip(glyph_boxes, expected, strict=True):
                with self.subTest(engine=name, glyph=glyph, font=weight):
                    x, y, right, bottom = (float(box.get(key)) * DPI / 72
                                           for key in ("xMin", "yMin", "xMax", "yMax"))
                    crop = raster.crop((int(x) - 3, int(y) - 2, round(right) + 3, round(bottom) + 2))
                    actual = binary_ink(ImageOps.invert(crop))
                    mask = fonts[weight].getmask(glyph, mode="L")
                    reference = binary_ink(Image.frombytes("L", mask.size, bytes(mask)))
                    actual_bounds, reference_bounds = actual.getbbox(), reference.getbbox()
                    self.assertIsNotNone(actual_bounds, "O glifo está ausente na imagem.")
                    actual = actual.crop(actual_bounds)
                    reference = reference.crop(reference_bounds)
                    self.assertAlmostEqual(actual.width, reference.width, delta=5)
                    self.assertAlmostEqual(actual.height, reference.height, delta=5)
                    size = (24, 24)
                    samples = zip(actual.resize(size).tobytes(), reference.resize(size).tobytes())
                    mismatch = sum(abs(actual_pixel - reference_pixel) for actual_pixel, reference_pixel in samples)
                    self.assertLess(mismatch / (24 * 24 * 255), 0.21, "O contorno difere do glifo esperado.")
