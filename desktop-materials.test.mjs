import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopMaterials, desktopTotalsWarnings } from './desktop-materials.mjs';

const slab = {
  loadingWarehouse: 'Penafiel', destination: 'Negrais',
  quantity: '1', unit: 'Chapa', description: 'PEDRA TESTE 002 [XL] 12MM SILK',
  commercialName: 'PEDRA TESTE 002 [XL]', thickness: '12MM', finish: 'SILK',
  client: null, notes: null, reference: null, issues: [],
};
const lines = (rows, language) => desktopMaterials(rows, language).map((row) => row.line);
const total = (quantity, unit = 'Chapas', scope = 'document') => ({ scope, unit, quantity });
const guide = (rows, totals) => ({ unloadingWarehouse: 'Negrais', pages: [{ lines: rows }], totals });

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
  assert.deepEqual(lines([slab, other]), ['2 ch ' + slab.description]);
  assert.deepEqual(lines([
    { ...slab, description: 'Encosto' }, { ...slab, description: 'CHAPA DE ENCOSTO' },
  ]), ['2 ch de encosto']);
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
  assert.equal(lines(rows).at(-1), '2 ch de encosto');
  assert.deepEqual(desktopTotalsWarnings(guide(rows, [total('8', 'ch.'), total('8', 'UN'), total('28,1', 'M2')])), []);
  const warnings = desktopTotalsWarnings(guide(rows, [total('6', 'CHAPAS')]));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /diverge.*8/u);
});

test('checks both columns when a row gives an explicit physical count and a measured area', () => {
  const rows = [{ ...slab, unit: 'm²', quantity: '8,75', description: '2 CHAPAS DE ENCOSTO' }];
  assert.deepEqual(lines(rows), ['2 ch de encosto']);
  assert.deepEqual(desktopTotalsWarnings(guide(rows, [total('2', 'ch'), total('8.75', 'm2')])), []);
  assert.equal(desktopTotalsWarnings(guide(rows, [total('8', 'ch'), total('8', 'm2')])).length, 2);
});

test('reconciles all measured surfaces separately before eliminating repeated areas from display', () => {
  const rows = [
    { ...slab, notes: 'Área: 3,45 m²' },
    { ...slab, notes: '5.10 m²', quantity: '2' },
  ];
  assert.deepEqual(lines(rows), ['3 ch PEDRA TESTE 002 [XL] 12MM SILK']);
  assert.deepEqual(desktopTotalsWarnings(guide(rows, [total('3'), total('8,55', 'm2')])), []);
  assert.match(desktopTotalsWarnings(guide(rows, [total('4,55', 'm²')]))[0], /8,55/u);
});

test('never substitutes area or a Quant annotation for the physical count', () => {
  const row = { ...slab, unit: 'm²', quantity: '4,32', description: 'Chapas de encosto', notes: 'Quant: 5' };
  assert.match(lines([row])[0], /^\? ch de encosto/u);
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
  assert.deepEqual(lines([{ ...slab, notes: 'Quant: 5,12; RISCADA' }]), [lines([slab])[0] + ' (RISCADA)']);
});
