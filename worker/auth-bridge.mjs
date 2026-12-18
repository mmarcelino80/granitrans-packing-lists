// The Worker bundle must treat this browser script as data. Serializing a compiled function
// would leave bundler helpers behind when the function runs in the separate browser page.
export const authBridgeScript = String.raw`async function startAuthBridge({ target, nonce, token, expiresAt }) {
  const opener = window.opener;
  const statusNode = document.getElementById('status');
  const headers = { Authorization: 'Bearer ' + token };
  const processing = new Set();
  let trial = false;
  let sessionStatus = 0;
  let keyFormatError = false;

  function notify(data) {
    if (nonce && opener) opener.postMessage({ ...data, nonce }, target);
  }

  // This script runs alone in the authenticated window. Never relay an
  // upstream error message, arbitrary response properties or headers.
  function trialResult(status, body) {
    const source = body?.trialMetrics;
    const trialMetrics = {};
    if (['auth', 'read', 'quota', 'prepare', 'upstream'].includes(source?.phase)) {
      trialMetrics.phase = source.phase;
    }
    const count = n => Number.isSafeInteger(n) && n >= 0;
    for (const key of [
      'workerMs', 'authMs', 'readMs', 'receiveMs', 'quotaMs', 'prepareMs', 'upstreamMs',
      'providerRoundTripMs', 'providerProcessingMs', 'responseValidationMs',
      'inputTokens', 'outputTokens', 'reasoningTokens', 'cachedTokens',
    ]) {
      if (count(source?.[key])) trialMetrics[key] = source[key];
    }
    if (count(source?.providerStatus) && source.providerStatus >= 100 && source.providerStatus <= 599) {
      trialMetrics.providerStatus = source.providerStatus;
    }
    const result = { trialMetrics };
    if (count(body?.trialUpstreamMs)) result.trialUpstreamMs = body.trialUpstreamMs;
    if (status === 200 && Array.isArray(body?.documents) && body.documents.length === 1
      && !body.error && !body.diagnosticCode) {
      result.documents = body.documents;
      return result;
    }
    const code = body?.diagnosticCode ?? body?.code;
    if ([
      'duplicate_request', 'trial_limit', 'trial_unavailable', 'trial_mismatch', 'ambiguous_request',
      'extraction_rejected', 'extraction_busy', 'invalid_extraction', 'extraction_refused',
      'extraction_timeout', 'extraction_transport', 'extraction_token_limit', 'extraction_incomplete',
      'extraction_authentication', 'extraction_key_format', 'extraction_permission', 'extraction_model',
      'extraction_invalid_key', 'extraction_ip_restricted', 'extraction_organization',
      'extraction_quota', 'extraction_schema', 'extraction_parameter', 'extraction_provider', 'extraction_redirect',
      'invalid_image', 'image_too_large', 'document_too_large', 'unsupported_media_type',
      'invalid_document_signature', 'empty_document', 'unreadable_document', 'unreadable_pdf',
      'empty_pdf', 'too_many_pages', 'invalid_name', 'invalid_request_id',
    ].includes(code)) result.diagnosticCode = code;
    return result;
  }

  async function verifySession() {
    try {
      const response = await fetch('/session-check', {
        method: 'POST', headers, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        referrerPolicy: 'origin',
        signal: AbortSignal.timeout(10_000),
      });
      sessionStatus = response.status;
      const result = await response.json();
      keyFormatError = sessionStatus === 503 && result?.diagnosticCode === 'extraction_key_format';
      trial = response.ok && result.authenticated === true && result.trial === true;
      return response.ok && result.authenticated === true;
    } catch {
      return false;
    }
  }

  if (!await verifySession()) {
    statusNode.textContent = keyFormatError
      ? 'A chave do serviço de leitura está em falta ou tem um formato inválido. Nenhuma guia foi enviada.'
      : 'Não foi possível confirmar a sessão Cloudflare Access.';
    notify({ type: 'granitrans:auth-error', status: sessionStatus,
      ...(keyFormatError ? { diagnosticCode: 'extraction_key_format' } : {}) });
    return;
  }

  if (!nonce || !opener) {
    statusNode.textContent = 'Identidade e sessão verificadas. Nenhuma guia foi enviada.';
    return;
  }

  statusNode.textContent = 'Sessão confirmada. Mantenha esta janela aberta e volte à aplicação.';
  window.addEventListener('message', async function receive(event) {
    if (event.origin !== target || event.source !== opener || event.data?.nonce !== nonce) return;
    if (event.data.type === 'granitrans:confirmed') {
      statusNode.textContent = 'Identidade e sessão confirmadas. Pode minimizar esta janela, que fecha automaticamente no fim da análise.';
      try { window.resizeTo(380, 210); } catch { /* Optional in installed PWAs. */ }
      try { opener.focus(); } catch { /* The browser decides whether to move focus. */ }
      return;
    }
    if (event.data.type === 'granitrans:incomplete') {
      window.removeEventListener('message', receive);
      statusNode.textContent = 'Não foi possível confirmar a sessão ou concluir a comunicação. Volte à aplicação para verificar a análise.';
      return;
    }
    if (event.data.type === 'granitrans:finish' && !processing.size && Date.now() < expiresAt) {
      window.removeEventListener('message', receive);
      statusNode.textContent = 'Identidade e sessão confirmadas. Pode fechar esta janela e voltar à aplicação.';
      return;
    }
    if (event.data.type !== 'granitrans:extract') return;
    const { requestId, file } = event.data;
    if (typeof requestId !== 'string'
      || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(requestId)
      || !(file instanceof File)) return;

    const timed = trial && event.data.desktop === true;
    const started = timed ? performance.now() : 0;
    let responseHeadersMs;
    const round = event.data.trialRound;
    const trialHeaders = timed && (round === 2 || round === '2-compare' || round === '4-low') ? { 'X-Guide-Trial': String(round) } : {};
    const result = (status, body) => notify({
      type: 'granitrans:result', requestId, status, result: body,
      ...(timed ? { bridgeMs: Math.round(performance.now() - started), responseHeadersMs } : {}),
    });
    if (Date.now() >= expiresAt) {
      result(401, { error: 'A sessão expirou. Volte a autenticar-se.' });
      return;
    }
    // A replay of an in-flight desktop message shares its original reply. A
    // second 409 with the same requestId would mask the real result in the app.
    const key = requestId.toLowerCase();
    if (event.data.desktop === true && processing.has(key)) return;
    if (processing.has(key) || processing.size >= (event.data.desktop === true ? 3 : 1)) {
      result(409, { error: 'Já existe uma leitura em curso nesta sessão.' });
      return;
    }
    const type = /\.jpe?g$/iu.test(file.name) ? 'image/jpeg' : /\.png$/iu.test(file.name) ? 'image/png'
      : /\.pdf$/iu.test(file.name) ? 'application/pdf' : 'application/octet-stream';
    processing.add(key);
    const signal = AbortSignal.timeout(event.data.desktop === true ? 105_000 : 54_000);
    try {
      const response = await fetch('/extract', {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': type,
          'X-Guide-Name': encodeURIComponent(file.name),
          'X-Guide-Request': requestId,
          ...(event.data.desktop === true ? { 'X-Guide-Layout': 'desktop' } : {}),
          ...trialHeaders,
        },
        body: file,
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'origin',
        signal,
      });
      if (timed) responseHeadersMs = Math.round(performance.now() - started);
      const body = await response.json().catch(error => {
        if (timed && (signal.aborted || error?.name === 'TimeoutError')) throw error;
        return null;
      });
      result(response.status, timed ? trialResult(response.status, body) : body);
    } catch (error) {
      const timedOut = signal.aborted || error?.name === 'TimeoutError';
      result(0, timed ? { diagnosticCode: timedOut ? 'bridge_timeout' : 'bridge_transport' } : null);
    } finally {
      processing.delete(key);
    }
  });
  notify({ type: 'granitrans:session', expiresAt, ...(trial ? { trial: true } : {}) });
}`;
