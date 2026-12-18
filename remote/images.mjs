// Keep these in sync with worker/extraction.mjs. Never import the extraction bundle on the phone.
export const limit = 10 * 1024 * 1024;
const delivery = {bytes: limit, edge: 12_000, pixels: 36_000_000};
const source = {bytes: 32 * 1024 * 1024, edge: 16_384, pixels: 50_000_000};
const jpeg = 'image/jpeg', png = 'image/png';
class PhotoError extends Error {}

function invalid() {
  throw new PhotoError('Fotografia incompleta ou inválida. Repita a fotografia em JPEG ou PNG.');
}

function dimensions(width, height, bounds) {
  if (!width || !height) invalid();
  if (width > bounds.edge || height > bounds.edge || width * height > bounds.pixels) {
    throw new PhotoError('Resolução demasiado elevada. Fotografe a guia inteira em modo normal.');
  }
}

// The browser may display partial images. Require a complete frame and scan,
// including progressive scans and escaped FF inside entropy-coded segments.
function inspectJpeg(bytes, view, bounds) {
  let width, height, components, scan = false, data = false, complete = false;
  for (let i = 2; i < bytes.length;) {
    const marker = scan ? bytes.indexOf(0xff, i) : i;
    if (marker < 0 || bytes[marker] !== 0xff) invalid();
    if (marker > i) data = true;
    i = marker + 1;
    while (bytes[i] === 0xff) i++;
    const code = bytes[i++];
    if (scan && code === 0) { data = true; continue; }
    if (scan && code >= 0xd0 && code <= 0xd7) continue;
    if (scan) {
      if (!data) invalid();
      complete = true;
      scan = false;
    }
    if (code === 0xd9) {
      if (!complete) invalid();
      // Some Android cameras append an auxiliary HDR image or motion video.
      // Keep just the primary JPEG without transcoding. The PC disallows tails.
      if (i !== bytes.length && (bounds !== source ||
        !((bytes[i] === 0xff && bytes[i + 1] === 0xd8) ||
          (i + 8 <= bytes.length && view.getUint32(i + 4) === 0x66747970)))) invalid();
      return {type: jpeg, width, height, end: i};
    }
    if (code === 1) continue;
    if (code < 0xc0 || (code >= 0xd0 && code <= 0xd8) || i + 2 > bytes.length) invalid();
    const length = view.getUint16(i);
    if (length < 2 || i + length > bytes.length) invalid();
    if (code <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(code)) {
      if (components || length < 8) invalid();
      components = bytes[i + 7];
      if (!components || length !== 8 + 3 * components) invalid();
      width = view.getUint16(i + 5);
      height = view.getUint16(i + 3);
      dimensions(width, height, bounds);
    } else if (code === 0xda) {
      const count = bytes[i + 2];
      if (!components || !count || count > components || length !== 6 + 2 * count) invalid();
      scan = true;
      data = false;
    }
    i += length;
  }
  invalid();
}

const crcTable = Uint32Array.from({length: 256}, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n;
});

function inspectPng(bytes, view, bounds) {
  if (bytes.length < 33 || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) invalid();
  const width = view.getUint32(16), height = view.getUint32(20);
  dimensions(width, height, bounds);
  const depths = {0: [1,2,4,8,16], 2: [8,16], 3: [1,2,4,8], 4: [8,16], 6: [8,16]};
  if (!depths[bytes[25]]?.includes(bytes[24]) || bytes[26] || bytes[27] || bytes[28] > 1) invalid();
  let palette = false, payload = 0;
  for (let i = 8; i + 12 <= bytes.length;) {
    const length = view.getUint32(i), end = i + length + 12;
    if (end > bytes.length) invalid();
    const type = view.getUint32(i + 4);
    if ((i !== 8 && type === 0x49484452) || type === 0x6163544c) invalid(); // Duplicate IHDR or animation.
    let crc = 0xffffffff;
    for (let j = i + 4; j < end - 4; j++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[j]) & 255];
    if ((~crc >>> 0) !== view.getUint32(end - 4)) invalid();
    if (type === 0x504c5445) palette = length > 0 && length <= 768 && length % 3 === 0;
    if (type === 0x49444154) {
      if (bytes[25] === 3 && !palette) invalid();
      payload += length;
    }
    if (type === 0x49454e44) {
      if (length || payload <= 6 || end !== bytes.length) invalid();
      return {type: png, width, height, end};
    }
    i = end;
  }
  invalid();
}

