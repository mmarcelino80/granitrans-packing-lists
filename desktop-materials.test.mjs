import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopMaterials, desktopTotalsWarnings, normalizeDesktopMaterial } from './desktop-materials.mjs';

const slab = {
  loadingWarehouse: 'Penafiel', destination: 'Negrais',
  quantity: '1', unit: 'Chapa', description: 'PEDRA TESTE 002 [XL] 12MM SILK',
  commercialName: 'PEDRA TESTE 002 [XL]', thickness: '12MM', finish: 'SILK',
  client: null, notes: null, reference: null, issues: [],
};
const lines = (rows, language) => desktopMaterials(rows, language).map((row) => row.line);
const total = (quantity, unit = 'Chapas', scope = 'document') => ({ scope, unit, quantity });
const guide = (rows, totals) => ({ unloadingWarehouse: 'Negrais', pages: [{ lines: rows }], totals });

test('only the unprotected generic Portuguese marble prefix is accented', () => {
  const raw = { ...slab, commercialName:null, description:'MARMORE MODELO TESTE 002' };
  assert.match(lines([raw], 'pt')[0], /MÁRMORE MODELO TESTE 002/);
  assert.match(lines([{...raw, commercialName:'MARMORE MODELO'}], 'pt')[0], /MARMORE MODELO/);
  assert.equal(raw.description, 'MARMORE MODELO TESTE 002');
});

test('five lots collapse without discarding model numbers, sizes, accents or final customer', () => {
  const rows = ['ch', 'CH.', 'Chapa', 'CHAPAS', 'chs'].map((unit, index) => ({
    ...slab, unit, quantity: '1,00', client: 'FICTÍCIO',
    description: '1 ch ' + slab.description + ' - lote nº A-' + index + ' - 3,4 m² - Para Negrais',
    reference: 'A-' + index,
    notes: 'CLIENTE FINAL FICTÍCIO; LOTE: A-' + index + '; Quant: 1; 1 chapa; Negrais',
  }));
  assert.deepEqual(lines(rows), ['5 ch PEDRA TESTE 002 [XL] 12MM SILK (CLIENTE FINAL FICTÍCIO)']);
});

test('keeps distinct editions, instructions, origins and final destinations separate', () => {
  for (const change of [
    { destination: 'Coimbra' }, { loadingWarehouse: 'Braga' }, { client: 'TST-X' },
    { thickness: '20MM' }, { finish: 'Mate' }, { unit: 'Palete' }, { notes: 'ESCOVAR' },
    { notes: 'CLIENTE FINAL TESTE' }, { reference: 'TESTE+1' }, { unloadingLocation: 'Cais A' },
  ]) {
    assert.equal(lines([slab, { ...slab, ...change }]).length, 2, JSON.stringify(change));
  }
});

test('collapses repeated final client labels, lot lists and quantities without touching product codes', () => {
  const item = {
    ...slab, client: 'FICTÍCIO',
    description: slab.description + ' (Lotes 444, 555 e 666) (CLIENTE FINAL FICTÍCIO)',
    notes: 'CLIENTE FINAL FICTÍCIO; Quant: 1 ch; 1; Qtd. 1; (STOCK)\nESCOVAR',
  };
  assert.deepEqual(lines([item]), ['1 ch PEDRA TESTE 002 [XL] 12MM SILK (CLIENTE FINAL FICTÍCIO; STOCK; ESCOVAR)']);
});

test('collapses equivalent designations while preserving the thickness printed in the article', () => {
  const other = { ...slab, thickness: '12 mm', description: slab.description.replace('12MM', '12 mm'), esp: '20' };
  assert.deepEqual(lines([slab, other]), ['2 ch ' + slab.description + ' (STOCK)']);
  assert.deepEqual(lines([
    { ...slab, description: 'Encosto' }, { ...slab, description: 'CHAPA DE ENCOSTO' },
  ]), ['2 ch ENCOSTO']);
  const equipment = { unit: 'cavaletes', quantity: '8', description: '8 cavaletes de ferro' };
  assert.deepEqual(lines([equipment], 'es'), ['8 caballetes de hierro']);
});

