import { buildPackingList, materialTotals } from './packing-list.mjs';
import { prepareReview, reviewTotals } from './review.mjs';
import { canonicalLogisticsUnit, translateLogisticsText, translateLogisticsUnit } from './logistics-terms.mjs';
import { desktopMaterials, desktopTotalsWarnings } from './desktop-materials.mjs';

export const WAREHOUSES = Object.freeze([
  'Negrais', 'Braga', 'Penafiel', 'Coimbra', 'Batalha', 'Loulé', 'Logística',
  'Santiago', 'Paris', 'Thionville', 'Valence',
]);
const french = new Set(['Paris', 'Thionville', 'Valence']);
const clean = (value) => value?.trim().replace(/\s+/gu, ' ') ?? '';
const normalized = (value) => clean(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const warehouse = (value) => WAREHOUSES.find((place) => normalized(place) === normalized(value));
const quantity = (value) => /^\d+(?:[,.]\d+)?$/u.test(clean(value)) && Number(clean(value).replace(',', '.')) > 0;
const formatDate = (date) => date?.split('-').reverse().join('/');

export function documentLanguage(unloading) {
  return french.has(unloading) ? 'pt-fr' : unloading === 'Santiago' ? 'es' : 'pt';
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
  const lines = date ? [`${dateLabel[language]}: ${formatDate(date)}`, ''] : [];
  const origins = new Map();
  for (const row of rows) {
    // Missing loading sites must never cause different guides to be combined.
    const key = row.loadingWarehouse ?? row.guideId;
    if (!origins.has(key)) origins.set(key, { name: row.loadingWarehouse, stops: new Map() });
    const { stops } = origins.get(key);
    if (!stops.has(row.destination)) stops.set(row.destination, []);
    stops.get(row.destination).push(row);
  }
  for (const { name, stops } of origins.values()) {
    lines.push('De ' + (name?.toUpperCase() ?? '[Local de carga por confirmar]'), '');
    for (const [destination, group] of stops) {
      lines.push(language === 'pt-fr' ? `Para ${destination} / Pour ${destination}:` : `Para ${destination}:`);
      for (const { line } of desktopMaterials(group, language)) {
        lines.push((language === 'pt-fr' && !line.startsWith('?') ? '-' : '') + line);
      }
      lines.push('');
    }
  }
  return { text: lines.join('\n'), originCount: origins.size };
}

export function desktopReviewIssue(text, originCount) {
  if (/^\s*-?\? |Destino por confirmar|\[[^\]\n]*por confirmar\]/imu.test(text)) {
    return 'Corrija os campos por confirmar no texto antes de aprovar.';
  }
  const origins = text.split(/^De[ \t]+(?=\S)/imu).slice(1);
  if (origins.length < originCount || origins.some((section) => !/^Para .+:\s*\n\s*\S/imu.test(section))) {
    return 'Mantenha uma linha «De ARMAZÉM» por origem, seguida do destino e dos materiais.';
  }
  return '';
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

export function organizeGuides(documents, { mobile = false, route = [], date = '' } = {}) {
  const groups = new Map();
  const blocked = [];
  for (const guide of documents) {
    const disputed = (field) => guide.issues.some((issue) => issue.field === field)
      || guide.pages[0]?.issues.some((issue) => issue.field === field);
    const unload = !mobile && disputed('unloadingWarehouse') ? undefined : warehouse(guide.unloadingWarehouse);
    const tag = (message) => `${guide.name}: ${message}`;
    if (!unload || (mobile && (!french.has(unload) || !route.includes(unload)))) {
      blocked.push(tag(!unload ? 'Local de descarga por confirmar.' : 'A descarga não faz parte da rota francesa selecionada.'));
      continue;
    }
    if (!groups.has(unload)) groups.set(unload, { unloading: unload, rows: [], dates: new Set(), warnings: [], guideIds: [] });
    const group = groups.get(unload);
    const { warnings } = group;
    group.guideIds.push(guide.id);
    if (/^\d{4}-\d\d-\d\d$/u.test(guide.loadingDate ?? '')) group.dates.add(guide.loadingDate);
    const loadingWarehouse = !mobile && disputed('loadingWarehouse') ? undefined : warehouse(guide.loadingWarehouse);
    if (!loadingWarehouse) warnings.push(tag('Local de carga por confirmar.'));
    const report = (issues, prefix = '') => warnings.push(...issues.map(({ detail, field }) => tag(prefix + (detail || field))));
    report(guide.issues);
    if (mobile) {
      const totalsGuide = { ...guide, pages: guide.pages.map((page) => ({
        ...page, lines: page.lines.map((row) => ({ ...row, destination: warehouse(row.destination) ?? unload })),
      })) };
      for (const total of reviewTotals(prepareReview({ documents: [totalsGuide] }, WAREHOUSES)).declared) {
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
        report(row.issues, prefix);
        const uncertain = row.issues.some(({ field }) => field === 'destination');
        const destination = uncertain ? undefined : row.destination ? warehouse(row.destination) : unload;
        const resolved = destination && (!mobile || destination !== 'Logística');
        if (!resolved && (mobile || !row.issues.some(({ field, detail }) => field === 'destination' && detail))) {
          warnings.push(tag(prefix + 'Destino final por confirmar.'));
        }
        if (!quantity(row.quantity) || !clean(row.unit) || !clean(row.description)) {
          warnings.push(tag(prefix + 'Quantidade, unidade ou descrição por confirmar.'));
        }
        group.rows.push({
          ...row, destination: resolved ? destination : 'Destino por confirmar',
          quantity: quantity(row.quantity) ? clean(row.quantity) : '?',
          unit: clean(row.unit), description: clean(row.description) || '[Descrição por confirmar]',
          guideId: guide.id, page: page.page, loadingWarehouse,
        });
      }
    }
    if (!count) warnings.push(tag('Nenhum material identificado.'));
  }

  const results = [...groups.values()].map(({ unloading, rows, dates, warnings, guideIds }) => {
    const language = documentLanguage(unloading);
    const title = documentTitle(unloading);
    if (dates.size > 1) warnings.push(`${unloading}: datas de carregamento divergentes.`);
    const loadingDate = dates.size === 1 ? [...dates][0] : date;
    const result = { unloading, title, rows, loadingDate, guideIds: guideIds.sort() };
    if (!mobile) {
      return { ...result, ...desktopDocument(rows, language, loadingDate), warnings: [...new Set(warnings)] };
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
