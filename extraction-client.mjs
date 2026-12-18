const LOGIN_TIMEOUT = 120_000;
const EXTRACTION_TIMEOUT = 55_000;
const TRIAL_TIMEOUT = 110_000;
const LOGIN_ERROR = 'A autenticação não foi concluída. Volte a analisar para iniciar sessão.';
const EXPIRED_SESSION = 'A sessão de análise terminou. Volte a analisar para iniciar sessão.';
const UNKNOWN_RESULT = 'Não foi possível confirmar o resultado da guia. Volte a analisar para consultar a mesma tentativa.';
const RETRYABLE_STATUS = new Map([
  ['extraction_rejected', 502], ['extraction_busy', 503], ['invalid_extraction', 502],
]);

// Keep diagnostics independent of the guide, result body, request ID, URL,
// cookie and credentials. Only allowlisted codes and numeric timings escape.
const errorCodes = new Set([
  'duplicate_request', 'trial_limit', 'trial_unavailable', 'trial_mismatch', 'ambiguous_request',
  'extraction_rejected', 'extraction_busy', 'invalid_extraction', 'extraction_refused',
  'extraction_timeout', 'extraction_transport', 'extraction_token_limit', 'extraction_incomplete',
  'bridge_timeout', 'bridge_transport', 'invalid_image', 'image_too_large', 'document_too_large',
  'unsupported_media_type', 'invalid_document_signature', 'empty_document', 'unreadable_document',
  'unreadable_pdf', 'empty_pdf', 'too_many_pages', 'invalid_name', 'invalid_request_id',
]);
const stages = new Set(['auth', 'read', 'quota', 'prepare', 'upstream']);
const counter = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const http = n => Number.isSafeInteger(n) && n >= 100 && n <= 599 ? n : null;

// The authentication window may still run an earlier version of the Worker.
// Trial messages are composed locally, never from the server's free text.
const providerMessages = new Map([
  ['extraction_authentication', 'A OpenAI recusou a autenticação do serviço de leitura. Verifique a chave e o acesso ao projeto de ensaio.'],
  ['extraction_key_format', 'A chave do serviço de leitura está em falta ou tem um formato inválido.'],
  ['extraction_invalid_key', 'O fornecedor indicou que a chave do ensaio é inválida.'],
  ['extraction_ip_restricted', 'O fornecedor bloqueou o endereço IP do serviço de leitura.'],
  ['extraction_organization', 'O fornecedor recusou a organização associada ao serviço de leitura.'],
  ['extraction_permission', 'O serviço de leitura não tem permissão para esta operação.'],
  ['extraction_model', 'O modelo de leitura está indisponível para este projeto.'],
  ['extraction_quota', 'O fornecedor indicou saldo ou quota insuficiente no projeto.'],
  ['extraction_schema', 'O fornecedor recusou o esquema JSON da leitura.'],
  ['extraction_parameter', 'O fornecedor recusou um parâmetro de leitura.'],
  ['extraction_provider', 'O fornecedor comunicou um erro interno.'],
  ['extraction_redirect', 'O serviço de leitura recebeu um redirecionamento inesperado.'],
  ['extraction_busy', 'Foi atingido o limite de pedidos do fornecedor.'],
  ['extraction_rejected', 'O fornecedor rejeitou o pedido de leitura.'],
  ['extraction_timeout', 'A análise excedeu o tempo disponível.'],
  ['extraction_transport', 'A ligação ao serviço de leitura foi interrompida.'],
  ['extraction_incomplete', 'O fornecedor devolveu uma leitura incompleta.'],
  ['extraction_refused', 'O fornecedor recusou a leitura automática.'],
  ['extraction_token_limit', 'A leitura atingiu o limite de saída.'],
  ['invalid_extraction', 'A resposta recebida não passou a validação.'],
]);

function trialFailureMessage({code, phase, attempt}) {
  if (code === 'authentication') return EXPIRED_SESSION;
  if (code === 'extraction_key_format' && attempt === 'not_sent') {
    return providerMessages.get(code) + ' Não houve envio ao fornecedor nem reserva.';
  }
  if (code === 'duplicate_request') return 'Esta tentativa já foi reservada. Confira a guia manualmente.';
  if (code === 'trial_limit') return 'Foi atingido o limite de três leituras deste ensaio.';
  if (code === 'trial_unavailable') return 'Não foi possível confirmar a reserva do ensaio.';
  if (code === 'trial_mismatch') return 'A comparação exige as fotografias originais do primeiro ensaio.';
  if (code === 'quota_exhausted') return 'Foi atingido o limite diário de leituras.';
  if (phase === 'read') return 'Não foi possível validar a fotografia. Verifique o formato e o tamanho.';
  const reason = providerMessages.get(code) ?? (code === 'bridge_timeout'
    ? 'A análise excedeu o tempo disponível.' : 'Leitura não confirmada.');
  return reason + (attempt === 'reserved' ? ' Tentativa reservada. Faturação por confirmar.'
    : attempt === 'unknown' ? ' Faturação por confirmar.' : '');
}