// HEIF image spatial extents live inside meta / iprp / ipco / ispe.
// Only accept still-image containers, and let the native decoder validate the codec.
function inspectHeif(bytes, view) {
  const name = i => String.fromCharCode(...bytes.subarray(i, i + 4));
  const brand = name(8);
  if (!['heic', 'heix', 'heim', 'heis', 'mif1'].includes(brand)) invalid();
  let found = false;
  function boxes(i, end, depth) {
    const expected = ['meta', 'iprp', 'ipco', 'ispe'][depth];
    while (i < end) {
      if (i + 8 > end) invalid();
      const size = view.getUint32(i) || end - i;
      const next = i + size;
      if (size < 8 || next > end) invalid();
      if (name(i + 4) === expected) {
        if (depth < 3) boxes(i + (depth === 0 ? 12 : 8), next, depth + 1);
        else {
          if (size !== 20) invalid();
          dimensions(view.getUint32(i + 12), view.getUint32(i + 16), source);
          found = true;
        }
      }
      i = next;
    }
  }
  boxes(0, bytes.length, 0);
  if (!found) invalid();
  return {type: brand === 'mif1' ? 'image/heif' : 'image/heic', end: bytes.length};
}

async function inspect(file, bounds) {
  if (!file?.size) invalid();
  if (file.size > bounds.bytes) {
    throw new PhotoError('Fotografia demasiado grande. Use o modo normal e evite o formato RAW.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length !== file.size || bytes.length < 16) invalid();
  const view = new DataView(bytes.buffer);
  if (view.getUint16(0) === 0xffd8) return inspectJpeg(bytes, view, bounds);
  if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) return inspectPng(bytes, view, bounds);
  if (bounds === source && view.getUint32(4) === 0x66747970) return inspectHeif(bytes, view);
  invalid();
}

export async function validatePhoto(file) {
  if (![jpeg, png].includes(file.type)) invalid();
  const info = await inspect(file, delivery);
  if (info.type !== file.type) invalid();
  const bitmap = await createImageBitmap(file);
  try {
    dimensions(bitmap.width, bitmap.height, delivery);
    if (bitmap.width * bitmap.height !== info.width * info.height) invalid();
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}

function release(image) {
  if (image.src?.startsWith('blob:')) URL.revokeObjectURL(image.src);
  image.removeAttribute('src');
}

async function show(image, file, bounds) {
  release(image);
  image.src = URL.createObjectURL(file);
  await image.decode();
  dimensions(image.naturalWidth, image.naturalHeight, bounds);
}

// Modern native <img> decoding already applies EXIF, including mirrored orientations.
// Keep the original pixel count whenever the Worker and device both allow it.
async function convert(image) {
  const width = image.naturalWidth, height = image.naturalHeight;
  const canvas = document.createElement('canvas');
  let scale = Math.min(1, delivery.edge / Math.max(width, height), Math.sqrt(delivery.pixels / (width * height)));
  for (let attempt = 0; attempt < 3; attempt++) {
    // Older mobile canvases may refuse allocations above 16 MP. If the canvas
    // succeeds, use the actual encoded size to estimate the necessary reduction.
    let target = 16_000_000;
    try {
      canvas.width = Math.floor(width * scale);
      canvas.height = Math.floor(height * scale);
      const ctx = canvas.getContext('2d', {alpha: false});
      if (ctx) {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        for (const quality of [0.96, 0.92, 0.88]) {
          const file = await new Promise(resolve => canvas.toBlob(resolve, jpeg, quality));
          if (!file?.size || file.type !== jpeg || ctx.isContextLost?.()) break;
          if (file.size <= limit) return {file, resized: scale < 1};
          target = Math.max(12_000_000, canvas.width * canvas.height * limit / file.size * 0.94);
        }
      }
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
    } finally {
      canvas.width = canvas.height = 0;
    }
    const next = Math.sqrt(target / (width * height));
    if (next >= scale) break;
    scale = next;
  }
  throw new PhotoError('Não foi possível preparar uma imagem legível até 10 MiB. Repita em JPEG no modo normal.');
}

export async function preparePhoto(original, preview) {
  try {
    const info = await inspect(original, source);
    const file = original.type === info.type && info.end === original.size
      ? original : original.slice(0, info.end, info.type);
    await show(preview, file, source);
    if (info.width && preview.naturalWidth * preview.naturalHeight !== info.width * info.height) invalid();
    if (info.width && file.size <= limit && Math.max(info.width, info.height) <= delivery.edge &&
        info.width * info.height <= delivery.pixels) {
      return {file, notice: info.end < original.size ? 'Só a fotografia principal será enviada.' : ''};
    }
    const result = await convert(preview);
    await inspect(result.file, delivery);
    await show(preview, result.file, delivery);
    return {file: result.file, notice: result.resized
      ? 'Fotografia ajustada para JPEG com resolução reduzida. Confira os códigos e as letras pequenas.'
      : 'Fotografia convertida para JPEG sem reduzir a resolução. Confira as letras pequenas.'};
  } catch (error) {
    release(preview);
    if (error instanceof PhotoError) throw error;
    throw new PhotoError('O dispositivo não conseguiu ler esta fotografia. Repita em JPEG ou PNG.');
  }
}
