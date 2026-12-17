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

function diagnostics(start, {status, result, bridgeMs, responseHeadersMs} = {}, localCode, trial = false) {
  const timing = result?.trialMetrics;
  const success = localCode === 'completed';
  const stage = stages.has(timing?.phase) ? timing.phase : null;
  const supplied = result?.diagnosticCode ?? result?.code;
  const code = localCode ?? (status === 401 || status === 403 || stage === 'auth' ? 'authentication'
    : errorCodes.has(supplied) ? supplied
    : status === 429 ? 'quota_exhausted' : status === 200 ? 'invalid_extraction'
      : status === 0 ? 'bridge_transport' : 'ambiguous_request');
  const phase = success ? 'complete' : stage ?? (code === 'authentication' ? 'auth' : 'bridge');
  let attempt = 'unknown';
  if (success) attempt = 'completed';
  else if (stage === 'upstream' || stage === 'prepare' || code === 'duplicate_request') attempt = 'reserved';
  else if (stage === 'quota' || status === 429) attempt = 'blocked';
  else if (phase === 'auth' || phase === 'read' || code === 'not_sent') attempt = 'not_sent';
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
    bridge.trialRound = bridge.trial && desktop && (trialRound === 2 || trialRound === '2-compare') ? trialRound : null;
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
    }).then(({ type, expiresAt, trial, status }) => {
      if (type === 'granitrans:auth-error') {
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
        duration: trial ? TRIAL_TIMEOUT : EXTRACTION_TIMEOUT,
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
      && isRecord(result) && typeof result.error === 'string' && result.error.trim();
    // Unknown failures can include Access/network errors. Close only after a
    // valid document or an explicit response from the authenticated endpoint.
    bridge.confirmed &&= Boolean(hasApiError && !sessionExpired
      && (status < 500 || RETRYABLE_STATUS.get(result.code) === status));
    const uncertain = result?.diagnosticCode === 'bridge_timeout' ? 'A análise excedeu o tempo disponível.'
      : status === 200 ? 'A resposta recebida é inválida.' : 'Falhou a comunicação com o serviço.';
    const fallback = trial ? uncertain + ' Faturação por confirmar.' : UNKNOWN_RESULT;
    const error = new Error(sessionExpired ? EXPIRED_SESSION : hasApiError ? result.error : fallback);
    error.alreadyAccepted = Boolean(hasApiError && status === 409 && result.code === 'duplicate_request');
    // Only explicit Worker responses can end an ambiguous attempt or permit a new request ID.
    error.canStartNewAttempt = Boolean(!trial && hasApiError && RETRYABLE_STATUS.get(result.code) === status);
    throw failure(error, undefined, reply);
  }

  return { login, extract, finish };
}
