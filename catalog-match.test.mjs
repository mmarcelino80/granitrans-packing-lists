import test from 'node:test';
import assert from 'node:assert/strict';
import { indexCatalogNames, matchCatalogArticle, normalizeEditedArticle } from './catalog-match.mjs';
import { desktopReviewIssue, organizeGuides } from './logistics.mjs';
import { syntheticGuide } from './tests/fixtures/desktop-v032.mjs';

const code = '00X-001';
const official = 'MARCA SOL FICTÍCIO 12mm MATE';
const reading = 'MARCA SOI FICTÍCIO 12 mm MATE';
const article = (extra = {}) => ({
  articleCode: code, description: reading, commercialName: 'MARCA SOI FICTÍCIO',
  quantity: '1', unit: 'ch', thickness: '12 mm', finish: 'MATE', reference: null,
  client: null, destination: null, notes: null, issues: [], ...extra,
});
const catalog = new Map([[code, 'Chapa ' + official]]);
function guide(lines) {
  const document = syntheticGuide();
  document.pages[0].lines = lines;
  document.totals = [];
  return document;
}
const organize = (lines, entries = catalog) => organizeGuides([guide(lines)], { catalog: entries }).results[0];

test('one opaque exact lookup, preserving case, punctuation, length, spaces and leading zeros', () => {
  for (const articleCode of ['000012', 'Z', 'aB2 003/xy', '0'.repeat(28)]) {
    const calls = [];
    const lookup = { get(key) { calls.push(key); return key === articleCode ? official : null; } };
    const row = matchCatalogArticle(article({ articleCode }), lookup);
    assert.deepEqual(calls, [articleCode]);
    assert.equal(row.articleCode, articleCode);
    assert.equal(row.catalogMatch, 'corrected');
  }
  for (const [actual, other] of [['0', 'O'], ['1', 'I'], ['1', 'L'], ['5', 'S'], ['8', 'B'], ['2', 'Z'],
    ['EXA', 'exa'], ['002', '2'], ['A 7', 'A7'], [' 7', '7']]) {
    const row = article({ articleCode: actual });
    assert.equal(matchCatalogArticle(row, new Map([[other, official]])), row);
  }
});

test('unknown, absent and unreadable codes retain the previous reading and need no code entry', () => {
  for (const articleCode of [null, undefined, ' ', '', '0?1', '0\uFFFD1', '0\n1', '0\u20281', 1]) {
    const row = article({ articleCode });
    assert.equal(matchCatalogArticle(row, { get: assert.fail }), row);
  }
  const source = guide([article({ articleCode: null }), article({ articleCode: 'UNLISTED' }), article()]);
  const baseline = organizeGuides([source]);
  assert.deepEqual(organizeGuides([source], { catalog: new Map([[code, '  ']]) }), baseline);
  assert.deepEqual(baseline.results[0].warnings, []);
  assert.equal(desktopReviewIssue(baseline.results[0].text, 1), '');
  for (const scope of [source, source.pages[0], source.pages[0].lines[2]]) {
    scope.issues = [{ field: 'articleCode', reason: 'ambiguous', detail: 'Código incerto.' }];
    assert.deepEqual(organizeGuides([source], { catalog }), organizeGuides([source]));
    scope.issues = [];
  }
});

test('desktop adopts a coherent canonical name and corrects one model letter before grouping', () => {
  const entries = indexCatalogNames(new Map([...catalog, ['SEG-9', official]]));
  const source = guide([
    article({ quantity: '2' }),
    article({ quantity: '4', articleCode: 'SEG-9', description: 'marca sol ficticio 12 MM mate',
      commercialName: 'marca sol ficticio' }),
  ]);
  const snapshot = structuredClone(source);
  const { results: [result] } = organizeGuides([source, { ...source }], { catalog: entries });
  assert.deepEqual(source, snapshot);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.materials.length, 1);
  assert.equal(result.materials[0].line, '6 ch ' + official + ' (STOCK)');
  assert.equal(result.materials[0].commercialName, 'MARCA SOL FICTÍCIO');
  assert.deepEqual(result.materials[0].sources.map((row) => row.catalogMatch), ['corrected', 'matched']);
  assert.deepEqual(result.materials[0].sources.map((row) => row.original), snapshot.pages[0].lines);
  assert.doesNotMatch(result.text, /00X-001|SEG-9| SOI /u);
});

