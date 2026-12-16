import test from 'node:test';
import assert from 'node:assert/strict';
import {
  organizeGuides, desktopReviewIssue, documentLanguage, desktopPDFPlans, desktopPDFExport,
} from './logistics.mjs';
import { DESKTOP_WAREHOUSE_NAMES, warehouse } from './worker/warehouses.mjs';
import { syntheticGuide } from './tests/fixtures/desktop-v032.mjs';

const stone = (extra = {}) => ({
  quantity: '1', unit: null, description: 'Chapa Pedra Azul polida 002', notes: null,
  client: null, destination: null, issues: [], ...extra,
});
function guide(lines, props = {}) {
  const doc = syntheticGuide();
  doc.pages[0].lines = lines;
  return { ...doc, totals: [], ...props };
}
function result(...rows) {
  return organizeGuides([guide(rows)]).results[0];
}

test('16 separate slabs give six lines, four stops and exact totals, without manual edits', () => {
  const doc = syntheticGuide();
  const copy = structuredClone(doc);
  const { results, blocked } = organizeGuides([doc, { ...doc, name: 'cópia.pdf' }]);
  assert.deepEqual(blocked, []);
  assert.equal(results.length, 1);
  const [r] = results;
  assert.deepEqual(doc, copy);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.text, [
    'Data de carga: 11/12/2026', '', 'De BATALHA (Guia DEMO-PT/000016)', '',
    'Para Coimbra:',
    '5 ch GRANITO SERRA DE ENSAIO polida 002 (cliente 90001; ENCOMENDA)',
    '1 ch MARCA LUZ DO SUL 12mm SILK (cliente 90004; ENCOMENDA)', '',
    'Para Braga:',
    '2 ch GRANITO AZUL DEMO Acetinado Couro 002 (cliente 90002; ENCOMENDA)', '',
    'Para Lyon:',
    '2 ch MODELO ALVORADA GT polida 002 (cliente 90003; ENCOMENDA; ESCOVAR ANTES DE ENVIAR)', '',
    'Para Negrais:',
    '1 ch MODELO ALVORADA GT polida 002 (STOCK)',
    '5 ch GRANITO NEGRO DE TESTE Anticato Pele 002 (STOCK; FRANÇA)', '',
  ].join('\n'));
  assert.equal(r.rows.length, 16);
  assert.equal(r.materials.length, 6);
  assert.equal(r.materials.reduce((sum, item) => sum + Number(item.quantity), 0), 16);
  const sources = r.materials.flatMap((m) => m.sources).sort((a, b) => a.lineNumber - b.lineNumber);
  assert.deepEqual(sources.map((s) => s.original), doc.pages[0].lines);
  assert.ok(sources.every((s) => s.page === 1 && s.guideId === doc.id));
  assert.equal(desktopReviewIssue(r.text, r.originCount), '');
  assert.equal(desktopPDFExport(desktopPDFPlans(results)[0], () => ({ text: r.text, approved: true })).fileName,
    '20261211 - PACKING LIST - Descarga em Negrais.pdf');
  const wrong = structuredClone(doc);
  for (const total of wrong.totals) total.quantity = '31';
  const alerts = organizeGuides([wrong]).results[0].warnings;
  assert.equal(alerts.length, 2);
  assert.match(alerts.join(' '), /31 ch na guia, 16 na leitura/);
  assert.match(alerts.join(' '), /31 m² na guia, 49,36 na leitura/);
});

