import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_CSV_BYTES, parseCatalog } from './article-catalog.mjs';

const header = 'Cod.Codigo,Nome.0\n';
const parse = (input) => parseCatalog(new TextEncoder().encode(input));

test('Windows-1252, text keys, punctuation, numeric families and long designations', async () => {
  const longCode = '0'.repeat(27) + '8';
  const csv = Buffer.from(header + '0,Secção\n00001,Família \x80\nA/001.b-7,Órbita\n'
    + longCode + ',Órbita\n', 'latin1');
  const { articles } = await parseCatalog(csv);
  assert.deepEqual([...articles], [['0', 'Secção'], ['00001', 'Família €'],
    ['A/001.b-7', 'Órbita'], [longCode, 'Órbita']]);
});

test('UTF-8, BOM, whitespace, quoted delimiters, doubled quotes and multi-line names', async () => {
  for (const bom of ['', '\uFEFF']) {
    for (const sep of [',', ';']) {
      const csv = bom + ' \r\n "Cod.Codigo" ' + sep + ' Nome.0 \r\n\n  "00;x,7" ' + sep
        + ' "Ação, ensaio; ""áéí""\r\nsegunda linha" \r\n\t\n 003 ' + sep + ' Ç ☀ ';
      const { articles, summary } = await parse(csv);
      assert.deepEqual([...articles], [['00;x,7', 'Ação, ensaio; "áéí"\r\nsegunda linha'], ['003', 'Ç ☀']]);
      assert.equal(summary.total, 2);
    }
  }
});

test('summary counts distinct repeated keys, excludes all conflicting versions and keeps identical names', async () => {
  const { articles, summary } = await parse(header + '00A,F\n00A,F\n00A,F\n00a,F\na,X\na,Y\na,X\n,B\nq, \n,');
  assert.deepEqual([...articles], [['00A', 'F'], ['00a', 'F']]);
  assert.deepEqual(summary, { total: 10, valid: 2, ignored: 8, emptyNames: 2, duplicates: 2, conflicts: 1 });
  assert.equal((await parse(header)).articles.size, 0);
});

test('malformed structure, binary, invalid BOM, empty and oversized files fail with a fixed message', async () => {
  const invalid = { message: 'CSV inválido.' };
  for (const text of ['', '\n', 'x,y\n1,F', header + '1,"F', header + '1,"F"X',
    header + '1,F,x', header + '1', header + '1,\0F', header + '2,\uFFFD']) {
    await assert.rejects(parse(text), invalid);
  }
  await assert.rejects(parseCatalog(Buffer.concat([Buffer.from('\uFEFF' + header + '1,'), Buffer.from([255])])), invalid);
  await assert.rejects(parseCatalog(new Uint8Array(MAX_CSV_BYTES + 1)), invalid);
});

test('literal inch marks in unquoted ERP values do not open a new CSV field', async () => {
  const { articles } = await parse(header + '01,Amostra 3"\n02,Perfil 1" x 2"\n03,"Par ""X"""');
  assert.deepEqual([...articles.values()], ['Amostra 3"', 'Perfil 1" x 2"', 'Par "X"']);
});

test('markup, scripts and formulae stay plain strings', async () => {
  const names = ['=1+2', '<img src=x onerror=alert()>', 'javascript:throw 1', '@SUM(1)', '+42', '-1'];
  const { articles } = await parse(header + names.map((value, i) => i + ',' + value).join('\n'));
  assert.deepEqual([...articles.values()], names);
});

test('large artificial input, six blanks and indexed access after multiple parser batches', async (t) => {
  const rows = Array.from({ length: 10381 }, (_, i) => '00T' + i + ',' + (i < 6 ? '' : 'Amostra ' + i));
  const result = await parse(header + rows.join('\r\n'));
  assert.deepEqual(result.summary, { total: 10381, valid: 10375, ignored: 6, emptyNames: 6, duplicates: 0, conflicts: 0 });
  for (const n of [16, 100, 500]) {
    const start = performance.now();
    for (let i = 0; i < n; i++) assert.equal(result.articles.get('00T' + (10380 - i)), 'Amostra ' + (10380 - i));
    t.diagnostic(n + ' indexed lookups with assertions (ms): ' + (performance.now() - start).toFixed(3));
  }
});
