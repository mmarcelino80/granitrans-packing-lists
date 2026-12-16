import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {limit, preparePhoto, validatePhoto} from '../remote/images.mjs';
import {MAX_DOCUMENT_BYTES, readDocument} from '../worker/extraction.mjs';

const fixture = name => readFile(new URL('./fixtures/gpt-6-luna/' + name, import.meta.url));
const jpg = await fixture('foto-guia-ilegivel.jpg');
const png = await fixture('foto-guia-espessura.png');
const photo = (bytes, type = 'image/jpeg') => new Blob([bytes], {type});
const preview = () => ({
  naturalWidth: 1550, naturalHeight: 540, calls: 0,
  removeAttribute() { delete this.src; },
  async decode() { this.calls++; },
});

test('JPEG and PNG retain exact bytes accepted by the extraction parser, with preview URL ownership', async () => {
  assert.equal(limit, MAX_DOCUMENT_BYTES);
  for (const original of [photo(jpg), photo(png, 'image/png')]) {
    const image = preview();
    const {file, notice} = await preparePhoto(original, image);
    try {
      assert.equal(file, original);
      assert.equal(notice, '');
      assert.equal(image.calls, 1);
      const response = await readDocument(new Request('https://unit.invalid/', {method: 'POST', body: file}));
      assert.equal(response.mimeType, file.type);
      assert.deepEqual(response.bytes, new Uint8Array(await original.arrayBuffer()));
    } finally { URL.revokeObjectURL(image.src); }
  }
});

test('reject truncated, forged, animated, damaged or oversized content before decoding', async () => {
  const damaged = Buffer.from(png);
  damaged[damaged.length - 18] ^= 1;
  const animated = Buffer.from(png);
  animated.write('acTL', 37);
  const huge = Buffer.from(jpg);
  const frame = huge.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(frame > 0);
  huge.writeUInt16BE(6001, frame + 5);
  huge.writeUInt16BE(6001, frame + 7);
  const wide = Buffer.from(jpg);
  wide.writeUInt16BE(12001, frame + 7);
  for (const file of [
    photo(jpg, 'image/png'), photo(png), photo(jpg, 'image/jpeg+xml'),
    photo(jpg.subarray(0, -2)), photo(png.subarray(0, -1), 'image/png'),
    photo(Buffer.concat([jpg, jpg])), photo(huge), photo(wide),
    photo(damaged, 'image/png'), photo(animated, 'image/png'), photo('<svg/>'),
    {type: 'image/png', size: limit + 1}, photo(''),
  ]) {
    await assert.rejects(validatePhoto(file), /Fotografia|Resolução/);
  }
  const image = preview();
  await assert.rejects(preparePhoto({size: 32 * 1024 * 1024 + 1}, image), /demasiado grande/);
  await assert.rejects(preparePhoto(photo(damaged, 'image/png'), image), /inválida/);
  assert.equal(image.calls, 0);
});

test('desktop always checks decoded dimensions and releases bitmaps, even on failure', async t => {
  t.after(() => { delete globalThis.createImageBitmap; });
  let closed = 0;
  let width = 540;
  globalThis.createImageBitmap = async () => ({width, height: 1550, close() { closed++; }});
  await validatePhoto(photo(jpg));
  await validatePhoto(photo(png, 'image/png'));
  width = 541;
  await assert.rejects(validatePhoto(photo(jpg)), /inválida/);
  assert.equal(closed, 3);
});

test('only the primary JPEG of a composite capture is sent', async () => {
  const image = preview();
  const {file, notice} = await preparePhoto(photo(Buffer.concat([jpg, jpg])), image);
  try {
    assert.match(notice, /principal/);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), jpg);
  } finally { URL.revokeObjectURL(image.src); }
});

function box(name, ...data) {
  const header = Buffer.alloc(8);
  const bytes = Buffer.concat([header, ...data]);
  bytes.writeUInt32BE(bytes.length);
  bytes.write(name, 4);
  return bytes;
}

// Mock only the native HEIF decode step. These boxes are not real encoded photos.
test('HEIC and HEIF reject excessive bounds before native decoding and unsupported codecs safely', async () => {
  for (const brand of ['heic', 'mif1']) {
    const file = w => {
      const extents = Buffer.alloc(12);
      extents.writeUInt32BE(w, 4);
      extents.writeUInt32BE(540, 8);
      return photo(Buffer.concat([
        box('ftyp', Buffer.from(brand), Buffer.alloc(4)),
        box('meta', Buffer.alloc(4), box('iprp', box('ipco', box('ispe', extents)))),
      ]), 'image/heif');
    };
    const image = preview();
    image.decode = async () => { image.calls++; throw Error('internal decoder detail'); };
    await assert.rejects(preparePhoto(file(19000), image), /Resolução/);
    assert.equal(image.calls, 0);
    await assert.rejects(preparePhoto(file(1550), image), /Repita em JPEG ou PNG/);
    assert.equal(image.calls, 1);
    assert.equal(image.src, undefined);
  }
});

// Exercise the 48 MP preparation budget without allocating a real 192 MB decoded bitmap.
test('high resolution reductions follow actual encoded size or a failed canvas allocation', async t => {
  const large = Buffer.from(jpg);
  const marker = large.indexOf(Buffer.from([0xff, 0xc0]));
  large.writeUInt16BE(6000, marker + 5);
  large.writeUInt16BE(8000, marker + 7);
  t.after(() => { delete globalThis.document; });
  for (const mode of ['encoded', 'allocation']) {
    const attempts = [];
    const canvas = {
      getContext() {
        attempts.push(this.width * this.height);
        if (mode === 'allocation' && attempts.length === 1) return null;
        return {fillRect() {}, drawImage() {}};
      },
      toBlob(done) {
        done(attempts.length === 1 ? {type: 'image/jpeg', size: limit * 1.05} : photo(jpg));
      },
    };
    globalThis.document = {createElement: () => canvas};
    const image = preview();
    image.decode = async function() {
      const first = !this.calls++;
      this.naturalWidth = first ? 8000 : 1550;
      this.naturalHeight = first ? 6000 : 540;
    };
    const {notice} = await preparePhoto(photo(large), image);
    try {
      assert.equal(attempts.length, 2);
      assert.ok(attempts[0] <= 36_000_000 && attempts[0] > 35_900_000);
      if (mode === 'encoded') assert.ok(attempts[1] > 30_000_000 && attempts[1] < attempts[0]);
      else assert.ok(attempts[1] <= 16_000_000 && attempts[1] > 15_900_000);
      assert.equal(canvas.width + canvas.height, 0);
      assert.match(notice, /reduzida/);
    } finally { URL.revokeObjectURL(image.src); }
  }
});
