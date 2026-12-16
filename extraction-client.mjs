const LOGIN_TIMEOUT = 120_000;
const EXTRACTION_TIMEOUT = 55_000;
const LOGIN_ERROR = 'A autenticação não foi concluída. Volte a analisar para iniciar sessão.';
const EXPIRED_SESSION = 'A sessão de análise terminou. Volte a analisar para iniciar sessão.';
const UNKNOWN_RESULT = 'Não foi possível confirmar o resultado da guia. Volte a analisar para consultar a mesma tentativa.';
const RETRYABLE_STATUS = new Map([
  ['extraction_rejected', 502], ['extraction_busy', 503], ['invalid_extraction', 502],
]);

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

  function begin(bridge, desktop) {
    bridge.desktop = desktop;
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
      function fail() {
        cleanup();
        reject(new Error(failureMessage));
      }
      function expired() {
        if (!bridge.popup.closed && Date.now() < deadline) return false;
        fail();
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
        fail();
      }
    });
  }

  function login({ desktop = false } = {}) {
    if (active(session)) return Promise.resolve(begin(session, desktop));
    if (signingIn) return signingIn;
    if (session) retire(session);

    const nonce = page.crypto.randomUUID();
    const endpoint = new URL('/auth', url);
    endpoint.searchParams.set('nonce', nonce);
    const popup = page.open(endpoint.href, '_blank', 'popup,width=440,height=575');
    if (!popup) return Promise.reject(new Error('Autorize a abertura da janela de autenticação.'));

    const bridge = { popup, nonce, handle: Symbol(), expiresAt: 0, pending: new Set(), desktop };
    signingIn = waitForMessage(bridge, {
      duration: LOGIN_TIMEOUT,
      failureMessage: LOGIN_ERROR,
      accepts: ({ type }) => type === 'granitrans:session' || type === 'granitrans:auth-error',
    }).then(({ type, expiresAt }) => {
      if (type === 'granitrans:auth-error') {
        throw new Error('Não foi possível autorizar esta conta. Confirme o acesso e volte a analisar.');
      }
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || popup.closed) {
        throw new Error(LOGIN_ERROR);
      }
      bridge.expiresAt = expiresAt;
      bridge.confirmed = true;
      session = bridge;
      return begin(bridge, desktop);
    }).catch((error) => {
      retire(bridge);
      throw error;
    }).finally(() => { signingIn = null; });
    return signingIn;
  }

  async function extract(file, handle, requestId, onUpstreamTime) {
    const bridge = session;
    if (!active(bridge)) {
      if (bridge) retire(bridge);
      throw new Error(EXPIRED_SESSION);
    }
    if (bridge.handle !== handle) throw new Error(EXPIRED_SESSION);
    if (bridge.pending.has(requestId) || bridge.pending.size >= (bridge.desktop ? 3 : 1)) throw new Error('Já existe uma guia em análise nesta sessão.');

    bridge.pending.add(requestId);
    let reply;
    try {
      reply = await waitForMessage(bridge, {
        duration: EXTRACTION_TIMEOUT,
        failureMessage: UNKNOWN_RESULT,
        accepts: (data) => data.type === 'granitrans:result' && data.requestId === requestId,
        send: () => bridge.popup.postMessage({
          type: 'granitrans:extract', nonce: bridge.nonce, requestId, file,
          ...(bridge.desktop ? { desktop: true } : {}),
        }, url.origin),
      });
    } catch (error) {
      // A completion was never relayed. Retire this channel before retrying the same attempt ID.
      retire(bridge);
      throw error;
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
    const error = new Error(sessionExpired ? EXPIRED_SESSION : hasApiError ? result.error : UNKNOWN_RESULT);
    error.alreadyAccepted = Boolean(hasApiError && status === 409 && result.code === 'duplicate_request');
    // Only explicit Worker responses can end an ambiguous attempt or permit a new request ID.
    error.canStartNewAttempt = Boolean(hasApiError && RETRYABLE_STATUS.get(result.code) === status);
    throw error;
  }

  return { login, extract, finish };
}
