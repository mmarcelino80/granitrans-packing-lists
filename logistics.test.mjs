import test from 'node:test';
import assert from 'node:assert/strict';
import {
  desktopGuideSuffix, desktopLoadingDate, desktopPDFExport, desktopPDFPlans, desktopReviewIssue,
  documentLanguage, organizeGuides, validGuideNumber, WAREHOUSES,
} from './logistics.mjs';

const material = {
  quantity: '2', unit: 'Chapas', description: 'Quartzo Éclat 12 mm', commercialName: 'Quartzo Éclat',
  thickness: '12 mm', finish: 'Polido', reference: 'QA', destination: null, client: null, notes: 'STOCK', issues: [],
};
function guide(unloadingWarehouse, lines = [material]) {
  return {
    id: unloadingWarehouse, name: unloadingWarehouse + '.pdf',
    // Independent discharges are different official guides.
    guideNumber: unloadingWarehouse === 'Negrais' ? '0003' : 'TEST/' + (unloadingWarehouse || 'pending'),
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
    loadingWarehouse, id, guideNumber: id,
  });
  const { results: [result] } = organizeGuides([
    load('A1', 'Penafiel', null), load('B1', 'Coimbra', null),
    load('A2', 'PENAFIEL', 'Braga'), load('A3', 'Penafiel', 'Negrais'),
  ]);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.rows.map((row) => row.guideNumber), ['A1', 'B1', 'A2', 'A3']);
  assert.deepEqual(result.origins, [
    { name: 'Penafiel', guideNumbers: ['A1', 'A2', 'A3'] },
    { name: 'Coimbra', guideNumbers: ['B1'] },
  ]);
  assert.equal(result.title, 'PACKING LIST - Descarga em Negrais');
  assert.equal(result.text, [
    'Data de carga: 26/11/2026', '', 'De PENAFIEL (Guias A1, A2, A3)', '',
    'Para Negrais:', '4 ch Quartzo Éclat 12 mm (STOCK)', '',
    'Para Braga:', '2 ch Quartzo Éclat 12 mm (STOCK)', '',
    'De COIMBRA (Guia B1)', '', 'Para Negrais:', '2 ch Quartzo Éclat 12 mm (STOCK)', '',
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
  assert.match(result.text, /Date de chargement:.*\n\nDe BRAGA \(Guia \/ Bon TEST\/Paris\)\n\nPara Paris \/ Pour Paris:/);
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

test('guide references retain their exact spelling, first-seen order and unique origin membership', () => {
  const first = 'GT sA / 00042-1';
  const second = 'A  001.042/26';
  for (const [site, one, many] of [
    ['Negrais', 'Guia', 'Guias'], ['Santiago', 'Guía', 'Guías'], ['Paris', 'Guia / Bon', 'Guias / Bons'],
  ]) {
    const docs = [first, second, first].map((guideNumber, i) => ({
      ...guide(site, [material, material]), id: String(3 - i), guideNumber,
    }));
    const single = organizeGuides(docs.slice(0, 1)).results[0];
    assert.ok(single.text.includes('De BRAGA (' + one + ' ' + first + ')'));
    const combined = organizeGuides(docs).results[0];
    assert.deepEqual(combined.origins, [{ name: 'Braga', guideNumbers: [first, second] }]);
    assert.ok(combined.text.includes('De BRAGA (' + many + ' ' + first + ', ' + second + ')'));
    assert.match(combined.text, /12 ch Quartzo Éclat/);
    assert.equal(desktopReviewIssue(combined.text, 1), '');
    assert.ok(desktopReviewIssue(single.text.replace(' ' + first, ''), 1));
    assert.ok(desktopReviewIssue(single.text.replace(' (' + one + ' ' + first + ')', ''), 1));
  }
  assert.equal(desktopGuideSuffix(['0003', '0003', '0012'], 'pt'), '(Guias 0003, 0012)');
  assert.equal(desktopGuideSuffix(['0003', '0003'], 'es'), '(Guía 0003)');
});

test('a disputed or missing guide number stays unresolved beside a known number until corrected', () => {
  for (const value of [null, undefined, 23, '', '  ', '—', '0?42', 'A\nB', '00\uFFFD', 'A\u2028B']) {
    assert.equal(validGuideNumber(value), false);
  }
  const incomplete = { ...guide('Negrais'), id: 'b', name: 'exemplo-099.png', guideNumber: null };
  const disputed = { ...guide('Negrais'), id: 'c', name: 'exemplo-100.png', guideNumber: '0004' };
  disputed.pages[0].issues = [{ field: 'guideNumber', detail: 'Leitura duvidosa.' }];
  const [result, other] = organizeGuides([guide('Negrais'), incomplete, disputed, guide('Braga')]).results;
  assert.deepEqual(result.rows.map((row) => row.guideNumber), ['0003', null, null]);
  assert.match(result.text, /De BRAGA \(Guias 0003, \[Guia por confirmar\]\)/u);
  assert.doesNotMatch(result.text, /099|100|0004/u);
  assert.ok(result.warnings.some((warning) => warning.includes(incomplete.name)));
  assert.ok(result.warnings.some((warning) => warning.includes(disputed.name)));
  assert.ok(desktopReviewIssue(result.text, result.originCount));
  assert.equal(desktopReviewIssue(result.text.replace('[Guia por confirmar]', 'TESTE-06'), result.originCount), '');
  assert.deepEqual(other.warnings, []);
});

test('placeholder text from a source or a manual edit is never a confirmed guide number', () => {
  for (const guideNumber of [
    'N/A', 'n.d.', 'null', 'undefined', '[Guia por confirmar]',
    'ilegível', 'desconhecido', 'sem  número', '  EM FALTA ', 'não identificado', 'Nao disponivel', 'por confirmar',
    'N / A', 'ausente', 'não disponível', 'não indicado', 'nao legivel', 'não consta', 'não aplicável',
  ]) {
    assert.equal(validGuideNumber(guideNumber), false, guideNumber);
    const result = organizeGuides([{ ...guide('Negrais'), guideNumber }]).results[0];
    assert.equal(result.rows[0].guideNumber, null);
    assert.match(result.text, /Guia \[Guia por confirmar\]/u);
    assert.ok(desktopReviewIssue(result.text.replace('[Guia por confirmar]', guideNumber), 1));
  }
  for (const identifier of ['GT', '0000123', 'GT sA / 00042-1', 'A  001.042/26', 'N/A-02']) {
    assert.equal(validGuideNumber(identifier), true, identifier);
  }
});

test('only an unambiguous real date can be used without manual confirmation', () => {
  const known = guide('Negrais');
  for (const missing of [
    { loadingDate: null }, { loadingDate: '2026-02-29' }, { loadingDate: '2026-11-27' },
    { loadingDate: '0000-01-01' }, { issues: [{ field: 'loadingDate', detail: 'Data ambígua.' }] },
  ]) {
    const docs = [known, { ...known, ...missing, id: 'b', guideNumber: '0004' }];
    const result = organizeGuides(docs, { date: '2026-01-01', desktopDate: '2026-04-31' }).results[0];
    assert.equal(result.loadingDate, '');
    assert.match(result.text, /^Data de carga: \[Data por confirmar\]/u);
    assert.ok(result.warnings.length);
    assert.ok(desktopReviewIssue(result.text, 1));
    const correction = organizeGuides(docs, { desktopDate: '2028-02-29' }).results[0];
    assert.equal(correction.loadingDate, '2028-02-29');
    assert.match(correction.text, /^Data de carga: 29\/02\/2028/u);
    assert.ok(correction.warnings.length);
    assert.equal(desktopReviewIssue(correction.text, 1), '');
  }
  const result = organizeGuides([known], { desktopDate: '2026-01-01' }).results[0];
  assert.equal(result.loadingDate, '2026-11-26');
  for (const date of ['31/02/2026', '00/12/2026', '15/13/2026', '15/2/2026', '99', '15/12/2026: 01/01/2027']) {
    assert.ok(desktopReviewIssue(result.text.replace('26/11/2026', date), 1));
  }
  assert.equal(desktopLoadingDate(result.text + 'Fecha de carga: 02/01/2027'), '');
  assert.equal(desktopLoadingDate(result.text + 'Nota\u2028Data de carga: 26/11/2026'), '');
  assert.equal(desktopLoadingDate(result.text.replace('26/11/2026', '29/02/2028')), '2028-02-29');
});

test('only Negrais and Logística share a PDF, with Negrais first regardless of selection order', () => {
  const N = 'Negrais';
  const L = 'Logística';
  const B = 'Braga';
  for (const [sites, expected] of [
    [[N], [[N]]], [[L], [[L]]], [[N, L], [[N, L]]],
    [[N, B], [[N], [B]]], [[L, B], [[L], [B]]],
    [[L, B, N], [[N, L], [B]]],
    [[N, L, 'Santiago', 'Paris'], [[N, L], ['Santiago'], ['Paris']]],
    [['Paris', 'Thionville', 'Valence'], [['Paris'], ['Thionville'], ['Valence']]],
    [[B, 'Penafiel', 'Coimbra'], [[B], ['Penafiel'], ['Coimbra']]],
  ]) {
    const documents = sites.map((site) => guide(site, [{ ...material, destination: L }]));
    const { results } = organizeGuides(documents);
    assert.deepEqual(results.map((result) => result.unloading), sites);
    const plans = desktopPDFPlans(results);
    assert.deepEqual(plans.map((plan) => plan.results.map((result) => result.unloading)), expected);
    for (const plan of plans) {
      const { ready, fileName } = desktopPDFExport(plan, ({ text }) => ({ text, approved: true }));
      const names = plan.results.map((result) => result.unloading);
      assert.equal(ready, true);
      const preposition = names[0] === 'Santiago' ? 'en' : 'em';
      assert.equal(fileName, '20261126 - PACKING LIST - Descarga ' + preposition + ' ' + names.join(' e ') + '.pdf');
    }
  }
});

test('joint export needs both current approvals and identical dates from the edited text', () => {
  const { results } = organizeGuides(['Logística', 'Negrais', 'Paris'].map((site) => guide(site)));
  const [joint, separate] = desktopPDFPlans(results);
  const drafts = new Map(results.map((result) => [result, { approved: true, text: result.text }]));
  const output = (plan) => desktopPDFExport(plan, (result) => drafts.get(result));
  for (const result of joint.results) {
    const draft = drafts.get(result);
    draft.approved = false;
    assert.equal(output(joint).ready, false);
    assert.equal(output(separate).ready, true);
    draft.text = draft.text.replace('26/11/2026', '15/12/2026');
    draft.approved = true;
    if (result === joint.results[0]) {
      assert.equal(output(joint).ready, false);
      assert.match(output(joint).issue, /mesma data/u);
    }
  }
  assert.deepEqual(output(joint), {
    ready: true, issue: '', fileName: '20261215 - PACKING LIST - Descarga em Negrais e Logística.pdf',
  });
  const other = drafts.get(separate.results[0]);
  other.text = other.text.replace('26/11/2026', '31/04/2026');
  assert.equal(output(separate).ready, false);
  assert.equal(output(joint).ready, true);
  assert.equal(output({ results: [results[0], results[2]] }).ready, false);
});

test('different source dates block the pair until the correction is approved, regardless of the global date', () => {
  const { results } = organizeGuides([
    guide('Negrais'), { ...guide('Logística'), loadingDate: '2026-11-27' }, guide('Santiago'),
  ], { desktopDate: '2026-12-15' });
  const [joint, separate] = desktopPDFPlans(results);
  const drafts = new Map(results.map((result) => [result, { approved: true, text: result.text }]));
  const output = (plan) => desktopPDFExport(plan, (result) => drafts.get(result));
  assert.equal(output(joint).ready, false);
  assert.match(output(joint).issue, /mesma data/u);
  const corrected = drafts.get(results[1]);
  corrected.approved = false;
  corrected.text = corrected.text.replace('27/11/2026', '26/11/2026');
  assert.equal(output(joint).ready, false);
  assert.equal(output(separate).fileName, '20261126 - PACKING LIST - Descarga en Santiago.pdf');
  corrected.approved = true;
  assert.equal(output(joint).fileName, '20261126 - PACKING LIST - Descarga em Negrais e Logística.pdf');
});

test('mobile retains its route, date input and original TXT with no guide-number requirement', () => {
  const source = { ...guide('Paris'), loadingDate: null, guideNumber: null };
  const options = { mobile: true, route: ['Paris'], date: '2026-11-26', desktopDate: '2026-12-15' };
  const mobile = organizeGuides([source], options).results[0];
  assert.equal(mobile.loadingDate, options.date);
  assert.deepEqual(mobile.warnings, []);
  assert.equal(Object.hasOwn(mobile.rows[0], 'guideNumber'), false);
  assert.doesNotMatch(mobile.text, /Guia|Bon |15\/12\/2026/u);
  assert.equal(mobile.text, organizeGuides([guide('Paris')], options).results[0].text);
});
