import test from 'node:test';
import assert from 'node:assert/strict';
import {organizeGuides} from './logistics.mjs';
import {WAREHOUSES,warehouse} from './worker/warehouses.mjs';
import {summarizeLow} from './trial-metrics.mjs';

function sheet(id,fields={},attributes={}) {
  const line = {quantity:'1',unit:'ch',description:'GRANITO TESTE polida 002',notes:'STOCK',issues:[],...attributes};
  return {id,name:id,guideNumber:'TEST-A/0009',loadingDate:'2026-03-01',loadingWarehouse:'Logística e Produção',
    unloadingWarehouse:'Mealhada',pages:[{page:1,lines:[line],issues:[],totals:[]}],totals:[],issues:[],...fields};
}
const result = (...docs) => organizeGuides(docs.values()).results[0];

test('complete aliases in all three roles, distinct physical sites', () => {
  assert.equal(WAREHOUSES.length,11);
  assert.equal(warehouse('LYON'),warehouse('Valence'));
  assert.notEqual(warehouse('Negrais'),warehouse('LOGISTICA'));
  for (const name of [' LOGÍSTICA  E produção','logistica E PRODUCAO','Logística','LOGISTICA','Logística E PRODUCAO','LOGISTICA E PRODUÇÃO']) {
    assert.equal(warehouse(name),'Logística');
    const r = result(sheet('a',{unloadingWarehouse:name,loadingWarehouse:name},{destination:name}));
    assert.equal(r.unloading,'Logística');
    assert.match(r.text,/De LOGÍSTICA/);
    assert.match(r.text,/Para Logística/);
  }
});
test('reconcile before grouping, never mutate sources or double count a repeated upload', () => {
  const a = sheet('a',{loadingDate:null});
  const b = sheet('b',{loadingWarehouse:null});
  const c = sheet('c',{unloadingWarehouse:null},{client:'90001',notes:'ENCOMENDA'});
  const d = sheet('d',{}, {notes:'ESCOVAR'});
  const r = result(a,b,c,b,d);
  assert.equal(r.unloading,'Coimbra');
  assert.equal(r.sheets.length,4);
  assert.equal(r.sheets[0].inherited.loadingDate.id,'b');
  assert.equal(r.sheets[1].inherited.loadingWarehouse.id,'a');
  assert.equal(r.sheets[2].inherited.unloadingWarehouse.id,'a');
  assert.equal(a.loadingDate,null);
  assert.equal(b.loadingWarehouse,null);
  assert.match(r.text,/2 ch GRANITO/);
  assert.match(r.text,/90001/);
  assert.match(r.text,/ESCOVAR/i);
  assert.equal(r.text.match(/^\d+ ch/gm).length,3);
});
test('conflicts prevent inheritance and retain movements, manual corrections restore it', () => {
  const docs = [sheet('a',{loadingDate:null}),sheet('b',{loadingWarehouse:'Braga'})];
  const r = result(...docs);
  assert.ok(r.incomplete && r.warnings.some(w=>w.includes('divergente')));
  assert.equal(r.rows.length,2);
  assert.ok(!r.sheets[0].inherited);
  assert.equal(organizeGuides(docs,{overrides:new Map([['b',{loadingWarehouse:'Logística'}]])}).results[0].loadingDate,'2026-03-01');
});
test('different series, prefixes, missing digits and disputes do not join', () => {
  for (const guideNumber of ['TEST-A/009','TEST-B/0009','0009','TEST-A/0009…',null]) {
    const r = result(sheet('a'),sheet('b',{guideNumber,loadingWarehouse:null}));
    assert.ok(r.incomplete && !r.sheets[1].inherited);
  }
  const r = result(sheet('a'),sheet('b',{loadingWarehouse:null,issues:[{field:'guideNumber',reason:'ambiguous',detail:'?'}]}));
  assert.ok(r.incomplete && !r.sheets[1].inherited);
});
test('low reports count reasoning only once and do not infer missing usage', () => {
  const r={photos:[{inputTokens:100,cachedTokens:10,outputTokens:20,reasoningTokens:12,outcome:'completed'}]};
  summarizeLow(r);
  assert.equal(r.totalTokens,120);
  assert.equal(r.nonReasoningTokens,8);
  assert.equal(r.estimatedUSD,0.0000191);
  r.photos.push({});
  summarizeLow(r);
  assert.equal(r.estimatedUSD,null);
});

test('same official number with incompatible discharges blocks both until reviewed', () => {
  const {results} = organizeGuides([sheet('a'),sheet('b',{unloadingWarehouse:'Paris'})]);
  assert.equal(results.length,2);
  assert.ok(results.every(r => r.incomplete && r.warnings.some(w => w.includes('divergente'))));
});

test('registry only issues resolve, real contradictions and unrelated concerns survive', () => {
  const a = sheet('a',{issues:[{field:'loadingWarehouse',reason:'ambiguous',detail:'Logística e Produção não consta da lista oficial.'}]});
  const b = sheet('b',{loadingWarehouse:null,issues:[{field:'loadingWarehouse',reason:'missing',detail:'Ausente'}]});
  assert.equal(result(a,b).warnings.length,0);
  assert.equal(a.issues.length,1);
  a.issues[0].detail = 'Logística ou Braga';
  assert.ok(result(a,b).incomplete);
  assert.ok(!result(a,b).sheets[1].inherited);
});
