import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExtractionClient, trialDiagnosticFields } from './extraction-client.mjs';

const origin = 'https://packing-api.example';
const guide = new File(['synthetic test'], 'guia.png', { type: 'image/png' });
const attempt = 'guide-request-1';
const document = {
  id: 'f'.repeat(64),
  name: guide.name,
  pages: [{ page: 1, lines: [{ issues: [] }], issues: [], totals: [] }],
  issues: [],
  totals: [],
};

function fakeWindow() {
  const timers = new Map();
  const popups = [];
  const page = new EventTarget();
  let lastTimer = 0;
  let nonces = 0;

  page.crypto = { randomUUID: () => 'nonce-' + ++nonces };
  page.open = (url, target) => {
    const popup = {
      url: new URL(url),
      target,
      closed: false,
      messages: [],
      close() { this.closed = true; },
      postMessage(data, targetOrigin) { this.messages.push({ data, targetOrigin }); },
    };
    popups.push(popup);
    return popup;
  };
  page.setTimeout = (callback, duration) => {
    timers.set(++lastTimer, { callback, duration });
    return lastTimer;
  };
  page.setInterval = page.setTimeout;
  page.clearTimeout = (id) => { timers.delete(id); };
  page.clearInterval = page.clearTimeout;

  function fireTimer(duration) {
    const timer = [...timers.values()].find((item) => item.duration === duration);
    assert(timer, `Expected a ${duration}ms timer`);
    timer.callback();
  }

  function fromPopup(popup, payload, { source = popup, from = origin } = {}) {
    page.dispatchEvent(Object.assign(new Event('message'), {
      source, origin: from, data: { nonce: popup.url.searchParams.get('nonce'), ...payload },
    }));
  }

  function confirm(popup, overrides) {
    fromPopup(popup, { type: 'granitrans:session', expiresAt: Date.now() + 120_000, ...overrides });
  }

  function result(popup, status, body, { requestId = attempt, ...event } = {}) {
    fromPopup(popup, { type: 'granitrans:result', requestId, status, result: body }, event);
  }

  return { page, popups, timers, fireTimer, fromPopup, confirm, result };
}

async function login(client, window, options) {
  const pending = client.login(options);
  const popup = window.popups.at(-1);
  window.confirm(popup);
  return { popup, handle: await pending };
}

test('only an authenticated trial desktop can request the second round and receive token counts', async () => {
  for (const [desktop, trial] of [[true, true], [false, true], [true, false]]) {
    const window = fakeWindow();
    const client = createExtractionClient(origin, window.page);
    for (const trialRound of ['2-compare', 2, 'invalid', undefined]) {
      const logged = client.login({ desktop, trialRound });
      const popup = window.popups[0];
      if (trialRound === '2-compare') window.confirm(popup, { trial });
      const handle = await logged;
      let diagnostics;
      const read = client.extract(guide, handle, attempt, null, value => { diagnostics = value; });
      const expected = desktop && trial && [2, '2-compare'].includes(trialRound) ? trialRound : undefined;
      assert.equal(popup.messages.at(-1).data.trialRound, expected);
      window.result(popup, 200, { documents:[document], trialMetrics: {
        inputTokens:13, outputTokens:'private', reasoningTokens:-1, cachedTokens:0, request:'private',
      } });
      assert.deepEqual(await read, document);
      assert.equal(diagnostics.inputTokens, desktop && trial ? 13 : undefined);
      assert.equal(diagnostics.cachedTokens, desktop && trial ? 0 : undefined);
      assert.equal(diagnostics.outputTokens, desktop && trial ? null : undefined);
      assert.equal(diagnostics.reasoningTokens, desktop && trial ? null : undefined);
      assert.doesNotMatch(JSON.stringify(diagnostics), /private/);
    }
  }
});

test('desktop closes the verified popup only after receiving the final guide', async () => {
  const window = fakeWindow();
  const client = createExtractionClient(origin, window.page);
  const { popup, handle } = await login(client, window, { desktop: true });
  assert.deepEqual(popup.messages, [{
    targetOrigin: origin,
    data: { type: 'granitrans:confirmed', nonce: popup.url.searchParams.get('nonce') },
  }]);
  for (const requestId of ['first', 'second']) {
    const request = client.extract(guide, handle, requestId);
    client.finish(handle);
    assert.equal(popup.closed, false);
    window.result(popup, 200, { documents: [document] }, { requestId });
    assert.deepEqual(await request, document);
  }
  client.finish(Symbol());
  assert.equal(popup.closed, false);
  client.finish(handle);
  assert.equal(popup.messages.at(-1).data.type, 'granitrans:finish');
  assert.equal(popup.closed, true);
  assert.equal(window.timers.size, 0);
  await assert.rejects(client.extract(guide, handle, attempt), /sessão de análise terminou/u);
});

