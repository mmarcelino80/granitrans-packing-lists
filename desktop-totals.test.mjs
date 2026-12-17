import test from 'node:test';
import assert from 'node:assert/strict';
import { readLoad, summarizeMovements, loadSummary, normalizeChanges } from './desktop-totals.mjs';
import { desktopReviewIssue } from './logistics.mjs';

const section = (name, n, rows) => 'De ' + name + ' (Guia 000' + n + ')\nPara Batalha:\n' + rows;
const load = (a,b) => 'Data de carga: 06/04/2026\n' + section('LOULÉ',1,a) + (b ? '\n' + section('BRAGA',2,b) : '');

test('one reconciliation path handles changes, insertion, deletion and moving a line to another origin', () => {
  const draft = load('15 ch Referência 004\n2 paletes','4 ch Lua');
  const edited = draft.replace('15 ch','17 ch').replace('2 paletes','3,50 m² Faixa') + '\n2 cavaletes';
  assert.equal(readLoad(draft).total, 'TOTAL DA CARGA — 19 chapas · 2 paletes');
  assert.equal(readLoad(edited).total, 'TOTAL DA CARGA — 21 chapas · 2 cavaletes · 3,50 m²');
  const moved = edited.replace('17 ch Referência 004\n','').replace('4 ch Lua','Para Lisboa:\n4 ch Lua').replace('Para Batalha:\nPara','Para') + '\n17 ch Referência 004';
  assert.deepEqual(readLoad(moved).origins.map(o => o.subtotal), ['3,50 m²','21 ch · 2 cavaletes']);
  assert.equal(readLoad(edited.replace('\n2 cavaletes','')).summary,'21 chapas · 3,50 m²');
});

test('supplemental areas, decimal precision, manual shorthand and backing slabs', () => {
  assert.equal(readLoad(load('1 ch DE ENCOSTO 004\n2 ch Alba (Área 3,40 m²)\n1 pal\n1 palete\n0,1 m² A\n0.2 m2 B')).summary,
    '3 chapas · 2 paletes · 0,30 m²');
  assert.equal(summarizeMovements([{quantity:'1',unit:'par'},{quantity:'2',unit:'pares'}]),'3 pares');
  assert.equal(summarizeMovements([{quantity:'1',unit:'ch',description:'Azul + 3 ch Teste'}]),'');
});

test('unsupported edits, negative or fractional counts, empty destinations and handwritten totals block export', () => {
  for (const row of ['1 ch Lua\nTOTAL DA CARGA — 1 chapa','Subtotal 2 ch','17','? ch Teste','-2 ch Teste',
    '0 ch Lua','2,5 ch Lua','2 qqq Teste','1 ch Lua + 2 paletes','1 ch Pedra\nPara Loulé:','1 ch Pedra\n17 ch TOTAL']) {
    assert.ok(readLoad(load(row)).issue, row);
    assert.ok(desktopReviewIssue(load(row),1),row);
  }
});

test('language of the printed material units is reversible without repeating a bilingual movement', () => {
  const es = load('1 ch Prueba\n2 palés\n1 caballete').replace('Data de carga','Fecha de carga');
  const fr = load('-1 ch Essai\n-1 palette\n-2 chevalets').replace('Data de carga','Data de carga / Date de chargement');
  assert.equal(readLoad(es).total,'TOTAL DE LA CARGA — 1 tabla · 2 palés · 1 caballete');
  assert.equal(readLoad(fr).total,'TOTAL DA CARGA / TOTAL DU CHARGEMENT — 1 chapa / tranche · 1 palete / palette · 2 cavaletes / chevalets');
  assert.equal(readLoad(fr).summary,'1 chapa · 1 palete · 2 cavaletes');
});

test('summaries separate pages, files and official numbers and flag pending or stale results', () => {
  const sheet = {loadingWarehouse:'Loulé',guideNumber:'00001',pageCount:1};
  const sheets = [sheet, {...sheet,pageCount:2}];
  const sample = readLoad(load('12 ch Exemplo'));
  assert.equal(loadSummary(sheets,[],sample),'1 guia · 3 folhas · 12 chapas');
  assert.match(loadSummary(sheets,[{type:'image/png'}],sample), /4 folhas · 12 chapas reconhecidas · 1 folha pendente/u);
  assert.match(loadSummary(sheets,[{type:'application/pdf'}],sample), /folhas por confirmar/u);
  assert.match(loadSummary([{pageCount:1}],[],sample), /guias por confirmar/u);
  assert.doesNotMatch(loadSummary(sheets,[],sample,{stale:true}), /12 chapas/u);
});

test('free edits preserve approved descriptions and never rewrite a movement prefix', () => {
  const text = load('2 ch Areia 003');
  assert.equal(normalizeChanges(text + '\n3 ch Areia 002',text,() => 'AREIA 002'), text + '\n3 ch AREIA 002');
});