test('a different valid catalogue name vetoes an apparent typo without scanning on each lookup', () => {
  const entries = new Map([...catalog, ['00X-00I', 'CHAPAS marca soi ficticio 12MM mate']]);
  assert.equal(indexCatalogNames(entries), entries);
  entries.values = assert.fail;
  for (const row of organize([article(), article()], entries).rows) {
    assert.equal(row.catalogMatch, 'conflict');
    assert.equal(row.description, reading);
  }
  const replacement = indexCatalogNames(new Map(catalog));
  assert.equal(matchCatalogArticle(article(), replacement).catalogMatch, 'corrected');
  assert.equal(matchCatalogArticle(article(), entries).catalogMatch, 'conflict');
});

test('a brand-only field and punctuation around attributes preserve decimal commercial references', () => {
  const designation = 'MARCA SOL FICTÍCIO 12mm, MATE 001,2';
  const row = article({ commercialName: 'MARCA', description: designation.replace('SOL', 'SOI'), reference: '001,2' });
  const entries = new Map([[code, designation]]);
  assert.equal(organize([row], entries).materials[0].line, '1 ch ' + designation + ' (STOCK)');
  assert.equal(matchCatalogArticle({ ...row, reference: '001' }, entries).catalogMatch, 'conflict');
});

test('a tile sold by area stays an area sale and a catalogue does not fill a missing physical unit', () => {
  const source = article({ unit: 'm²', quantity: '5,25', description: 'Ladrilho ' + reading });
  const result = organize([source], new Map([[code, 'Ladrilho ' + official]]));
  assert.deepEqual(result.warnings, []);
  assert.equal(result.materials[0].line, '5,25 m² Ladrilho ' + official + ' (STOCK)');
  const uncertain = organize([article({ unit: null })]);
  assert.match(uncertain.text, /\[Unidade por confirmar\]/u);
  assert.equal(uncertain.rows[0].catalogMatch, 'conflict');
});

test('a different article, attribute, brand, code or ambiguous spelling retains the guide for review', () => {
  for (const [description, value] of [
    ['GRANITO CINZENTO', 'MÁRMORE BRANCO'],
    ['MARCB SOL FICTÍCIO 12mm MATE', official],
    ['MARCA SOL FICTÍCIO 13mm MATE', official],
    ['MARCA SOL FICTÍCIO 12mm MATA', official],
    ['MARCA POLIDO DEMO 002', 'MARCA POLIDA DEMO 002'],
    ['MARCA PEDRA AZUL 002', 'MARCA PEDRA AZUL 003'],
    ['MARCA PEDRA AZUL 310x150', 'MARCA PEDRA AZUL 310x151'],
    ['MARCA [ABC] TESTE 002', 'MARCA [ABD] TESTE 002'],
    ['MARCA ABC-01 TESTE 002', 'MARCA ABD-01 TESTE 002'],
    ['MARCA SOI FICTÍCIA 12mm MATE', official],
    ['MARCA SOI FICTÍCIO', 'MARCA SOL FICTÍCIO'],
    [reading, 'Caixa ' + official], [reading, '2 Chapas ' + official],
    [reading, '<script>texto</script>'], [reading, '=1+2'],
  ]) {
    const source = article({ description, commercialName: null, thickness: null, finish: null });
    const result = organize([source], new Map([[code, value]]));
    assert.equal(result.rows[0].description, description);
    assert.equal(result.rows[0].catalogMatch, 'conflict');
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /p\. 1 — linha 1 — Divergência entre a guia e o catálogo/u);
    assert.ok(!result.warnings[0].includes(value));
    assert.ok(!result.warnings[0].includes(code));
    assert.ok(!result.text.includes(code));
    assert.equal(desktopReviewIssue(result.text.replace(description, 'CONFERIDO'), 1), '');
  }
});

