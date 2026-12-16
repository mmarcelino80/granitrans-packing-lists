// Build with build.mjs. Running this file without the trial quota adapter
// deliberately leaves the production handler without a quota binding.
import {createHandler} from '../../worker/index.mjs';
import {permit} from './quota.mjs';
export {TrialLimit} from './quota.mjs';

const origin = /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/u;

function reject(status, error) {
  return Response.json({error}, {status, headers:{
    'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
  }});
}

export function createTrialHandler(provider = fetch, accessFetcher = fetch) {
  return async (request, env) => {
    if (!origin.test(env.APP_ORIGIN) || !origin.test(env.WORKER_ORIGIN)
      || env.APP_ORIGIN === env.WORKER_ORIGIN || !/^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/u.test(env.ALLOWED_EMAILS)
      || env.QUOTA_PER_USER_DAILY !== '25' || env.QUOTA_GLOBAL_DAILY !== '50') {
      return reject(503, 'Configuração de ensaio indisponível.');
    }
    const url = new URL(request.url);
    const extraction = url.pathname === '/extract';
    const enabled = env.EXTRACTION_ENABLED === 'true' && Boolean(env.OPENAI_API_KEY?.trim())
      && env.USAGE_QUOTA && env.TRIAL_LIMIT;
    if (url.origin !== env.WORKER_ORIGIN || (extraction && (
      request.method !== 'POST' || url.search || request.headers.get('Origin') !== env.WORKER_ORIGIN
      || request.headers.get('X-Guide-Layout') !== 'desktop'))) {
      return reject(403, 'Origem ou modo de ensaio não autorizado.');
    }
    if (extraction && !enabled) return reject(503, 'A leitura do ensaio está desativada.');
    const ticket = {daily:env.USAGE_QUOTA, approved:false};
    let started;
    // Keep counters local to this invocation, including concurrent requests.
    const handler = createHandler((...args) => {
      if (!extraction || !ticket.approved || started !== undefined) throw Error('Sem reserva.');
      started = Date.now();
      return provider(...args);
    }, {accessFetcher});

    const response = await handler(request, {...env, USAGE_QUOTA:undefined, [permit]:ticket});
    // Let Access authenticate the operator, but the popup may not signal
    // readiness (or collect any attachment) until the trial is fully configured.
    if (url.pathname === '/session-check' && response.ok && !enabled) {
      return reject(503, 'A leitura do ensaio está desativada.');
    }
    if (!extraction || started === undefined) return response;
    const trialUpstreamMs = Math.max(0, Date.now() - started);
    if (!response.ok) {
      // The upstream request may have been billed. Do not return an error code
      // which invites the client to retry it under a new request ID.
      return reject(response.status, 'Leitura não confirmada. A tentativa ficou reservada. Confira a guia manualmente.');
    }
    return Response.json({...await response.json(), trialUpstreamMs}, {headers:response.headers});
  };
}

export default {fetch:createTrialHandler()};
