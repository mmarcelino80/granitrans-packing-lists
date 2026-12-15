import { materialTotals } from './packing-list.mjs';
import { canonicalLogisticsUnit, translateLogisticsText, translateLogisticsUnit } from './logistics-terms.mjs';

const clean = (value) => String(value ?? '').normalize('NFC').trim().replace(/\s+/gu, ' ');
const key = (value) => clean(value).toLocaleLowerCase('pt-PT');
const stopKey = (value) => key(value).normalize('NFD').replace(/\p{M}/gu, '');
const measurementKey = (value) => key(value).replace(/(\d)\s+(mm|cm)\b/gu, '$1$2');
const escape = (value) => value.replace(/[.*+?^{}()|[\]\\$]/gu, '\\$&');
const unitOf = (unit) => canonicalLogisticsUnit(clean(unit)
  .replace(/^par(?:es)?$/iu, 'par').replace(/^pal$/iu, 'Palete')
  .replace(/^\?+$/u, '').replace(/\.$/u, '').replace(/^chs$/iu, 'ch').replace(/^m\s*\^?[²2]$/iu, 'm²'));
const amount = (quantity) => materialTotals([{ unit: 'un', quantity }])[0]?.quantity;
const slabCount = /(?<![\p{L}\d.,])(\d+(?:[,.]\d+)?)\s*ch(?:s|apas?)?\b\.?/giu;
const slabName = /^ch(?:s|apas?)?\b\.?\s*/iu;
const area = /(?:(?<!\p{L})(?:área|quant(?:idade)?|qtd)\.?\s*[:=]?\s*)?(?<![\p{L}\d.,])(\d+(?:[.,]\d+)?)\s*(?:m\s*\^?[²2]|metros? quadrados?)(?![\p{L}\d])/giu;
const lot = /\b(?:n[.º°o]*\s*(?:de\s+)?)?lote?s?\b\.?\s*(?:n[.º°ro]+\s*)?[:=#-]?\s*([\p{L}\d]+(?:[-/._][\p{L}\d]+)*)(?:\s*(?:[,/]|\be\b)\s*\d+(?!\d|[.,]\d|\s*(?:m|ch)))*/giu;
const splitNotes = /\s*[;|\n]\s*|\s+[+/]\s+|,\s+(?=(?:stock|encomenda|escovar|encosto|cliente|lote|destino|para)\b)/iu;
const standalone = /^(?:stock|encomenda|escovar|encosto)$/iu;
const endClient = /^cliente\s+final\b\s*[:=-]?\s*/iu;
const clientLabel = /^cliente(?:\s+|[:=]\s*|$)/iu;

// Keep the measurement for reconciling m² even if the designation also gives
// an explicit slab count. A bare "Quant:" value never establishes a count.
function physicalRow(row) {
  const unit = unitOf(row.unit);
  const quantity = amount(row.quantity) ?? '?';
  const description = clean(row.description);
  const counts = [...description.matchAll(slabCount)]
    .filter(({ index }) => !/(?:quant(?:idade)?|qtd)\.?\s*[:=]?\s*$/iu.test(description.slice(0, index)))
    .map(([, count]) => amount(count));
  if (unit === 'Chapa' && (quantity.includes(',') || counts.some((n) => n !== quantity))) {
    return { ...row, unit, quantity: '?' };
  }
  if (['m²', 'unidade'].includes(unit) && (counts.length || slabName.test(description))) {
    const count = counts.length ? counts[0] : unit === 'unidade' ? quantity : null;
    const certain = quantity !== '?' && count && !count.includes(',') && counts.every((n) => n === count);
    return { ...row, unit: 'Chapa', quantity: certain ? count : '?' };
  }
  return { ...row, unit, quantity };
}

function tidy(value) {
  return clean(value.replace(/\([\s,;:/|+–—-]*\)|\[[\s,;:/|+–—-]*\]/gu, ' '))
    .replace(/^[\s,;:/|+–—-]+|[\s,;:/|+–—-]+$/gu, '');
}

function customerLabels(row, clientName, finalNames) {
  const issue = row.issues?.find(({ field, detail }) => /client/iu.test(field) || /cliente final/iu.test(detail));
  if (issue || clientName.includes('?')) {
    return [finalNames.length || /cliente final/iu.test(issue?.detail) ? '[Cliente final por confirmar]' : '[Cliente por confirmar]'];
  }
  const labels = new Map();
  if (clientName) labels.set(key(clientName), 'cliente ' + clientName);
  for (const name of finalNames) {
    const doubtful = !name || /\?|ilegível|por confirmar/iu.test(name);
    labels.set(key(name), doubtful ? '[Cliente final por confirmar]' : 'CLIENTE FINAL ' + name);
  }
  return [...labels.values()];
}

function prepare(row) {
  const { unit, quantity } = row;
  // Keep product codes such as "002 [XL]". Only explicit lot labels or
  // identifiers that match a known lot can remove an article reference.
  const lots = new Set([key(row.lot), key(row.lotNumber)].filter(Boolean));
  const destination = escape(clean(row.destination));
  const repeatedStop = new RegExp(
    '(?:\\b(?:destino(?: final)?|para|p/|descarga em)\\s*[:=-]?\\s*|(?:^|(?<=[;(|,])|\\s[-–—/]\\s)\\s*)'
    + destination + '(?=\\s*(?:$|[;)|,]|[-–—/]\\s))', 'giu');
  function simplify(text) {
    let value = clean(text).replace(lot, (_, code) => {
      lots.add(key(code));
      return ' ';
    }).replace(area, ' ');
    if (unit === 'Chapa') {
      value = value.replace(slabCount, (match, count) => amount(count) === quantity ? ' ' : match);
    } else {
      value = value.replace(/^(\d+(?:[.,]\d+)?)\s*([\p{L}²³]+)\.?(?=\s|$)/u,
        (match, count, label) => unitOf(label) === unit && amount(count) === quantity ? ' ' : match);
    }
    value = value.replace(/\b(?:quant(?:idade)?|qtd)\b\.?\s*[:=]?\s*(\d+(?:[.,]\d+)?|(?=[;|)]|$))/giu,
      (match, count) => !count || amount(count) === quantity || (unit === 'Chapa' && /[.,]/u.test(count)) ? ' ' : match);
    if (destination) value = value.replace(repeatedStop, ' ');
    return tidy(value);
  }

  const client = clean(row.client);
  const clientName = client.replace(endClient, '').replace(clientLabel, '');
  const finalNames = endClient.test(client) ? [clientName] : [];
  const mentioned = clientName && new RegExp('\\bcliente\\s*[:=-]?\\s*' + escape(clientName) + '(?![\\p{L}\\d_-])', 'giu');
  const observations = simplify(row.notes?.replace(/\n/gu, ';')).split(splitNotes);
  let description = simplify(row.description)
    .replace(/\(([^()]*)\)/gu, (match, detail) => {
      if (!standalone.test(detail.trim()) && !clientLabel.test(detail.trim())) return match;
      observations.push(detail);
      return ' ';
    }).replace(/\bcliente\s+final\b.*$/iu, (detail) => {
      observations.push(detail);
      return ' ';
    });
  if (mentioned) description = description.replace(mentioned, ' ');
  description = tidy(description).replace(/^\?+$/u, '');
  if (unit === 'Chapa') description = description.replace(slabName, '');
  if (unit === 'par') description = description.replace(/^par(?:es)?\s+(?=de\s)/iu, '')
    .replace(/^de cavaletes?\b/iu, 'de cavaletes');
  if (unit === 'Palete') description = description.replace(/^paletes?\s+(?=de\s)/iu, '');
  const notes = new Map();
  for (let note of observations) {
    note = tidy(note).replace(/^\(([^()]*)\)$/u, '$1');
    if (endClient.test(note)) {
      finalNames.push(note.replace(endClient, ''));
      continue;
    }
    if (mentioned) note = tidy(note.replace(mentioned, ' '));
    if (!note || key(note) === key(clientName) || key(note) === key(row.destination) || amount(note) === quantity) continue;
    notes.set(key(note), standalone.test(note) ? note.toUpperCase() : note);
  }
  const labels = customerLabels(row, clientName, finalNames);
  const backing = unit === 'Chapa' && (notes.has('encosto') || /(?:^|\bchapas?\s+)(?:de\s+)?encostos?\b/iu.test(description));
  if (backing && /^(?:de\s+)?encostos?$/iu.test(description)) description = 'de encosto';
  if (backing) notes.delete('encosto');
  const reference = clean(row.reference).replace(lot, ' ').trim();
  return {
    ...row, description: description || (backing ? 'de encosto' : '[Descrição por confirmar]'),
    commercialName: simplify(row.commercialName), reference: lots.has(key(reference)) ? '' : reference,
    unloadingLocation: simplify(row.unloadingLocation),
    labels, backing, notes: [...notes.values()],
  };
}

