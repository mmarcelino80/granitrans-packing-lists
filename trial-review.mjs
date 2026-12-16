// Explicit, read-only recovery of the isolated desktop trial. A hash binds a
// photo to its attempt, not to an approval. Imported results always need review.
import { limit, validatePhoto } from './remote/images.mjs';
import { validGuideNumber } from './logistics.mjs';
import { warehouse } from './worker/warehouses.mjs';

const jpeg = /\.jpe?g$/iu;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const duration = value => Number.isFinite(value) && value >= 0 && value <= 86_400_000;
const epoch = value => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
const text = (value, max = 2000) => typeof value === 'string' && value.length <= max
  && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd]/u.test(value);
const check = ok => { if (!ok) throw new Error(); };

function fields(record, keys) {
  check(record && typeof record === 'object' && !Array.isArray(record));
  check(keys.length === Object.keys(record).length && keys.every(key => Object.hasOwn(record, key)));
}

function list(values, max = 200) {
  check(Array.isArray(values) && values.length <= max);
  return values;
}

function checkIssues(record) {
  for (const issue of list(record.issues)) {
    fields(issue, ['field', 'reason', 'detail']);
    check(text(issue.field) && text(issue.detail) && ['ambiguous', 'illegible', 'missing', 'conflicting'].includes(issue.reason));
  }
}

function checkTotals(record, scope) {
  for (const total of list(record.totals)) {
    fields(total, ['scope', 'destination', 'unit', 'quantity']);
    check([scope, 'destination'].includes(total.scope) && Object.values(total).every(v => v === null || text(v)));
  }
}

function checkDocument(doc) {
  const header = ['guideNumber', 'loadingWarehouse', 'unloadingWarehouse', 'loadingDate'];
  fields(doc, ['id', 'name', ...header, 'pages', 'totals', 'issues']);
  check(digest(doc.id) && header.every(key => doc[key] === null || text(doc[key])));
  checkIssues(doc);
  checkTotals(doc, 'document');
  const [page] = list(doc.pages, 1);
  fields(page, ['page', 'lines', 'totals', 'issues']);
  check(page.page === 1);
  checkIssues(page);
  checkTotals(page, 'page');
  const keys = ['quantity', 'unit', 'description', 'commercialName', 'thickness', 'finish',
    'reference', 'client', 'destination', 'unloadingLocation', 'notes', 'articleCode'];
  for (const line of list(page.lines)) {
    fields(line, [...keys, 'issues']);
    check(keys.every(key => line[key] === null || text(line[key])));
    checkIssues(line);
  }
}

async function json(file) {
  check(file.size > 0 && file.size <= 4 * 1024 * 1024);
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
}

async function restore(selected) {
  const chosen = Array.from(selected);
  check(chosen.length >= 2 && chosen.length <= 5 && chosen.every(f => f instanceof File));
  const names = new Map(chosen.map(f => [f.name.toLowerCase(), f]));
  check(names.size === chosen.length);
  const data = await json(names.get('respostas.json'));
  const proposal = names.has('proposta.json') ? await json(names.get('proposta.json')) : undefined;
  const photos = chosen.filter(f => jpeg.test(f.name));
  const count = list(data.files, 3).length;
  check(count > 0 && photos.length === count && chosen.length === count + 1 + Number(proposal !== undefined));
  check(list(data.attempts, count).length === count);
  const attempts = new Map();
  const pendingIds = new Set();
  for (const attempt of data.attempts) {
    check(digest(attempt.hash) && !attempts.has(attempt.hash));
    const completed = Object.hasOwn(attempt, 'completedAt');
    if (completed) {
      fields(attempt, ['hash', 'completedAt']);
      check(epoch(attempt.completedAt));
    } else {
      fields(attempt, ['hash', 'id', 'startedAt']);
      check(epoch(attempt.startedAt) && text(attempt.id) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(attempt.id));
      check(!pendingIds.has(attempt.id.toLowerCase()));
      pendingIds.add(attempt.id.toLowerCase());
    }
    attempts.set(attempt.hash, completed);
  }

  const documents = new Map();
  const byName = new Map();
  for (const doc of list(data.documents, count)) {
    checkDocument(doc);
    check(attempts.get(doc.id) && !documents.has(doc.id) && !byName.has(doc.name));
    documents.set(doc.id, doc);
    byName.set(doc.name, doc.id);
  }
  check(documents.size === [...attempts.values()].filter(Boolean).length);
  if (proposal !== undefined) {
    fields(proposal, ['hash', 'guideNumber', 'loadingDate', 'loadingWarehouse', 'unloadingWarehouse', 'text']);
    check(attempts.get(proposal.hash) === false && text(proposal.guideNumber) && validGuideNumber(proposal.guideNumber));
    check(text(proposal.text, 20_000) && proposal.text.trim() && text(proposal.loadingDate)
      && /^\d{4}-\d\d-\d\d$/u.test(proposal.loadingDate) && new Date(proposal.loadingDate).toISOString().startsWith(proposal.loadingDate));
    for (const value of [proposal.loadingWarehouse, proposal.unloadingWarehouse]) check(text(value) && warehouse(value));
  }

  const measures = list(data.measures).filter(m => m.name === 'granitrans-analysis');
  check(measures.length === 1 && duration(measures[0].duration));
  const {requestMs, upstreamMs} = measures[0].detail;
  for (const times of [requestMs, upstreamMs]) check(list(times, count).every(t => t === null || duration(t)));

  // Input filenames and the order of attempts or replies can all differ.
  const bytes = new Map();
  for (const photo of photos) {
    check(photo.size > 0 && photo.size <= limit && ['', 'image/jpeg', 'image/jpg', 'application/octet-stream'].includes(photo.type));
    const buffer = await photo.arrayBuffer();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
    const id = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    check(attempts.has(id) && !bytes.has(id));
    bytes.set(id, buffer);
  }

  const entries = [];
  const originalNames = new Set();
  for (const [index, meta] of data.files.entries()) {
    const {name, type, size, lastModified} = meta;
    check(text(name, 180) && jpeg.test(name) && !/[\\/:*?"<>|\p{Cc}]/u.test(name) && !originalNames.has(name.toLowerCase()));
    check(type === 'image/jpeg' && epoch(lastModified));
    originalNames.add(name.toLowerCase());
    let id = byName.get(name);
    if (!id) {
      const remaining = [...bytes.keys()].filter(k => !attempts.get(k) && bytes.get(k).byteLength === size);
      check(remaining.length === 1);
      [id] = remaining;
    }
    check(bytes.has(id) && bytes.get(id).byteLength === size);
    const file = new File([bytes.get(id)], name, { type, lastModified });
    await validatePhoto(file);
    bytes.delete(id);
    entries.push({ file, id, document: documents.get(id), proposal: proposal?.hash === id ? proposal : undefined,
      requestMs: requestMs[index] ?? null, upstreamMs: upstreamMs[index] ?? null });
  }
  check(!bytes.size);
  return { entries, durationMs: measures[0].duration };
}

export async function readTrialReview(files) {
  try {
    return await restore(files);
  } catch {
    // Never echo parse errors, document contents, private filenames or IDs.
    throw new Error('Não foi possível validar o ensaio. Selecione as fotografias originais e os ficheiros de revisão correspondentes.');
  }
}