test('one exact warehouse registry accepts only the approved aliases and punctuation', () => {
  assert.deepEqual(DESKTOP_WAREHOUSE_NAMES, [
    'Logística', 'Negrais', 'Braga', 'Penafiel', 'Batalha', 'Coimbra', 'Loulé', 'Santiago',
    'Paris', 'Thionville', 'Valence / Lyon',
  ]);
  assert.equal(warehouse(' LOuLE. '), 'Loulé');
  assert.equal(warehouse(' ( LOGISTICA ) '), 'Logística');
  for (const name of ['LYON', 'Valence', 'Valence  /  Lyon', 'Lyon-Valence']) {
    assert.equal(warehouse(name), 'Valence');
    assert.equal(documentLanguage(name), 'pt-fr');
  }
  for (const name of ['Lyonnais', 'Lyom', 'França', 'Paris Este', 'Santiago de Compostela',
    'TRANSF. ARMAZEM PT>LOGISTICA', 'Logistica?', 'Paris/Braga', 'Rua de Coimbra']) {
    assert.equal(warehouse(name), undefined);
    assert.equal(organizeGuides([guide([stone()], { unloadingWarehouse: name })]).blocked.length, 1);
  }
});

test('mixed aliases share one identity across unloading, loading, destination and printed totals', () => {
  const docs = ['Lyon', 'Valence'].map((name, i) => guide([stone({ destination: name })], {
    id: 'TEST' + i, guideNumber: 'DEMO-' + i, unloadingWarehouse: name, loadingWarehouse: name,
    totals: [{ scope: 'destination', destination: i ? 'Lyon' : 'Valence', unit: 'ch', quantity: '1' }],
  }));
  const single = organizeGuides([docs[0]]).results[0];
  assert.match(single.title, /Descarga em Lyon \/ Déchargement à Lyon$/);
  assert.match(single.text, /De LYON \(Guia \/ Bon DEMO-0\)/);
  assert.match(single.text, /Para Lyon \/ Pour Lyon:/);
  const { results } = organizeGuides(docs);
  assert.equal(results.length, 1);
  const [r] = results;
  assert.deepEqual(r.warnings, []);
  assert.match(r.title, /Descarga em Valence \/ Lyon \/ Déchargement à Valence \/ Lyon$/);
  assert.match(r.text, /De VALENCE \/ LYON \(Guias \/ Bons DEMO-0, DEMO-1\)/);
  assert.match(r.text, /Para Valence \/ Lyon \/ Pour Valence \/ Lyon:\n-2 ch /);
  const output = desktopPDFExport({ results }, ({ text }) => ({ text, approved: true }));
  assert.equal(output.fileName, '20261211 - PACKING LIST - Descarga em Valence - Lyon.pdf');
  assert.equal(r.materials.length, 1);
  assert.equal(r.materials[0].sources.length, 2);
});

test('labelled destinations can appear inside a designation or after an observation', () => {
  for (const [label, expected] of [
    ['Destino: COIMBRA', 'Coimbra'], ['Destino final: PENAFIEL', 'Penafiel'],
    ['Destination: LYON', 'Lyon'], ['Para: SANTIAGO', 'Santiago'],
    ['Destino - Logistica.', 'Logística'], ['Destino/LOULE', 'Loulé'], ['Destino.BRAGA', 'Braga'],
  ]) {
    const r = result(stone({ description: 'Chapa Pedra Azul\n' + label + ' / CLIENTE 91000 — COMANDE' }));
    assert.deepEqual(r.warnings, [], label);
    assert.ok(r.text.includes('Para ' + expected + ':'), r.text);
    assert.match(r.text, /cliente 91000; ENCOMENDA/u);
    assert.doesNotMatch(r.text, /Destino|Destination|Para:|por confirmar/u);
  }
  const r = result(stone({ notes: 'OBS: RISCADA / Destination: LYON' }),
    stone({ notes: 'Cliente 91000; Destino: Valence' }));
  assert.match(r.text, /Para Valence \/ Lyon:/);
  assert.match(r.text, /RISCADA/);
  assert.match(r.text, /cliente 91000/);
});