function formatLine(row, language, originalUnit) {
  const { quantity, unit, backing, description, labels, notes } = row;
  const translate = (text) => translateLogisticsText(text, language, row);
  const sourceUnit = quantity === '?' && unit === unitOf(originalUnit) ? clean(originalUnit) : unit;
  const displayedUnit = unit === 'Chapa' ? 'ch'
    : unit === 'Palete' && language === 'pt' && /^de /iu.test(description) ? (quantity === '1' ? 'palete' : 'paletes')
    : unit === 'par' ? ({ pt: ['par', 'pares'], es: ['par', 'pares'], 'pt-fr': ['paire', 'paires'] })[language][quantity === '1' ? 0 : 1]
    : translateLogisticsUnit(sourceUnit, quantity, language) || '[Unidade por confirmar]';
  const designation = backing ? ({ pt: 'de encosto', es: 'de copete', 'pt-fr': 'de crédence' })[language] : translate(description);
  const clients = labels.map((label) => language === 'pt-fr'
    ? label.replace(/^cliente /u, 'client ').replace(/^CLIENTE FINAL /u, 'CLIENT FINAL ') : label);
  const details = [...clients, ...notes.map(translate)].join('; ');
  return [quantity, displayedUnit, designation].join(' ') + (details ? ' (' + details + ')' : '');
}