test('keeps stock and orders with customer, removes duplicate annotations and retains handling notes', () => {
  const order = {
    ...slab, client: 'TESTE+3', description: slab.description + ' (cliente TESTE+3) (Negrais)',
    notes: 'encomenda + ESCOVAR; cliente TESTE+3; DESTINO: NEGRAIS; Escovar; Quant: 4,75 m2',
  };
  assert.deepEqual(lines([order, { ...order, notes: 'STOCK; stock' }]), [
    '1 ch PEDRA TESTE 002 [XL] 12MM SILK (cliente TESTE+3; ENCOMENDA; ESCOVAR)',
    '1 ch PEDRA TESTE 002 [XL] 12MM SILK (cliente TESTE+3; STOCK)',
  ]);
});

test('reconciles one plus five plus two backing slabs separately from printed areas', () => {
  const rows = [
    { ...slab, client: 'TST-A', notes: '3,45 m²' },
    { ...slab, quantity: '5', notes: 'CLIENTE FINAL FICTÍCIO' },
    { ...slab, quantity: '2', unit: 'un', description: '2 CHAPAS DE ENCOSTO', notes: 'ENCOSTO' },
  ];
  assert.equal(lines(rows).at(-1), '2 ch ENCOSTO');
  assert.deepEqual(desktopTotalsWarnings(guide(rows, [total('8', 'ch.'), total('8', 'UN'), total('28,1', 'M2')])), []);
  const warnings = desktopTotalsWarnings(guide(rows, [total('6', 'CHAPAS')]));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /diverge.*8/u);
});

test('checks both columns when a row gives an explicit physical count and a measured area', () => {
  const rows = [{ ...slab, unit: 'm²', quantity: '8,75', description: '2 CHAPAS DE ENCOSTO' }];
  assert.deepEqual(lines(rows), ['2 ch ENCOSTO']);
  assert.deepEqual(desktopTotalsWarnings(guide(rows, [total('2', 'ch'), total('8.75', 'm2')])), []);
  assert.equal(desktopTotalsWarnings(guide(rows, [total('8', 'ch'), total('8', 'm2')])).length, 2);
});

test('reconciles all measured surfaces separately before eliminating repeated areas from display', () => {
  const rows = [
    { ...slab, notes: 'Área: 3,45 m²' },
    { ...slab, notes: '5.10 m²', quantity: '2' },
  ];
  assert.deepEqual(lines(rows), ['3 ch PEDRA TESTE 002 [XL] 12MM SILK (STOCK)']);
  assert.deepEqual(desktopTotalsWarnings(guide(rows, [total('3'), total('8,55', 'm2')])), []);
  assert.match(desktopTotalsWarnings(guide(rows, [total('4,55', 'm²')]))[0], /8,55/u);
});

test('never substitutes area or a Quant annotation for the physical count', () => {
  const row = { ...slab, unit: 'm²', quantity: '4,32', description: 'Chapas de encosto', notes: 'Quant: 5' };
  assert.match(lines([row])[0], /^\? ch ENCOSTO/u);
  assert.equal(desktopTotalsWarnings(guide([row], [total('5')])).length, 1);
  assert.match(lines([{ ...slab, description: '2 ch ' + slab.description }])[0], /^\? ch/u);
});

test('reconciles per page, destination and document with exact decimals and unit aliases', () => {
  const tiles = { ...slab, unit: 'm²', quantity: '0,1', description: 'Ladrilho TESTE' };
  const document = {
    unloadingWarehouse: 'Negrais', totals: [total('0,30', 'm2'), total('1', 'ch')],
    pages: [
      { page: 1, lines: [{ ...slab, destination: null }, tiles], totals: [
        { ...total('1', 'CH', 'destination'), destination: 'Negrais' }, total('0,1', 'm²', 'page'),
      ] },
      { page: 2, lines: [{ ...tiles, quantity: '0.2', destination: 'Loulé' }], totals: [] },
    ],
  };
  assert.deepEqual(desktopTotalsWarnings(document), []);
  document.pages[0].totals[0].destination = 'Loulé';
  document.pages[0].totals[1].quantity = '0,3';
  assert.equal(desktopTotalsWarnings(document).length, 2);
});