test('desktop never closes an unconfirmed, rejected, expired or spoofed login', async () => {
  for (const fail of ['denied', 'invalid', 'expired', 'timeout']) {
    const window = fakeWindow();
    const client = createExtractionClient(origin, window.page);
    const pending = client.login({ desktop: true });
    const [popup] = window.popups;
    if (fail === 'denied') window.fromPopup(popup, { type: 'granitrans:auth-error', status: 401 });
    if (fail === 'invalid') window.confirm(popup, { expiresAt: null });
    if (fail === 'expired') window.confirm(popup, { expiresAt: Date.now() - 1 });
    if (fail === 'timeout') {
      window.confirm(popup, { nonce: 'untrusted' });
      window.fireTimer(120_000);
    }
    await assert.rejects(pending);
    window.confirm(popup);
    client.finish(undefined);
    assert.equal(popup.closed, false);
    assert.deepEqual(popup.messages, []);
    assert.equal(window.timers.size, 0);
  }
});

test('desktop leaves the window open if identity is lost or the last exchange is inconclusive', async () => {
  for (const [status, response] of [
    [401, {}], [403, { error: 'Access' }], [403, { code: 'session_identity_mismatch' }],
    [0, null], [200, {}], [502, { code: 'ambiguous_request', error: 'Incerto' }],
    [503, { code: 'access_jwks_transport', error: 'Access' }], [null, null],
  ]) {
    const window = fakeWindow();
    const client = createExtractionClient(origin, window.page);
    const { popup, handle } = await login(client, window, { desktop: true });
    const request = client.extract(guide, handle, attempt);
    if (status === null) window.fireTimer(110_000);
    else window.result(popup, status, response);
    await assert.rejects(request);
    client.finish(handle);
    assert.equal(popup.closed, false);
    assert.equal(popup.messages.at(-1).data.type, 'granitrans:incomplete');
    assert.equal(window.timers.size, 0);
  }
});

test('desktop reports blocked closing without reusing the finished bridge', async () => {
  const window = fakeWindow();
  const client = createExtractionClient(origin, window.page);
  const { popup, handle } = await login(client, window, { desktop: true });
  popup.close = () => { throw new Error('Blocked'); };
  let blocked = false;
  client.finish(handle, () => { blocked = true; });
  assert.equal(popup.closed, false);
  assert.equal(popup.messages.at(-1).data.type, 'granitrans:finish');
  window.fireTimer(500);
  assert.equal(blocked, true);
  await assert.rejects(client.extract(guide, handle, attempt), /sessão de análise terminou/u);
});

test('keeps a trusted popup open and sends the guide only to its exact origin', async () => {
  const window = fakeWindow();
  const client = createExtractionClient(origin, window.page);
  const pending = client.login();
  assert.equal(client.login(), pending);
  const [popup] = window.popups;

  assert.equal(popup.url.origin + popup.url.pathname, origin + '/auth');
  assert.deepEqual([...popup.url.searchParams.keys()], ['nonce']);
  assert.equal(popup.target, '_blank');
  const fakeSession = { type: 'granitrans:session', expiresAt: 1 };
  window.fromPopup(popup, fakeSession, { from: 'https://untrusted.example' });
  window.fromPopup(popup, fakeSession, { source: {} });
  window.confirm(popup);
  const handle = await pending;
  assert.equal(await client.login(), handle);
  assert.equal(typeof handle, 'symbol');
  assert.equal(popup.closed, false);
  assert.equal(window.popups.length, 1);

  const presented = client.extract(guide, handle, attempt);
  assert.deepEqual(popup.messages, [{
    targetOrigin: origin,
    data: { type: 'granitrans:extract', nonce: popup.url.searchParams.get('nonce'), requestId: attempt, file: guide },
  }]);
  window.result(popup, 401, { error: 'fora de ordem' }, { requestId: 'different-attempt' });
  window.result(popup, 401, { error: 'origem errada' }, { from: 'https://untrusted.example' });
  window.fromPopup(popup, {
    type: 'granitrans:result', nonce: 'wrong-nonce', requestId: attempt, status: 401, result: null,
  });
  window.result(popup, 200, { documents: [document] });
  assert.deepEqual(await presented, document);
  client.finish(handle);
  assert.equal(popup.closed, false);
  assert.equal(window.timers.size, 0);
});

