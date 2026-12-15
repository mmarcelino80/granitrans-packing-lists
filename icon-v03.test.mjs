import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const { default: png } = createRequire(new URL('./worker/package.json', import.meta.url))('@pdf-lib/upng');
const read = (file) => readFile(new URL(file, import.meta.url));
const desktop = JSON.parse(await read('./manifest.webmanifest'));
const mobile = JSON.parse(await read('./manifest-mobile.webmanifest'));
const sizes = [16, 24, 32, 48, 192, 512];

test('desktop icon URLs change without changing the installed app identity or mobile assets', () => {
  for (const key of ['id', 'name', 'short_name', 'scope', 'start_url', 'display']) {
    assert.equal(desktop[key], mobile[key]);
  }
  assert.deepEqual(mobile.icons.map((icon) => icon.src), ['./assets/icon-192.png', './assets/icon-512.png']);
  assert.deepEqual(desktop.icons, sizes.map((size) => ({
    src: `./assets/icon-v03-${size}.png`, sizes: `${size}x${size}`, type: 'image/png',
  })));
});

for (const size of sizes) {
  test(`rounded two-colour truck, symbol and wheels at ${size}px`, async () => {
    const icon = png.decode(await read(`./assets/icon-v03-${size}.png`));
    assert.deepEqual([icon.width, icon.height], [size, size]);
    const pixels = new Uint8Array(png.toRGBA8(icon)[0]);
    function at(x, y) {
      const offset = (Math.floor(y * size) * size + Math.floor(x * size)) * 4;
      return [...pixels.subarray(offset, offset + 4)];
    }
    for (const x of [0, 0.999]) {
      for (const y of [0, 0.999]) assert.equal(at(x, y)[3], 0);
    }
    const red = [150, 2, 11, 255];
    for (const y of [0.1, 0.9]) {
      for (let x = 0.2; x <= 0.8; x += 1 / size) assert.deepEqual(at(x, y), red);
    }
    assert.deepEqual(at(0.4, 0.5), red); // Symbol
    assert.ok(at(0.74, 0.44)[1] < 30); // Cab window
    for (const point of [[0.16, 0.5], [0.26, 0.7], [0.74, 0.7]]) {
      assert.deepEqual(at(...point), [255, 255, 255, 255]);
    }
    // Apart from transparency, every pixel is an antialiased mixture of red and white.
    for (let i = 0; i < pixels.length; i += 4) {
      const white = (pixels[i + 1] - red[1]) / (255 - red[1]);
      assert.ok(Math.abs(pixels[i] - (150 + 105 * white)) < 1);
      assert.ok(Math.abs(pixels[i + 2] - (11 + 244 * white)) < 1);
    }
  });
}

test('the 512px truck carries the original Granitrans symbol', async () => {
  const symbol = png.decode(await read('./assets/granitrans-symbol.png'));
  const logo = new Uint8Array(png.toRGBA8(symbol)[0]);
  const icon = new Uint8Array(png.toRGBA8(png.decode(await read('./assets/icon-v03-512.png')))[0]);
  let matches = 0;
  let count = 0;
  for (let y = 0; y < 176; y++) {
    for (let x = 0; x < 153; x++) {
      if (y - x > 105) continue; // Wheel arch below the box.
      const u = Math.floor((x + 0.5) * symbol.width / 153);
      const v = Math.floor((y + 0.5) * symbol.height / 177);
      const expected = logo[(v * symbol.width + u) * 4 + 1] < 128;
      const actual = icon[((144 + y) * 512 + 116 + x) * 4 + 1] < 128;
      if (expected === actual) matches++;
      count++;
    }
  }
  assert.ok(matches / count > 0.97);
});
