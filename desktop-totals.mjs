import { materialTotals } from './packing-list.mjs';
import { desktopUnitForms } from './logistics-terms.mjs';

const forms = [...desktopUnitForms,
  ['par','pares','par','pares','paire','paires'],
  ['amostra','amostras','muestra','muestras','échantillon','échantillons'],
  ['saco','sacos','saco','sacos','sac','sacs'],
  ['rolo','rolos','rollo','rollos','rouleau','rouleaux'],
  ['volume','volumes','bulto','bultos','colis','colis'],
  ['caixote','caixotes','cajón','cajones','caisse en bois','caisses en bois'],
  ['bloco','blocos','bloque','bloques','bloc','blocs'],
  ['t','t','t','t','t','t','tonelada','toneladas'],
  ['l','l','l','l','l','l','litro','litros'],
];
const key = s => s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/\s+/gu,' ').replace(/\.$/u,'');
const aliases = new Map(forms.flatMap(group => group.map(word => [key(word), group])));
for (const [word, unit] of [['chs','ch'],['pal','palete'],['pç','peça'],['pçs','peça'],['m^2','m²'],['m^3','m³']]) {
  aliases.set(key(word), aliases.get(key(unit)));
}
const continuous = new Set(['m²','m³','m','kg','l','t']);
const headings = {pt:'TOTAL DA CARGA', es:'TOTAL DE LA CARGA', 'pt-fr':'TOTAL DA CARGA / TOTAL DU CHARGEMENT'};
const unitOrder = ['Chapa','Palete','cavalete'];
const rowBreak = /\r\n|[\n\r\f\v\u0085\u2028\u2029]/u;

function validated(quantity, unit) {
  const group = aliases.get(key(unit));
  if (!group || !/^\d{1,15}(?:[.,]\d{1,9})?$/u.test(quantity) || !/[1-9]/u.test(quantity)) return null;
  if (!continuous.has(group[0]) && /[.,]\d*[1-9]/u.test(quantity)) return null;
  return { quantity, unit:group[0] };
}

// Read the physical prefix only. Measurements embedded in a designation
// are never additive. The optional dash is the French list marker.
function movement(line, language) {
  const match = /^(-?)(\d+(?:[.,]\d+)?)\s*([\p{L}²³^0-9.]+(?:\s+(?:quadrados?|cúbicos?|lineares?|en bois))?)(?:\s+(.+))?$/iu.exec(line);
  if (!match || match[1] && language !== 'pt-fr') return null;
  const amount = validated(match[2], match[3]);
  if (!amount) return null;
  const description = match[4] ?? '';
  // Two movements pasted on one line cannot be counted safely.
  if (/(?:^|[;|+·]|\s(?:e|y|et)\s)\s*-?\d+(?:[.,]\d+)?\s*(?:ch(?:apas?)?|paletes?|cavaletes?|caixas?|tablas?|palés?|palettes?|tranches?|kg|m[²³23]|unidades?)(?![\p{L}\d])/iu.test(description)) return null;
  if (/^(?:sub)?total\b/iu.test(description)) return null;
  return { ...amount, description, prefix:line.slice(0, line.length - description.length) };
}

function quantities(rows) {
  return materialTotals(rows).map(({quantity, unit}) => ({quantity, group:aliases.get(key(unit))}))
    .sort((a,b) => rank(a) - rank(b));
}
function rank({group}) {
  const i = unitOrder.indexOf(group[0]);
  return i < 0 ? unitOrder.length : i;
}

function format(rows, language, short) {
  return quantities(rows).map(({quantity, group}) => {
    const n = quantity === '1' ? 0 : 1;
    const label = i => group[i + n].toLowerCase();
    let unit = label(0);
    if (language === 'es') unit = label(2);
    if (language === 'pt-fr' && label(4) !== unit) unit += ' / ' + label(4);
    if (short && group[0] === 'Chapa' && language === 'pt') unit = 'ch';
    if (['m²','m³'].includes(group[0]) && quantity.includes(',')) {
      const [whole, fraction] = quantity.split(',');
      quantity = whole + ',' + fraction.padEnd(2, '0');
    }
    return quantity + ' ' + unit;
  }).join(' · ');
}

