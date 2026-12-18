import { buildPackingList, materialTotals } from './packing-list.mjs';
import { readLoad } from './desktop-totals.mjs';
import { prepareReview, reviewTotals } from './review.mjs';
import { canonicalLogisticsUnit, translateLogisticsText, translateLogisticsUnit } from './logistics-terms.mjs';
import { desktopMaterials, desktopTotalsWarnings, normalizeDesktopMaterial } from './desktop-materials.mjs';
import { desktopDestination, resolvedLocality } from './desktop-destinations.mjs';
import { matchCatalogArticle, suggestCatalogArticle } from './catalog-match.mjs';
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
      if (destination === 'Destino por confirmar') lines.push('Destino por confirmar:');
      else lines.push(language === 'pt-fr' ? `Para ${destination} / Pour ${destination}:` : `Para ${destination}:`);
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
  return readLoad(text).issue;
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
  if (results.some((result) => result.incomplete)) return pending;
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
    client,
    (!client || row.keepClassification) && translateLogisticsText(classification?.toUpperCase(), language, row),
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

// Only modify a projection. The cached document and the wording of its
// issues are still available if a correction is cleared or files change.
function desktopHeader(source, override, corrections) {
  const values = {};
  for (const field of ['loadingWarehouse', 'unloadingWarehouse']) {
    const site = warehouseInfo(override[field]);
    if (site) values[field] = site.label;
  }
  if (corrections?.has(source.id)) values.guideNumber = corrections.get(source.id);
  const number = sheetIndex(override.sheetNumber);
  const first = number && sheetIndex(number + source.pages.length - 1) ? number : null;
  const count = sheetIndex(override.sheetCount);
  const review = ({ issues }) => issues.filter((issue) => {
    if ((issue.field === 'printedPage' && first) || (issue.field === 'printedPageCount' && count)) return false;
    if (Object.hasOwn(values, issue.field)) return false;
    if (issue.field !== 'loadingWarehouse' && issue.field !== 'unloadingWarehouse') return true;
    // Preserve independent reading problems. A fully identified logistics alias
    // with an obscured suffix is usable, but retain the notice for inspection.
    if (normalized(source[issue.field]) === 'logistica e producao'
        && ['ambiguous', 'illegible'].includes(issue.reason)
        && /(?:encobert|cortad|tapad)/iu.test(issue.detail)
        && /log[ií]stica\s+e\s+produ/iu.test(issue.detail)
        && !/\bou\b|conflit|contradi|diverg|rasur|outra leitura|inconsist/iu.test(issue.detail)) {
      (values.readingNotes ??= []).push(issue);
      return false;
    }
    return !resolvedLocality(source[issue.field], issue);
  });
  return {
    ...source, issues: review(source),
    pages: source.pages.map((page, index) => ({
      ...page, issues: review(page),
      printedPage: override.sheetNumber === null ? null : first ? first + index : page.printedPage,
      printedPageCount: override.sheetCount === null ? null : count ?? page.printedPageCount,
      lines: page.lines.map((line) => ({ ...line, issues: review(line) })),
    })),
    ...values,
  };
}

// Resolve the exact same physical rows for totals, warning generation and printing.
// Keep the original reading in memory for tracing a group back to its source.
function normalizeGuide(guide, unloading, catalog, phases, original, override) {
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
    pages: guide.pages.map((page, pageIndex) => ({
      ...page, totals: totals(page.totals),
      lines: page.lines.map((source, index) => {
        const key = page.page + ':' + (index + 1);
        const routed = desktopDestination(source, unloading, override.destinations?.[key]);
        const start = phases && performance.now();
        const entries = uncertainCode(page) ? null : available;
        const matched = routed.articleCode
          ? matchCatalogArticle(routed, entries)
          : suggestCatalogArticle(routed, entries, override.articleCodes?.[key]);
        if (phases) phases.catalogMs += performance.now() - start;
        const row = normalizeDesktopMaterial(matched);
        return { ...row, original: original.pages[pageIndex].lines[index], lineNumber: index + 1,
          fileName: original.name, printedPage: sheetIndex(original.pages[pageIndex].printedPage),
          manual: Boolean(original.manual), unloadingWarehouse: unloading.id };
      }),
    })),
  };
}