export function desktopMaterials(rows, language = 'pt') {
  const groups = new Map();
  for (const source of rows) {
    const row = prepare(physicalRow(source));
    const identity = [
      row.loadingWarehouse, row.destination, row.unit, measurementKey(row.description), measurementKey(row.commercialName),
      measurementKey(row.thickness), row.finish, row.reference, row.unloadingLocation,
    ].map(key);
    const uncertain = row.quantity === '?' || !row.unit || row.issues?.length
      || identity.some((value) => value.includes('por confirmar')) || row.labels.some((value) => value.startsWith('['));
    const id = uncertain ? Symbol() : JSON.stringify([identity, row.backing, row.labels.map(key), row.notes.map(key).sort()]);
    if (!groups.has(id)) groups.set(id, { row, source, amounts: [] });
    groups.get(id).amounts.push(row);
  }
  return [...groups.values()].map(({ row, source, amounts }) => {
    if (amounts.length > 1) row.quantity = materialTotals(amounts)[0].quantity;
    return { ...source, quantity: row.quantity, unit: row.unit, line: formatLine(row, language, source.unit) };
  });
}

export function desktopTotalsWarnings(guide) {
  const warnings = [];
  function check(totals, rows, prefix = '') {
    for (const total of totals ?? []) {
      const byStop = total.scope === 'destination';
      const scope = byStop ? rows.filter((row) => stopKey(row.destination) === stopKey(total.destination)) : rows;
      const unit = unitOf(total.unit);
      const expected = amount(total.quantity) ?? (/^0+(?:[.,]0+)?$/u.test(clean(total.quantity)) ? '0' : null);
      const countSlabs = unit === 'unidade' && scope.some((row) => row.unit === 'Chapa')
        && scope.every((row) => ['Chapa', 'm²'].includes(row.unit));
      const matching = scope.filter((row) => row.unit === (countSlabs ? 'Chapa' : unit));
      if (unit === 'm²') {
        const slabs = scope.filter((row) => row.unit === 'Chapa');
        // Never compare a partial set of slab measurements to a printed area.
        // Materials whose primary unit is m² remain independently measurable.
        if (slabs.length && slabs.every((row) => row.area)) {
          matching.push(...slabs.map((row) => ({ unit, quantity: row.area })));
        } else if (slabs.length && expected && !matching.length && scope.every((row) => row.unit)) {
          continue;
        }
      }
      const incomplete = !expected || !unit || (byStop && !total.destination)
        || scope.some((row) => !row.unit) || matching.some((row) => !amount(row.quantity));
      if (incomplete) {
        warnings.push(prefix + 'Total impresso por confirmar.');
      } else {
        const calculated = materialTotals(matching)[0]?.quantity ?? '0';
        if (calculated !== expected) {
          const label = unit === 'Chapa' ? 'ch' : translateLogisticsUnit(unit, expected, 'pt');
          warnings.push(prefix + 'Um total impresso diverge das quantidades lidas. '
            + expected + ' ' + label + ' na guia, ' + calculated + ' na leitura.');
        }
      }
    }
  }
  const all = [];
  for (const page of guide.pages) {
    const rows = page.lines.map((source) => {
      const row = physicalRow({ ...source, destination: source.destination || guide.unloadingWarehouse });
      if (row.unit === 'Chapa') {
        const areas = new Set([source.notes, source.description].flatMap((value) =>
          [...clean(value).matchAll(area)].map(([, n]) => amount(n))));
        row.area = unitOf(source.unit) === 'm²' ? amount(source.quantity)
          : areas.size === 1 ? [...areas][0] : undefined;
      }
      return row;
    });
    check(page.totals, rows, 'p. ' + page.page + ' — ');
    all.push(...rows);
  }
  check(guide.totals, all);
  return warnings;
}