test('France never selects a warehouse or a document language', () => {
  for (const row of [
    stone({ destination: 'França' }),
    stone({ description: 'CH Quartzo\nDestino: FRANCA', issues: [{ field: 'destination', reason: 'ambiguous', detail: 'França não é armazém.' }] }),
    stone({ notes: 'Destino: França', destination: 'FRANÇA' }),
  ]) {
    const r = result(row);
    assert.deepEqual(r.warnings, []);
    assert.match(r.text, /Para Negrais:\n1 ch .* \(STOCK; FRANÇA\)/u);
    assert.doesNotMatch(r.text, /Para França|[Pp]our |Date de /u);
    assert.equal(r.text.match(/FRANÇA/gu).length, 1);
  }
  const withSite = result(stone({ notes: 'Destino: França', destination: 'Lyon' }));
  assert.match(withSite.text, /Para Lyon:\n1 ch .*\(STOCK; FRANÇA\)/);
  for (const field of ['França / Lyon', 'Lyon - França', 'Destino: LYON, França']) {
    const both = result(stone({ destination: field }));
    assert.match(both.text, /Para Lyon:\n1 ch .*\(STOCK; FRANÇA\)/);
    assert.deepEqual(both.warnings, []);
  }
  const onward = result(stone({ destination: 'LOGÍSTICA', notes: 'Destino final: Braga' }));
  assert.match(onward.text, /Para Braga:/);
  assert.deepEqual(onward.warnings, []);
});

test('real ambiguity survives normalisation and identifies its guide, page and material line', () => {
  for (const row of [
    stone({ destination: 'Armazém da rua de Paris' }), stone({ destination: 'Lyon?', notes: 'Destino: Valence' }),
    stone({ notes: 'Destino: Coimbra / Braga' }), stone({ notes: 'Destino: Paris Norte' }),
    stone({ notes: 'Destino: Braga, Coimbra' }), stone({ destination: 'Braga-Norte' }),
    stone({ destination: 'Braga', notes: 'Destination: Lyon' }),
    stone({ issues: [{ field: 'destination', reason: 'illegible', detail: 'Destino ilegível.' }] }),
  ]) {
    const r = result(stone(), row);
    assert.match(r.text, /Destino por confirmar/);
    assert.ok(desktopReviewIssue(r.text, r.originCount));
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0], /Guia demonstrativa 016\.pdf: p\. 1 — linha 2/);
  }
  const r = result(stone({ description: 'Chapa Modelo PARIS 002', reference: 'VALENCE', client: 'Braga' }));
  assert.match(r.text, /Para Negrais:/);
  assert.doesNotMatch(r.text, /Para (Braga|Paris|Valence)/);
  const uncertain = result(stone({ issues: [
    { field: 'unit', reason: 'missing', detail: 'Unidade em falta.' },
    { field: 'client', reason: 'illegible', detail: 'Cliente ilegível.' },
  ] }));
  assert.equal(uncertain.warnings.length, 1);
  assert.match(uncertain.text, /1 ch .*\[Cliente por confirmar\]/);
  assert.doesNotMatch(uncertain.text, /STOCK/u);
});

test('mobile retains its historical route and does not inherit desktop rules', () => {
  const doc = guide([stone({ description: 'Chapa modelo\nDestino: França' })], { unloadingWarehouse: 'Paris' });
  const mobile = organizeGuides([doc], { mobile: true, route: ['Paris'] }).results[0];
  assert.ok(mobile.warnings.length);
  assert.doesNotMatch(mobile.text, /STOCK|Guia DEMO/u);
  assert.equal(organizeGuides([{ ...doc, unloadingWarehouse: 'Lyon' }], {
    mobile: true, route: ['Valence'],
  }).blocked.length, 1);
});

test('only an unambiguous routing can replace an absent field or a factory transfer point', () => {
  const absent = result(stone({ issues: [{ field: 'destination', reason: 'missing', detail: 'Sem destino indicado.' }] }));
  assert.deepEqual(absent.warnings, []);
  assert.match(absent.text, /Para Negrais:/);
  const two = result(stone({ notes: 'Destino: Logística; Destino: Braga' }));
  assert.match(two.warnings[0], /Destinos contraditórios/);
  const onward = result(stone({ notes: 'Destino: Logística; Destino final: Braga' }));
  assert.deepEqual(onward.warnings, []);
  assert.match(onward.text, /Para Braga:/);
  const disputed = guide([stone({ destination: 'Braga?' })], {
    totals: [{ scope: 'destination', destination: 'Negrais', quantity: '1', unit: 'ch' }],
  });
  assert.match(organizeGuides([disputed]).results[0].warnings.join(' '), /Total impresso por confirmar/);
  assert.match(result(stone({ description: 'Chapa de encosto PEDRA ROSA 002' })).text, /1 ch de encosto PEDRA ROSA 002/);
});

