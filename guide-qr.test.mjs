import assert from 'node:assert/strict';
import test from 'node:test';
import {fiscalGuide,reconcileQR} from './guide-qr.mjs';
import {organizeGuides} from './logistics.mjs';
import {syntheticGuide} from './tests/fixtures/desktop-v032.mjs';

const id='ABC9-X.02/00058';
const fiscal='A:999999990*B:999999990*C:PT*D:GT*E:N*F:20260228*G:GT '+id+'*H:TEST-00058';
test('only normal fiscal GT payloads are interpreted, no navigation',()=>{
  assert.equal(fiscalGuide(fiscal),id);
  for (const bad of ['https://example.test',fiscal+'*G:GT '+id,fiscal.replace('D:GT','D:FT'),
    fiscal.replace('E:N','E:A'),fiscal.replace('0228','0230'),fiscal.replace(id,'https://example.test')])
    assert.equal(fiscalGuide(bad),null);
});
test('preserve the original reading, warn and never join conflicting numbers',()=>{
  const doc={...syntheticGuide(),guideNumber:'AC9-X.02/00058'};
  assert.equal(reconcileQR(doc,[]),doc);
  const fixed=reconcileQR(doc,[id,id]);
  assert.equal(fixed.guideNumber,id);
  assert.notEqual(fixed.printedReading,id);
  assert.ok(organizeGuides([fixed]).results[0].warnings.some(w=>w.includes('QR')));
  assert.equal(reconcileQR(doc,[id,'ABC9/1']).guideNumber,null);
  assert.equal(reconcileQR(doc,['ABC9-X.02/00057']).guideNumber,null);
});
test('truncated loading and page subtotals reconcile only with compatible evidence',()=>{
  const sheet=(i,loadingWarehouse)=> {
    const d=syntheticGuide();
    const t={quantity:String(i),unit:'ch',destination:null};
    d.pages[0].lines=d.pages[0].lines.slice(0,i);
    d.pages[0].totals=[{...t,scope:'page'}];
    return {...d,id:String(i),loadingWarehouse,totals:[{...t,scope:'document'}]};
  };
  const a=sheet(1,'LOGISTICA E PRODUC'),b=sheet(2,'Logística e Produção');
  a.issues=[{field:'loadingWarehouse',reason:'ambiguous',detail:'Cortado'}];
  const r=organizeGuides([a,b]).results[0];
  assert.equal(r.sheets[0].loadingWarehouse,'Logística');
  assert.equal(r.rows.length,3);
  assert.ok(!r.warnings.some(w=>/total impresso|carga por confirmar/i.test(w)));
  assert.ok(organizeGuides([a,sheet(2,'Negrais')]).results[0].incomplete);
  b.totals[0].quantity='8';
  assert.ok(organizeGuides([a,b]).results[0].warnings.some(w=>/total impresso/i.test(w)));
});
