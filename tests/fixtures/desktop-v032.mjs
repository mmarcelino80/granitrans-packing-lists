// Artificial extraction response. No document image, real customer ID,
// order number or guide identifier is needed to exercise the 16-row case.
export function syntheticGuide() {
  const lines = [];
  function add(count, designation, extra = '') {
    for (let i = 0; i < count; i++) {
      const n = lines.length + 1;
      const description = [
        'Chapa ' + designation, extra,
        'Quant: ' + (3 + n / 100).toFixed(2) + ', Lote: DEMO-' + String(n).padStart(3, '0'),
      ].filter(Boolean).join('\n');
      lines.push({
        quantity: '1', unit: null, description, commercialName: null, thickness: null,
        finish: null, reference: null, client: null, destination: null, unloadingLocation: null,
        notes: null, issues: [{ field: 'unit', reason: 'missing', detail: 'Unidade em falta.' }],
      });
    }
  }
  add(5, 'GRANITO SERRA DE ENSAIO polida 002', 'Destino: COIMBRA ENCOMENDA Cliente 90001');
  add(2, 'GRANITO AZUL DEMO Acetinado Couro 002', 'Destino: BRAGA ENCOMENDA Cliente 90002');
  add(2, 'MODELO ALVORADA GT polida 002', 'Destination: LYON Comande Client 90003\nOBS: ESCOVAR ANTE DE ENVIAR');
  add(1, 'MODELO ALVORADA GT polida 002');
  add(1, 'MARCA LUZ DO SUL 12mm SILK', 'Destino: Coimbra Cliente 90004 ENCOMENDA');
  add(5, 'GRANITO NEGRO DE TESTE Anticato Pele 002', 'Destino: França');
  return {
    id: 'synthetic-16', name: 'Guia demonstrativa 016.pdf', guideNumber: 'DEMO-PT/000016',
    loadingWarehouse: 'BATALHA', unloadingWarehouse: 'NEGRAIS', loadingDate: '2026-12-11',
    pages: [{ page: 1, lines, totals: [], issues: [] }], issues: [],
    totals: [
      { scope: 'document', unit: 'ch', quantity: '16', destination: null },
      { scope: 'document', unit: 'm²', quantity: '49.36', destination: null },
    ],
  };
}