test('the approved locality resolves loading, discharge, destination, routing labels and totals locally', () => {
  const unknown = (field) => ({ field, reason: 'ambiguous', detail: 'Mealhada não consta da lista oficial de armazéns.' });
  const doc = guide([
    stone({ destination: 'Mealhada', issues: [unknown('destination')] }),
    stone({ notes: 'Destino final: MEALHADA' }),
    stone(),
  ], {
    loadingWarehouse: 'mealhada', unloadingWarehouse: ' MEALHADA ', issues: [unknown('loadingWarehouse')],
    totals: [{ scope: 'destination', destination: 'MEALHADA', unit: 'ch', quantity: '3' }],
  });
  doc.pages[0].issues = [{ ...unknown('unloadingWarehouse'),
    detail: 'A localidade MEALHADA não corresponde a um armazém permitido.' }];
  const original = structuredClone(doc);
  const { results: [r], blocked } = organizeGuides([doc]);
  assert.deepEqual(blocked, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.incomplete, false);
  assert.equal(r.title, 'PACKING LIST - Descarga em Coimbra');
  assert.match(r.text, /De COIMBRA .*[\s\S]+Para Coimbra:\n3 ch Pedra Azul/u);
  assert.ok(r.rows.every((row) => row.destination === 'Coimbra' && row.loadingWarehouse === 'Coimbra'));
  assert.equal(r.rows[0].original.destination, 'Mealhada');
  assert.deepEqual(doc, original);
  assert.equal(warehouse('Rua de Mealhada'), undefined);
  assert.equal(warehouse('Mealhada Norte'), undefined);
  assert.equal(organizeGuides([doc], { mobile: true, route: ['Paris'] }).results.length, 0);
});

test('unreadable fields and real conflicts remain visible until explicitly resolved', () => {
  for (const [reason, detail] of [
    ['illegible', 'Mealhada pouco legível.'], ['conflicting', 'Mealhada não consta da lista.'],
    ['ambiguous', 'Mealhada não consta da lista, mas também está indicada Braga.'],
    ['ambiguous', 'Mealhada ou outra localidade?'],
  ]) {
    const doc = guide([stone({ destination: 'Braga', notes: 'Destino: Mealhada; PARA REPARAR' })], {
      unloadingWarehouse: 'Mealhada', issues: [{ field: 'unloadingWarehouse', reason, detail }],
    });
    const first = organizeGuides([doc]).results[0];
    assert.equal(first.incomplete, true);
    assert.ok(first.warnings.some((message) => message.includes(detail)));
    assert.match(first.text, /PARA REPARAR/);
    const overrides = new Map([[doc.id, { unloadingWarehouse: 'Coimbra' }]]);
    const unresolved = organizeGuides([doc], { overrides }).results[0];
    assert.equal(unresolved.incomplete, true);
    assert.match(unresolved.text, /Destino por confirmar/);
    overrides.get(doc.id).destinations = { '1:1': 'Braga' };
    const accepted = organizeGuides([doc], { overrides }).results[0];
    assert.equal(accepted.incomplete, false);
    assert.deepEqual(accepted.warnings, []);
    assert.match(accepted.text, /Para Braga:\n1 ch .*PARA REPARAR/);
  }
});

