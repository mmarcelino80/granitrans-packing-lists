import test from 'node:test';
import assert from 'node:assert/strict';
import { organizeGuides, documentLanguage, desktopReviewIssue, WAREHOUSES } from './logistics.mjs';

const material = {
  quantity: '2', unit: 'Chapas', description: 'Quartzo Éclat 12 mm', commercialName: 'Quartzo Éclat',
  thickness: '12 mm', finish: 'Polido', reference: 'QA', destination: null, client: null, notes: 'STOCK', issues: [],
};
function guide(unloadingWarehouse, lines = [material]) {
  return {
    id: unloadingWarehouse, name: unloadingWarehouse + '.pdf',
    loadingWarehouse: 'Braga', unloadingWarehouse, loadingDate: '2026-11-26',
    pages: [{ page: 1, lines, issues: [], totals: [] }], issues: [], totals: [],
  };
}
test('recognizes official warehouses and derives document language from physical unloading', () => {
  assert.equal(WAREHOUSES.length, 11);
  for (const stop of WAREHOUSES) {
    assert.equal(documentLanguage(stop), ['Paris', 'Thionville', 'Valence'].includes(stop) ? 'pt-fr' : stop === 'Santiago' ? 'es' : 'pt');
  }
  const { results } = organizeGuides([
    guide('Negrais', [material, { ...material, destination: 'Paris', notes: 'ENCOMENDA + ESCOVAR' }]),
    guide('Santiago'), guide('Paris'),
  ]);
  assert.equal(results.length, 3);
  assert.match(results[0].text, /Para Negrais:[\s\S]*Para Paris:[\s\S]*ENCOMENDA; ESCOVAR/);
  assert.match(results[1].title, /Descarga en Santiago/);
  assert.match(results[1].text, /2 ch Quartzo Éclat/);
  assert.match(results[2].title, /Descarga em Paris \/ Déchargement à Paris/);
});
test('uses discharge fallback only when destination was not explicitly uncertain', () => {
  const { results, blocked } = organizeGuides([
    guide('Negrais', [{ ...material, destination: 'Loulé' }, material, { ...material, destination: 'Logística' }]),
    guide(''),
  ]);
  assert.deepEqual(results[0].rows.map((row) => row.destination), ['Loulé', 'Negrais', 'Logística']);
  assert.equal(blocked.length, 1);
  assert.deepEqual(results[0].warnings, []);
});

test('French route retains separate results and warning scope for each discharge', () => {
  const route = ['Paris', 'Valence'];
  const { results, blocked } = organizeGuides([
    guide('Paris', [{ ...material, quantity: null, issues: [{ field: 'quantity', detail: 'Quantidade ilegível.' }] }]),
    guide('Valence'),
  ], { mobile: true, route });
  assert.deepEqual(blocked, []);
  assert.deepEqual(results.map(({ unloading }) => unloading), route);
  assert.match(results[0].warnings.join('\n'), /Quantidade ilegível/);
  assert.deepEqual(results[1].warnings, []);
  assert.match(results[1].text, /primeira descarga em Paris/);
});
test('groups identical editions across lot identifiers and keeps finishes and customers separate', () => {
  const { results: [result] } = organizeGuides([guide('Braga', [
    { ...material, lot: 1 }, { ...material, lot: 2 },
    { ...material, quantity: '8', unit: 'cavaletes', description: 'de ferro', client: '2230', notes: 'ENCOSTO' },
    { ...material, finish: 'Mate' },
  ])]);
  assert.match(result.text, /4 ch Quartzo/);
  assert.match(result.text, /8 cavaletes de ferro \(cliente 2230; ENCOSTO\)/);
  assert.match(result.text, /2 ch Quartzo/);
});

test('one discharge keeps loading sites and final destinations separate across guides', () => {
  const load = (id, loadingWarehouse, destination) => ({
    ...guide('Negrais', [{ ...material, destination, notes: 'STOCK; Lote ' + id }]),
    loadingWarehouse, id,
  });
  const { results: [result] } = organizeGuides([
    load('A1', 'Penafiel', null), load('B1', 'Coimbra', null),
    load('A2', 'PENAFIEL', 'Braga'), load('A3', 'Penafiel', 'Negrais'),
  ]);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.title, 'PACKING LIST - Descarga em Negrais');
  assert.equal(result.text, [
    'Data de carga: 26/11/2026', '', 'De PENAFIEL', '',
    'Para Negrais:', '4 ch Quartzo Éclat 12 mm (STOCK)', '',
    'Para Braga:', '2 ch Quartzo Éclat 12 mm (STOCK)', '',
    'De COIMBRA', '', 'Para Negrais:', '2 ch Quartzo Éclat 12 mm (STOCK)', '',
  ].join('\n'));
  assert.equal(desktopReviewIssue(result.text, result.originCount), '');
  assert.ok(desktopReviewIssue(result.text.replace('De COIMBRA', ''), result.originCount));
});

test('missing or disputed Local de Carga requires a correction in each guide before approval', () => {
  const first = { ...guide('Negrais'), id: 'a', loadingWarehouse: null };
  const second = { ...guide('Negrais'), id: 'b', issues: [{ field: 'loadingWarehouse', detail: 'Ilegível' }] };
  const { results: [result] } = organizeGuides([first, second]);
  assert.equal(result.originCount, 2);
  assert.doesNotMatch(result.text, /BRAGA|4 ch/);
  const corrected = result.text.replace('[Local de carga por confirmar]', 'LOULÉ');
  assert.ok(desktopReviewIssue(corrected, result.originCount));
  assert.equal(desktopReviewIssue(corrected.replace('[Local de carga por confirmar]', 'BRAGA'), result.originCount), '');
  const issue = { field: 'unloadingWarehouse', detail: 'Descarga ambígua' };
  assert.equal(organizeGuides([{ ...second, issues: [issue] }]).blocked.length, 1);
});

test('a doubtful final customer cannot be approved by acknowledging warnings alone', () => {
  const { results: [result] } = organizeGuides([guide('Paris', [{
    ...material, notes: 'CLIENTE FINAL', issues: [{ field: 'client', detail: 'Nome ambíguo' }],
  }])]);
  assert.ok(desktopReviewIssue(result.text, result.originCount));
  assert.match(result.text, /Date de chargement:.*\n\nDe BRAGA\n\nPara Paris \/ Pour Paris:/);
  assert.equal(desktopReviewIssue(result.text.replace('[Cliente final por confirmar]', 'CLIENT FINAL TEST'), 1), '');
});

test('desktop accepts factory transfers, repairs and empty notes but retains real uncertainty', () => {
  const result = organizeGuides([guide('Logística', [
    { ...material, destination: 'Braga' }, { ...material, notes: null },
    { ...material, destination: 'LOGISTICA', notes: 'RISCADA' },
  ])]).results[0];
  assert.deepEqual(result.warnings, []);
  assert.match(result.text, /Para Logística:[\s\S]*RISCADA/u);
  assert.match(result.text, /Para Braga:/u);
  const issue = { field: 'destination', detail: 'Destino ilegível.' };
  const failed = organizeGuides([guide('Logística', [{ ...material, issues: [issue] }])]).results[0];
  assert.equal(failed.warnings.length, 1);
  assert.match(failed.text, /Destino por confirmar/u);
});
