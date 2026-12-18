import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mobileList, mobileEmail} from './logistics.mjs';

const doc = (unloadingWarehouse, data={}) => ({
  id:unloadingWarehouse, name:'teste', loadingWarehouse:'Braga', unloadingWarehouse,
  loadingDate:'2026-12-18', issues:[], pages:[{page:1, issues:[], lines:[{
    quantity:'2', unit:'ch', description:'GRANITO polido', notes:'STOCK', issues:[],
  }]}], ...data,
});
test('a ordem dos toques prevalece sobre a ordem das imagens',()=>{
  const list=mobileList([doc('Paris'),doc('Thionville')],['Thionville','Paris'],'');
  assert.deepEqual(list.errors,[]);
  assert.equal(list.subject,'Packing List — 18/12/2026 — Thionville / Paris');
  assert.ok(list.text.indexOf('THIONVILLE') < list.text.indexOf('PARIS'));
  assert.match(list.text,/Bonjour/);
  assert.match(list.text,/poli\b/i);
  assert.match(list.text,/polido/);
});
test('Lyon e um destino livre selecionado',()=>{
  const result=mobileList([doc('LYON'),doc('nantes')],['Valence','Nantes'],'');
  assert.deepEqual(result.errors,[]);
  assert.match(result.text,/VALENCE/);
  assert.match(result.text,/NANTES/);
});
test('não substituir uma descarga desconhecida pelo destino livre',()=>{
  for (const stop of ['Negrais','', 'Paris']) {
    assert.ok(mobileList([doc(stop)],['Nantes'],'').errors.length);
  }
  assert.ok(mobileList([doc('Paris')],['Paris','Thionville'],'').errors.length);
});
test('datas incompatíveis e campos em falta bloqueiam aprovação',()=>{
  assert.ok(mobileList([doc('Paris')],['Paris'],'2026-12-17').errors.length);
  assert.ok(mobileList([doc('Paris',{loadingWarehouse:''})],['Paris'],'').errors.length);
});
test('texto aprovado no corpo sem alterar destinatário ou acrescentar anexos',()=>{
  const text='Évora & aço + 100% #1\nFrançais ?bcc=test';
  const link=new URL(mobileEmail('Rota & destino\r\nBcc: externo',text));
  assert.equal(link.pathname,'mralo@granitrans.pt');
  assert.deepEqual([...link.searchParams.keys()],['subject','body']);
  assert.doesNotMatch(link.searchParams.get('subject'),/[\r\n]/);
  assert.equal(link.searchParams.get('body'),text.replace('\n','\r\n'));
});
