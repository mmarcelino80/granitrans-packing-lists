import { buildPackingList, materialTotals } from './packing-list.mjs';
import { prepareReview, reviewTotals } from './review.mjs';
import { canonicalLogisticsUnit, translateLogisticsText, translateLogisticsUnit } from './logistics-terms.mjs';
import { desktopMaterials, desktopTotalsWarnings, normalizeDesktopMaterial } from './desktop-materials.mjs';
import { desktopDestination } from './desktop-destinations.mjs';
import { matchCatalogArticle } from './catalog-match.mjs';
import {
  combinedLabel, FRENCH_WAREHOUSES, MOBILE_WAREHOUSE_NAMES, warehouse, warehouseInfo, WAREHOUSES,
} from './worker/warehouses.mjs';

export { WAREHOUSES };
const french = new Set(FRENCH_WAREHOUSES);
const clean = (value) => value?.trim().replace(/\s+/gu, ' ') ?? '';
const normalized = (value) => clean(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const mobileWarehouse = (value) => MOBILE_WAREHOUSE_NAMES.find((place) => normalized(place) === normalized(value));
const quantity = (value) => /^\d+(?:[,.]\d+)?$/u.test(clean(value)) && Number(clean(value).replace(',', '.')) > 0;
const formatDate = (date) => date?.split('-').reverse().join('/');

function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date) || date.startsWith('0000')) return false;
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(date);
}

// The approved text, including manual corrections, is the source of the PDF date.
export function desktopLoadingDate(text) {
  const headings = text.split(/\r\n|[\n\r\f\v\u0085\u2028\u2029]/u).map((line) =>
    /^\s*(?:Data de carga(?: \/ Date de chargement)?|Fecha de carga)\s*:\s*(.*)$/iu.exec(line)).filter(Boolean);
  if (headings.length !== 1) return '';
  const match = /^(\d{2})\/(\d{2})\/(\d{4})\s*$/u.exec(headings[0][1]);
  const date = match ? [match[3], match[2], match[1]].join('-') : '';
  return validDate(date) ? date : '';
}

// Mirror the Worker without normalizing identifiers, including internal spaces.
const guidePlaceholder = /^(?:n\s*\/\s*a|n\.d\.|\[guia por confirmar\]|null|undefined|ileg[íi]vel|ausente|desconhecido|sem n[úu]mero|em falta|por confirmar|n[ãa]o (?:identificado|dispon[íi]vel|indicado|leg[íi]vel|consta|aplic[áa]vel))$/iu;

export function validGuideNumber(value) {
  return typeof value === 'string' && value.length <= 2000 && /[\p{L}\p{N}]/u.test(value)
    && !/[\p{Cc}\p{Zl}\p{Zp}?\uFFFD]/u.test(value) && !guidePlaceholder.test(clean(value));
}

export function desktopGuideSuffix(numbers, language = 'pt') {
  const unique = [...new Set(numbers.map((value) => validGuideNumber(value) ? value : null))];
  if (!unique.length) unique.push(null);
  const label = {
    pt: ['Guia', 'Guias'], es: ['Guía', 'Guías'], 'pt-fr': ['Guia / Bon', 'Guias / Bons'],
  }[language][unique.length === 1 ? 0 : 1];
  return '(' + label + ' ' + unique.map((number) => number ?? '[Guia por confirmar]').join(', ') + ')';
}

export function documentLanguage(unloading) {
  return warehouseInfo(unloading)?.language ?? 'pt';
}

export function documentTitle(unloading) {
  return 'PACKING LIST - ' + ({
    pt: `Descarga em ${unloading}`,
    es: `Descarga en ${unloading}`,
    'pt-fr': `Descarga em ${unloading} / Déchargement à ${unloading}`,
  })[documentLanguage(unloading)];
}

