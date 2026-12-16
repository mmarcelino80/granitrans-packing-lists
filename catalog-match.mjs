import { desktopArticleDescription, normalizeDesktopMaterial } from './desktop-materials.mjs';

// These comparisons are for descriptions only. The article key is opaque.
const compact = (value) => value.replace(/(\d)\s+(mm|cm)\b/giu, '$1$2');
const fold = (value) => compact(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const includesField = (text, field) => (' ' + text + ' ').includes(' ' + field + ' ');
// Accept punctuation around attributes but keep decimal references intact.
const attributeText = (value) => fold(value).replace(/[()]|[,.;:](?=\s|$)/gu, ' ').trim().replace(/\s+/gu, ' ');
const disputed = new Set(['description', 'commercialName', 'thickness', 'finish', 'reference', 'unit']);
const reserved = [
  /^(?:granito|marmore|quartzo|quartzito|ceramica|pedra|calcario|porcelanico|ardosia|travertino)$/u,
  /^(?:branc[oa]|cinzent[oa]|negr[oa]|pret[oa]|azul|verde|rosa|bege|vermelh[oa]|amarel[oa]|castanh[oa])$/u,
  /^(?:polid[oa]|acetinad[oa]|escovad[oa]|flamejad[oa]|bujardad[oa]|amaciad[oa]|brut[oa]|mate|matte|silk|couro|pele)$/u,
  /^(?:stock|encomenda|cliente|encosto|formato|acabamento|ref|referencia|codigo)$/u,
];

// The local reverse index doubles as the veto for apparent OCR typos.
// Keep all keys for an exact name, including leading zeroes. Never pick
// the first of several candidates and never expose catalogue names in logs.
const knownNames = new WeakMap();
export function indexCatalogNames(articles) {
  if (!articles) return articles;
  const names = new Map();
  for (const [code, value] of articles) {
    const name = fold(desktopArticleDescription(value));
    if (!name) continue;
    if (!names.has(name)) names.set(name, []);
    names.get(name).push(code);
  }
  knownNames.set(articles, names);
  return articles;
}

// Accept just one substituted letter inside the model, between unchanged
// words and before a corroborating measurement/reference. Never edit the
// leading brand, a finish, a size, a short suffix or a punctuated identifier.
function modelTypo(row, reading, official) {
  const left = reading.split(' ');
  const right = official.split(' ');
  if (left.length !== right.length) return false;
  const i = left.findIndex((word, index) => word !== right[index]);
  if (i < 1 || left.some((word, index) => index !== i && word !== right[index])) return false;
  if (!/^[a-z]{2,}$/u.test(left[i - 1]) || !/^[a-z]{2,}$/u.test(left[i + 1] ?? '')
    || left.findIndex((word) => /\d/u.test(word)) <= i + 1) return false;
  const changes = [left[i], right[i]];
  if (left[i].length !== right[i].length || !changes.every((word) => /^[a-z]{3,}$/u.test(word))) return false;
  if ([left[i - 1], ...changes].some((word) => reserved.some((pattern) => pattern.test(word)))) return false;
  if (row.commercialName && fold(row.commercialName) !== left[0]
    && !changes.some((word) => includesField(fold(row.commercialName), word))) return false;
  if (changes.some((word) => includesField(fold(row.reference), word))) return false;
  return [...left[i]].filter((letter, index) => letter !== right[i][index]).length === 1;
}

// Align a separately extracted commercial name with the accepted spelling
// so grouping and translation use the same protected substring as the line.
function alignedName(name, reading, description) {
  if (!name) return '';
  const phrase = fold(name);
  for (const text of [reading, fold(description)]) {
    const position = (' ' + text + ' ').indexOf(' ' + phrase + ' ');
    if (position === -1) continue;
    const start = position ? text.slice(0, position).split(' ').length : 0;
    return compact(description).split(' ').slice(start, start + phrase.split(' ').length).join(' ');
  }
  return null;
}

function conflict(row) {
  const detail = 'Divergência entre a guia e o catálogo de artigos. Confira a designação e os atributos antes de aprovar.';
  return { ...row, catalogMatch: 'conflict', issues: [...row.issues, { field: 'catalog', reason: 'conflicting', detail }] };
}

// A missing article key is optional. Offer only exact designation matches
// which also pass all normal unit, finish, reference, brand and thickness
// guards. Selection is explicit and rechecked against the current snapshot.
export function suggestCatalogArticle(source, catalog, selected) {
  if (!(catalog instanceof Map) || source.articleCode?.trim()) return source;
  if (!knownNames.has(catalog)) indexCatalogNames(catalog);
  const row = normalizeDesktopMaterial(source);
  if (!row.unit || !row.description || row.issues.some(({ field }) => disputed.has(field))) return source;
  const keys = knownNames.get(catalog).get(fold(row.description));
  if (!keys?.length) return source;
  const issues = source.issues.filter(({ field }) => field !== 'articleCode');
  const codeSuggestions = [];
  let confirmed;
  for (const articleCode of keys) {
    if (!articleCode.trim() || /[?\uFFFD\p{Cc}\p{Zl}\p{Zp}]/u.test(articleCode)) continue;
    const candidate = matchCatalogArticle({ ...source, issues, articleCode }, catalog);
    if (candidate.catalogMatch !== 'matched') continue;
    codeSuggestions.push(articleCode);
    if (selected === articleCode) confirmed = candidate;
  }
  if (!codeSuggestions.length) return source;
  return { ...(confirmed ?? source), codeSuggestions };
}

// Look up one exact key before final normalization. A miss takes the original
// path. A hit reuses the same idempotent projection as totals and grouping,
// changing only the commercial text, never the source or its instructions.
export function matchCatalogArticle(source, catalog) {
  const code = source.articleCode;
  if (!catalog || typeof code !== 'string' || !code.trim() || /[?\uFFFD\p{Cc}\p{Zl}\p{Zp}]/u.test(code)
    || source.issues?.some(({ field }) => field === 'articleCode')) return source;
  const value = catalog.get(code);
  if (typeof value !== 'string' || !value.trim()) return source;
  const row = normalizeDesktopMaterial(source);
  const description = desktopArticleDescription(value, row);
  if (!row.unit || !row.description || !description || row.issues.some(({ field }) => disputed.has(field))) {
    return conflict(row);
  }
  const reading = fold(row.description);
  const official = fold(description);
  if (reading !== official && (!modelTypo(row, reading, official)
    || knownNames.get(catalog)?.has(fold(desktopArticleDescription(row.description))))) return conflict(row);
  const commercialName = alignedName(row.commercialName, reading, description);
  const attributes = attributeText(description);
  const reference = attributeText(row.reference);
  if (commercialName === null || [row.thickness, row.finish].some((field) => field &&
    !includesField(attributes, attributeText(field)))
    || (reference && !includesField(attributes, reference) && !includesField(attributeText(row.notes), reference))) return conflict(row);
  return { ...row, description, commercialName, catalogMatch: reading === official ? 'matched' : 'corrected' };
}