test('a timeout closes the old channel and retains the same attempt ID for explicit retry', async () => {
  const window = fakeWindow();
  const client = createExtractionClient(origin, window.page);
  const first = await login(client, window);
  const unknown = client.extract(guide, first.handle, attempt);
  window.fireTimer(55_000);
  await assert.rejects(unknown, (error) => !error.alreadyAccepted && !error.canStartNewAttempt);
  assert.equal(first.popup.closed, true);
  assert.equal(window.popups.length, 1);

  const renewed = await login(client, window);
  assert.notEqual(renewed.handle, first.handle);
  assert.notEqual(renewed.popup.url.search, first.popup.url.search);
  const presented = client.extract(guide, renewed.handle, attempt);
  window.result(first.popup, 409, { code: 'duplicate_request', error: 'Resposta antiga' });
  assert.equal(renewed.popup.messages[0].data.requestId, attempt);
  window.result(renewed.popup, 200, { documents: [document] });
  assert.deepEqual(await presented, document);
  assert.equal(window.timers.size, 0);
});

test('marks only explicit recognized Worker outcomes and invalidates a session on 401', async () => {
  const window = fakeWindow();
  const client = createExtractionClient(origin, window.page);
  const { popup, handle } = await login(client, window);

  for (const [status, code, alreadyAccepted, canStartNewAttempt] of [
    [409, 'duplicate_request', true, false],
    [502, 'invalid_extraction', false, true],
    [503, 'extraction_busy', false, true],
    [401, 'extraction_busy', false, false],
  ]) {
    const requestId = 'guide-request-' + status;
    const presented = client.extract(guide, handle, requestId);
    window.result(popup, status, { error: 'Estado de teste', code }, { requestId });
    await assert.rejects(presented, { alreadyAccepted, canStartNewAttempt });
  }
  assert.equal(popup.closed, true);
  assert.equal(window.popups.length, 1);
  await assert.rejects(client.extract(guide, handle, 'no-session'), /sessão de análise terminou/u);
});

test('handles blocked and closed login windows without sending data', async () => {
  const blocked = fakeWindow();
  blocked.page.open = () => null;
  await assert.rejects(createExtractionClient(origin, blocked.page).login(), /Autorize a abertura/u);

  const window = fakeWindow();
  const client = createExtractionClient(origin, window.page);
  const pending = client.login();
  const [popup] = window.popups;
  popup.close();
  window.fireTimer(500);
  await assert.rejects(pending, /A autenticação não foi concluída/u);
  assert.deepEqual(popup.messages, []);
  assert.equal(window.timers.size, 0);
});

test('a relayed lost response keeps the batch open without granting a new attempt', async () => {
  const window = fakeWindow();
  const client = createExtractionClient(origin, window.page);
  const { popup, handle } = await login(client, window);
  const lost = client.extract(guide, handle, attempt);
  window.result(popup, 0, null);
  await assert.rejects(lost, { alreadyAccepted: false, canStartNewAttempt: false });
  const nextAttempt = 'guide-request-2';
  const next = client.extract(guide, handle, nextAttempt);
  window.result(popup, 200, { documents: [document] }, { requestId: nextAttempt });
  assert.deepEqual(await next, document);
  assert.equal(popup.closed, false);
  assert.equal(window.popups.length, 1);
});

test('rejects a malformed extraction result', async () => {
  const window = fakeWindow();
  const client = createExtractionClient(origin, window.page);
  const { popup, handle } = await login(client, window);
  const presented = client.extract(guide, handle, attempt);
  window.result(popup, 200, { documents: [{ ...document, pages: [{}] }] });
  await assert.rejects(presented, /Não foi possível confirmar/u);
  assert.equal(popup.closed, false);
});

