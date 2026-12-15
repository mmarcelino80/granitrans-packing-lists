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
