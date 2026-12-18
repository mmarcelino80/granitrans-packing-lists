import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import PDFLib from './assets/pdf-lib.min.js';
import { documentTitle } from './logistics.mjs';
import { packingPDF } from './packing-pdf.mjs';

const assets = (name) => readFile(new URL('./assets/' + name, import.meta.url));
const [logo, regular, bold] = await Promise.all([
  assets('granitrans-logo.png'), assets('NotoSans-Regular.ttf'), assets('NotoSans-Bold.ttf'),
]);
const toPDF = (title, body, logistics) => packingPDF(title, body, { logo, fonts: [regular, bold], logistics });
const fixture = [
  'Para Loulé:',
  'Portugal: ação, São João, lâmina, ângulo, cão, órgão, poço, Luís, avô e avó.',
  'España: señor, Nº 23, ¿acabado satinado? ¡Sí! ¡Envío rápido a A Coruña!',
  'Pour Paris :',
  'France: œuvre, Œuvre, Élaminé, quatrième, façonné, Noël, où, forêt et dimensions : 5 m².',
  'Français et Portugais: CŒUR, goût, À, Ê, Û, È, élève, née et coeur.',
];
const normalized = (value) => value.normalize('NFC').replace(/\s+/gu, ' ').trim();

test('embeds complete Regular and Bold TrueType files with their original names', async () => {
  const pdf = await toPDF('PACKING LIST – Déchargement à Paris', 'Envío de São João.');
  const { context } = await PDFLib.PDFDocument.load(pdf);
  const embedded = new Map();
  for (const [, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFLib.PDFDict) || !object.has(PDFLib.PDFName.of('FontFile2'))) continue;
    const name = object.lookup(PDFLib.PDFName.of('FontName'), PDFLib.PDFName).decodeText();
    const stream = object.lookup(PDFLib.PDFName.of('FontFile2'), PDFLib.PDFRawStream);
    embedded.set(name, Buffer.from(PDFLib.decodePDFRawStream(stream).decode()));
  }
  assert.deepEqual(embedded, new Map([
    ['NotoSans-Regular', regular],
    ['NotoSans-Bold', bold],
  ]));
});

function extract(t, pdf, flag) {
  const conversion = spawnSync('pdftotext', [flag, '-', '-'], { input: pdf, encoding: 'utf8' });
  if (conversion.error?.code === 'ENOENT') {
    t.skip('Poppler (pdftotext) is unavailable for the extracted-text assertion.');
    return undefined;
  }
  assert.equal(conversion.status, 0, conversion.stderr);
  return conversion.stdout;
}

test('multilingual PDF contains valid Portuguese, Spanish and French accents and punctuation', async (t) => {
  const title = 'PACKING LIST – Déchargement à La Coruña';
  const pdf = await toPDF(title, fixture.join('\r\n'));
  const document = await PDFLib.PDFDocument.load(pdf);
  assert.equal(document.getTitle(), title);
  assert.equal(document.getPageCount(), 1);
  const output = extract(t, pdf, '-layout');
  if (output === undefined) return;
  assert.equal(normalized(output), normalized([title, ...fixture].join(' ')));
});

