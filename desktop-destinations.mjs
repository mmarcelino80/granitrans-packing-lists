// Read explicit article routing only. The physical unloading field is handled by
// the caller. A country, reference, client or address is not a routing label.
import { combinedLabel, warehouseInfo } from './worker/warehouses.mjs';

const marker = /(?<![\p{L}\d_])(?:(?:destino(?:\s+final)?|destination(?:\s+finale?)?)\b(?:\s*[.:=/–—-]+\s*|\s+)|para\s*[:=]\s*)/giu;
const article = /^([\p{L}\p{M}]+)(?:[ \t]*[/.,;|–—-][ \t]*([\p{L}\p{M}]+))?/u;
const nextField = /^(?:stock|encomenda|comm?ande|pedido|client(?:e)?|quant(?:idade)?|qnt|lote|obs|para|destino|destination|escovar|riscada|partida|acabamento|chapa|granito|palete|cavalete|espessura)\b/iu;
const france = /^fran[çc]a$/iu;
const trim = (s) => s.trim().replace(/^[\s,;:/|.–—-]+|[\s,;:/|.–—-]+$/gu, '');

function readTarget(value) {
  const match = article.exec(value);
  if (!match) return;
  const [whole, first, second] = match;
  const firstSite = warehouseInfo(first);
  const secondSite = warehouseInfo(second);
  if (!firstSite && !france.test(first)) return;
  if (second && !secondSite && !france.test(second) && !nextField.test(second)) return;
  if (firstSite && secondSite && firstSite.id !== secondSite.id) return;
  const pair = secondSite || france.test(second);
  const size = pair ? whole.length : first.length;
  const tail = value.slice(size);
  if (/^[\p{L}\d_?]/u.test(tail) || /^\s*\?/u.test(tail)) return;
  if (/^[ \t]+[\p{L}\d]/u.test(tail) && !nextField.test(tail.trimStart())) return;
  const info = firstSite && secondSite
    ? warehouseInfo(combinedLabel(firstSite.label, secondSite.label)) : firstSite ?? secondSite;
  return { info, size, country: france.test(first) || france.test(second) };
}

export function desktopDestination(source, unloading) {
  const seen = new Map();
  let country = false;
  let unknown = false;
  let factoryInArticle = false;
  let finalStop;
  let explicitTarget = false;
  function collect(info, explicit) {
    if (explicit) explicitTarget = true;
    if (!info) country = true;
    else {
      seen.set(info.id, combinedLabel(seen.get(info.id), info.label));
      if (explicit && info.id === 'Logística') factoryInArticle = true;
    }
  }
  // One pass over markers, retaining all unrelated words, including the
  // client, classification or treatment immediately after the destination.
  function strip(value) {
    const text = (value ?? '').normalize('NFC');
    let result = '';
    let pos = 0;
    for (const match of text.matchAll(marker)) {
      const offset = match.index + match[0].length;
      const after = text.slice(offset);
      const target = readTarget(after);
      if (!target) {
        unknown = true;
        continue;
      }
      collect(target.info, true);
      if (target.info && /\bfinal/iu.test(match[0])) finalStop = target.info.id;
      if (target.country) country = true;
      result += text.slice(pos, match.index) + ' ';
      pos = offset + target.size;
    }
    return result + text.slice(pos);
  }

  const description = strip(source.description);
  const noteParts = [strip(source.notes)];
  const field = trim((source.destination ?? '').normalize('NFC'));
  if (field) {
    const exact = warehouseInfo(field);
    if (exact || france.test(field)) collect(exact, false);
    else {
      const labelled = /^(?:destino|destination)\b[\s.:=/–—-]|^para\s*[:=]/iu.test(field);
      const remainder = strip(labelled ? field : 'Destino: ' + field);
      if (!unknown && trim(remainder)) noteParts.push(trim(remainder));
    }
  }
  // Some guides put the factory transfer point in the structured field
  // alongside an explicit onward warehouse in the article.
  if (seen.size > 1 && (!factoryInArticle || (finalStop && finalStop !== 'Logística'))) seen.delete('Logística');
  if (country) noteParts.push('FRANÇA');
  const issues = source.issues.filter(({ field: problem, reason, detail }) => {
    if (problem !== 'destination' || reason === 'conflicting') return true;
    if (unknown || seen.size > 1) return true;
    if (reason === 'missing' && !field && !explicitTarget && !/ileg[ií]vel|incomplet|duvidos|rasurad/iu.test(detail)) return false;
    if (!country && !seen.size) return true;
    if (reason === 'illegible' || /ileg[ií]vel|contradit|conflit/iu.test(detail)) return true;
    return !country && !explicitTarget && reason !== 'missing';
  });
  const uncertain = unknown || seen.size > 1 || issues.some(({ field }) => field === 'destination');
  if (uncertain && !issues.some(({ field }) => field === 'destination')) {
    const detail = seen.size > 1 ? 'Destinos contraditórios: ' + [...seen.values()].join(', ') + '.'
      : 'Destino final por confirmar: ' + (field || source.description || source.notes || '').slice(0, 130);
    issues.push({ field: 'destination', reason: seen.size > 1 ? 'conflicting' : 'ambiguous', detail });
  }
  const label = uncertain ? undefined : seen.values().next().value ?? unloading.label;
  const destination = warehouseInfo(label)?.id;
  return { ...source, description, notes: noteParts.filter(Boolean).join('; '),
    issues, destination, destinationLabel: label };
}