test('keeps doubtful client and quantities unresolved in separate lines', () => {
  const doubtful = { ...slab, notes: 'CLIENTE FINAL T?STE', issues: [{ field: 'client', reason: 'ambiguous' }] };
  const output = lines([doubtful, doubtful, { ...slab, quantity: null, unit: 'Paletes' }], 'pt-fr');
  assert.equal(output.length, 3);
  assert.match(output[0], /\[Cliente final por confirmar\]/u);
  assert.doesNotMatch(output[0], /T\?STE/u);
  assert.match(output[2], /^\? palettes /u);
});

test('desktop omits supplementary decimal areas and repeated equipment units', () => {
  assert.deepEqual(lines([{ ...slab, quantity: '4', unit: 'par', description: 'PAR DE CAVALETES' }]), ['4 pares de cavaletes']);
  assert.deepEqual(lines([{ ...slab, quantity: '2', unit: 'pal', description: 'PALETES de madeira' }]), ['2 paletes de madeira']);
  assert.deepEqual(lines([{ ...slab, notes: 'Quant: 5,12; RISCADA' }]), ['1 ch ' + slab.description + ' (RISCADA)']);
});

const missingUnit = { field: 'unit', reason: 'missing', detail: 'Unidade em falta.' };
const article = (description, extra = {}) => ({ quantity: '1', unit: null, description, issues: [missingUnit], ...extra });

test('infers physical units before validation and only clears the resolved issue', () => {
  for (const [prefix, expected] of [
    ['Chapa', 'ch'], ['Chapas', 'ch'], ['CH', 'ch'], ['CHS', 'ch'], ['CH.', 'ch'],
    ['Caixa', 'caixa'], ['Caixas', 'caixa'], ['Peça', 'peça'], ['Peças', 'peça'],
    ['Ladrilho', 'Ladrilho'], ['Ladrilhos', 'Ladrilho'], ['Placa', 'placa'], ['Placas', 'placa'],
    ['Unidade', 'unidade'], ['kg', 'kg'], ['metro linear', 'm'], ['m³', 'm³'],
  ]) {
    const raw = article(prefix + ' MATERIAL DEMO 001,2 [B01]');
    const row = normalizeDesktopMaterial(raw);
    assert.equal(row.unit, expected === 'ch' ? 'Chapa' : expected);
    assert.equal(row.description, 'MATERIAL DEMO 001,2 [B01]');
    assert.deepEqual(row.issues, []);
    assert.equal(raw.unit, null);
    assert.deepEqual(raw.issues, [missingUnit]);
    assert.deepEqual(normalizeDesktopMaterial(row), row);
  }
  const other = { field: 'finish', reason: 'illegible', detail: 'Acabamento ilegível.' };
  const resolved = normalizeDesktopMaterial(article('Chapa PEDRA', { issues: [other, missingUnit] }));
  assert.deepEqual(resolved.issues, [other]);
  assert.equal(lines([resolved, resolved]).length, 2);
  for (const row of [
    article('Chapa PEDRA', { unit: 'caixa' }),
    article('Chapa PEDRA', { issues: [{ field: 'unit', reason: 'conflicting' }] }),
    article('PEDRA sem medida'),
  ]) {
    assert.equal(normalizeDesktopMaterial(row).issues.filter(({ field }) => field === 'unit').length, 1);
    assert.match(lines([row])[0], /\[Unidade por confirmar\]/u);
  }
});