test('desktop correlates three concurrent replies and waits for the last before closing', async () => {
  const window = fakeWindow();
  const client = createExtractionClient(origin, window.page);
  const { popup, handle } = await login(client, window, { desktop: true });
  const requests = ['a', 'b', 'c'].map(id => client.extract(guide, handle, id));
  await assert.rejects(client.extract(guide, handle, 'd'));
  for (const i of [2, 0, 1]) {
    client.finish(handle);
    assert.equal(popup.closed, false);
    window.result(popup, 200, { documents: [{ ...document, name: i + '.png' }] }, { requestId: 'abc'[i] });
    assert.equal((await requests[i]).name, i + '.png');
  }
  client.finish(handle);
  assert.equal(popup.closed, true);
});

test('a later success does not mask an unconfirmed parallel request', async () => {
  const window = fakeWindow();
  const client = createExtractionClient(origin, window.page);
  const { popup, handle } = await login(client, window, { desktop: true });
  const a = client.extract(guide, handle, 'a');
  const b = client.extract(guide, handle, 'b');
  window.result(popup, 0, null, { requestId: 'a' });
  await assert.rejects(a);
  window.result(popup, 200, { documents: [document] }, { requestId: 'b' });
  await b;
  client.finish(handle);
  assert.equal(popup.closed, false);
});

async function trialConnection() {
  const win = fakeWindow();
  const client = createExtractionClient(origin, win.page);
  const login = client.login({ desktop:true });
  const [popup] = win.popups;
  win.confirm(popup, {trial:true});
  const handle = await login;
  const diagnostics = [];
  const send = id => client.extract(guide, handle, id, undefined, info => diagnostics.push(info));
  return { win, client, popup, handle, diagnostics, send };
}

test('trial receives partial out-of-order results with per-file metrics, never unlocks a reserved retry', async () => {
  const { win, popup, diagnostics, send } = await trialConnection();
  const batch = Promise.allSettled(['1','2','3'].map(send));
  assert.equal([...win.timers.values()].filter(t=>t.duration===110_000).length,3);
  const trialMetrics = {phase:'upstream', workerMs:2800, authMs:44, quotaMs:61, readMs:240,
    prepareMs:10, providerStatus:200, privateDetail:'never log this'};
  for (const id of ['3','2','1']) {
    const reply = id === '2' ? {diagnosticCode:'extraction_timeout',error:'Tempo excedido.'}
      : {documents:[{...document,name:id+'.jpg'}]};
    win.fromPopup(popup, {type:'granitrans:result',requestId:id,status:id==='2'?504:200,
      result:{...reply, trialMetrics, trialUpstreamMs:2400}, bridgeMs:2912});
  }
  const replies = await batch;
  assert.deepEqual(replies.map(r=>r.status),['fulfilled','rejected','fulfilled']);
  assert.equal(replies[1].reason.alreadyAccepted,true);
  assert.equal(replies[1].reason.canStartNewAttempt,false);
  assert.deepEqual(replies[1].reason.diagnostic,diagnostics[1]);
  assert.equal(diagnostics[1].attempt,'reserved');
  assert.equal(diagnostics[1].status,504);
  assert.equal(diagnostics[1].phase,'upstream');
  assert.equal(diagnostics[1].code,'extraction_timeout');
  assert.equal(diagnostics[1].authMs,44);
  assert.equal(diagnostics[1].upstreamMs,2400);
  assert.equal(diagnostics[1].bridgeMs,2912);
  assert.equal(diagnostics[2].attempt,'completed');
  assert.doesNotMatch(JSON.stringify(diagnostics),/privateDetail|log this|\.jpg|Tempo excedido|nonce|token/);
  assert.equal(popup.messages.filter(m=>m.data.type==='granitrans:extract').length,3);
  assert.equal(win.timers.size,0);
});