function sheetIndex(value) {
  return Number.isInteger(value) && value > 0 && value <= 9999 ? value : null;
}

// Group by exact official number within one origin and physical unloading.
// Fingerprints deduplicate files, never numbers or similar-looking materials.
// A page has a physical file index (for corrections) and, when available, a
// printed index (for ordering separate photos or a mixture of PDFs and photos).
function reconcileSheets(group) {
  const families = new Map();
  const slots = [];
  let offset = 0;
  for (const { guide, sheet } of group.documents) {
    const key = sheet.guideNumber && sheet.loadingWarehouse
      ? JSON.stringify([sheet.loadingWarehouse, sheet.guideNumber]) : Symbol();
    if (!families.has(key)) families.set(key, { pages: [], totals: new Map() });
    const family = families.get(key);
    for (const total of guide.totals) {
      // A file containing one photographed sheet may repeat the printed
      // page subtotal at the root. Validate that subtotal on its own page.
      if (guide.pages.length === 1 && total.scope === 'document'
          && guide.pages[0].totals.some(t => t.scope === 'page' && t.unit === total.unit
            && t.quantity === total.quantity && t.destination === total.destination)) continue;
      family.totals.set(JSON.stringify([total.scope, total.destination, total.quantity, total.unit]), total);
    }
    for (const page of guide.pages) {
      const rows = group.rows.slice(offset, offset + page.lines.length);
      offset += page.lines.length;
      const slot = { sheet, page, rows, position: slots.length, number: sheetIndex(page.printedPage) };
      slots.push(slot);
      family.pages.push(slot);
    }
  }

  for (const { pages, totals } of families.values()) {
    function warnSheets(message, block = false) {
      const first = pages[0].sheet;
      group.warnings.push((first.guideNumber ? 'Guia ' + first.guideNumber : first.name) + ': ' + message);
      if (block) group.incomplete = true;
      for (const { sheet } of pages) sheet.needsReview = true;
    }
    const counts = new Set(pages.map(({ page }) => sheetIndex(page.printedPageCount)).filter(Boolean));
    const declared = counts.values().next().value;
    const numbers = pages.map(({ number }) => number).filter(Boolean);
    const largest = Math.max(0, ...numbers);
    if (counts.size > 1 || declared && (declared < largest || declared < pages.length)) {
      warnSheets('O número de folhas não coincide. Confira a sequência.', true);
    } else if (new Set(numbers).size !== numbers.length) {
      warnSheets('Há folhas com o mesmo número de página. Confira as fotografias antes de aprovar.', true);
    } else if (Math.max(largest, declared ?? 0) > pages.length) {
      const count = declared ? ' de ' + declared : ' de pelo menos ' + largest;
      let gap = '';
      if (numbers.length === pages.length) {
        const present = new Set(numbers);
        let first = 1;
        while (present.has(first)) first++;
        gap = ' Falta a folha ' + first + '.';
      }
      warnSheets('Folhas em falta. ' + pages.length + count + ' recebidas.' + gap, true);
    } else if (pages.length > 1 && numbers.length && numbers.length !== pages.length) {
      warnSheets('A sequência de algumas folhas está por confirmar.');
    }
    if (numbers.length === pages.length) {
      // Only replace the positions of these sheets. Other guides keep their
      // original place even when one of the analyses finishes much earlier.
      const ordered = [...pages].sort((a, b) => a.number - b.number);
      pages.forEach(({ position }, index) => { slots[position] = ordered[index]; });
    }

    // Page totals were reconciled per attachment. A document total can be
    // repeated on every sheet, but is compared against all rows only once.
    if (pages.length && totals.size) {
      const combined = pages.map(({ page }) => ({ ...page, totals: [] }));
      for (const warning of desktopTotalsWarnings({ pages: combined, totals: [...totals.values()] })) warnSheets(warning);
    }
  }
  group.rows = slots.flatMap(({ rows }) => rows);
  group.sheets = [...new Set([...slots, ...group.documents].map(({ sheet }) => sheet))];
}

