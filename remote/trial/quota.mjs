// Only the trial bundle resolves the extraction handler's security import here.
import {SecurityError, reserveQuota as reserveDaily} from '../../worker/security.mjs';
export * from '../../worker/security.mjs';

export const permit = Symbol('per-request trial permit');
const ledger = 'trial-v040';
const key = 'reserved';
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
    const {file, attempt} = entry;
    const status = await this.storage.transaction(async tx => {
      const current = await tx.get(key);
      const rows = current === undefined ? [] : current;
      if (!Array.isArray(rows) || !rows.every(valid)) return 503;
      if (rows.some(row => row.file === file || row.attempt === attempt)) return 409;
      if (rows.length >= 3) return 429;
      await tx.put(key, [...rows, {file, attempt}]);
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