test('long multilingual paragraphs wrap on A4 without clipping or losing rows across pages', async (t) => {
  const title = 'PACKING LIST – Descarga em Loulé';
  const identifier = 'RÉF-ÓÉÑÀŒ'.repeat(66);
  const body = Array.from({ length: 108 }, (_, index) => [
    `LINHA-${String(index + 1).padStart(3, '0')} – ${fixture[1]} ${fixture[2]} ${fixture[4]}`,
    ...(index === 0 ? ['', identifier] : []),
  ]).flat();
  const pdf = await toPDF(title, body.join('\r'));
  const document = await PDFLib.PDFDocument.load(pdf);
  assert.ok(document.getPageCount() >= 6);
  for (const page of document.getPages()) assert.deepEqual(page.getSize(), { width: 595.28, height: 841.89 });

  const output = extract(t, pdf, '-raw');
  if (output === undefined) return;
  const withoutSpaces = (value) => value.normalize('NFC').replace(/\s+/gu, '');
  assert.equal(withoutSpaces(output), withoutSpaces([title, ...body].join(' ')));
  assert.deepEqual(output.match(/LINHA-\d{3}/gu), body.flatMap((line) => line.match(/LINHA-\d{3}/gu) ?? []));

  const bounds = extract(t, pdf, '-bbox');
  const words = [...bounds.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">/gu)];
  assert.ok(words.length > 100);
  for (const [, left, top, right, bottom] of words) {
    assert.ok(Number(left) >= 42 && Number(right) <= 553.28, `Text exceeded the horizontal margins: ${left}–${right}`);
    assert.ok(Number(top) >= 42 && Number(bottom) <= 799.89, `Text exceeded the vertical margins: ${top}–${bottom}`);
  }
});

test('desktop origin stays with its destination and first material at a page break', async (t) => {
  const prior = Array.from({ length: 32 }, (_, i) => (i + 1) + ' ch Pedra');
  const group = ['De LOULÉ', '', 'Para Logística:', '1 ch Granito (RISCADA)'];
  const pdf = await toPDF('PACKING LIST - Descarga em Negrais', [...prior, '', ...group].join('\n'));
  const output = extract(t, pdf, '-raw');
  if (output === undefined) return;
  const pages = output.split('\f').filter((page) => page.trim());
  assert.equal(pages.length, 2);
  assert.equal(normalized(pages[1]), normalized(group.join(' ')));
  const bounds = extract(t, pdf, '-bbox');
  for (const [label, left] of [['LOULÉ', 43], ['Para', 58], ['Granito', 58]]) {
    const word = [...bounds.matchAll(/<word xMin="([\d.]+)" [^>]+>([^<]+)<\/word>/gu)]
      .find(([, , text]) => text === label);
    assert.ok(word && Number(word[1]) >= left);
  }
});

async function pageStreams(pdf) {
  const document = await PDFLib.PDFDocument.load(pdf);
  return document.getPages().map((page) => page.node.Contents().asArray().map((ref) => {
    const stream = document.context.lookup(ref, PDFLib.PDFRawStream);
    return Buffer.from(PDFLib.decodePDFRawStream(stream).decode()).toString();
  }).join('\n'));
}

function boxCount(commands) {
  const boxes = commands.match(/0 0 m\n0 8 l\n8 8 l\n8 0 l\nh\nS\b/gu) ?? [];
  assert.equal(boxes.length, commands.match(/0\.9 w\b/gu)?.length ?? 0);
  return boxes.length;
}

test('one vector checkbox per material line, including French markers and wrapped rows', async () => {
  const pdf = await toPDF('PACKING LIST', [
    'Data de carga / Date de chargement: 15/12/2026', '', 'De BRAGA (Guia / Bon 740011)', 'Para Paris / Pour Paris:', '1 ch Pedra', '4 pares de cavaletes', '2 paletes',
    '3 chapas de encosto', '-4 ch ' + 'Quartzo '.repeat(40), '5 m² Pedra',
  ].join('\n'));
  const [commands] = await pageStreams(pdf);
  assert.equal(boxCount(commands), 6);
});

// Inspect the PDF paint operators, since text extraction alone cannot identify
// the two typefaces or their common baseline.
function textRuns(commands) {
  const pattern = /([.\d ]+) rg\n\/NotoSans-(Bold|Regular)-\d+ ([\d.]+) Tf\n[^\n]+\n1 0 0 1 ([\d.]+) ([\d.]+) Tm/gu;
  return Array.from(commands.matchAll(pattern), ([, color, weight, size, x, y]) =>
    ({ color: color.split(' ').map(Number), weight, size: Number(size), x: Number(x), y: Number(y) }));
}

for (const [site, date, single, plural, item] of [
  ['Negrais', 'Data de carga', 'Guia', 'Guias', '1 ch Pedra'],
  ['Logística', 'Data de carga', 'Guia', 'Guias', '2 ch de encosto'],
  ['Santiago', 'Fecha de carga', 'Guía', 'Guías', '2 ch de copete'],
  ['Paris', 'Data de carga / Date de chargement', 'Guia / Bon', 'Guias / Bons', '-2 ch de crédence'],
]) {
  test(`${site}: black, regular guide labels share the red warehouse baseline`, async (t) => {
    const title = documentTitle(site);
    const stop = site === 'Paris' ? 'Para Paris / Pour Paris:' : `Para ${site}:`;
    const body = [
      `${date}: 15/12/2026`, '', `De BRAGA (${single} 000123 (A)/02)`, '', stop, item, '',
      `De LOULÉ (${plural} 740031, 740012, 740009)`, '', stop, item,
    ].join('\n');
    const pdf = await toPDF(title, body);
    const pages = await pageStreams(pdf);
    assert.equal(pages.length, 1);
    assert.equal(boxCount(pages[0]), 2);
    const runs = textRuns(pages[0]);
    const origins = runs.filter((run) => run.size === 15);
    assert.equal(origins.length, 2);
    for (const origin of origins) {
      const [guide, subtotal, destination, material] = runs.slice(runs.indexOf(origin) + 1);
      assert.equal(subtotal.weight, 'Bold');
      assert.deepEqual(subtotal.color, [0, 0, 0]);
      assert.equal(subtotal.y, origin.y);
      assert.ok(subtotal.x > guide.x + 120);
      assert.equal(origin.weight, 'Bold');
      assert.deepEqual(origin.color, [150 / 255, 2 / 255, 11 / 255]);
      assert.equal(guide.y, origin.y);
      assert.equal(guide.weight, 'Regular');
      assert.deepEqual(guide.color, [0, 0, 0]);
      assert.equal(guide.size, material.size);
      assert.equal(guide.size, 10.7);
      assert.equal(destination.weight, 'Bold');
      assert.equal(destination.size, 12);
      assert.equal(destination.x, 58);
      assert.equal(origin.y - destination.y, 31);
      assert.equal(destination.y - material.y, 19);
    }
    const raw = extract(t, pdf, '-raw');
    if (raw === undefined) return;
    const [sub, total] = {
      Negrais:['1 ch','TOTAL DA CARGA — 2 chapas'],
      Logística:['2 ch','TOTAL DA CARGA — 4 chapas'],
      Santiago:['2 tablas','TOTAL DE LA CARGA — 4 tablas'],
      Paris:['2 chapas / tranches','TOTAL DA CARGA / TOTAL DU CHARGEMENT — 4 chapas / tranches'],
    }[site];
    assert.equal(normalized(raw), normalized(title + ' ' + body.replace(/^De .+$/gmu, '$& ' + sub) + ' ' + total));
    const bounds = extract(t, pdf, '-bbox');
    const names = [...bounds.matchAll(/xMax="([\d.]+)" [^>]+>(BRAGA|LOULÉ)<\/word>/gu)];
    assert.equal(names.length, 2);
    names.forEach(([, right], i) => {
      const suffix = runs[runs.indexOf(origins[i]) + 1];
      assert.ok(Math.abs(suffix.x - Number(right) - 5) < 0.1);
    });
  });
}

test('one material continuing across pages does not repeat the box or lose the next row', async (t) => {
  const body = [
    'Data de carga: 15/12/2026', '', 'De LOULÉ (Guia 000765)', '',
    'Para Negrais:', '1 ch TESTE ' + 'Quartzito '.repeat(510), '3 paletes',
  ].join('\n');
  const pdf = await toPDF(documentTitle('Negrais'), body);
  const pages = await pageStreams(pdf);
  assert.ok(pages.length >= 2);
  assert.equal(boxCount(pages[0]), 1);
  assert.equal(boxCount(pages.at(-1)), 1);
  assert.ok(pages.slice(1, -1).every((page) => boxCount(page) === 0));
  const raw = extract(t, pdf, '-raw');
  if (raw === undefined) return;
  assert.equal(normalized(raw), normalized(documentTitle('Negrais') + ' ' + body.replace('000765)', '000765) 1 ch · 3 paletes')
    + ' TOTAL DA CARGA — 1 chapa · 3 paletes'));
});

test('wrapped guide lists stay inside the page without creating additional checkboxes', async (t) => {
  const numbers = Array.from({ length: 900 }, (_, i) => String(800000 + i));
  const body = [
    'Data de carga: 15/12/2026', '', `De PENAFIEL (Guias ${numbers.join(', ')})`, '',
    'Para Negrais:', '1 ch PEDRA TESTE',
  ].join('\n');
  const pdf = await toPDF(documentTitle('Negrais'), body);
  const pages = await pageStreams(pdf);
  assert.ok(pages.length >= 3);
  assert.equal(pages.map(boxCount).reduce((a, b) => a + b, 0), 1);
  assert.equal(boxCount(pages.at(-1)), 1);
  const raw = extract(t, pdf, '-raw');
  if (raw === undefined) return;
  assert.deepEqual(raw.match(/\b8\d{5}\b/gu), numbers);
  assert.match(normalized(raw.split('\f').filter((s) => s.trim()).at(-1)), /800899\) 1 ch Para Negrais: 1 ch PEDRA TESTE TOTAL DA CARGA — 1 chapa/u);
  const bounds = extract(t, pdf, '-bbox');
  const words = [...bounds.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">/gu)];
  assert.ok(words.length >= numbers.length);
  for (const [, left, top, right, bottom] of words) {
    assert.ok(Number(left) >= 42 && Number(right) <= 553.28);
    assert.ok(Number(top) >= 42 && Number(bottom) <= 799.89);
  }
});

function section(site, id, count) {
  return {
    title: documentTitle(site),
    text: [
      'Data de carga: 15/12/2026', '', `De BRAGA (Guia 0000${id})`, '', `Para ${site}:`,
      ...Array.from({ length: count }, (_, i) => `1 ch TESTE ${id}-${i + 1}`),
    ].join('\n'),
  };
}

for (const [first, second] of [[1, 1], [82, 53]]) {
  test(`Negrais (${first} rows) then Logística (${second}) start separate, complete sections`, async (t) => {
    const a = section('Negrais', 15, first);
    const b = section('Logística', 16, second);
    const pdf = await toPDF(a.title, a.text, b);
    const pages = await pageStreams(pdf);
    const logos = pages.flatMap((page, i) => /\/Image-\d+ Do/u.test(page) ? [i] : []);
    assert.equal(logos.length, 2);
    assert.equal(logos[0], 0);
    assert.ok(pages.every((page) => boxCount(page) > 0));
    if (first === 1) assert.equal(pages.length, 2);
    else assert.ok(logos[1] > 1 && pages.length - logos[1] > 1);
    const raw = extract(t, pdf, '-raw');
    if (raw === undefined) return;
    const sheets = raw.split('\f').map(normalized).filter(Boolean);
    assert.equal(sheets.length, pages.length);
    const expected = (s, n) => normalized(s.title + ' ' + s.text.replace(/^De .+$/mu, '$& ' + n + ' ch')
      + ' TOTAL DA CARGA — ' + n + (n === 1 ? ' chapa' : ' chapas'));
    assert.equal(sheets.slice(0, logos[1]).join(' '), expected(a, first));
    assert.equal(sheets.slice(logos[1]).join(' '), expected(b, second));
  });
}

test('no other pairing, reversal or conflicting loading date is permitted', async () => {
  for (const [first, second] of [['Paris', 'Logística'], ['Negrais', 'Braga'], ['Logística', 'Negrais']]) {
    const a = section(first, 15, 1);
    await assert.rejects(toPDF(a.title, a.text, section(second, 16, 1)), RangeError);
  }
  const a = section('Negrais', 15, 1);
  const b = section('Logística', 16, 1);
  for (const text of [' ', b.text.replace('15/12/2026', '16/12/2026')]) {
    await assert.rejects(toPDF(a.title, a.text, { ...b, text }), /mesma data de carga/u);
  }
});

test('a trailing total never occupies a page alone, including after a wrapped line', async t => {
  for (const n of [27,28,29,30,31,32]) {
    const doc = section('Coimbra',20,n);
    const pdf = await toPDF(doc.title, doc.text + ' pedra'.repeat(n % 2 ? 40 : 0));
    const pages = await pageStreams(pdf);
    assert.ok(pages.every(page => boxCount(page) > 0));
    const raw = extract(t, pdf, '-raw');
    if (raw === undefined) return;
    assert.equal(raw.match(/TOTAL DA CARGA/gu).length,1);
    assert.ok(raw.split('\f').filter(s => s.trim()).at(-1).includes('TESTE 20-' + n));
  }
});