// Use only complete, unambiguous identifiers. Never borrow movement fields.
function desktopHeaders(documents, overrides, corrections) {
  const headers = new Map(), families = new Map(), ids = new Set();
  for (const original of documents) {
    if (original.id && ids.has(original.id)) continue;
    ids.add(original.id);
    const guide = desktopHeader(original, overrides?.get(original.id) ?? {}, corrections);
    headers.set(original, guide);
    const no = guide.guideNumber;
    if (original.qrNote && !corrections?.has(original.id)) guide.qrNote = original.qrNote;
    else delete guide.qrNote;
    if (!validGuideNumber(no) || disputedField(guide, 'guideNumber') ||
        /…|\.{2,}|[*#]|[/.-]\s*$|(?:incomplet|parcial|ilegível)/iu.test(no)) {
      guide.guideNumber = null;
      continue;
    }
    if (!families.has(no)) families.set(no, []);
    families.get(no).push(guide);
  }
  for (const family of families.values()) {
    if (family.length < 2) continue;
    const proposals = [];
    const conflicts = [];
    for (const [field, label] of [['loadingWarehouse','carga'], ['unloadingWarehouse','descarga'], ['loadingDate','data de carga']]) {
      const known = new Map();
      const missing = [];
      let unsafe = false;
      for (const guide of family) {
        const value = guide[field];
        const canonical = field === 'loadingDate' ? validDate(value) && value : warehouse(value);
        const issues = [guide, ...guide.pages, ...guide.pages.flatMap(p => p.lines)]
          .flatMap(item => item.issues.filter(i => i.field === field));
        if (issues.some(i => i.reason === 'conflicting' || /contradi|diverg|conflit/iu.test(i.detail))) {
          unsafe = true;
        } else if (field !== 'loadingDate' && normalized(value) === 'logistica e produc'
            && issues.every(i => ['illegible','ambiguous','missing'].includes(i.reason)
              && !/\bou\b|rasur|outra leitura|inconsist/iu.test(i.detail))) {
          // A fragment never supplies evidence for another sheet.
          missing.push(guide);
        } else if (canonical && !issues.length) {
          if (!known.has(canonical)) known.set(canonical, guide);
        } else if (!clean(value) && issues.every(i => ['missing','illegible'].includes(i.reason) ||
          (i.reason === 'ambiguous' && /encobert|tapad|cortad|ileg[ií]vel/iu.test(i.detail) && !/\bou\b|rasur|outra leitura|inconsist/iu.test(i.detail)))) {
          missing.push(guide);
        } else unsafe = true;
      }
      if (missing.some(g => clean(g[field])) && !known.has('Logística')) unsafe = true;
      if (known.size > 1 || unsafe) conflicts.push([field, label]);
      if (known.size === 1 && !unsafe) {
        const donor = known.values().next().value;
        for (const guide of missing) proposals.push({guide, field, donor});
      }
    }
    if (conflicts.length) {
      for (const guide of family) guide.headerConflicts = conflicts;
      continue;
    }
    for (const {guide, field, donor} of proposals) {
      (guide.inherited ??= {})[field] = { id: donor.id, name: donor.name, value: donor[field] };
      guide[field] = donor[field];
      for (const item of [guide, ...guide.pages, ...guide.pages.flatMap(p => p.lines)]) {
        for (const issue of item.issues) {
          if (issue.field === field && issue.reason !== 'missing') (guide.readingNotes ??= []).push(issue);
        }
        item.issues = item.issues.filter(i => i.field !== field);
      }
    }
  }
  return headers;
}

export function organizeGuides(documents, {
  mobile = false, freeStop = false, route = [], date = '', desktopDate = '', catalog, phases, overrides, corrections,
} = {}) {
  const mobileStop = value => mobileWarehouse(value) ||
    (freeStop && route.includes(value) && !warehouse(value) ? value : undefined);
  const groups = new Map();
  const blocked = [];
  const sourceIds = new Set();
  if (!mobile) documents = [...documents];
  const headers = !mobile && desktopHeaders(documents, overrides, corrections);
  for (const original of documents) {
    // IDs are content fingerprints. A repeated article within a document is
    // always counted. A repeated upload of the same bytes is counted once.
    if (!mobile && original.id && sourceIds.has(original.id)) continue;
    sourceIds.add(original.id);
    const override = mobile ? null : overrides?.get(original.id) ?? {};
    let guide = mobile ? original : headers.get(original);
    const disputed = (field) => mobile
      ? guide.issues.some((issue) => issue.field === field) || guide.pages[0]?.issues.some((issue) => issue.field === field)
      : disputedField(guide, field);
    const unloading = mobile || disputed('unloadingWarehouse') ? undefined : warehouseInfo(guide.unloadingWarehouse);
    const unload = mobile ? mobileStop(guide.unloadingWarehouse) : unloading?.id;
    const tag = (message) => `${guide.name}: ${message}`;
    if (!unload || (mobile && ((!french.has(unload) && !(freeStop && !warehouse(unload))) || !route.includes(unload)))) {
      blocked.push(tag(!unload ? 'Local de descarga por confirmar.' : 'A descarga não faz parte da rota francesa selecionada.'));
      if (mobile) continue;
    }
    // A pending file never borrows a neighbouring warehouse or disappears.
    const key = unload ?? 'pending:' + (guide.id || groups.size);
    if (!groups.has(key)) groups.set(key, {
      unloading: key, rows: [], dates: new Set(), warnings: [], guideIds: [], documents: [], incomplete: !unload,
    });
    const group = groups.get(key);
    if (!mobile) {
      group.unloadingLabel = combinedLabel(group.unloadingLabel, unloading?.label);
      guide = normalizeGuide(guide, unloading ?? {}, catalog, phases, original, override);
    }
    const { warnings } = group;
    // Only the phone's explicit confirmation can resolve source ambiguities
    // and printed totals. Missing fields remain in the blocking list.
    const confirmable = mobile && freeStop ? (group.confirmable ??= []) : warnings;
    const previousWarnings = warnings.length;
    if (!mobile && guide.qrNote) warnings.push(tag(guide.qrNote +
      ' QR: ' + guide.qrNumbers.join(', ') + ' · leitura: ' + (guide.printedReading || '—')));
    if (!mobile && guide.headerConflicts) {
      for (const [field, label] of guide.headerConflicts) {
        warnings.push(tag('Informação divergente ou incerta na mesma guia (' + label + '). Confira as folhas.'));
        if (field !== 'loadingDate') group.incomplete = true;
      }
    }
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
    const report = (issues, prefix = '') => confirmable.push(...issues
      .filter(({ field }) => field !== 'guideNumber' && (mobile || field !== 'loadingDate'))
      .map(({ detail, field }) => tag(prefix + (detail || (mobile && freeStop ? 'Leitura por conferir.' : field)))));
    report(guide.issues);
    if (mobile) {
      const totalsGuide = { ...guide, pages: guide.pages.map((page) => ({
        ...page, lines: page.lines.map((row) => ({ ...row, destination: mobileStop(row.destination) ?? unload })),
      })) };
      const names = freeStop ? [...MOBILE_WAREHOUSE_NAMES, ...route] : MOBILE_WAREHOUSE_NAMES;
      for (const total of reviewTotals(prepareReview({ documents: [totalsGuide] }, names)).declared) {
        if (total.status !== 'match') {
          const detail = freeStop ? ' Impresso ' + (total.quantity || '?') + ' ' + total.unit +
            ', calculado ' + (total.calculated ?? '?') + ' ' + total.unit + '.' : '';
          confirmable.push(tag('Um total impresso diverge das quantidades lidas.' + detail));
        }
      }
    } else {
      warnings.push(...desktopTotalsWarnings({ ...guide, totals: [] }).map(tag));
    }
    let count = 0;
    for (const page of guide.pages) {
      const prefix = `p. ${page.page} — `;
      report(page.issues, prefix);
      for (const row of page.lines) {
        count++;
        const location = mobile && !freeStop ? prefix : prefix + 'linha ' + row.lineNumber + ' — ';
        report(row.issues, location);
        const uncertain = row.issues.some(({ field }) => field === 'destination') && !(freeStop && row.destination);
        const destination = mobile
          ? uncertain ? undefined : row.destination ? mobileStop(row.destination) : unload
          : row.destination;
        const resolved = destination && (!mobile || destination !== 'Logística');
        if (!mobile && !resolved) group.incomplete = true;
        if (!resolved && (mobile || unload && !row.issues.some(({ field, detail }) => field === 'destination' && detail))) {
          warnings.push(tag(location + 'Destino final por confirmar.'));
        }
        if (!quantity(row.quantity) || !clean(row.unit) || !clean(row.description)) {
          if (mobile) warnings.push(tag(location + 'Quantidade, unidade ou descrição por confirmar.'));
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
    if (!mobile) {
      const pendingManual = guide.manual && guide.manualConfirmed !== true;
      if (pendingManual) warnings.push(tag('Transcrição manual por confirmar.'));
      if (!loadingWarehouse || !count || pendingManual) group.incomplete = true;
      group.documents.push({ guide, sheet: {
        id: guide.id, name: guide.name, guideNumber, loadingWarehouse, unloadingWarehouse: unload,
        readingNotes: guide.readingNotes, inherited: guide.inherited, conflicts: guide.headerConflicts?.map(([field]) => field),
        loadingDate: guide.loadingDate, pageCount: guide.pages.length, sheetNumber: sheetIndex(guide.pages[0]?.printedPage),
        sheetCount: guide.pages.map((page) => sheetIndex(page.printedPageCount)).find(Boolean) ?? null,
        needsReview: !unload || warnings.length > previousWarnings, manual: Boolean(guide.manual),
      } });
    }
  }

  const results = [...groups.values()].map((group) => {
    if (!mobile) reconcileSheets(group);
    const { unloading, unloadingLabel, rows, dates, warnings, guideIds } = group;
    const language = documentLanguage(unloading);
    const title = !mobile && !unloadingLabel ? 'Descarga por confirmar · ' + group.sheets[0].name
      : documentTitle(unloadingLabel ?? unloading);
    const missingDate = dates.delete('');
    if (dates.size > 1) warnings.push(`${unloading}: datas de carregamento divergentes.`);
    const fallback = mobile ? date : validDate(desktopDate) ? desktopDate : '';
    const loadingDate = !missingDate && dates.size === 1 ? [...dates][0] : fallback;
    const result = { unloading, title, rows, loadingDate, guideIds: guideIds.sort() };
    if (!mobile) {
      return { ...result, unloadingLabel, sheets: group.sheets, incomplete: group.incomplete,
        ...desktopDocument(rows, language, loadingDate), warnings: [...new Set(warnings)] };
    }

    if (freeStop) return { ...result, warnings, confirmable: group.confirmable };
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

const mobileUnit = unit => {
  const value = clean(unit);
  if (/^(?:m\s*(?:2|²|\^2)|metros? quadrados?)$/iu.test(value)) return 'm²';
  if (/^chs?\.?$/iu.test(value)) return 'Chapa';
  return canonicalLogisticsUnit(value);
};

// Keep the thickness printed in the designation. Never append an independent
// thickness measurement (the adjacent "Esp" column may describe something else).
function mobileDesignation(row) {
  let label = clean(row.description);
  if (!label) return '';
  for (const extra of [row.commercialName, row.finish, row.reference].map(clean).filter(Boolean)) {
    const term = normalized(extra).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const present = new RegExp('(?<![\\p{L}\\p{N}])' + term + '(?![\\p{L}\\p{N}])', 'u');
    if (!present.test(normalized(label))) label += ' ' + extra;
  }
  return label;
}

// One draft for the entire truck. Keep the physical stop distinct from onward routing.
export function mobileList(documents, route, date, confirmed = false) {
  const errors = [], warnings = [];
  const match = value => warehouse(value) || route.find(stop => normalized(stop) === normalized(value));
  const totals = entries => (entries ?? []).filter(t => mobileUnit(t.unit) !== 'm²')
    .map(t => ({...t, unit:mobileUnit(t.unit), destination:match(t.destination) || t.destination}));
  const stops = route.map(stop => normalized(warehouse(stop) || stop));
  if (!stops.length || stops.includes('') || stops.length !== new Set(stops).size) {
    errors.push('Escolhe pelo menos uma descarga e elimina os destinos repetidos.');
  }
  const sources = documents.map(doc => ({
    ...doc,
    loadingWarehouse: warehouse(doc.loadingWarehouse) || doc.loadingWarehouse,
    unloadingWarehouse: match(doc.unloadingWarehouse) || doc.unloadingWarehouse,
    totals: totals(doc.totals),
    pages: doc.pages.map(page => ({
      ...page, totals:totals(page.totals),
      lines: page.lines.flatMap((row, i) => {
        const unit = mobileUnit(row.unit);
        if (unit === 'm²') {
          warnings.push(doc.name + ', p. ' + page.page + ', linha ' + (i + 1) +
            ' — Área em m² excluída. Confere a quantidade física na guia.');
          return [];
        }
        return [{
          ...row, lineNumber:i + 1, unit, keepClassification:true, description:mobileDesignation(row),
          destination:match(row.destination) || clean(row.destination),
        }];
      }),
    })),
  }));
  const {results, blocked} = organizeGuides(sources, {mobile:true, route, date, freeStop:true});
  errors.push(...blocked, ...results.flatMap(r => r.warnings));
  warnings.push(...results.flatMap(r => r.confirmable));
  const dates = new Set(sources.map(doc => doc.loadingDate).filter(Boolean));
  if (dates.size > 1) errors.push('As datas das guias não coincidem.');
  if (date && [...dates].some(d => d !== date)) errors.push('Confere a data selecionada com a data das guias.');
  const selected = date || (dates.size === 1 ? [...dates][0] : '');
  const loadingDate = validDate(selected) ? selected : '';
  if (!loadingDate) errors.push('Indica uma data de carregamento válida.');
  const label = loadingDate ? formatDate(loadingDate) : '—';
  const sections = [];
  const location = name => name === 'Valence' ? 'Valence / Lyon' : name;
  for (const stop of route) {
    const group = results.find(r => r.unloading === stop);
    if (!group?.rows.length) {
      errors.push('Falta uma guia com materiais para ' + stop + '.');
      continue;
    }
    const ready = row => row.quantity !== '?' && row.unit;
    const valid = group.rows.filter(ready);
    const incomplete = group.rows.filter(row => !ready(row));
    const lines = language => [
      ...groupRows(valid, language), ...incomplete.map(row => localizedRow(row, language)),
    ].map(row => {
      const onward = row.destination === stop ? '' : (language === 'pt' ? 'Para ' : 'Pour ') + location(row.destination);
      const notes = [row.notes, onward].filter(Boolean).join('; ');
      return [row.quantity, row.unit || '[Unidade por confirmar]', row.description].join(' ') + (notes ? ' (' + notes + ')' : '');
    }).join('\n');
    sections.push(location(stop).toUpperCase() + '\n' + lines('pt') + '\n\n' + lines('pt-fr'));
  }
  const subject = ['Packing List', label, route.map(location).join(' / ')].join(' — ');
  const text = sections.length ? ['Bom dia / Bonjour', 'Data de carga / Date de chargement — ' + label,
    ...sections, 'Obrigado / Merci'].join('\n\n') : '';
  if (!confirmed) errors.push(...warnings);
  return {subject, text, loadingDate, errors:[...new Set(errors)], warnings:[...new Set(warnings)]};
}

export function mobileEmail(subject, text) {
  const title = encodeURIComponent(subject.replace(/[\r\n]+/g,' '));
  const body = encodeURIComponent(text.replace(/\r\n?|\n/g,'\r\n'));
  return 'mailto:mralo@granitrans.pt?subject=' + title + '&body=' + body;
}