export function summarizeMovements(rows) {
  if (!rows?.length) return '';
  const safe = rows.map(row => movement([row.quantity, row.unit, row.description].join(' ').trim(), 'pt'));
  return safe.every(Boolean) ? format(safe, 'pt', true) : '';
}

export function readLoad(text) {
  const language = /^\s*Fecha de carga\s*:/imu.test(text) ? 'es'
    : /^\s*Data de carga \/ Date de chargement\s*:/imu.test(text) ? 'pt-fr' : 'pt';
  const lines = text.split(rowBreak);
  const origins = [];
  const moves = [];
  let section, destination, dated = false;
  const fail = (index, detail) => ({ issue:'Linha ' + (index + 1) + ' · ' + detail + ' Totais por confirmar.' });
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(?:Data de carga(?: \/ Date de chargement)?|Fecha de carga)\s*:/iu.test(line)) {
      if (dated || section) return fail(index,'Mantenha uma única data no início.');
      dated = true;
    } else if (/^De\s+\S/iu.test(line)) {
      if (section && !destination?.length) return fail(index,'Faltam materiais na origem anterior.');
      section = {index, rows:[]};
      origins.push(section);
      destination = null;
    } else if (/^Para\s+[^:]+:\s*$/iu.test(line)) {
      if (!section || destination?.length === 0) return fail(index,'Verifique a origem e o destino anterior.');
      destination = [];
    } else {
      if (!destination) return fail(index,'Indique a origem e o destino antes dos materiais.');
      const row = movement(line, language);
      if (!row) return fail(index,'Indique uma quantidade positiva e uma unidade reconhecida por linha. Retire os totais escritos à mão.');
      destination.push(row);
      section.rows.push(row);
      moves.push({...row, index});
    }
  }
  if (!destination?.length) return fail(lines.length - 1,'Indique os materiais da descarga.');
  for (const origin of origins) origin.subtotal = format(origin.rows, language, true);
  return { issue:'', language, origins, moves, summary:format(moves, 'pt', false),
    total:headings[language] + ' — ' + format(moves, language, false) };
}

// No totals are copied into the free-text editor. Resolve only changed
// designations on leaving the field, before approval, never during typing.
export function normalizeChanges(text, original, resolve) {
  const load = readLoad(text);
  if (load.issue) return text;
  const unchanged = new Set(original.split(rowBreak));
  const lines = text.split(rowBreak);
  for (const row of load.moves) {
    const line = lines[row.index];
    if (!row.description || unchanged.has(line)) continue;
    const value = resolve(row, load.language);
    if (value && value !== row.description && !rowBreak.test(value)) lines[row.index] = row.prefix + value;
  }
  return lines.join('\n');
}

const count = (n, one, many) => n + ' ' + (n === 1 ? one : many);
export function loadSummary(sheets, pending, load, {stale, incomplete, unassigned} = {}) {
  const ids = new Set(sheets.filter(s => s.guideNumber).map(s => JSON.stringify([s.loadingWarehouse,s.guideNumber])));
  const known = sheets.every(s => s.guideNumber && s.loadingWarehouse);
  // A manual PDF transcription has a single data block even when the
  // original PDF has several pages. Its sheet count is not recoverable here.
  const pages = sheets.some(s => s.manual && /\.pdf$/iu.test(s.name)) ? NaN
    : sheets.reduce((sum,s) => sum + s.pageCount, 0);
  const extra = unassigned ? [] : pending;
  const singlePages = extra.every(f => f.type?.startsWith('image/') || /\.(?:jpg|jpeg|png)$/iu.test(f.name));
  const total = pages + extra.length;
  const pendingCount = pending.length;
  const partial = pendingCount || incomplete || stale;
  const parts = [
    known ? count(ids.size,'guia','guias') : 'N.º de guias por confirmar',
    Number.isInteger(pages) && pages >= sheets.length && singlePages
      ? count(total,'folha','folhas') : 'N.º de folhas por confirmar',
    load.issue || stale ? 'Totais por confirmar' : load.summary + (partial
      ? (/^\d+ chapas$/u.test(load.summary) ? ' reconhecidas' : ' (parcial)') : ''),
  ];
  if (pendingCount) parts.push(unassigned || !singlePages
    ? count(pendingCount,'ficheiro pendente no lote','ficheiros pendentes no lote')
    : count(pendingCount,'folha pendente','folhas pendentes'));
  return parts.join(' · ');
}