function desktopDocument(rows, language, date) {
  const dateLabel = { pt: 'Data de carga', es: 'Fecha de carga', 'pt-fr': 'Data de carga / Date de chargement' };
  const lines = [dateLabel[language] + ': ' + (date ? formatDate(date) : '[Data por confirmar]'), ''];
  const groups = new Map();
  for (const row of rows) {
    // Missing loading sites must never cause different guides to be combined.
    const key = row.loadingWarehouse ?? row.guideId;
    if (!groups.has(key)) groups.set(key, { name: undefined, numbers: new Set(), stops: new Map() });
    const origin = groups.get(key);
    origin.name = combinedLabel(origin.name, row.loadingLabel);
    const { stops, numbers } = groups.get(key);
    // Collect before grouping by destination or material to preserve attachment order.
    numbers.add(row.guideNumber);
    if (!stops.has(row.destination)) stops.set(row.destination, []);
    stops.get(row.destination).push(row);
  }
  const origins = [];
  const materials = [];
  for (const { name, stops, numbers } of groups.values()) {
    origins.push({ name, guideNumbers: [...numbers].filter(validGuideNumber) });
    const origin = name?.toUpperCase() ?? '[Local de carga por confirmar]';
    lines.push('De ' + origin + ' ' + desktopGuideSuffix([...numbers], language), '');
    for (const [id, group] of stops) {
      const destination = group.reduce((name, row) => combinedLabel(name, row.destinationLabel), undefined) ?? id;
      lines.push(language === 'pt-fr' ? `Para ${destination} / Pour ${destination}:` : `Para ${destination}:`);
      for (const material of desktopMaterials(group, language)) {
        const { line } = material;
        materials.push(material);
        lines.push((language === 'pt-fr' && !line.startsWith('?') ? '-' : '') + line);
      }
      lines.push('');
    }
  }
  return { text: lines.join('\n'), origins, originCount: origins.length, materials };
}

export function desktopReviewIssue(text, originCount) {
  if (!desktopLoadingDate(text)) return 'Indique uma única data de carga válida no formato DD/MM/AAAA.';
  if (/^\s*-?\? |Destino por confirmar|\[[^\]\n]*por confirmar\]/imu.test(text)) {
    return 'Corrija os campos por confirmar no texto antes de aprovar.';
  }
  const origins = text.split(/^De[ \t]+(?=\S)/imu).slice(1);
  if (!origins.length || origins.length < originCount || origins.some((section) => !/^Para .+:\s*\n\s*\S/imu.test(section))) {
    return 'Mantenha uma linha «De ARMAZÉM (Guia …)» por origem, seguida do destino e dos materiais.';
  }
  for (const section of origins) {
    const heading = section.split(/\r?\n/u, 1)[0].trim();
    const suffix = /^.+\s+\(Gu[ií]as?(?: \/ Bons?)?(.*)\)$/iu.exec(heading);
    if (!suffix || !/^\s/u.test(suffix[1]) || !suffix[1].slice(1).split(', ').every(validGuideNumber)) {
      return 'Confirme o número da guia junto de cada armazém de carga.';
    }
  }
  return '';
}

// Only these two physical discharges share a file. Their drafts stay separate.
export function desktopPDFPlans(results) {
  const negrais = results.find((result) => result.unloading === 'Negrais');
  const logistics = results.find((result) => result.unloading === 'Logística');
  const plans = [];
  let paired = false;
  for (const result of results) {
    if (negrais && logistics && (result === negrais || result === logistics)) {
      if (!paired) plans.push({ results: [negrais, logistics] });
      paired = true;
    } else {
      plans.push({ results: [result] });
    }
  }
  return plans;
}

export function desktopPDFExport({ results }, getDraft) {
  const pending = { ready: false, fileName: '', issue: '' };
  const places = results.map(({ unloading }) => unloading);
  const joint = places.length === 2 && places[0] === 'Negrais' && places[1] === 'Logística';
  if (!joint && (places.length !== 1 || !WAREHOUSES.includes(places[0]))) return pending;
  const drafts = results.map(getDraft);
  const dates = drafts.map((draft) => desktopLoadingDate(draft?.text ?? ''));
  if (dates.some((date) => !date)) return pending;
  if (joint && dates[0] !== dates[1]) {
    return { ...pending, issue: 'Confirme a mesma data de carga em Negrais e Logística antes de descarregar o PDF conjunto.' };
  }
  if (!drafts.every((draft, index) => draft.approved && !desktopReviewIssue(draft.text, results[index].originCount))) {
    return pending;
  }
  const prefix = dates[0].replaceAll('-', '') + ' - PACKING LIST - Descarga ';
  // Keep the slash in the document. Windows does not allow it in a filename.
  const labels = results.map(({ unloading, unloadingLabel }) =>
    warehouse(unloadingLabel) === unloading ? warehouseInfo(unloadingLabel).label : unloading);
  const location = (places[0] === 'Santiago' ? 'en ' : 'em ') + labels.join(' e ').replaceAll(' / ', ' - ');
  return { ready: true, fileName: prefix + location + '.pdf', issue: '' };
}

const standaloneNotes = new Set(['stock', 'encomenda', 'escovar', 'encosto']);

function notesFor(row, language) {
  const notes = clean(row.notes).split(/\s*;\s*|\s+\+\s+/u).filter(Boolean);
  const classification = notes.find((note) => ['stock', 'encomenda'].includes(normalized(note)));
  const client = row.client ? (language === 'pt-fr' ? 'client ' : 'cliente ') + row.client : null;
  return [
    client ?? translateLogisticsText(classification?.toUpperCase(), language, row),
    ...notes.filter((note) => note !== classification).map((note) =>
      translateLogisticsText(standaloneNotes.has(normalized(note)) ? note.toUpperCase() : note, language, row)),
  ].filter(Boolean).join('; ');
}

