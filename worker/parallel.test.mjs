import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createExtractionClient } from '../extraction-client.mjs';
import { createFixture } from './runtime-tests/parallel-fixture.mjs';

// Simulate the browser's two Window objects only. Both the client and the
// script returned by Worker /auth run unchanged. Fetch stays in process.
async function connect(fixture, desktop) {
  const { app, worker, dispatch } = fixture;
  const page = Object.assign(new EventTarget(), { crypto, setInterval, clearInterval, setTimeout, clearTimeout });
  const popup = Object.assign(new EventTarget(), { opener: page, closed: false, close() { this.closed = true; } });
  const messages = [];
  function deliver(target, source, origin, data) {
    queueMicrotask(() => target.dispatchEvent(Object.assign(new Event('message'), { source, origin, data })));
  }
  page.postMessage = (data, origin) => {
    assert.equal(origin, app);
    messages.push(data);
    deliver(page, popup, worker, data);
  };
  popup.postMessage = (data, origin) => {
    assert.equal(origin, worker);
    deliver(popup, page, app, data);
  };
  let started;
  page.open = (url) => {
    const auth = new URL(url);
    assert.equal(auth.origin, worker);
    started = dispatch(auth.pathname + auth.search).then(async (response) => {
      assert.equal(response.status, 200);
      const [, script] = (await response.text()).match(/<script nonce="[^"]+">([\s\S]+)<\/script>/u);
      return runInNewContext(script, {
        window: popup, document: { getElementById: () => ({}) }, AbortSignal, File,
        fetch: (path, options) => {
          assert.equal(options.credentials, 'same-origin');
          return dispatch(path, { ...options, headers: { ...options.headers, Origin: worker } });
        },
      });
    });
    return popup;
  };
  const client = createExtractionClient(worker, page);
  const handle = client.login({ desktop });
  await started;
  const token = await handle;
  const send = (file, id) => client.extract(file, token, id);
  const post = (file, requestId) => popup.postMessage({
    type: 'granitrans:extract', nonce: messages[0].nonce, desktop, file, requestId,
  }, worker);
  return { popup, messages, post, send, finish: () => client.finish(token) };
}

function attachment({ base64, name, type }) {
  return new File([Buffer.from(base64, 'base64')], name, { type });
}

test('three concurrent desktop guides cross the real bridge and Worker, preserving IDs through a partial retry', async () => {
  const fixture = await createFixture();
  const { files, metrics } = fixture;
  const { send, post, messages, popup, finish } = await connect(fixture, true);
  const selected = files.map(attachment);
  const ids = files.map(() => crypto.randomUUID());
  const pending = Promise.allSettled(selected.slice(0, 3).map((file, i) => send(file, ids[i])));
  await assert.rejects(send(selected[0], ids[0]), /em análise/u);
  await assert.rejects(send(selected[3], ids[3]), /em análise/u);
  // Bypass the client's guard to exercise the separate checks in the popup.
  post(selected[0], ids[0]);
  post(selected[3], ids[3]);
  finish();
  assert.equal(popup.closed, false);
  const replies = await pending;
  const first = metrics();
  assert.equal(first.peak, 3);
  assert.equal(first.active, 0);
  assert.equal(first.quota, 3);
  assert.deepEqual(first.uploads.map(({ index }) => index), [1, 2, 3]);
  assert(first.uploads.every(({ desktop, ms }) => desktop && ms > 0));
  assert.deepEqual(first.completed, [2, 3, 1]);
  assert.deepEqual(messages.filter(({ requestId }) => requestId === ids[0]).map(({ status }) => status), [200]);
  assert.equal(messages.find(({ requestId }) => requestId === ids[3]).status, 409);
  assert.deepEqual(replies.map((reply) => reply.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.equal(replies[1].reason.canStartNewAttempt, true);
  finish();
  assert.equal(popup.closed, true);

  const retry = await connect(fixture, true);
  const recovered = await retry.send(selected[1], crypto.randomUUID());
  const documents = [replies[0].value, recovered, replies[2].value];
  for (const [i, doc] of documents.entries()) {
    for (const field of ['name', 'guideNumber', 'loadingWarehouse', 'unloadingWarehouse']) {
      assert.equal(doc[field], files[i][field]);
    }
    assert.equal(doc.pages[0].lines[0].quantity, String(i + 1));
    assert.equal(doc.pages[0].lines[0].articleCode, files[i].articleCode);
  }
  // A repeated attempt after completion reaches the quota counter, but cannot
  // reserve quota twice or cause another provider request.
  await assert.rejects(retry.send(selected[0], ids[0]), { alreadyAccepted: true, canStartNewAttempt: false });
  retry.finish();
  assert.equal(metrics().quota, 4);
  assert.equal(metrics().openAI.length, 4);
  assert(metrics().openAI.every(({ model, effort, store }) =>
    model === 'gpt-6-luna' && effort === 'medium' && store === false));
});

test('mobile still accepts only one request and returns the original document shape', async () => {
  const fixture = await createFixture();
  const { send, post, messages, popup, finish } = await connect(fixture, false);
  const [a, b] = fixture.files.slice(3).map(attachment);
  const one = send(a, crypto.randomUUID());
  const another = crypto.randomUUID();
  await assert.rejects(send(b, another), /em análise/u);
  post(b, another);
  const document = await one;
  assert.equal(Object.hasOwn(document, 'guideNumber'), false);
  assert.equal(Object.hasOwn(document.pages[0].lines[0], 'articleCode'), false);
  assert.equal(messages.find(({ requestId }) => requestId === another).status, 409);
  finish();
  assert.equal(popup.closed, false);
  assert.equal(fixture.metrics().peak, 1);
  assert.equal(fixture.metrics().quota, 1);
  assert.equal(fixture.metrics().uploads[0].desktop, false);
});