test('trial separates provider errors from Access and never displays the server response', async () => {
  for (const [supplied, providerStatus, phrase] of [
    ['extraction_rejected', 401, 'autenticação do serviço de leitura'],
    ['extraction_authentication', 401, 'autenticação do serviço de leitura'],
    ['extraction_invalid_key', 401, 'chave do ensaio é inválida'],
    ['extraction_ip_restricted', 401, 'endereço IP'],
    ['extraction_organization', 401, 'organização'],
    ['extraction_permission', 403, 'permissão'],
    ['extraction_model', 404, 'modelo'],
    ['extraction_quota', 429, 'saldo'],
    ['extraction_busy', 429, 'limite de pedidos'],
    ['extraction_schema', 400, 'esquema JSON'],
    ['extraction_parameter', 400, 'parâmetro'],
    ['extraction_provider', 500, 'erro interno'],
    ['extraction_redirect', 307, 'redirecionamento'],
    ['extraction_rejected', 422, 'rejeitou'],
    ['untrusted', 502, 'Leitura não confirmada'],
  ]) {
    const {win, popup, send, diagnostics} = await trialConnection();
    const pending = send(attempt);
    win.result(popup, 502, {
      diagnosticCode: supplied, error:'untrusted', raw:'untrusted',
      trialMetrics:{phase:'upstream', providerStatus, inputTokens:'untrusted', headers:'untrusted'},
    });
    await assert.rejects(pending, error => {
      assert(error.alreadyAccepted && !error.canStartNewAttempt);
      assert(error.message.includes(phrase), error.message);
      assert.match(error.message, /reservada.*Faturação por confirmar/u);
      assert.doesNotMatch(error.message, /sessão|untrusted|Volte a analisar/u);
      return true;
    });
    const diagnosticCode = supplied === 'untrusted' ? 'ambiguous_request'
      : supplied === 'extraction_rejected' && providerStatus === 401 ? 'extraction_authentication' : supplied;
    assert.deepEqual(trialDiagnosticFields(diagnostics[0]), {
      status:502, providerStatus, diagnosticCode, phase:'upstream', attempt:'reserved',
    });
    assert.doesNotMatch(JSON.stringify(diagnostics), /untrusted/);
    assert.equal(popup.messages.filter(m => m.data.type === 'granitrans:extract').length, 1);
    assert.equal(win.timers.size, 0);
  }
});

test('a configuration rejection after session verification is not a provider reservation', async () => {
  const {win, popup, send, diagnostics} = await trialConnection();
  const pending = send(attempt);
  win.result(popup, 503, {diagnosticCode:'extraction_key_format', error:'untrusted'});
  await assert.rejects(pending, error => {
    assert(!error.alreadyAccepted && !error.canStartNewAttempt);
    assert.match(error.message, /formato inválido.*nem reserva/u);
    assert.doesNotMatch(error.message, /untrusted/u);
    return true;
  });
  assert.deepEqual(trialDiagnosticFields(diagnostics[0]), {
    status:503, providerStatus:null, diagnosticCode:'extraction_key_format', phase:'prepare', attempt:'not_sent',
  });
});

test('trial diagnostic export rejects arbitrary labels and invalid HTTP status values', () => {
  const row = trialDiagnosticFields({code:'untrusted', phase:'untrusted', attempt:'untrusted',
    status:'502', providerStatus:600, headers:'untrusted', error:'untrusted', requestId:'untrusted'});
  assert.deepEqual(row, {diagnosticCode:null, phase:null, attempt:null, status:null, providerStatus:null});
});

test('trial distinguishes ambiguous transport, timeout, invalid data, quota, input and auth failures',async () => {
  for (const [status,result,code,attemptState] of [
    [0,null,'bridge_transport','unknown'],
    [0,{diagnosticCode:'bridge_timeout'},'bridge_timeout','unknown'],
    [200,{code:'unexpected-private-text'},'invalid_extraction','unknown'],
    [401,{},'authentication','not_sent'],
    [429,{error:'Quota'},'quota_exhausted','blocked'],
    [429,{error:'Limite',code:'trial_limit'},'trial_limit','blocked'],
    [422,{error:'Imagem',code:'invalid_image',trialMetrics:{phase:'read'}},'invalid_image','not_sent'],
    [409,{error:'Reserva',code:'duplicate_request'},'duplicate_request','reserved'],
    [502,{error:'Falha',code:'invalid_extraction',trialMetrics:{phase:'upstream'}},'invalid_extraction','reserved'],
    [null,null,'client_timeout','unknown'],
  ]) {
    const {win,popup,send,diagnostics} = await trialConnection();
    const pending = send(attempt);
    if (status===null) win.fireTimer(110_000);
    else win.result(popup,status,result);
    await assert.rejects(pending,error=>!error.canStartNewAttempt && error.diagnostic === diagnostics[0]);
    assert.equal(diagnostics[0].code,code);
    assert.equal(diagnostics[0].attempt,attemptState);
    assert.equal(win.timers.size,0);
    assert.doesNotMatch(JSON.stringify(diagnostics),/private-text/);
  }
});
