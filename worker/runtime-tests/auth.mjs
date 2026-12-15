import { accessFixture, quotaBinding, syntheticResponse } from './fixtures.mjs';
import worker, { createHandler } from '../index.mjs';
import { extractDocument } from '../extraction.mjs';

const control = 'https://runtime-control.example.test/';

function equal(actual, expected, step) {
  if (actual !== expected) throw new Error(`${step}: expected ${expected}, got ${actual}`);
}

async function configure(env, key, status) {
  await env.OUTBOUND_FIXTURE.fetch(control, {
    method: 'PUT',
    body: JSON.stringify({ key, status }),
  });
}

async function requests(env) {
  return (await env.OUTBOUND_FIXTURE.fetch(control)).json();
}

export default {
  async test(_controller, env) {
    const { key, token } = await accessFixture(env);
    const access = { 'Cf-Access-Jwt-Assertion': token };
    const auth = () => new Request(env.WORKER_ORIGIN + '/auth', { headers: access });
    await configure(env, key, 200);

    // Reinsert precisely the original Fetch option. Workerd must reject it before I/O.
    const original = createHandler(undefined, {
      accessFetcher: (url, options) => fetch(url, { ...options, redirect: 'error' }),
    });
    equal((await original(auth(), env)).status, 503, 'original /auth');
    equal((await requests(env)).jwksRequests, 0, 'original JWKS calls');

    const response = await worker.fetch(auth(), env);
    equal(response.status, 200, 'corrected /auth');
    const html = await response.text();
    const tokenMatch = /"token":"([a-zA-Z0-9_.-]+)"/u.exec(html);
    if (!tokenMatch) throw new Error('Missing synthetic session');
    const session = await worker.fetch(new Request(env.WORKER_ORIGIN + '/session-check', {
      method: 'POST',
      headers: { ...access, Origin: env.WORKER_ORIGIN, Authorization: 'Bearer ' + tokenMatch[1] },
    }), env);
    equal(session.status, 200, '/session-check with extraction off and no quota binding');
    equal((await session.json()).authenticated, true, 'validated session');
    equal((await requests(env)).openAIRequests, 0, 'authentication OpenAI calls');

    await configure(env, key, 302);
    const redirected = await worker.fetch(auth(), env);
    equal(redirected.status, 503, 'JWKS redirect');
    equal((await redirected.json()).code, 'access_jwks_redirect', 'JWKS redirect diagnostic');
    equal((await requests(env)).jwksRequests, 3, 'JWKS calls with no follow');

    let rejection;
    try {
      await extractDocument({
        id: 'offline-test',
        name: 'fictitious.png',
        mimeType: 'image/png',
        bytes: new Uint8Array([137, 80, 78, 71]),
      }, { apiKey: 'synthetic-fixture' });
    } catch (error) {
      rejection = error;
    }
    equal(rejection?.code, 'extraction_rejected', 'OpenAI redirect in the offline service');
    equal((await requests(env)).openAIRequests, 1, 'simulated OpenAI calls with no follow');

    await configure(env, key, 200);
    const { binding, entries } = quotaBinding(env);
    const enabled = { ...env, USAGE_QUOTA: binding, EXTRACTION_ENABLED: 'true', OPENAI_API_KEY: 'synthetic-only' };
    let calls = 0;
    const handler = createHandler(async (_url, options) => {
      calls++;
      const body = JSON.parse(options.body);
      equal(body.model, 'gpt-6-luna', 'model');
      equal(body.reasoning.effort, 'medium', 'effort');
      equal(body.store, false, 'store');
      equal(body.text.format.schema.required.includes('guideNumber'), true, 'desktop schema');
      return syntheticResponse({
        guideNumber: 'GT 00001/26', loadingWarehouse: 'Penafiel', unloadingWarehouse: 'Negrais', index: 1,
      }, true);
    });
    const png = atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==');
    const send = (requestId) => handler(new Request(env.WORKER_ORIGIN + '/extract', {
      method: 'POST',
      headers: {
        ...access, Origin: env.WORKER_ORIGIN, Authorization: 'Bearer ' + tokenMatch[1],
        'X-Guide-Request': requestId, 'X-Guide-Name': 'synthetic.png',
        'Content-Type': 'image/png', 'X-Guide-Layout': 'desktop',
      },
      body: Uint8Array.from(png, (character) => character.charCodeAt(0)),
    }), enabled);
    const same = crypto.randomUUID();
    const replies = await Promise.all([send(same), send(crypto.randomUUID()), send(same)]);
    equal(replies.map((reply) => reply.status).sort().join(','), '200,200,409', 'simultaneous attempts');
    equal(calls, 2, 'distinct attempts at the provider');
    equal(entries.get('daily').total, 2, 'admitted attempts');
    for (const reply of replies) {
      const body = await reply.json();
      if (reply.status === 200) equal(body.documents[0].guideNumber, 'GT 00001/26', 'official number');
      else equal(body.code, 'duplicate_request', 'repeat rejected by quota');
    }
  },
};
