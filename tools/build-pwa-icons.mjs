// npm ci --prefix worker
// node tools/build-pwa-icons.mjs <path to icon_gtr_packing_list.png>
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

// Use the PNG codec already installed by the locked pdf-lib dependency.
const { default: png } = createRequire(new URL('../worker/package.json', import.meta.url))('@pdf-lib/upng');
const source = png.decode(await readFile(process.argv[2]));
if (source.width !== 1254 || source.height !== 1254) throw Error('Expected the original 1254 × 1254 icon.');
const pixels = new Uint8Array(png.toRGBA8(source)[0]);
const logo = png.decode(await readFile(new URL('../assets/granitrans-symbol.png', import.meta.url)));
const symbol = new Uint8Array(png.toRGBA8(logo)[0]);
const red = [150, 2, 11];
const clamp = (n) => Math.max(0, Math.min(1, n));

// The truck spans x = 134…1115, y = 320…953. Use its white layer as a mask.
function truck(x, y, pitch) {
  if (x < 132 || x > 1118 || y < 318 || y > 956) return 0;
  // Fit the official symbol in the reference footprint without stretching it.
  // Clip along its diagonal so the back wheel stays untouched.
  if (x >= 285 && x < 668 && y >= 370 && y < 786 && x >= y - 264) {
    const u = Math.floor((x - 293) * logo.height / 420);
    const v = Math.floor((y - 370) * logo.height / 420);
    if (u < 0 || u >= logo.width) return 1;
    return clamp((symbol[4 * (u + logo.width * v) + 1] - 82) / 160);
  }
  // Keep the cab gap and the wheel arches visible below one pixel.
  if (pitch > 24) {
    if (y < 800 && Math.abs(x - 786) < pitch * 0.4) return 0;
    const radius = Math.hypot(x - (x < 625 ? 344 : 920), y - 865);
    if (radius > 86 && radius < 86 + pitch * 0.75) return 0;
  }
  const green = pixels[4 * (Math.floor(x) + source.width * Math.floor(y)) + 1];
  return clamp((green - 20) / 215);
}

function raster(size) {
  const result = new Uint8Array(size * size * 4);
  const samples = Math.ceil(2048 / size);
  // Give the truck slightly more room at favicon sizes.
  const scale = size <= 24 ? 1110 : size <= 48 ? 1150 : 1216;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let background = 0;
      let white = 0;
      for (let j = 0; j < samples; j++) {
        const v = (y + (j + 0.5) / samples) / size - 0.5;
        const dy = Math.max(0, Math.abs(v) - 0.25);
        for (let i = 0; i < samples; i++) {
          const u = (x + (i + 0.5) / samples) / size - 0.5;
          const dx = Math.max(0, Math.abs(u) - 0.25);
          if (dx * dx + dy * dy > 0.25 ** 2) continue;
          background++;
          white += truck(625 + u * scale, 637 + v * scale, scale / size);
        }
      }
      const offset = (y * size + x) * 4;
      const ratio = background ? white / background : 0;
      const coverage = size <= 32 ? clamp(0.5 + (ratio - 0.5) * 1.4) : ratio;
      red.forEach((value, c) => result[offset + c] = Math.round(value + (255 - value) * coverage));
      result[offset + 3] = Math.round(255 * background / samples ** 2);
    }
  }
  return Buffer.from(png.encode([result.buffer], size, size, 0));
}

for (const size of [16, 24, 32, 48, 192, 512]) {
  await writeFile(new URL(`../assets/icon-v03-${size}.png`, import.meta.url), raster(size));
}