test('equipment and backing slabs use explicit counts and do not receive automatic STOCK', () => {
  for (const [description, expected] of [
    ['Chapa de encosto', '1 ch ENCOSTO'], ['2 CHAPAS DE ENCOSTO', '2 ch ENCOSTO'],
    ['Palete de madeira', '1 palete de madeira'], ['2 PALETES DE MADEIRA', '2 paletes de madeira'],
    ['Cavalete de ferro', '1 cavalete de ferro'], ['2 Cavaletes', '2 cavaletes'],
    ['Par de cavaletes', '1 par de cavaletes'], ['4 PARES DE CAVALETES', '4 pares de cavaletes'],
    ['3 caixas', '3 caixas'], ['8 cavaletes de ferro', '8 cavaletes de ferro'],
  ]) {
    const [row] = desktopMaterials([article(description)]);
    assert.equal(row.line, expected);
    assert.ok(row.description);
    assert.deepEqual(row.issues, []);
  }
});

test('normalizes five multi-line articles before grouping, retaining their sources and measured areas', () => {
  const rows = ['ENCOMENDA', 'Commande', 'Comande', 'PEDIDO', 'encomenda'].map((order, i) => article([
    i === 1 ? 'CHS  pedra DEMO  002 12 mm SILK' : 'Chapa PEDRA DEMO 002 12mm SILK',
    order + ' Client DEMO-12',
    'Quant: 3,0' + i + ', Lote: DEMO-' + i + '.05',
    'Comp: 3,20 Alt: 1.15 IVA: 23%',
  ].join('\n'), {
    lineNumber: i + 1, guideId: i < 3 ? 'synthetic-a' : 'synthetic-b', page: 1, esp: '30',
    notes: 'ENCOMENDA; cliente DEMO-12', reference: 'DEMO-' + i + '.05',
  }));
  const normalized = rows.map(normalizeDesktopMaterial);
  const totals = [total('5'), total('15,10', 'm²')];
  for (const input of [rows, normalized]) {
    const groups = desktopMaterials(input);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].line, '5 ch PEDRA DEMO 002 12mm SILK (cliente DEMO-12; ENCOMENDA)');
    assert.deepEqual(groups[0].sources.map(({ guideId, lineNumber }) => [guideId, lineNumber]),
      rows.map(({ guideId, lineNumber }) => [guideId, lineNumber]));
    assert.deepEqual(desktopTotalsWarnings(guide(input, totals)), []);
    assert.match(desktopTotalsWarnings(guide(input, [total('15', 'm²')]))[0], /15,1/u);
  }
  assert.equal(normalized[0].quantity, '1');
  assert.equal(normalized[0].client, 'DEMO-12');
  assert.equal(normalized[0].notes, 'ENCOMENDA');
  assert.equal(normalized[0].area, '3');
  assert.equal(lines([normalized[0], { ...normalized[1], unloadingWarehouse: 'Braga' }]).length, 2);
});

test('retains explicit m² sales and does not manufacture a physical count from Quant', () => {
  const tile = article('Ladrilho DEMO 12mm Mate', { quantity: '4,18', unit: 'm²', issues: [] });
  assert.equal(lines([tile])[0], '4,18 m² Ladrilho DEMO 12mm Mate (STOCK)');
  const unknown = article('Chapa DEMO Quant: 4.18', { quantity: null });
  assert.match(lines([unknown])[0], /^\? ch DEMO/u);
  assert.deepEqual(desktopTotalsWarnings(guide([tile], [total('4.18', 'm2')])), []);
});

