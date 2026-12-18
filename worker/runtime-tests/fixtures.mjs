import { QuotaCounter } from '../security.mjs';

const encode = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
const jsonPart = (value) => encode(new TextEncoder().encode(JSON.stringify(value)));

export async function accessFixture(env) {
  const algorithm = {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  };
  const pair = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const { n, e } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const key = { kid: 'offline-test', kty: 'RSA', alg: 'RS256', use: 'sig', n, e };
  const unsigned = [
    jsonPart({ alg: key.alg, kid: key.kid }),
    jsonPart({
      iss: 'https://' + env.ACCESS_TEAM_DOMAIN,
      aud: [env.ACCESS_AUD],
      exp: Math.floor(Date.now() / 1000) + 900,
      email: 'operator@example.test',
    }),
  ].join('.');
  const signed = await crypto.subtle.sign(algorithm, pair.privateKey, new TextEncoder().encode(unsigned));
  return { key, token: unsigned + '.' + encode(new Uint8Array(signed)) };
}

export function quotaBinding(options, initial = []) {
  const entries = new Map(initial);
  let pending = Promise.resolve();
  const storage = {
    transaction(callback) {
      const result = pending.then(() => callback({
        get: async key => structuredClone(entries.get(key)),
        put: async (key, value) => entries.set(key, structuredClone(value)),
      }));
      pending = result.catch(() => {});
      return result;
    },
  };
  const instance = new QuotaCounter({ storage }, options);
  const binding = {
    idFromName: name => name,
    get: () => ({ fetch: (url, init) => instance.fetch(new Request(url, init)) }),
  };
  return { entries, binding };
}

export function syntheticResponse({ guideNumber, loadingWarehouse, unloadingWarehouse, index, articleCode = null }, desktop, compact = false) {
  const document = {
    ...(desktop ? { guideNumber } : {}),
    loadingWarehouse, unloadingWarehouse, loadingDate: '2026-12-10', totals: [], issues: [],
    pages: [{
      page: 1, totals: [], issues: [],
      lines: [{
        quantity: String(index), unit: 'ch', description: 'MATERIAL TESTE 20 mm', commercialName: 'MATERIAL TESTE',
        thickness: '20 mm', finish: null, reference: null, client: null, destination: unloadingWarehouse,
        unloadingLocation: null, notes: 'STOCK', issues: [],
        ...(desktop ? { articleCode } : {}),
      }],
    }],
  };
  if (desktop && compact) {
    const page = document.pages[0];
    const [line] = page.lines;
    page.printedPage = page.printedPageCount = null;
    page.lines = [{q:line.quantity,u:line.unit,d:line.description,m:line.commercialName,t:line.thickness,
      f:line.finish,r:line.reference,c:line.client,w:line.destination,l:line.unloadingLocation,
      n:line.notes,i:[],a:line.articleCode}];
  }
  return Response.json({
    status: 'completed',
    output: [{ type: 'message', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: JSON.stringify(document) }] }],
  });
}
