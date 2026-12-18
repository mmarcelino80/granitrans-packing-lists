import { materialTotals } from './packing-list.mjs';
import { canonicalLogisticsUnit, translateLogisticsText, translateLogisticsUnit } from './logistics-terms.mjs';

const clean = (value) => String(value ?? '').normalize('NFC').trim().replace(/\s+/gu, ' ');
const key = (value) => clean(value).toLocaleLowerCase('pt-PT');
const stopKey = (value) => key(value).normalize('NFD').replace(/\p{M}/gu, '');
// Fold layout and accents, not opaque identifiers. Decimal separators,
// hyphens inside model names, brackets and leading zeroes remain significant.
export function designationKey(value) {
  return stopKey(value).replace(/(\d)\s+(mm|cm)\b/gu, '$1$2')
    .replace(/[()]|[,.;:](?=\s|$)|(?<!\S)[–—-](?!\S)|[–—](?=\s*\d+\s*faces?\b)/gu, ' ')
    .replace(/(\d)\s*[–—-]?\s*faces?\b/gu, '$1 faces').trim().replace(/\s+/gu, ' ');
}

const escape = (value) => value.replace(/[.*+?^{}()|[\]\\$]/gu, '\\$&');
const unitOf = (unit) => canonicalLogisticsUnit(clean(unit)
  .replace(/^(?:\?+|\[?unidade por confirmar\]?|n\/a|—|-)$/iu, '').replace(/\.$/u, '')
  .replace(/^par(?:es)?(?: de cavaletes?)?$/iu, 'par').replace(/^pal$/iu, 'Palete')
  .replace(/^pecas?$/iu, 'peça').replace(/^chs$/iu, 'ch').replace(/^m\s*\^?[²2]$/iu, 'm²'));
const amount = (quantity) => materialTotals([{ unit: 'un', quantity }])[0]?.quantity;
// Article names sometimes put the material between the unit and its role.
const namedBacking = /^(?:de\s+)?([\p{L}\d-]+\s+de\s+encostos?)\b/iu;
const family = /^(?:granito|m[aá]rmore|quartzo?|quartzito|cer[aâ]mica|calc[aá]rio|porcel[aâ]nico|ard[oó]sia|travertino|neolith|texta|compac)\s+(.+)$/iu;

export function withoutMaterialFamily(name) {
  const match = family.exec(name);
  // A number or a finish alone does not establish a commercial identity.
  if (!match || !/\d/u.test(match[1])) return;
  const model = match[1].replace(/\d+(?:mm|cm)\b/giu, '').replace(/\b(?:de|mm|cm|faces?|encostos?|polid[oa]|acetinad[oa]|escovad[oa]|flamejad[oa]|bujardad[oa]|amaciad[oa]|brut[oa]|mate|matte|silk|couro|pele)\b/giu, '');
  if (/\p{L}{2,}/u.test(model)) return match[1];
}