test('incomplete warehouse fields keep all rows visible, then regroup from the same raw results', () => {
  const doc = guide([
    stone({ description: 'Folha de teste', unit: null, articleCode: null }),
    stone({ destination: '??', client: 'DEMO', notes: 'ENCOMENDA; ESCOVAR' }),
  ], {
    loadingWarehouse: null, unloadingWarehouse: 'Exterior', loadingDate: null, guideNumber: null,
    issues: [{ field: 'loadingWarehouse', detail: 'Origem ambígua.' }, { field: 'reference', detail: 'Rever referência.' }],
  });
  const other = guide([stone()], { id: 'outra', unloadingWarehouse: 'Braga' });
  const snapshot = structuredClone(doc);
  const first = organizeGuides([doc, other]);
  assert.equal(first.results.length, 2);
  const [pending] = first.results;
  assert.equal(pending.rows.length, 2);
  assert.equal(pending.sheets[0].needsReview, true);
  assert.match(pending.text, /\[Unidade por confirmar\] Folha de teste/);
  assert.match(pending.text, /Pedra Azul .*cliente DEMO; ENCOMENDA; ESCOVAR/);
  const approved = ({ text }) => ({ text, approved: true });
  assert.equal(desktopPDFExport({ results: [pending] }, approved).ready, false);
  const overrides = new Map([[doc.id, {
    loadingWarehouse: 'Coimbra', unloadingWarehouse: 'Braga', destinations: { '1:2': 'Valence / Lyon' },
  }]]);
  const corrections = new Map([[doc.id, 'EX-0001']]);
  const next = organizeGuides([doc, other], { overrides, corrections, desktopDate: '2027-01-03' });
  assert.deepEqual(next.blocked, []);
  assert.equal(next.results.length, 1);
  assert.equal(next.results[0].rows.length, 3);
  assert.match(next.results[0].text, /De COIMBRA \(Guia EX-0001\)[\s\S]*Para Braga:[\s\S]*Para Valence \/ Lyon:/);
  assert.ok(next.results[0].warnings.some((message) => message.includes('Rever referência.')));
  assert.ok(!next.results[0].warnings.some((message) => message.includes('Origem ambígua.')));
  assert.equal(desktopPDFExport(next, approved).ready, false);
  assert.deepEqual(doc, snapshot);
  assert.deepEqual(organizeGuides([doc, other]), first);
});

function photo(id, page, count = 2) {
  const doc = guide([stone(), stone()], {
    id, name: id + '.jpg', guideNumber: 'EX/0001',
    totals: [{ scope: 'document', unit: 'ch', quantity: '4' }],
  });
  Object.assign(doc.pages[0], {
    printedPage: page, printedPageCount: count, totals: [{ scope: 'page', unit: 'ch', quantity: '2' }],
  });
  return doc;
}

test('repeated articles and complementary sheets survive byte deduplication and reconcile once', () => {
  const first = photo('A', 1);
  const second = photo('B', 2);
  const other = { ...photo('C', 1, 1), guideNumber: 'EX/0002', totals: [] };
  const doc = organizeGuides([second, other, first, { ...second, name: 'copy.jpg' }]).results[0];
  assert.deepEqual(doc.warnings, []);
  assert.equal(doc.incomplete, false);
  assert.deepEqual(doc.sheets.map((sheet) => sheet.id), ['A', 'C', 'B']);
  assert.deepEqual(doc.rows.map((row) => row.guideId), ['A', 'A', 'C', 'C', 'B', 'B']);
  assert.match(doc.text, /De BATALHA \(Guias EX\/0001, EX\/0002\)/);
  assert.match(doc.text, /6 ch Pedra Azul/);
  assert.equal(doc.materials[0].sources.length, 6);
  second.pages[0].totals[0].quantity = '9';
  const warning = organizeGuides([second, first]).results[0].warnings;
  assert.equal(warning.length, 1);
  assert.match(warning[0], /B\.jpg: p\. 1 .*9 ch na guia, 2 na leitura/);
});

test('missing, repeated and inconsistent printed sheets block export but never hide successful pages', () => {
  const first = photo('A', 1);
  for (const docs of [
    [first], [first, photo('B', 1)], [first, photo('C', 2, 3)], [photo('X', 1, null), photo('Y', 3, null)],
  ]) {
    const { results: [result] } = organizeGuides(docs);
    assert.equal(result.incomplete, true);
    assert.ok(result.sheets.every((sheet) => sheet.needsReview));
    assert.equal(result.rows.length, docs.length * 2);
    assert.ok(result.warnings.some((text) => /folhas/iu.test(text)));
    assert.equal(desktopPDFExport({ results: [result] }, ({ text }) => ({ text, approved: true })).ready, false);
  }
});

