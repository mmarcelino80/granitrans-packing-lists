"""Synthetic photos only. Browser-native image decoding, conversion and EXIF, offline."""
import os
from pathlib import Path
from shutil import which
import unittest

from playwright.sync_api import sync_playwright


class RemoteImageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        runner = sync_playwright().start()
        cls.addClassCleanup(runner.stop)
        browser = runner.chromium.launch(
            executable_path=os.getenv("CHROMIUM") or which("chromium"),
            proxy={"server": "http://127.0.0.1:1"},
        )
        cls.addClassCleanup(browser.close)
        context = browser.new_context(offline=True, service_workers="block")
        base = "https://camera.invalid/"
        context.route(base, lambda route: route.fulfill(
            content_type="text/html", body='<img id="preview" hidden>'))
        context.route(base + "images.mjs", lambda route: route.fulfill(
            content_type="text/javascript", path=Path(__file__).resolve().parents[1] / "remote/images.mjs"))
        cls.page = context.new_page()
        cls.page.goto(base)
        cls.page.evaluate("""async () => {
          window.photos = await import('./images.mjs');
          window.synthetic = async (type, width=320, height=160) => {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = 'red';
            ctx.fillRect(0, 0, width/2, height);
            ctx.fillStyle = 'blue';
            ctx.fillRect(width/2, 0, width/2, height);
            const blob = await new Promise(resolve => canvas.toBlob(resolve, type, 0.96));
            canvas.width = canvas.height = 0;
            return blob;
          };
          window.orient = (jpeg, code) => new Blob([jpeg.slice(0, 2), new Uint8Array([
            255,225,0,34, 69,120,105,102,0,0, 73,73,42,0,8,0,0,0,
            1,0,18,1,3,0,1,0,0,0,code,0,0,0,0,0,0,0,
          ]), jpeg.slice(2)], {type:'image/jpeg'});
          window.inspect = async original => {
            const image = document.querySelector('#preview');
            const {file, notice} = await photos.preparePhoto(original, image);
            try {
              await photos.validatePhoto(file);
              const canvas = document.createElement('canvas');
              canvas.width = canvas.height = 16;
              const ctx = canvas.getContext('2d');
              ctx.drawImage(image, 0, 0, 16, 16);
              const [red, ,blue] = ctx.getImageData(3,3,1,1).data;
              return [file === original, file.type, image.naturalWidth, image.naturalHeight,
                      red > blue, Boolean(notice), file.size <= photos.limit];
            } finally {
              URL.revokeObjectURL(image.src);
              image.removeAttribute('src');
            }
          };
        }""")

    def test_jpeg_and_png_originals_and_exif(self):
        for orientation in [1, 2, 3, 6, 8]:
            with self.subTest(orientation=orientation):
                result = self.page.evaluate(
                    "async code => inspect(orient(await synthetic('image/jpeg'), code))", orientation)
                width, height = (320, 160) if orientation < 5 else (160, 320)
                self.assertEqual(result, [True, "image/jpeg", width, height, orientation in (1, 6), False, True])
        self.assertEqual(self.page.evaluate("async () => inspect(await synthetic('image/png'))"),
                         [True, "image/png", 320, 160, True, False, True])

    def test_over_limit_bytes_keeps_oriented_resolution(self):
        # Valid JPEG comment segments put the original just above 10 MiB.
        result = self.page.evaluate("""async () => {
          const jpeg = await synthetic('image/jpeg');
          const comment = new Uint8Array(65537);
          comment.set([255,254,255,255]);
          const large = new Blob([jpeg.slice(0,2), ...Array(161).fill(comment), jpeg.slice(2)],
                                 {type: 'image/jpeg'});
          if (large.size <= photos.limit) throw Error();
          return inspect(orient(large, 6));
        }""")
        self.assertEqual(result, [False, "image/jpeg", 160, 320, True, True, True])

    def test_over_limit_edge_only_reduces_as_needed(self):
        result = self.page.evaluate("async () => inspect(await synthetic('image/png', 12800, 128))")
        self.assertEqual(result, [False, "image/jpeg", 12000, 120, True, True, True])

    def test_reject_undecodable_stream_after_marker_checks(self):
        # Keep JPEG dimensions, complete scan and closing marker but remove the quantization tables.
        result = self.page.evaluate("""async () => {
          const data = new Uint8Array(await (await synthetic('image/jpeg')).arrayBuffer());
          for (let i=2; i<data.length && data[i]===255;) {
            if (data[i+1]===0xda) break;
            if (data[i+1]===0xdb) data[i+1]=0xfe;
            i+=2+data[i+2]*256+data[i+3];
          }
          try { await photos.validatePhoto(new Blob([data], {type:'image/jpeg'})); return false; }
          catch { return true; }
        }""")
        self.assertTrue(result)


if __name__ == "__main__":
    unittest.main()