test('STOCK is automatic only for ordinary materials with no indicated purpose or customer', () => {
  for (const code of ['001,2', '002', '003', '004', '[B01]']) {
    const raw = article('Chapa PEDRA DEMO ' + code + ' Quant: 3.75 Lote: EX-001');
    assert.deepEqual(lines([raw]), ['1 ch PEDRA DEMO ' + code + ' (STOCK)']);
    assert.deepEqual(lines([{ ...raw, notes: 'FRANÇA; FRANÇA' }]), ['1 ch PEDRA DEMO ' + code + ' (STOCK; FRANÇA)']);
    assert.deepEqual(lines([{ ...raw, client: 'DEMO-24' }]), ['1 ch PEDRA DEMO ' + code + ' (cliente DEMO-24)']);
  }
  const raw = article('Chapa PEDRA DEMO');
  const absent = { ...raw, issues: [...raw.issues, { field: 'client', reason: 'missing', detail: 'Cliente não indicado.' }] };
  assert.deepEqual(normalizeDesktopMaterial(absent).issues, []);
  assert.deepEqual(lines([absent]), ['1 ch PEDRA DEMO (STOCK)']);
  for (const problem of [
    { client: 'ilegível' }, { notes: 'Cliente ?' }, { notes: 'Cliente final' },
    { client: 'DEMO-A', notes: 'Cliente DEMO-B' }, { ...absent, notes: 'Encomenda' },
    { issues: [{ field: 'client', reason: 'illegible', detail: 'Código tapado.' }] },
  ]) {
    const [row] = desktopMaterials([{ ...raw, ...problem }]);
    assert.doesNotMatch(row.line, /STOCK/u);
    assert.match(row.line, /\[Cliente(?: final)? por confirmar\]/u);
    assert.ok(row.issues.some((issue) => issue.field === 'client'));
  }
});

test('order synonyms and client labels follow the physical discharge language', () => {
  const row = article('Chapa PEDRA DEMO\nComande Client DEMO-14\nOBS: ESCOVAR ANTE DE ENVIAR', {
    notes: 'Commande; Pedido; ENCOMENDA; ESCOVAR ANTES DE ENVIAR',
  });
  assert.deepEqual(lines([row]), ['1 ch PEDRA DEMO (cliente DEMO-14; ENCOMENDA; ESCOVAR ANTES DE ENVIAR)']);
  assert.deepEqual(lines([row], 'es'), ['1 ch PEDRA DEMO (cliente DEMO-14; PEDIDO; CEPILLAR ANTES DE ENVIAR)']);
  assert.deepEqual(lines([row], 'pt-fr'), ['1 ch PEDRA DEMO (client DEMO-14; COMMANDE; BROSSER AVANT EXPÉDITION)']);
  const repair = article('Chapa PEDRA DEMO', { notes: 'Pedido de reparação' });
  assert.deepEqual(lines([repair]), ['1 ch PEDRA DEMO (Pedido de reparação)']);
});

test('operational observations survive grouping without an OBS prefix, reversal of intent or implicit stock', () => {
  const purpose = ['PARA REPARAR', 'PARA RESINAR', 'RISCADA', 'PARTIDA', 'PARA POLIR', 'PARA ESCOVAR',
    'PARA AMACIAR', 'ESCOVAR ANTES DE ENVIAR', 'NÃO ESCOVAR', 'PARA POLIR E RESINAR'];
  const rows = purpose.map((note) => article('Chapa PEDRA DEMO', { notes: '(OBS: ' + note + ')' }));
  rows.push(article('Chapa PEDRA DEMO (OBS: RISCADA)'), article('Chapa PEDRA DEMO'));
  assert.deepEqual(lines(rows), [
    ...purpose.map((note) => (note === 'RISCADA' ? '2' : '1') + ' ch PEDRA DEMO (' + note + ')'),
    '1 ch PEDRA DEMO (STOCK)',
  ]);
});

test('only explicit line indices are removed, while model codes, references and commercial names stay distinct', () => {
  const model = 'PEDRA TESTE STOCK 001,2 [B01]';
  const rows = ['1. ', 'Linha 2: ', '3) ', ''].map((index, i) => article(index + 'Chapa ' + model + ' Cliente DEMO-001.', {
    commercialName: i ? model : 'Chapa ' + model, reference: '001',
  }));
  assert.deepEqual(lines(rows), ['4 ch ' + model + ' (cliente DEMO-001)']);
  assert.equal(lines([...rows, { ...rows[0], reference: '002' }]).length, 2);
  assert.equal(lines([article('Chapa DEMO', { client: 'Sem cliente' })])[0], '1 ch DEMO (STOCK)');
});

