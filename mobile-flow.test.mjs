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

const sheet = (lines, fields={}) => doc('Paris', {
  pages:[{page:1, issues:[], lines:lines.map(row => ({
    quantity:'1', unit:'ch', description:'GRANITO TESTE 002', issues:[], ...row,
  }))}], ...fields,
});

test('campos comerciais separados, espessura na designação e instruções nos dois idiomas', () => {
  const guide = sheet([
    {commercialName:'Pedra de Ferro', finish:'polida', reference:'R+01', thickness:'99 mm',
      client:'C-01', notes:'ENCOMENDA; ESCOVAR'},
    {description:'Pedra 006 [A+B] polida', finish:'polida', reference:'[A+B]', client:'C-02', notes:'STOCK'},
  ]);
  const {errors, text} = mobileList([guide], ['Paris'], '');
  assert.deepEqual(errors, []);
  assert.match(text, /GRANITO TESTE 002 Pedra de Ferro polida R\+01 \(cliente C-01; ENCOMENDA; ESCOVAR\)/);
  assert.match(text, /GRANIT TESTE 002 Pedra de Ferro polie R\+01 \(client C-01; COMMANDE; BROSSER\)/);
  assert.match(text, /006 \[A\+B\] polida \(cliente C-02; STOCK\)/);
  assert.doesNotMatch(text, /99 mm|polida polida/);
  assert.equal(guide.pages[0].lines[0].description, 'GRANITO TESTE 002');
});

test('unidades físicas e agrupamento de chapas de encosto com singular e plural', () => {
  const guide = sheet([
    {unit:'CHS',notes:'encosto'}, {unit:'ch',notes:'encosto'},
    {unit:'paletes',description:'de madeira'}, {unit:'cavalete',description:'de ferro',quantity:'2'},
    {unit:'un',description:'de plástico'}, {unit:'m2',quantity:'15,37'},
  ]);
  const pending = mobileList([guide], ['Paris'], '');
  assert.equal(pending.warnings.length, 1);
  assert.deepEqual(pending.errors, pending.warnings);
  const result = mobileList([guide], ['Paris'], '', true);
  assert.deepEqual(result.errors, []);
  assert.match(result.text, /2 Chapas GRANITO TESTE 002 \(ENCOSTO\)/);
  assert.match(result.text, /2 tranches GRANIT TESTE 002 \(CRÉDENCE\)/);
  assert.match(result.text, /1 Palete de madeira\n2 cavaletes de ferro\n1 unidade de plástico/);
  assert.match(result.text, /1 palette en bois\n2 chevalets en fer\n1 unité en plastique/);
  assert.doesNotMatch(result.text, /15,37|m²/);
});

test('validar totais por destino livre e preservar a ordem da rota', () => {
  const guide = sheet([{unit:'Chapas', destination:'nÎmes'}], {unloadingWarehouse:'nimes',
    totals:[{scope:'destination',unit:'ch',quantity:'1',destination:'NIMES'}]});
  const result = mobileList([doc('Lyon'),guide],['Nîmes','Valence'],'');
  assert.deepEqual(result.errors, []);
  assert.equal(result.subject, 'Packing List — 18/12/2026 — Nîmes / Valence / Lyon');
  assert.ok(result.text.indexOf('NÎMES') < result.text.indexOf('VALENCE / LYON'));
  assert.ok(mobileList([doc('Lyon')],['Lyon','Valence'],'',true).errors.length);
});

test('avisos de leitura e totais podem ser conferidos sem desbloquear erros críticos', () => {
  const guide = sheet([{issues:[{field:'notes',detail:'Observação pouco legível.'}]}], {
    totals:[{scope:'document',quantity:'3',unit:'Chapas'}],
  });
  const result = mobileList([guide],['Paris'],'');
  assert.equal(result.warnings.length, 2);
  assert.deepEqual(result.warnings, result.errors);
  assert.match(result.warnings.join(' '), /Impresso 3 Chapa, calculado 1 Chapa/);
  assert.match(result.warnings.join(' '), /linha 1 — Observação pouco legível/);
  assert.deepEqual(mobileList([guide],['Paris'],'',true).errors, []);
  for (const source of [
    sheet([{quantity:null}]), sheet([{quantity:'0'}]), sheet([{unit:null}]),
    sheet([{unit:'m²'}]), sheet([{description:' '}]), sheet([{destination:'Não confirmado'}]),
    sheet([{destination:null,issues:[{field:'destination',detail:'Ilegível.'}]}]),
    sheet([]), sheet([{}], {loadingWarehouse:null}), sheet([{}], {unloadingWarehouse:'Nantes'}),
  ]) assert.ok(mobileList([source],['Paris'],'',true).errors.length);
  assert.ok(mobileList([guide],['Paris','Thionville'],'',true).errors.length);
  assert.match(mobileList([sheet([{quantity:null}])],['Paris'],'').text, /GRANITO TESTE 002/);
});

test('data ISO validada e divergências bloqueadas mesmo após confirmação', () => {
  const missing = sheet([{}], {loadingDate:null});
  const valid = mobileList([missing], ['Paris'], '2028-02-29');
  assert.equal(valid.loadingDate, '2028-02-29');
  assert.deepEqual(valid.errors, []);
  assert.equal(mobileList([doc('Paris')],['Paris'],'').loadingDate, '2026-12-18');
  assert.ok(mobileList([missing], ['Paris'], '', true).errors.length);
  assert.ok(mobileList([missing], ['Paris'], '2026-02-29', true).errors.length);
  assert.ok(mobileList([doc('Paris'), sheet([{}], {id:'B', loadingDate:'2026-12-16'})],
    ['Paris'],'2026-12-18',true).errors.length);
});