test('separate technical fields and unresolved readings can veto a superficially valid substitution', () => {
  for (const extra of [
    { commercialName: 'MODELO DIFERENTE' }, { thickness: '20mm' }, { finish: 'POLIDO' },
    { reference: 'SOI' }, { reference: '[B02]' }, { unit: 'Palete' },
    { issues: [{ field: 'description', reason: 'ambiguous', detail: 'Material por conferir.' }] },
  ]) {
    const row = matchCatalogArticle(article(extra), catalog);
    assert.equal(row.catalogMatch, 'conflict');
    assert.equal(row.description, reading);
    assert.ok(row.issues.some((issue) => issue.field === 'catalog'));
  }
});

test('routing, count, order, clients, printed area, damage and handling instructions survive the lookup', () => {
  const row = article({
    unit: null, quantity: '2', description: '2 CHAPAS ' + reading + ' Destino: LYON Cliente 90000 ENCOMENDA'
      + ' ESCOVAR ANTES DE ENVIAR Quant: 5,02 Lote: EX-001',
    notes: 'CLIENTE FINAL ENSAIO; RISCADA; PARA REPARAR; NÃO EMPILHAR; Pedido de reparação EX-A',
    reference: 'EX-A',
  });
  const result = organize([row]);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.rows[0].area, '5,02');
  assert.equal(result.rows[0].reference, 'EX-A');
  assert.equal(result.rows[0].original, row);
  assert.match(result.text, /Data de carga: 11\/12\/2026[\s\S]+De BATALHA \(Guia DEMO-PT\/000016\)[\s\S]+Para Lyon:/u);
  assert.equal(result.materials[0].line, '2 ch ' + official
    + ' (cliente 90000; CLIENTE FINAL ENSAIO; ENCOMENDA; ESCOVAR ANTES DE ENVIAR; RISCADA; PARA REPARAR; NÃO EMPILHAR; Pedido de reparação EX-A)');
});

test('same official product keeps separate clients, operations, order references and final stops', () => {
  const rows = [
    article(), article({ client: 'DEMO' }), article({ notes: 'PARA RESINAR' }),
    article({ notes: 'PARA REPARAR' }), article({ destination: 'Braga' }),
    article({ reference: 'EX-1', notes: 'Encomenda; Ordem EX-1' }),
    article({ reference: 'EX-2', notes: 'Encomenda; Ordem EX-2' }),
  ];
  const result = organize(rows);
  assert.equal(result.materials.length, rows.length);
  assert.deepEqual(result.warnings, []);
  assert.ok(result.materials.every((item) => item.catalogMatch === 'corrected'));
});

test('the 16-slab regression still yields six lines and identical totals after catalogue reconciliation', () => {
  const document = syntheticGuide();
  const { results: [baseline] } = organizeGuides([document]);
  const entries = new Map();
  for (const [i, line] of document.pages[0].lines.entries()) {
    line.articleCode = 'ART-DEMO-' + i;
    entries.set(line.articleCode, line.description.split('\n')[0]);
  }
  const typo = document.pages[0].lines[7];
  typo.description = typo.description.replace('ALVORADA', 'ALVONADA');
  const { results: [result] } = organizeGuides([document], { catalog: indexCatalogNames(entries) });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.rows[7].catalogMatch, 'corrected');
  assert.equal(result.rows.length, 16);
  assert.equal(result.materials.length, 6);
  assert.equal(result.text, baseline.text);
});

test('the mobile path never reads the local desktop catalogue', () => {
  const doc = { ...guide([article()]), unloadingWarehouse: 'Paris' };
  const options = { mobile: true, route: ['Paris'] };
  assert.deepEqual(organizeGuides([doc], { ...options, catalog: { get: assert.fail } }), organizeGuides([doc], options));
});