test('conflicting supplementary measurements do not affect physical quantity or silently merge', () => {
  const raw = article('Chapa DEMO Quant: 3.40', { notes: '4,50 m²' });
  const row = normalizeDesktopMaterial(raw);
  assert.equal(row.quantity, '1');
  assert.ok(row.issues.some((issue) => issue.field === 'area'));
  assert.equal(lines([row, row]).length, 2);
});

test('supplementary areas may be printed at lower precision, actual area shipments stay exact', () => {
  const sheets = [{ ...slab, notes: 'Quant: 1,124' }, { ...slab, notes: 'Quant: 2,111' }];
  const printed = (q) => [total(q, 'm²')];
  assert.deepEqual(desktopTotalsWarnings(guide(sheets, printed('3,24'))), []);
  assert.equal(desktopTotalsWarnings(guide(sheets, printed('3,23'))).length, 1);
  assert.equal(desktopTotalsWarnings(guide(sheets, printed('3,240'))).length, 1);
  const sold = [{ ...slab, unit: 'm²', quantity: '3,235' }];
  assert.equal(desktopTotalsWarnings(guide(sold, printed('3,24'))).length, 1);
  assert.deepEqual(desktopTotalsWarnings(guide(sold, printed('3,235'))), []);
});

test('backing with named material preserves designation and explicit count', () => {
  const rows = [{ ...slab, description: '3 chapas de DEMO de encosto 009', quantity: '1' }];
  assert.deepEqual(lines(rows), ['3 ch DEMO DE ENCOSTO 009']);
  assert.deepEqual(desktopTotalsWarnings(guide(rows, [total('3')])), []);
  assert.match(lines(rows, 'es')[0], /3 ch DEMO DE COPETE 009/u);
});

test('trim only proven slab redundancy, retaining legitimate names and explicit backing status', () => {
  const ch = description => ({ quantity:'2', unit:'ch', description, issues:[] });
  assert.deepEqual(lines(['Chapa de DEMO de encosto 009', 'CHS DEMO DE ENCOSTO 009',
    'de DEMO de encosto 009'].map(ch)), ['6 ch DEMO DE ENCOSTO 009']);
  assert.deepEqual(lines([ch('Chapa de DEMO de encosto 009 (STOCK)')]), ['2 ch DEMO DE ENCOSTO 009 (STOCK)']);
  assert.deepEqual(lines([ch('ch Chapas de GRANITO DEMO 002'), ch('GRANITO DEMO 002')]),
    ['4 ch GRANITO DEMO 002 (STOCK)']);
  assert.deepEqual(lines([ch('Chapa De Luz 002'), ch('Luz 002')]),
    ['2 ch De Luz 002 (STOCK)', '2 ch Luz 002 (STOCK)']);
  assert.deepEqual(lines([ch('Chapa de encosto')], 'pt-fr'), ['2 ch CRÉDENCE']);
  assert.deepEqual(lines([ch('Chapa de encosto')], 'es'), ['2 ch COPETE']);
});

test('missing catalogue cannot erase distinct article codes, labels, orders or physical movements', () => {
  const row = { quantity:'1', unit:'ch', description:'GRANITO MODELO polida 002', issues:[] };
  const variations = [
    { articleCode: '0001' }, { articleCode:'001' }, { articleCode: 'aB' }, { articleCode: 'AB' },
    { notes: 'Encomenda 001' }, { notes:'ENCOMENDA 1' }, { notes:'ENCOMENDA 002' },
    { client:'CONT-A' }, { client:'CONT-B' }, { notes:'PARA REPARAR' }, { notes: 'PARA RESINAR' },
    { notes:'RISCADA' }, { notes:'PARTIDA' }, { notes:'2 FACES' },
  ];
  const output = desktopMaterials([row, ...variations.map(extra => ({ ...row, ...extra })), row]);
  assert.equal(output.length, variations.length + 1);
  assert.equal(output[0].quantity, '2');
  assert.equal(output[0].sources.length, 2);
  assert.equal(output[5].line, '1 ch GRANITO MODELO polida 002 (ENCOMENDA; 001)');
  assert.equal(output[6].line, '1 ch GRANITO MODELO polida 002 (ENCOMENDA; 1)');
});