test('manual recovery can associate a complementary sheet by number, origin, unloading and printed position', () => {
  const first = photo('A', 1);
  const entered = { ...photo('B', null, null), manual: true, manualConfirmed: false, guideNumber: null };
  const docs = [entered, first];
  const options = { corrections: new Map([['B', first.guideNumber]]),
    overrides: new Map([['B', { sheetNumber: 2, sheetCount: 2 }]]) };
  assert.equal(organizeGuides(docs, options).results[0].incomplete, true);
  entered.manualConfirmed = true;
  const [r] = organizeGuides(docs, options).results;
  assert.equal(r.incomplete, false);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.rows.map((row) => row.manual), [false, false, true, true]);
  assert.deepEqual(r.origins[0].guideNumbers, [first.guideNumber]);
  assert.equal(desktopPDFExport({ results: [r] }, ({ text }) => ({ text, approved: true })).ready, true);
  entered.loadingWarehouse = 'Braga';
  assert.equal(organizeGuides(docs, options).results[0].incomplete, true);
});

test('invalid overrides cannot discard evidence, remove a gap or move an attachment', () => {
  const page = photo('D', 3, 3);
  const snapshot = structuredClone(page);
  const initial = organizeGuides([page]);
  assert.match(initial.results[0].warnings.join(' '), /Falta a folha 1/u);
  for (const invalid of [-1, 0, '...', 1.5, 1e99, NaN]) {
    const overrides = new Map([[page.id, {
      loadingWarehouse: 'Lugar', unloadingWarehouse: '??', destinations: { '1:1': 'Fora' },
      sheetNumber: invalid, sheetCount: invalid, articleCodes: { '1:1': 'INEXISTENTE' },
    }]]);
    assert.deepEqual(organizeGuides([page], { overrides }), initial);
    assert.deepEqual(page, snapshot);
  }
  const corrected = new Map([[page.id, { sheetNumber: 1, sheetCount: 1 }]]);
  const [result] = organizeGuides([page], { overrides: corrected }).results;
  assert.equal(result.incomplete, false);
  assert.deepEqual(result.rows, initial.results[0].rows);
  assert.deepEqual(organizeGuides([page]), initial);
});

test('manual records require explicit confirmation before approval', () => {
  const doc = { ...photo('M', 1, 1), totals: [], manual: true };
  const preliminary = organizeGuides([doc]);
  assert.equal(preliminary.results[0].incomplete, true);
  assert.match(preliminary.results[0].text, /2 ch Pedra Azul/);
  const confirmed = organizeGuides([{ ...doc, manualConfirmed: true }]);
  assert.equal(confirmed.results[0].incomplete, false);
  assert.equal(confirmed.results[0].text, preliminary.results[0].text);
});

test('a manually selected site supersedes repeated routing text without discarding customer or handling notes', () => {
  const doc = guide([
    stone({ destination: 'Paris?', notes: 'Destino: Paris?; ENCOMENDA; cliente DEMO' }),
    stone({ notes: 'Destino: Braga / Paris; RISCADA' }),
    stone({ notes: 'Destino: local de teste Cliente DEMO; PARA REPARAR' }),
  ]);
  const overrides = new Map([[doc.id, { destinations: { '1:1': 'Braga', '1:2': 'Braga', '1:3': 'Braga' } }]]);
  const [result] = organizeGuides([doc], { overrides }).results;
  assert.match(result.text, /Para Braga:/u);
  assert.doesNotMatch(result.text, /Paris/u);
  assert.match(result.text, /cliente DEMO; ENCOMENDA/u);
  assert.match(result.text, /RISCADA/u);
  assert.match(result.text, /PARA REPARAR/u);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /linha 3/u);
  assert.equal(result.rows[0].original.destination, 'Paris?');
});