test('reverse lookup keeps opaque codes optional and confirms one exact article without changing the source', () => {
  const unknown = article({ articleCode: null, description: official, commercialName: 'MARCA SOL FICTÍCIO',
    notes: 'ENCOMENDA; ESCOVAR', client: 'DEMO' });
  const doc = guide([unknown, unknown]);
  const entries = indexCatalogNames(new Map([['000X', official], ['00Y', 'Caixa ' + official]]));
  const result = organizeGuides([doc], { catalog: entries }).results[0];
  assert.deepEqual(result.rows[0].codeSuggestions, ['000X']);
  assert.equal(result.rows[0].articleCode, null);
  assert.match(result.text, /cliente DEMO; ENCOMENDA; ESCOVAR/);
  const overrides = new Map([[doc.id, { articleCodes: { '1:1': '000X', '1:2': '00Y' } }]]);
  const next = organizeGuides([doc], { catalog: entries, overrides }).results[0];
  assert.equal(next.rows[0].articleCode, '000X');
  assert.equal(next.rows[1].articleCode, null);
  assert.equal(next.text, result.text);
  assert.equal(unknown.articleCode, null);
  const changed = organizeGuides([doc], { catalog: new Map([['000X', 'OUTRO']]), overrides }).results[0];
  assert.equal(changed.rows[0].articleCode, null);
  assert.equal(changed.text, result.text);
});

test('same-name suggestions never choose automatically or overrule a conflicting attribute', () => {
  const entries = indexCatalogNames(new Map([[code, 'Chapa ' + official], ['000Y', 'CH ' + official], ['000Z', official + ' 023']]));
  const unknown = article({ articleCode: null, description: official, commercialName: 'MARCA' });
  const candidate = organize([unknown], entries).rows[0];
  assert.deepEqual(candidate.codeSuggestions, [code, '000Y']);
  assert.equal(candidate.articleCode, null);
  for (const change of [{ thickness: '13mm' }, { finish: 'MATA' }, { reference: '025' },
    { description: reading }, { commercialName: 'OUTRA MARCA' }, { unit: 'palete' }]) {
    const row = organize([{ ...unknown, ...change }], entries).rows[0];
    assert.equal(row.codeSuggestions, undefined);
    assert.equal(row.articleCode, null);
  }
});

const demoLine = (description, extra={}) => ({ quantity:'1', unit:'ch', description, issues:[], ...extra });

