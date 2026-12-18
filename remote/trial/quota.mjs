// Only the trial bundle resolves the extraction handler's security import here.
import {SecurityError, reserveQuota as reserveDaily} from '../../worker/security.mjs';
export * from '../../worker/security.mjs';

export const permit = Symbol('per-request trial permit');
export const manifest = typeof __LOW_MANIFEST__ === 'undefined' ? null : __LOW_MANIFEST__;
const ledger = 'trial-v040';
const key = 'reserved';
const secondKey = 'reserved-v040-round-2';
const digest = /^[a-f0-9]{64}$/u;
const fingerprint = async value => {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
};

function valid(entry) {
  return typeof entry?.file === 'string' && digest.test(entry.file)
    && typeof entry.attempt === 'string' && digest.test(entry.attempt);
}

// This object has no public route. Store only fingerprints, never image bytes,
// file names, email, keys, or the document returned by the provider.
async function reserveLow(tx, first, second, {file, attempt, round, compare, name}) {
  if (round !== '2' || !compare || !/^00[123]\.jpeg$/u.test(name) || manifest[name] !== file) return 422;
  const sample = await tx.get('v040-synthetic-december-once');
  const third = await tx.get('v040-round3-originals');
  const slot = 'v040-round4-low';
  const stored = await tx.get(slot);
  const low = stored === undefined ? [] : stored;
  const originals = [manifest['001.jpeg'], manifest['002.jpeg'], manifest['003.jpeg']];
  if (!valid(sample) || sample.file !== manifest.synthetic) return 503;
  for (const list of [first, second, third, low]) {
    if (!Array.isArray(list) || (list === low ? list.length > 3 : list.length !== 3)
        || !list.every(r => valid(r) && originals.includes(r.file))
        || new Set(list.map(r => r.file)).size !== list.length) return 503;
  }
  const history = [...first, ...second, sample, ...third, ...low];
  const attempts = new Set(history.map(r => r.attempt));
  if (attempts.size !== history.length) return 503;
  if (attempts.has(attempt) || low.some(r => r.file === file)) return 409;
  await tx.put(slot, [...low, {file, attempt}]);
  return 204;
}

export class TrialLimit {
  constructor(state) {
    this.storage = state.storage;
  }

  async fetch(request) {
    if (request.method !== 'POST' || request.url !== 'https://trial.internal/reserve') {
      return new Response(null, {status:404});
    }
    const entry = await request.json().catch(() => null);
    if (!valid(entry)) return new Response(null, {status:400});
    const {file, attempt, round, compare} = entry;
    if (!['1','2'].includes(round) || typeof compare !== 'boolean' || (round === '1' && compare)) {
      return new Response(null, {status:400});
    }
    const status = await this.storage.transaction(async tx => {
      const current = await tx.get(key);
      const next = await tx.get(secondKey);
      const first = current === undefined ? [] : current;
      const second = next === undefined ? [] : next;
      for (const list of [first, second]) {
        if (!Array.isArray(list) || list.length > 3 || !list.every(valid)
          || new Set(list.map(r => r.file)).size !== list.length
          || new Set(list.map(r => r.attempt)).size !== list.length) return 503;
      }
      if (manifest) return reserveLow(tx, first, second, entry);
      if (round === '1' && second.length) return 503;
      if (round === '2') {
        // Never bootstrap a new ledger or accept an old attempt under a
        // new filename. Comparison is a separate, explicit grant per file.
        if (first.length !== 3) return 503;
        if (first.some(row => row.attempt === attempt)) return 409;
        const original = first.some(row => row.file === file);
        if (compare !== original) return original ? 409 : 422;
      }
      const rows = round === '2' ? second : first;
      if (rows.some(row => row.file === file || row.attempt === attempt)) return 409;
      if (rows.length >= 3) return 429;
      await tx.put(round === '2' ? secondKey : key, [...rows, {file, attempt}]);
      return 204;
    });
    return new Response(null, {status});
  }
}

function unavailable() {
  return new SecurityError(503, 'Não foi possível confirmar a reserva do ensaio.', {code:'trial_unavailable'});
}

export async function reserveQuota(env, email, ids) {
  // The original handler supplies SHA-256 over the validated file and normalizes
  // the request UUID. Neither the file name nor any client digest is trusted.
  const ticket = env[permit];
  if (!ticket?.daily || ticket.approved || !digest.test(ids.documentId)) throw unavailable();
  let status;
  try {
    const limit = env.TRIAL_LIMIT;
    const trial = limit.get(limit.idFromName(ledger));
    const reply = await trial.fetch('https://trial.internal/reserve', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        name:ticket.name, round:ticket.round, compare:ticket.compare,
        file:await fingerprint('file:' + ids.documentId),
        attempt:await fingerprint('attempt:' + ids.requestId),
      }),
    });
    status = reply.status;
  } catch {
    throw unavailable();
  }
  if (status === 409) {
    throw new SecurityError(409, 'Esta guia ou tentativa já foi reservada no ensaio. Confira-a manualmente.', {code:'duplicate_request'});
  }
  if (status === 422) {
    throw new SecurityError(422, 'Esta fotografia não pertence ao primeiro ensaio. A comparação exige os ficheiros originais.', {code:'trial_mismatch'});
  }
  if (status === 429) {
    throw new SecurityError(429, 'Foi atingido o limite de três guias deste ensaio.', {code:'trial_limit'});
  }
  if (status !== 204) throw unavailable();

  // Two independent objects cannot share a transaction. The hard cap comes
  // first, so duplicates never spend daily quota. Fail closed even on timeout:
  // a failed second reservation may use a slot, but cannot trigger a charge.
  await reserveDaily({...env, USAGE_QUOTA:ticket.daily}, email, ids);
  ticket.approved = true;
}