function localizedRow(row, language) {
  return {
    ...row,
    unit: translateLogisticsUnit(row.unit, row.quantity, language),
    description: translateLogisticsText(row.description, language, row),
    notes: notesFor(row, language),
  };
}

function groupRows(rows, language) {
  const groups = new Map();
  for (const row of rows) {
    const unit = canonicalLogisticsUnit(row.unit);
    const key = JSON.stringify([row.destination, row.description, row.commercialName, row.thickness, row.finish, row.client, unit, notesFor(row, language), row.reference]);
    if (!groups.has(key)) groups.set(key, { ...row, unit, amounts: [] });
    groups.get(key).amounts.push({ quantity: row.quantity, unit });
  }
  return [...groups.values()].map(({ amounts, ...row }) => {
    const [{ quantity: count }] = materialTotals(amounts);
    return localizedRow({ ...row, quantity: count }, language);
  });
}

function disputedField(guide, field) {
  const disputed = ({ issues }) => issues.some((issue) => issue.field === field);
  return disputed(guide) || guide.pages.some((page) => disputed(page) || page.lines.some(disputed));
}

// Resolve the exact same physical rows for totals, warning generation and printing.
// Keep the original reading in memory for tracing a group back to its source.
function normalizeGuide(guide, unloading, catalog, phases) {
  const uncertainCode = ({ issues }) => issues.some(({ field }) => field === 'articleCode');
  const available = uncertainCode(guide) ? null : catalog;
  function totals(items) {
    return items.map((item) => {
      if (item.scope !== 'destination') return item;
      const destination = normalized(item.destination) === 'franca' ? unloading.id : warehouse(item.destination);
      return { ...item, destination };
    });
  }
  return {
    ...guide, unloadingWarehouse: unloading.id, totals: totals(guide.totals),
    pages: guide.pages.map((page) => ({
      ...page, totals: totals(page.totals),
      lines: page.lines.map((source, index) => {
        const routed = desktopDestination(source, unloading);
        const start = phases && performance.now();
        const matched = matchCatalogArticle(routed, available && !uncertainCode(page) ? available : null);
        if (phases) phases.catalogMs += performance.now() - start;
        const row = normalizeDesktopMaterial(matched);
        return { ...row, original: source, lineNumber: index + 1, unloadingWarehouse: unloading.id };
      }),
    })),
  };
}