test('same official product across several sheets, inputs and duplicate files retains full provenance', () => {
  const name = 'GRANITO SERRA DE TESTE polida 006 (2 FACES)';
  const entries = new Map([['D-004', 'Chapa ' + name], ['D-005', 'Chapa ' + name.replace('FACES','faces')]]);
  const automatic = demoLine('Chapa ' + name, { articleCode:'D-004', commercialName:'SERRA DE TESTE',
    reference:'006', finish:'polida', notes:'STOCK' });
  const handwritten = demoLine('Serra de Teste POLIDA, 006 — 2 faces (STOCK)', { quantity:'2', unit:'CHS' });
  const line = (n, quantity) => demoLine('DEMO ' + n, { quantity:String(quantity), client:'T' + n, notes:'ENCOMENDA' });
  const photo = (n, lines) => ({
    ...guide(lines), id:'photo-' + n, name:'photo-' + n + '.jpeg', loadingDate:'2026-01-03',
    manual:n === 2, manualConfirmed:n === 2, loadingWarehouse:n === 3 ? 'Negrais' : 'Logística',
    unloadingWarehouse:'Mealhada', guideNumber:n === 3 ? 'FIC/007' : 'FIC/003',
    pages:[{ page:1, printedPage:n === 3 ? 1 : n, printedPageCount:n === 3 ? 1 : 2, lines, totals:[], issues:[] }],
  });
  const first = photo(1, [line(1,12), line(2,10), line(3,7), line(4,4), automatic]);
  const second = photo(2, [handwritten, line(5,9), line(6,7), line(7,6), line(8,4), line(9,3),
    demoLine('de DEMO de Encosto 003', {quantity:'2'})]);
  const third = photo(3, [line(1,1), line(2,1), line(3,3), line(4,5)]);
  const docs = [second, first, third, structuredClone(second)];
  const snapshot = structuredClone(docs);
  const {results:[result]} = organizeGuides(docs, {catalog:indexCatalogNames(entries)});
  assert.deepEqual(docs, snapshot);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.unloading, 'Coimbra');
  assert.equal(result.rows.length, 16);
  assert.equal(result.materials.length, 15);
  assert.deepEqual(result.sheets.map(s => s.pageCount), [1,1,1]);
  assert.deepEqual(result.origins.map(s => s.guideNumbers), [['FIC/003'],['FIC/007']]);
  const sum = rows => rows.reduce((a,b) => a + Number(b.quantity), 0);
  assert.equal(sum(result.materials), 77);
  assert.deepEqual(result.origins.map(origin => sum(result.materials.filter(r => r.loadingLabel === origin.name))), [67,10]);
  assert.deepEqual(result.sheets.map(s => sum(result.rows.filter(r => r.guideId === s.id))), [34,33,10]);
  assert.equal(result.materials[10].line, '2 ch DEMO DE ENCOSTO 003');
  const pair = result.materials[4];
  assert.equal(pair.line, '3 ch ' + name + ' (STOCK)');
  assert.deepEqual(pair.sources.map(s => [s.guideId,s.guideNumber,s.fileName,s.printedPage,s.lineNumber,s.quantity,s.manual]), [
    ['photo-1','FIC/003','photo-1.jpeg',1,5,'1',false], ['photo-2','FIC/003','photo-2.jpeg',2,1,'2',true],
  ]);
  assert.equal(pair.sources[0].original, automatic);
  assert.equal(pair.sources[1].original, handwritten);
  assert.equal(pair.sources[1].articleCode, undefined);
  assert.equal(pair.sources[1].catalogCode, undefined);
  assert.deepEqual(pair.sources[1].codeSuggestions, ['D-004','D-005']);
});

test('indexed family inference requires a complete compatible model and discriminating reference', () => {
  for (const family of ['GRANITO','MÁRMORE','QUARTZ','Neolith','TEXTA']) {
    const official = family + ' FICTÍCIO polida 004';
    const catalog = new Map([['A-00','Chapa de ' + official]]);
    const [material] = organize([demoLine('  Ficticio  POLIDA, 004'), demoLine(official)], catalog).materials;
    assert.equal(material.quantity,'2');
    assert.equal(material.description,official);
    assert.equal(material.sources[0].catalogCode, 'A-00');
    assert.equal(material.sources[0].articleCode, undefined);
    for (const value of ['FICTÍCIO polida 003','polida 004','Ficticio polida','FICTICIO escovada 004',
      'FICTÍCIO polida 004 (2 FACES)', 'FICTICIO polida 004,1']) {
      const row = organize([demoLine(value)], catalog).rows[0];
      assert.equal(row.description,value);
      assert.equal(row.catalogMatch,undefined);
    }
  }
});

