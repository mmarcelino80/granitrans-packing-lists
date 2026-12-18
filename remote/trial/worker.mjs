// Build with build.mjs. Running this file without the trial quota adapter
// deliberately leaves the production handler without a quota binding.
import {createHandler} from '../../worker/index.mjs';
import {permit, manifest} from './quota.mjs';
import {classifyRejection, validCredentialFormat} from './provider.mjs';
export {TrialLimit} from './quota.mjs';

const origin = /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/u;

const providerErrors = new Map([
  ['extraction_authentication', 'Falhou a autenticação do serviço de leitura na OpenAI. Verifique a chave e o acesso do projeto de ensaio.'],
  ['extraction_invalid_key', 'Falhou a autenticação do serviço de leitura. A OpenAI recusou a chave do ensaio.'],
  ['extraction_ip_restricted', 'Falhou a autenticação do serviço de leitura. A origem do pedido não é permitida pelo projeto.'],
  ['extraction_organization', 'Falhou a autenticação do serviço de leitura. Verifique a organização da chave.'],
  ['extraction_permission', 'A OpenAI recusou o acesso ao serviço de leitura. Verifique as permissões do projeto.'],
  ['extraction_model', 'O modelo de leitura não está disponível para o projeto.'],
  ['extraction_quota', 'Verifique o saldo e o limite de despesa do projeto na OpenAI.'],
  ['extraction_schema', 'O serviço de leitura recusou o esquema de dados.'],
  ['extraction_parameter', 'O serviço de leitura recusou um parâmetro do pedido.'],
  ['extraction_provider', 'O fornecedor do serviço de leitura devolveu um erro interno.'],
  ['extraction_redirect', 'O serviço de leitura devolveu um redirecionamento inesperado.'],
  ['extraction_timeout', 'A análise excedeu o tempo disponível.'],
  ['extraction_transport', 'A ligação ao serviço foi interrompida.'],
  ['extraction_incomplete', 'O serviço devolveu uma leitura incompleta.'],
  ['invalid_extraction', 'A resposta recebida não passou a validação.'],
  ['extraction_token_limit', 'A leitura atingiu o limite de saída.'],
  ['extraction_busy', 'O fornecedor limitou os pedidos de leitura.'],
  ['extraction_refused', 'O serviço recusou a leitura automática.'],
  ['extraction_rejected', 'O serviço devolveu um erro de leitura.'],
]);

function reject(status, error, diagnosticCode) {
  return Response.json({error, diagnosticCode}, {status, headers:{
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
    const round = env.TRIAL_ROUND ?? '1';
    const action = request.headers.get('X-Guide-Trial');
    if (round !== '1' && round !== '2') return reject(503, 'Ensaio indisponível.');
    if (extraction && (manifest ? round !== '2' || action !== '4-low' : round === '2' ? !['2','2-compare'].includes(action) : action !== null)) {
      return reject(403, 'Confirme o ensaio na página atualizada antes de analisar.');
    }
    if (extraction && round === '2' && !/^image\/(?:png|jpe?g)(?:;|$)/iu.test(request.headers.get('Content-Type') ?? '')) {
      return reject(415, 'No segundo ensaio selecione fotografias JPG ou PNG.');
    }
    const keyReady = validCredentialFormat(env.OPENAI_API_KEY);
    const enabled = env.EXTRACTION_ENABLED === 'true'
      && env.USAGE_QUOTA && env.TRIAL_LIMIT;
    if (url.origin !== env.WORKER_ORIGIN || (extraction && (
      request.method !== 'POST' || url.search || request.headers.get('Origin') !== env.WORKER_ORIGIN
      || request.headers.get('X-Guide-Layout') !== 'desktop'))) {
      return reject(403, 'Origem ou modo de ensaio não autorizado.');
    }
    if (extraction && !enabled) return reject(503, 'A leitura do ensaio está desativada.');
    const ticket = {daily:env.USAGE_QUOTA, approved:false, round, compare:action === '2-compare' || action === '4-low',
      name:manifest ? request.headers.get('X-Guide-Name') : undefined};
    const entered = Date.now();
    const trialMetrics = {};
    let phase, rejection;
    let previous;
    const trialStage = next => {
      const now = Date.now();
      if (phase) trialMetrics[phase + 'Ms'] = Math.max(0, now - previous);
      previous = now;
      phase = next;
    };
    // Keep counters local to this invocation, including concurrent requests.
    const handler = createHandler(async (...args) => {
      if (!extraction || !ticket.approved || phase !== 'prepare') throw Error('Sem reserva.');
      trialStage('upstream');
      const upstream = await provider(...args);
      trialMetrics.providerStatus = upstream.status;
      if (!upstream.ok) rejection = await classifyRejection(upstream);
      return upstream;
    }, {accessFetcher, trialStage, trialEffort:manifest ? 'low' : undefined, trialResponse: values => Object.assign(trialMetrics, values)});

    // Keep Access + session checks in front of configuration errors. Supplying
    // no key stops /extract before the attachment is read or quota is reserved.
    const response = await handler(request, {...env, USAGE_QUOTA:undefined, [permit]:ticket,
      OPENAI_API_KEY:keyReady ? env.OPENAI_API_KEY : undefined});
    // Let Access authenticate the operator, but the popup may not signal
    // readiness (or collect any attachment) until the trial is fully configured.
    if (url.pathname === '/session-check' && response.ok && !enabled) {
      return reject(503, 'A leitura do ensaio está desativada.');
    }
    if (!keyReady && ((url.pathname === '/session-check' && response.ok)
      || (extraction && phase === 'read' && response.status === 503))) {
      return reject(503, 'A chave do serviço de leitura está em falta ou tem um formato inválido. Nenhuma guia foi analisada.',
        'extraction_key_format');
    }
    if (!extraction || !phase) return response;
    trialMetrics.phase = phase;
    trialStage(null);
    trialMetrics.workerMs = Math.max(0, previous - entered);
    const body = await response.json();
    const {status, headers} = response;
    const timing = {trialMetrics, trialUpstreamMs:trialMetrics.upstreamMs};
    if (response.ok || trialMetrics.phase !== 'upstream') {
      return Response.json({...body, ...timing}, {status, headers});
    }

    // The upstream request already started. Do not relay any provider body,
    // identifier or legacy "code" which might permit retry in an older client.
    const diagnosticCode = rejection ?? (providerErrors.has(body.code) ? body.code : 'ambiguous_request');
    const message = providerErrors.get(diagnosticCode) ?? 'Leitura não confirmada.';
    const error = message + ' A tentativa ficou reservada. Não é possível confirmar a faturação.';
    return Response.json({error, diagnosticCode, ...timing}, {status, headers});
  };
}

export default {fetch:createTrialHandler()};