export function organizeGuides(documents, { mobile = false, route = [], date = '', desktopDate = '', catalog, phases } = {}) {
  const groups = new Map();
  const blocked = [];
  const sourceIds = new Set();
  for (const original of documents) {
    // IDs are content fingerprints. A repeated article within a document is
    // always counted. A repeated upload of the same bytes is counted once.
    if (!mobile && original.id && sourceIds.has(original.id)) continue;
    sourceIds.add(original.id);
    let guide = original;
    const disputed = (field) => guide.issues.some((issue) => issue.field === field)
      || guide.pages[0]?.issues.some((issue) => issue.field === field);
    const unloading = warehouseInfo(guide.unloadingWarehouse);
    const unload = mobile ? mobileWarehouse(guide.unloadingWarehouse)
      : disputed('unloadingWarehouse') ? undefined : unloading?.id;
    const tag = (message) => `${guide.name}: ${message}`;
    if (!unload || (mobile && (!french.has(unload) || !route.includes(unload)))) {
      blocked.push(tag(!unload ? 'Local de descarga por confirmar.' : 'A descarga não faz parte da rota francesa selecionada.'));
      continue;
    }
    if (!groups.has(unload)) groups.set(unload, { unloading: unload, rows: [], dates: new Set(), warnings: [], guideIds: [] });
    const group = groups.get(unload);
    if (!mobile) {
      group.unloadingLabel = combinedLabel(group.unloadingLabel, unloading.label);
      guide = normalizeGuide(original, unloading, catalog, phases);
    }
    const { warnings } = group;
    group.guideIds.push(guide.id);
    let guideNumber = null;
    if (mobile) {
      if (/^\d{4}-\d\d-\d\d$/u.test(guide.loadingDate ?? '')) group.dates.add(guide.loadingDate);
    } else {
      if (validGuideNumber(guide.guideNumber) && !disputedField(guide, 'guideNumber')) guideNumber = guide.guideNumber;
      if (!guideNumber) warnings.push(tag('Número de guia por confirmar.'));
      const sourceDate = validDate(guide.loadingDate) && !disputedField(guide, 'loadingDate') ? guide.loadingDate : '';
      if (!sourceDate) warnings.push(tag('Data de carga por confirmar.'));
      group.dates.add(sourceDate);
    }
    const loadingWarehouse = mobile ? mobileWarehouse(guide.loadingWarehouse)
      : disputed('loadingWarehouse') ? undefined : warehouse(guide.loadingWarehouse);
    const loadingLabel = loadingWarehouse && warehouseInfo(guide.loadingWarehouse).label;
    if (!loadingWarehouse) warnings.push(tag('Local de carga por confirmar.'));
    const report = (issues, prefix = '') => warnings.push(...issues
      .filter(({ field }) => field !== 'guideNumber' && (mobile || field !== 'loadingDate'))
      .map(({ detail, field }) => tag(prefix + (detail || field))));
    report(guide.issues);
    if (mobile) {
      const totalsGuide = { ...guide, pages: guide.pages.map((page) => ({
        ...page, lines: page.lines.map((row) => ({ ...row, destination: mobileWarehouse(row.destination) ?? unload })),
      })) };
      for (const total of reviewTotals(prepareReview({ documents: [totalsGuide] }, MOBILE_WAREHOUSE_NAMES)).declared) {
        if (total.status !== 'match') warnings.push(tag('Um total impresso diverge das quantidades lidas.'));
      }
    } else {
      warnings.push(...desktopTotalsWarnings(guide).map(tag));
    }
    let count = 0;
    for (const page of guide.pages) {
      const prefix = `p. ${page.page} — `;
      report(page.issues, prefix);
      for (const row of page.lines) {
        count++;
        const location = mobile ? prefix : prefix + 'linha ' + row.lineNumber + ' — ';
        report(row.issues, location);
        const uncertain = row.issues.some(({ field }) => field === 'destination');
        const destination = mobile
          ? uncertain ? undefined : row.destination ? mobileWarehouse(row.destination) : unload
          : row.destination;
        const resolved = destination && (!mobile || destination !== 'Logística');
        if (!resolved && (mobile || !row.issues.some(({ field, detail }) => field === 'destination' && detail))) {
          warnings.push(tag(location + 'Destino final por confirmar.'));
        }
        if (!quantity(row.quantity) || !clean(row.unit) || !clean(row.description)) {
          if (mobile) warnings.push(tag(prefix + 'Quantidade, unidade ou descrição por confirmar.'));
          else {
            for (const [field, missing, message] of [
              ['quantity', !quantity(row.quantity), 'Quantidade por confirmar.'],
              ['unit', !clean(row.unit), 'Unidade por confirmar.'],
              ['description', !clean(row.description), 'Descrição por confirmar.'],
            ]) {
              if (missing && !row.issues.some((issue) => issue.field === field)) warnings.push(tag(location + message));
            }
          }
        }
        group.rows.push({
          ...row, destination: resolved ? destination : 'Destino por confirmar',
          quantity: quantity(row.quantity) ? clean(row.quantity) : '?',
          unit: clean(row.unit), description: clean(row.description) || '[Descrição por confirmar]',
          guideId: guide.id, page: page.page, loadingWarehouse, ...(!mobile && { guideNumber, loadingLabel }),
        });
      }
    }
    if (!count) warnings.push(tag('Nenhum material identificado.'));
  }

  const results = [...groups.values()].map(({ unloading, unloadingLabel, rows, dates, warnings, guideIds }) => {
    const language = documentLanguage(unloading);
    const title = documentTitle(unloadingLabel ?? unloading);
    const missingDate = dates.delete('');
    if (dates.size > 1) warnings.push(`${unloading}: datas de carregamento divergentes.`);
    const fallback = mobile ? date : validDate(desktopDate) ? desktopDate : '';
    const loadingDate = !missingDate && dates.size === 1 ? [...dates][0] : fallback;
    const result = { unloading, title, rows, loadingDate, guideIds: guideIds.sort() };
    if (!mobile) {
      return { ...result, unloadingLabel, ...desktopDocument(rows, language, loadingDate), warnings: [...new Set(warnings)] };
    }

    // Keep the French mobile TXT workflow and its original totals independent.
    const valid = rows.filter((row) => row.quantity !== '?' && row.unit);
    const materials = [...groupRows(valid, language), ...rows.filter((row) => !valid.includes(row)).map((row) => localizedRow(row, language))];
    const stops = [...new Set(materials.map((row) => row.destination))];
    const text = buildPackingList({
      date: loadingDate, route, sectionRoute: [...new Set([...route, ...stops])], materials,
    });
    if (!loadingDate) warnings.push(`${unloading}: data de carregamento por confirmar.`);
    return { ...result, text, warnings: [...new Set(warnings)] };
  });
  return { results, blocked };
}