function slabName(name) {
  if (/^(?:de\s+)?encostos?\b/iu.test(name)) return name.replace(/^(?:de\s+)?encostos?\b/iu, 'ENCOSTO');
  const backing = namedBacking.exec(name);
  if (backing) return backing[1].toUpperCase() + name.slice(backing[0].length);
  // Do not strip the first word of an arbitrary brand such as "De …".
  const rest = name.replace(/^de\s+/iu, '');
  return family.test(rest) ? rest : name;
}
const slabCount = /(?<![\p{L}\d.,])(\d+(?:[,.]\d+)?)\s*ch(?:s|apas?)?\b\.?/giu;
const unitPrefix = /^(?:(\d+(?:[.,]\d+)?)\s*)?(ch(?:s|apas?)?|pal(?:etes?)?|par(?:es)?(?=\s+de\s+cavaletes?)|cavaletes?|caixas?|pe[çc]as?|ladrilhos?|placas?|un(?:idades?|d)?|ud|metros? (?:quadrados?|cúbicos?|linear(?:es)?)|m[23²³l]?|kg|quilogramas?)(?=\.?\s|$|:)\.?\s*:?\s*/iu;
const area = /(?:(?<!\p{L})(?:área|quant(?:idade)?|qtd)\.?\s*[:=]?\s*)?(?<![\p{L}\d.,])(\d+(?:[.,]\d+)?)\s*(?:m\s*\^?[²2]|metros? quadrados?)(?![\p{L}\d])/giu;
const lot = /\b(?:n[.º°o]*\s*(?:de\s+)?)?lote?s?\b\.?\s*(?:n[.º°ro]+\s*)?[:=#-]?\s*([\p{L}\d]+(?:[-/._][\p{L}\d]+)*)(?:\s*(?:[,/]|\be\b)\s*\d+(?!\d|[.,]\d|\s*(?:m|ch)))*/giu;
const splitNotes = /\s*[;|\n]\s*|\s+[+/]\s+|,\s+(?=(?:stock|encomenda|escovar|encosto|cliente|lote|destino|para)\b)/iu;
const customerLabel = /^cliente?(?:\s+|[:=]\s*|$)/iu;
const endClient = /^cliente?\s+final\b\s*[:=-]?\s*/iu;
const equipment = new Set(['cavalete', 'par', 'Palete', 'caixa']);
const normalized = Symbol('desktopMaterial');

// The reverse index compares names without their unit prefixes. On a
// lookup also require that prefix to agree with the physical evidence.
export function desktopArticleDescription(value, row) {
  const text = clean(value);
  const prefix = unitPrefix.exec(text);
  if (!prefix) return !row || row.unit === 'Chapa' ? slabName(text) : text;
  if (prefix[1]) return '';
  const unit = unitOf(prefix[2]);
  const body = text.slice(prefix[0].length);
  const name = unit === 'Chapa' ? slabName(body) : body;
  if (!row) return name;
  if (unit === row.unit) return name || (row.unitOnly ? unit : '');
  // An area sale can explicitly name the tile without counting tiles.
  return row.unit === 'm²' && row.namedUnit === unit ? text : '';
}

function warn(issues, field, detail) {
  if (!issues.some((issue) => issue.field === field)) issues.push({ field, reason: 'ambiguous', detail });
}

// Only a unit at the beginning of the article identifies what the line counts.
// In particular, "Quant:" and commercial model numbers are never slab counts.
function physicalRow(row) {
  const declared = unitOf(row.unit);
  let unit = declared;
  let quantity = amount(row.quantity) ?? '?';
  let description = clean(row.description);
  let issues = [...(row.issues ?? [])];
  // Only strip a labelled or punctuated line index before a recognized unit.
  // Bare digits are quantities or commercial codes and must not be discarded.
  const withoutIndex = description.replace(/^(?:(?:linha\s*[:#]?\s*|#)\d+[.):-]?|\d+[.)])\s+/iu, '');
  if (unitPrefix.test(withoutIndex)) description = withoutIndex;
  const prefix = unitPrefix.exec(description);
  const named = unitOf(prefix?.[2]);
  const conflict = issues.some((issue) => issue.field === 'unit' && issue.reason === 'conflicting');
  // An article sold by m² can start with 'Ladrilho'. Its measured area is
  // still the primary quantity. A slab count must be explicitly available.
  if (named && (!declared || declared === 'unidade' || declared === named || named === 'Chapa' && declared === 'm²') && !conflict) {
    unit = named;
    issues = issues.filter(({ field }) => field !== 'unit');
    const stated = amount(prefix[1]);
    const body = description.slice(prefix[0].length);
    const backing = /^(?:de\s+)?encostos?\b/iu.test(body) || namedBacking.test(body);
    if (declared === 'm²' && named === 'Chapa') quantity = stated ?? '?';
    else if (stated && stated !== quantity) {
      // An administrative line can represent several pieces of equipment.
      quantity = quantity === '?' || declared === 'unidade' || (quantity === '1' && (backing || equipment.has(named)))
        ? stated : '?';
    }
    if (stated && stated === quantity) issues = issues.filter(({ field, reason }) => field !== 'quantity' || reason === 'conflicting');
    description = description.slice(prefix[0].length);
    const repeated = unitPrefix.exec(description);
    if (repeated && !repeated[1] && unitOf(repeated[2]) === unit) description = description.slice(repeated[0].length);
  } else if (conflict || (named && declared !== 'm²' && declared !== named)) {
    unit = '';
    warn(issues, 'unit', 'A unidade não coincide com a designação do artigo.');
  }
  if (unit === 'Chapa' && quantity.includes(',')) quantity = '?';
  if (quantity === '?') warn(issues, 'quantity', 'Quantidade física por confirmar.');
  if (!unit) warn(issues, 'unit', 'Unidade por confirmar.');
  return { ...row, originalUnit: row.unit, unit, quantity, description, issues, namedUnit: named };
}

function tidy(value) {
  return clean(value.replace(/\([\s,;:/|+–—-]*\)|\[[\s,;:/|+–—-]*\]/gu, ' '))
    .replace(/^[\s,;:/|+–—-]+|[\s,;:/|+–—-]+$/gu, '');
}

const role = /(?<![\p{L}\d_])(?:stock|encomenda|comm?ande|pedido)(?![\p{L}\d_])/giu;
const treatment = /(?<![\p{L}\d_])(?:escovar\s+antes?\s+de\s+enviar|para\s+(?:reparar|resinar|polir|escovar|amaciar)|riscad[ao]s?|partid[ao]s?|escovar|fran[çc]a)(?![\p{L}\d_])/giu;
const unclear = /\?|ileg[íi]vel|incomplet[oa]|por confirmar|em falta|desconhecid[oa]/iu;
const clientField = /(?<![\p{L}\d_])cliente?\b(\s+final\b)?\s*[:=]?\s*([^;|()\n]*?)(?=;|\||\)|$|\s+cliente?\b)/giu;
export const articleNotes = /\s+\(((?:stock|encomenda|comm?ande|pedido|cliente?|obs|para|escovar|riscada|partida)\b[^()]*)\)\s*$/iu;
const obsLabel = /\bobs(?:erva(?:[cç][aã]o|[cç][oõ]es))?\.?\s*[:=]\s*/iu;

function annotations(row, description, notes) {
  const clients = new Map();
  const finals = new Map();
  const classification = new Set();
  const observations = new Map();
  const issues = row.issues;
  let finalSpecified = false;
  let incompleteClient = false;
  function customer(raw, final) {
    if (final) finalSpecified = true;
    const name = tidy(raw).replace(/^n[.º°o]+\s*(?=\d)/iu, '').replace(/(?<=\d)\.$/u, '');
    if (name && !unclear.test(name)) (final ? finals : clients).set(key(name), name);
    else {
      incompleteClient = true;
      warn(issues, 'client', final ? 'Cliente final por confirmar.' : 'Cliente por confirmar.');
    }
  }
  const customerText = clean(row.client);
  if (customerText && !/^sem cliente$/iu.test(customerText)) {
    const final = endClient.test(customerText);
    customer(customerText.replace(final ? endClient : customerLabel, ''), final);
  }
  function note(value) {
    const text = tidy(value).replace(/^\(([^()]*)\)$/u, '$1').trim();
    if (!text || key(text) === key(row.destination) || clients.has(key(text))
      || (!classification.has('ENCOMENDA') && amount(text) === row.quantity)) return;
    const label = /^encosto$/iu.test(text) ? 'ENCOSTO' : /^fran[çc]a$/iu.test(text) ? 'FRANÇA' : text;
    observations.set(key(label), label);
  }
  function extract(value, fromNote = false) {
    return value.replace(role, (word, index, input) => {
      // Keep ordinary phrases and compound references intact.
      if (/\b(?:n[ãa]o|sem)\s+$/iu.test(input.slice(0, index))) return word;
      if (key(word) === 'pedido' && (/\ba\s+$/iu.test(input.slice(0, index)) || /^\s+de\b/iu.test(input.slice(index + word.length)))) return word;
      classification.add(key(word) === 'stock' ? 'STOCK' : 'ENCOMENDA');
      return ';';
    }).replace(treatment, (word, index, input) => {
      const before = input.slice(0, index);
      const after = input.slice(index + word.length);
      // Do not turn a negative or a qualified instruction into its opposite.
      if (/\b(?:n[ãa]o|sem|nunca)\s+$/iu.test(before)) return word;
      const operation = clean(word).toUpperCase().replace('ANTE DE ENVIAR', 'ANTES DE ENVIAR');
      if (fromNote && (tidy(before) || tidy(after)) && !/\bcliente?\b/iu.test(input)) return operation;
      note(operation);
      return ';';
    }).replace(clientField, (_, final, name) => {
      customer(name, Boolean(final));
      return ';';
    });
  }
  // The editable text can be transcribed back with our parenthesised
  // annotations. Keep order numbers in notes, never in the article identity.
  const tail = articleNotes.exec(description);
  if (tail && ![row.commercialName, row.reference].some((value) => key(value).includes(key(tail[0])))) {
    notes = [notes, tail[1]].filter(Boolean).join('; ');
    description = description.slice(0, tail.index);
  }
  const [article, ...extra] = description.replace(/\(([^()]*)\)/gu, (match, text) =>
    obsLabel.test(text) ? text : match).split(obsLabel);
  const identities = [row.commercialName, row.reference].map(clean).filter((value) =>
    value.search(role) !== -1 || value.search(treatment) !== -1 || /\bcliente?\b/iu.test(value)).map(escape);
  const parts = identities.length
    ? article.split(new RegExp('(?<![\\p{L}\\d_])(' + identities.join('|') + ')(?![\\p{L}\\d_])', 'giu'))
    : [article];
  description = parts.map((part, i) => i % 2 ? part : extract(part)).join('').replace(/\(([^()]*)\)/gu, (match, content) => {
    if (!tidy(content)) return ' ';
    if (!/^encosto$/iu.test(tidy(content))) return match;
    note(content);
    return ' ';
  }).replace(/\s*;\s*/gu, ' ');
  for (const text of [notes, ...extra]) {
    for (const part of text.split(splitNotes)) {
      const unwrapped = tidy(part).replace(/^\(([^()]*)\)$/u, '$1').replace(obsLabel, '');
      if (/^sem cliente$/iu.test(unwrapped)) continue;
      for (const detail of extract(unwrapped, true).split(';')) note(detail);
    }
  }
  if (clients.size > 1 || finals.size > 1) warn(issues, 'client', 'Clientes diferentes na mesma linha.');
  if (classification.size > 1) warn(issues, 'notes', 'A linha indica simultaneamente STOCK e ENCOMENDA.');
  const customerIssue = ({ field, detail }) => /client/iu.test(field) || /cliente final/iu.test(detail);
  // A legitimately absent customer is not a reading error. An explicitly
  // illegible customer or an unfinished order still requires human review.
  const relevant = issues.filter((issue) => !(issue.field === 'client' && issue.reason === 'missing' && !incompleteClient
    && !unclear.test(issue.detail) && !/cliente final/iu.test(issue.detail)
    && (clients.size || !classification.has('ENCOMENDA'))));
  const disputed = relevant.find(customerIssue);
  const client = disputed ? null : clients.values().next().value ?? null;
  const labels = [];
  if (disputed) labels.push(finalSpecified || /cliente final/iu.test(disputed.detail)
    ? '[Cliente final por confirmar]' : '[Cliente por confirmar]');
  else {
    if (client && !finals.has(key(client))) labels.push('cliente ' + client);
    for (const name of finals.values()) labels.push('CLIENTE FINAL ' + name);
  }
  const backing = row.unit === 'Chapa' && (observations.has('encosto') || namedBacking.test(description) || /(?:^|\bchapas?\s+)(?:de\s+)?encostos?\b/iu.test(description));
  if (backing) observations.delete('encosto');
  if (backing && /^(?:de\s+)?encostos?$/iu.test(description)) description = 'de encosto';
  if (!classification.size && !labels.length && !relevant.length && !backing && row.unit && !equipment.has(row.unit)
    && [...observations.keys()].every((text) => text === 'frança')
    && !/\b(?:amostras?|devolu[çc][aã]o|repara[çc][aã]o|tratamento|substitui[çc][aã]o|encostos?|escovar|pedido)\b/iu.test(description)) {
    classification.add('STOCK');
  }
  const details = [...classification, ...observations.values()];
  return { client, labels, backing, description: tidy(description), issues: relevant, notes: details.join('; '), details };
}

export function normalizeDesktopMaterial(source) {
  if (source[normalized]) return { ...source };
  const row = physicalRow(source);
  const { unit, quantity } = row;
  const areas = new Set();
  // Only an explicit lot label or an identifier matching a known lot can
  // remove a reference. Product codes, model numbers and finishes survive.
  const lots = new Set([key(row.lot), key(row.lotNumber)].filter(Boolean));
  const destination = escape(clean(row.destination));
  const repeatedStop = new RegExp(
    '(?:\\b(?:destino(?: final)?|destination|para|p/|descarga em)\\s*[:=-]?\\s*|(?:^|(?<=[;(|,])|\\s[-–—/]\\s)\\s*)'
    + destination + '(?=\\s*(?:$|[;)|,]|[-–—/]\\s))', 'giu');
  function simplify(text) {
    let value = clean(text).replace(lot, (_, code) => {
      lots.add(key(code));
      return ' ';
    }).replace(area, (_, count) => {
      areas.add(amount(count));
      return ' ';
    }).replace(/\b(?:comp(?:rimento)?|alt(?:ura)?|iva)\.?\s*[:=]\s*\d+(?:[.,]\d+)?(?:\s*(?:mm\b|cm\b|m\b|%))?/giu, ' ');
    if (unit === 'Chapa') {
      value = value.replace(slabCount, (match, count) => amount(count) === quantity ? ' ' : match);
    }
    value = value.replace(/\b(?:quant(?:idade)?|qtd)\b\.?\s*[:=]?\s*(\d+(?:[.,]\d+)?|(?=[;|)]|$))/giu,
      (match, count) => {
        if (unit === 'Chapa' && /[.,]/u.test(count)) {
          areas.add(amount(count));
          return ' ';
        }
        return !count || amount(count) === quantity ? ' ' : match;
      });
    if (destination) value = value.replace(repeatedStop, ' ');
    return tidy(value);
  }
  let description = simplify(row.description).replace(/^\?+$/u, '');
  if (unit === 'par') description = description.replace(/^de cavaletes?\b/iu, 'de cavaletes');
  if (equipment.has(unit)) description = description.replace(/^de (?:ferro|madeira|metal|plástico)$/iu, key);
  const notes = simplify(row.notes?.replace(/\n/gu, ';'));
  if (unit === 'Chapa' && areas.size > 1) warn(row.issues, 'area', 'Áreas suplementares divergentes na mesma linha.');
  let commercialName = simplify(row.commercialName);
  const prefix = unitPrefix.exec(commercialName);
  if (prefix && unitOf(prefix[2]) === unit && key(description).includes(key(commercialName.slice(prefix[0].length)))) {
    commercialName = commercialName.slice(prefix[0].length);
  }
  const material = annotations({ ...row, commercialName }, description, notes);
  if (unit === 'Chapa') material.description = slabName(material.description);
  const unitOnly = !material.description && equipment.has(unit) && row.namedUnit === unit;
  if (unitOnly) material.description = unit;
  const reference = clean(row.reference).replace(lot, ' ').trim();
  const measured = unitOf(row.originalUnit) === 'm²' ? amount(source.quantity)
    : areas.size === 1 ? [...areas][0] : undefined;
  return {
    ...row, ...material, unitOnly, [normalized]: true, area: measured,
    commercialName, reference: lots.has(key(reference)) ? '' : reference,
    unloadingLocation: simplify(row.unloadingLocation),
  };
}

const interventions = {
  'PARA REPARAR': ['PARA REPARAR', 'À RÉPARER'],
  'PARA RESINAR': ['PARA RESINAR', 'À RÉSINER'],
  'PARA POLIR': ['PARA PULIR', 'À POLIR'],
  'PARA ESCOVAR': ['PARA CEPILLAR', 'À BROSSER'],
  'PARA AMACIAR': ['PARA APOMAZAR', 'À ADOUCIR'],
  'ESCOVAR ANTES DE ENVIAR': ['CEPILLAR ANTES DE ENVIAR', 'BROSSER AVANT EXPÉDITION'],
  'RISCADA': ['RAYADA', 'RAYÉE'],
  'PARTIDA': ['ROTA', 'CASSÉE'],
};

function formatLine(row, language) {
  const { quantity, unit, backing, description, labels, originalUnit } = row;
  const translate = (text) => translateLogisticsText(text, language, row);
  const sourceUnit = quantity === '?' && unit === unitOf(originalUnit) ? clean(originalUnit) : unit;
  const displayedUnit = unit === 'Chapa' ? 'ch'
    : unit === 'par' ? ({ pt: ['par', 'pares'], es: ['par', 'pares'], 'pt-fr': ['paire', 'paires'] })[language][quantity === '1' ? 0 : 1]
    : translateLogisticsUnit(sourceUnit, quantity, language) || '[Unidade por confirmar]';
  const backingLabel = ({ pt: 'ENCOSTO', es: 'COPETE', 'pt-fr': 'CRÉDENCE' })[language];
  const designation = backing && !namedBacking.test(description)
    ? [backingLabel, translate(description.replace(/^(?:de\s+)?encostos?\b\s*/iu, ''))].filter(Boolean).join(' ')
    : translate(description);
  const clients = labels.map((label) => language === 'pt-fr'
    ? label.replace(/^cliente /u, 'client ').replace(/^CLIENTE FINAL /u, 'CLIENT FINAL ') : label);
  const details = [...clients, ...row.details.map((note) => language !== 'pt' && Object.hasOwn(interventions, note)
    ? interventions[note][language === 'es' ? 0 : 1] : translate(note))].join('; ');
  const label = language === 'pt' && unit ? displayedUnit.toLowerCase() : displayedUnit;
  // Only accent the generic Portuguese material prefix for display. Keep ERP
  // spellings intact in the source, catalogue lookup, references and names.
  const display = language === 'pt' && !row.commercialName
    ? designation.replace(/^marmore(?=\s)/iu, word => word[0] + (word[1] === 'A' ? 'Á' : 'á') + word.slice(2))
    : designation;
  const article = row.unitOnly ? '' : ' ' + (display || '[Descrição por confirmar]');
  return quantity + ' ' + label + article + (details ? ' (' + details + ')' : '');
}

export function desktopMaterials(rows, language = 'pt') {
  const groups = new Map();
  for (const source of rows) {
    const row = normalizeDesktopMaterial(source);
    const product = designationKey(row.description);
    const verified = row.catalogMatch === 'matched' || row.catalogMatch === 'corrected';
    // Separately extracted attributes may repeat the official name. Suppress
    // them in the key only after catalogue validation, never when in doubt.
    const extra = [row.commercialName, row.thickness, row.finish, row.reference].map((value) => {
      const field = designationKey(value);
      return verified && (' ' + product + ' ').includes(' ' + field + ' ') ? '' : field;
    });
    const identity = [
      ...[row.loadingWarehouse, row.unloadingWarehouse, row.destination, row.unit, row.unloadingLocation].map(key),
      product, ...extra,
      // Different opaque codes are compatible only when the catalogue has
      // confirmed the very same complete official commercial designation.
      verified ? 'catalog:' + key(row.description) : row.articleCode ? 'code:' + row.articleCode : '',
    ];
    const uncertain = row.quantity === '?' || !row.unit || !row.description || row.issues.length
      || (!verified && row.codeSuggestions?.length)
      || identity.some((value) => value.includes('por confirmar')) || row.labels.some((value) => value.startsWith('['));
    const id = uncertain ? Symbol() : JSON.stringify([identity, row.backing, row.labels.map(key), row.details.map(key)]);
    if (!groups.has(id)) groups.set(id, { row, sources: [], amounts: [] });
    groups.get(id).amounts.push(row);
    groups.get(id).sources.push(source);
  }
  return [...groups.values()].map(({ row, sources, amounts }) => {
    const quantity = amounts.length > 1 ? materialTotals(amounts)[0].quantity : row.quantity;
    return { ...row, quantity, sources, line: formatLine({ ...row, quantity }, language) };
  });
}

// Individual supplemental areas may have more decimal places than their
// printed sum. Compare at the precision the sheet actually displays. Never
// apply rounding to physical counts or to goods sold by area.
function matchesPrintedArea(calculated, printed) {
  const decimals = clean(printed).match(/[,.](\d{2,})$/u)?.[1];
  const [whole, fraction = ''] = calculated.split(',');
  if (!decimals || fraction.length <= decimals.length) return false;
  const scaled = BigInt(whole + fraction.slice(0, decimals.length));
  const rounded = scaled + (fraction[decimals.length] >= '5' ? 1n : 0n);
  return rounded === BigInt(clean(printed).replace(/[,.]/u, ''));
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
      const incomplete = !expected || !unit || (byStop && (!total.destination || rows.some((row) => !row.destination)))
        || scope.some((row) => !row.unit) || matching.some((row) => !amount(row.quantity));
      if (incomplete) {
        warnings.push(prefix + 'Total impresso por confirmar.');
      } else {
        const calculated = materialTotals(matching)[0]?.quantity ?? '0';
        if (calculated !== expected) {
          if (unit === 'm²' && scope.length && scope.every((row) => row.unit === 'Chapa' && row.area)
            && matchesPrintedArea(calculated, total.quantity)) continue;
          const label = unit === 'Chapa' ? 'ch' : translateLogisticsUnit(unit, expected, 'pt');
          warnings.push(prefix + 'Um total impresso diverge das quantidades lidas. '
            + expected + ' ' + label + ' na guia, ' + calculated + ' na leitura.');
        }
      }
    }
  }
  const all = [];
  for (const page of guide.pages) {
    const rows = page.lines.map((source) => source[normalized] ? source : normalizeDesktopMaterial({
      ...source, destination: source.destination || guide.unloadingWarehouse,
    }));
    check(page.totals, rows, 'p. ' + page.page + ' — ');
    all.push(...rows);
  }
  check(guide.totals, all);
  return warnings;
}