// A report cannot serialize arbitrary strings, even if a diagnostic was
// constructed locally rather than received through the authentication window.
const reportCodes = new Set([...errorCodes, ...providerMessages.keys(), 'authentication', 'completed',
  'client_timeout', 'bridge_closed', 'not_sent', 'quota_exhausted', 'unavailable']);
const reportPhases = new Set([...stages, 'complete', 'bridge', 'guard']);
const attempts = new Set(['completed', 'reserved', 'blocked', 'not_sent', 'unknown']);
export function trialDiagnosticFields(diagnostic) {
  return {
    diagnosticCode: reportCodes.has(diagnostic?.code) ? diagnostic.code : null,
    phase: reportPhases.has(diagnostic?.phase) ? diagnostic.phase : null,
    attempt: attempts.has(diagnostic?.attempt) ? diagnostic.attempt : null,
    status: http(diagnostic?.status),
    providerStatus: http(diagnostic?.providerStatus),
  };
}

function diagnostics(start, {status, result, bridgeMs, responseHeadersMs} = {}, localCode, trial = false) {
  const timing = result?.trialMetrics;
  const success = localCode === 'completed';
  const stage = stages.has(timing?.phase) ? timing.phase : null;
  const supplied = result?.diagnosticCode ?? result?.code;
  const invalidConfig = trial && status === 503 && !stage && supplied === 'extraction_key_format';
  const code = localCode ?? (invalidConfig ? 'extraction_key_format'
    : status === 401 || status === 403 || stage === 'auth' ? 'authentication'
    : trial && stage === 'upstream' && timing.providerStatus === 401 && supplied === 'extraction_rejected'
      ? 'extraction_authentication'
    : trial && stage === 'upstream' && providerMessages.has(supplied) ? supplied
    : errorCodes.has(supplied) ? supplied
    : status === 429 ? 'quota_exhausted' : status === 200 ? 'invalid_extraction'
      : status === 0 ? 'bridge_transport' : 'ambiguous_request');
  const phase = success ? 'complete' : invalidConfig ? 'prepare' : stage ?? (code === 'authentication' ? 'auth' : 'bridge');
  let attempt = 'unknown';
  if (success) attempt = 'completed';
  else if (stage === 'upstream' || stage === 'prepare' || code === 'duplicate_request') attempt = 'reserved';
  else if (stage === 'quota' || status === 429) attempt = 'blocked';
  else if (invalidConfig || phase === 'auth' || phase === 'read' || code === 'not_sent') attempt = 'not_sent';
  return {
    code, phase, attempt, status: http(status), providerStatus: http(timing?.providerStatus),
    durationMs: Math.max(0, Math.round(performance.now() - start)),
    bridgeMs: counter(bridgeMs), workerMs: counter(timing?.workerMs),
    authMs: counter(timing?.authMs), readMs: counter(timing?.readMs),
    quotaMs: counter(timing?.quotaMs), prepareMs: counter(timing?.prepareMs),
    upstreamMs: counter(result?.trialUpstreamMs),
    ...(trial ? {
      responseHeadersMs: counter(responseHeadersMs), receiveMs: counter(timing?.receiveMs),
      providerRoundTripMs: counter(timing?.providerRoundTripMs),
      providerProcessingMs: counter(timing?.providerProcessingMs),
      responseValidationMs: counter(timing?.responseValidationMs),
      inputTokens: counter(timing?.inputTokens), outputTokens: counter(timing?.outputTokens),
      reasoningTokens: counter(timing?.reasoningTokens), cachedTokens: counter(timing?.cachedTokens),
    } : {}),
  };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function recordList(value) {
  return Array.isArray(value) && value.every(isRecord);
}

function validDocument(document) {
  // The Worker validates every extracted field. Verify the structure consumed by the review UI.
  return isRecord(document)
    && typeof document.id === 'string' && /^[a-f0-9]{64}$/u.test(document.id)
    && typeof document.name === 'string' && Boolean(document.name.trim())
    && recordList(document.issues) && recordList(document.totals)
    && recordList(document.pages) && document.pages.length > 0
    && document.pages.every((entry, index) => entry.page === index + 1
      && recordList(entry.issues) && recordList(entry.totals) && recordList(entry.lines)
      && entry.lines.every((line) => recordList(line.issues)));
}

export function createExtractionClient(workerUrl, page = window) {
  const url = new URL(workerUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('O serviço de análise precisa de um endereço HTTPS sem caminho.');
  }
  let session;
  let signingIn;

  function active(bridge) {
    return bridge && !bridge.popup.closed && bridge.expiresAt > Date.now() + 5000;
  }

  function desktopStatus(bridge, type) {
    try {
      bridge.popup.postMessage({ type, nonce: bridge.nonce }, url.origin);
    } catch {
      // The window can disappear between checking the handle and posting the status.
    }
  }

  function retire(bridge) {
    if (session === bridge) session = null;
    if (bridge.popup.closed) return;
    if (!bridge.desktop) bridge.popup.close();
    else if (bridge.expiresAt) desktopStatus(bridge, 'granitrans:incomplete');
  }

  function begin(bridge, desktop, trialRound) {
    bridge.desktop = desktop;
    bridge.trialRound = bridge.trial && desktop && (trialRound === 2 || trialRound === '2-compare' || trialRound === '4-low') ? trialRound : null;
    if (desktop && bridge.confirmed) desktopStatus(bridge, 'granitrans:confirmed');
    return bridge.handle;
  }

  // The Access cookie and bearer stay at the Worker origin. Its window must relay
  // every guide before it can be closed, including the last reply in a batch.
  function finish(handle, onBlocked) {
    const bridge = session;
    if (!bridge?.desktop || bridge.handle !== handle || bridge.pending.size) return;
    if (!active(bridge) || !bridge.confirmed) return retire(bridge);
    session = null;
    desktopStatus(bridge, 'granitrans:finish');
    try {
      bridge.popup.close();
    } catch {
      // Older bridges cannot show the instruction, so report it in the app too.
    }
    if (onBlocked && !bridge.popup.closed) {
      page.setTimeout(() => {
        if (!bridge.popup.closed && !signingIn && !session) onBlocked();
      }, 500);
    }
  }

  function waitForMessage(bridge, { accepts, duration, failureMessage, send }) {
    return new Promise((resolve, reject) => {
      const deadline = Date.now() + duration;
      function cleanup() {
        page.removeEventListener('message', receive);
        page.clearInterval(watcher);
        page.clearTimeout(timer);
      }
      function fail(reason = 'client_timeout') {
        cleanup();
        reject(Object.assign(new Error(failureMessage), { reason }));
      }
      function expired() {
        if (!bridge.popup.closed && Date.now() < deadline) return false;
        fail(bridge.popup.closed ? 'bridge_closed' : 'client_timeout');
        return true;
      }
      function receive(event) {
        if (event.source !== bridge.popup || event.origin !== url.origin || expired()) return;
        const data = event.data;
        if (!isRecord(data) || data.nonce !== bridge.nonce || !accepts(data)) return;
        cleanup();
        resolve(data);
      }
      const watcher = page.setInterval(expired, 500);
      const timer = page.setTimeout(fail, duration);
      page.addEventListener('message', receive);
      try {
        send?.();
      } catch {
        fail('not_sent');
      }
    });
  }

  function login({ desktop = false, trialRound } = {}) {
    if (active(session)) return Promise.resolve(begin(session, desktop, trialRound));
    if (signingIn) return signingIn;
    if (session) retire(session);

    const nonce = page.crypto.randomUUID();
    const endpoint = new URL('/auth', url);
    endpoint.searchParams.set('nonce', nonce);
    const start = performance.now();
    const popup = page.open(endpoint.href, '_blank', 'popup,width=440,height=575');
    if (!popup) {
      const error = new Error('Autorize a abertura da janela de autenticação.');
      if (desktop) error.diagnostic = diagnostics(start, {}, 'authentication');
      return Promise.reject(error);
    }

    const bridge = { popup, nonce, handle: Symbol(), expiresAt: 0, pending: new Set(), desktop };
    signingIn = waitForMessage(bridge, {
      duration: LOGIN_TIMEOUT,
      failureMessage: LOGIN_ERROR,
      accepts: ({ type }) => type === 'granitrans:session' || type === 'granitrans:auth-error',
    }).then(({ type, expiresAt, trial, status, diagnosticCode }) => {
      if (type === 'granitrans:auth-error') {
        if (desktop && (trialRound === 2 || trialRound === '2-compare' || trialRound === '4-low')
          && status === 503 && diagnosticCode === 'extraction_key_format') {
          const info = diagnostics(start, {status, result:{diagnosticCode}}, undefined, true);
          throw Object.assign(new Error(trialFailureMessage(info)), { diagnostic: info });
        }
        const error = new Error('Não foi possível autorizar esta conta. Confirme o acesso e volte a analisar.');
        if (desktop) error.diagnostic = diagnostics(start, {status}, 'authentication');
        throw error;
      }
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || popup.closed) {
        throw new Error(LOGIN_ERROR);
      }
      bridge.expiresAt = expiresAt;
      bridge.trial = trial === true;
      bridge.confirmed = true;
      session = bridge;
      return begin(bridge, desktop, trialRound);
    }).catch((error) => {
      retire(bridge);
      if (desktop) error.diagnostic ??= diagnostics(start, {}, 'authentication');
      throw error;
    }).finally(() => { signingIn = null; });
    return signingIn;
  }

  async function extract(file, handle, requestId, onUpstreamTime, onDiagnostic) {
    const start = performance.now();
    const bridge = session;
    const trial = bridge?.desktop && bridge.trial;
    function failure(error, code, reply) {
      error.diagnostic = diagnostics(start, reply, code, trial);
      if (trial && reply) error.message = trialFailureMessage(error.diagnostic);
      if (trial && error.diagnostic.attempt === 'reserved') error.alreadyAccepted = true;
      onDiagnostic?.(error.diagnostic);
      return error;
    }
    if (!active(bridge)) {
      if (bridge) retire(bridge);
      throw failure(new Error(EXPIRED_SESSION), 'authentication');
    }
    if (bridge.handle !== handle) throw failure(new Error(EXPIRED_SESSION), 'authentication');
    if (bridge.pending.has(requestId) || bridge.pending.size >= (bridge.desktop ? 3 : 1)) {
      throw failure(new Error('Já existe uma guia em análise nesta sessão.'), 'not_sent');
    }

    bridge.pending.add(requestId);
    let reply;
    try {
      reply = await waitForMessage(bridge, {
        duration: bridge.desktop ? TRIAL_TIMEOUT : EXTRACTION_TIMEOUT,
        failureMessage: trial ? 'A comunicação foi interrompida. Faturação por confirmar.' : UNKNOWN_RESULT,
        accepts: (data) => data.type === 'granitrans:result' && data.requestId === requestId,
        send: () => bridge.popup.postMessage({
          type: 'granitrans:extract', nonce: bridge.nonce, requestId, file,
          ...(bridge.desktop ? { desktop: true } : {}),
          ...(bridge.trialRound ? { trialRound: bridge.trialRound } : {}),
        }, url.origin),
      });
    } catch (error) {
      // A completion was never relayed. Retire this channel before retrying the same attempt ID.
      retire(bridge);
      if (trial && error.reason === 'client_timeout') error.message = 'A análise excedeu o tempo disponível. Faturação por confirmar.';
      throw failure(error, error.reason);
    } finally {
      bridge.pending.delete(requestId);
    }

    const { status, result } = reply;
    const document = result?.documents?.[0];
    if (status === 200 && Array.isArray(result?.documents) && result.documents.length === 1
      && validDocument(document)) {
      if (Number.isSafeInteger(result.trialUpstreamMs) && result.trialUpstreamMs >= 0) {
        onUpstreamTime?.(result.trialUpstreamMs);
      }
      onDiagnostic?.(diagnostics(start, reply, 'completed', trial));
      return document;
    }

    const sessionExpired = status === 401
      || (status === 403 && (bridge.desktop || result?.code === 'session_identity_mismatch'));
    if (sessionExpired) retire(bridge);
    const hasApiError = Number.isSafeInteger(status) && status >= 400 && status <= 599
      && isRecord(result) && (trial ? Boolean(result.diagnosticCode || result.trialMetrics?.phase)
        : typeof result.error === 'string' && result.error.trim());
    // Unknown failures can include Access/network errors. Close only after a
    // valid document or an explicit response from the authenticated endpoint.
    bridge.confirmed &&= Boolean(hasApiError && !sessionExpired
      && (status < 500 || (trial
        ? result.trialMetrics?.phase === 'upstream' && http(result.trialMetrics.providerStatus) && providerMessages.has(result.diagnosticCode)
        : RETRYABLE_STATUS.get(result.code) === status)));
    const error = new Error(sessionExpired ? EXPIRED_SESSION : !trial && hasApiError ? result.error : UNKNOWN_RESULT);
    error.alreadyAccepted = Boolean(hasApiError && status === 409 && result.code === 'duplicate_request');
    // Only explicit Worker responses can end an ambiguous attempt or permit a new request ID.
    error.canStartNewAttempt = Boolean(!trial && hasApiError && RETRYABLE_STATUS.get(result.code) === status);
    throw failure(error, undefined, reply);
  }

  return { login, extract, finish };
}