test('shared shorthand for distinct materials stays unresolved unless a compatible code is selected', () => {
  const name = 'Exemplo polida 003';
  const entries = new Map([['X','Chapa GRANITO ' + name], ['Y','Chapa MÁRMORE '+name], ['Z','Caixa '+name]]);
  const doc = guide([demoLine(name),demoLine(name,{articleCode:'X'}),demoLine(name,{articleCode:'Y'})]);
  const result = organizeGuides([doc], {catalog:entries}).results[0];
  assert.equal(result.materials.length,3);
  assert.equal(result.rows[0].description,name);
  assert.deepEqual(result.rows[0].codeSuggestions,['X','Y']);
  assert.equal(organize([demoLine(name),demoLine(name)],entries).materials.length,2);
  assert.equal(result.rows[0].articleCode,undefined);
  const overrides = new Map([[doc.id,{articleCodes:{'1:1':'Y'}}]]);
  const next = organizeGuides([doc], {catalog:entries,overrides}).results[0];
  assert.equal(next.materials.length,2);
  assert.equal(next.materials[0].quantity,'2');
  assert.equal(next.materials[0].description,'MÁRMORE ' + name);
  assert.equal(next.rows[0].articleCode,'Y');
  assert.equal(doc.pages[0].lines[0].articleCode,undefined);
});

test('a folded product cannot bridge differing finishes, faces, references, orders, clients or repairs', () => {
  const name = 'DEMO polida 003';
  const variants = [name, 'DEMO polida 002','DEMO polida 004','DEMO escovada 003', name+' (2 FACES)',name+' (1 FACE)',
    'DEMO polida 003,1', 'DEMO polida 003-1'];
  const catalog = new Map(variants.map((v,i) => ['A-'+i, 'Chapa GRANITO '+v]));
  const rows = [...variants.map(v => demoLine(v)), ...['(cliente 01; ENCOMENDA 007)','(cliente 01; ENCOMENDA 008)',
    '(cliente 02; ENCOMENDA 007)','(PARA REPARAR)','(RISCADA)'].map(t => demoLine(name+' '+t)),
    demoLine(name,{articleCode:'A-1'}),demoLine(name,{articleCode:'A-0',finish:'bruta'}),
    demoLine(name,{thickness:'7mm'}),demoLine(name,{reference:'998'})];
  const result = organize(rows, catalog);
  assert.equal(result.materials.length,rows.length);
  assert.equal(result.rows.filter(r => r.catalogMatch === 'conflict').length,2);
  assert.match(result.materials[8].line,/cliente 01; ENCOMENDA; 007/);
});

test('normalizing an edited article changes only a certain commercial name, never the entered comments', () => {
  const name = 'GRANITO DEMO polida 003 (2 FACES)';
  const entries = new Map([['01','Chapa ' + name]]);
  const raw = 'Demo Polida 003—2 faces';
  const apply = description => normalizeEditedArticle(demoLine(description), entries);
  for (const suffix of ['', ' (STOCK)', ' (cliente ABC; ENCOMENDA 001; NÃO EMPILHAR)']) {
    assert.equal(apply(raw+suffix), name+suffix);
  }
  assert.equal(apply('Chapa de DEMO de Encosto 003'), 'DEMO DE ENCOSTO 003');
  for (const other of [raw + ' não enviar', raw+' (nota livre)', 'DEMO Polida 003', 'DEMO polida 003 (1 FACE)',
    'DEMO polida 003 (2 FACES) ESCOVAR', 'DEMO polida 003 (2 FACES) 5,0 m²', '3 CHAPAS '+raw]) {
    assert.equal(apply(other),other);
  }
  entries.set('02','Chapa MÁRMORE DEMO polida 003 (2 FACES)');
  indexCatalogNames(entries);
  assert.equal(apply(raw),raw);
});

test('a short model after Chapa de requires catalogue support and cannot erase a legitimate De', () => {
  const name = 'Luz polida 002';
  const entries = new Map([['A', 'Chapa GRANITO '+name]]);
  const row = demoLine('Chapa De '+name);
  assert.equal(organize([row],entries).rows[0].description, 'GRANITO '+name);
  assert.equal(organize([{...row,commercialName:'De Luz'}],entries).rows[0].description, 'De '+name);
  const two = new Map([...entries,['B', 'Chapa De '+name]]);
  assert.equal(organize([row],two).rows[0].description, 'De '+name);
  assert.equal(organize([demoLine('De '+name)],entries).rows[0].description, 'De '+name);
});
