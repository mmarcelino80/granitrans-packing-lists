// Test the quota adapter as bundled using offline JWT, storage and Responses fixtures.
import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import {crc32,deflateSync} from 'node:zlib';
import {createExtractionClient} from '../../extraction-client.mjs';
import {accessFixture, quotaBinding, syntheticResponse} from '../../worker/runtime-tests/fixtures.mjs';
import {bundle} from './build.mjs';

const {PDFDocument} = createRequire(new URL('../../worker/package.json', import.meta.url))('pdf-lib');
async function load(test) {
  const script = Buffer.from(await bundle({test})).toString() + '\n//# sourceURL=trial-bundle.mjs';
  return import('data:text/javascript;base64,' + Buffer.from(script).toString('base64'));
}
const {createTrialHandler, TrialLimit} = await load(true);
const worker = 'https://trial-reading.example.workers.dev';
const app = 'https://trial-camera.example.workers.dev';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==', 'base64');
const files = await Promise.all(Array.from({length:6}, async (_, i) => {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Amostra ' + i);
  return pdf.save();
}));

function counter() {
  const entries = new Map();
  let pending = Promise.resolve();
  const storage = {
    transaction(cb) {
      const result = pending.then(() => cb({
        async get(k) { return structuredClone(entries.get(k)); },
        async put(k, v) { entries.set(k, structuredClone(v)); },
      }));
      pending = result.catch(() => {});
      return result;
    },
  };
  return {
    entries,
    idFromName: name => name,
    get(name) {
      assert.equal(name, 'trial-v040');
      // Deliberately reconstruct the object on every request.
      return {fetch:(url, init) => new TrialLimit({storage}).fetch(new Request(url, init))};
    },
  };
}

async function fixture(initial = [], response) {
  const env = {
    APP_ORIGIN:app, WORKER_ORIGIN:worker, EXTRACTION_ENABLED:'true',
    QUOTA_PER_USER_DAILY:'25', QUOTA_GLOBAL_DAILY:'50', TRIAL_LIMIT:counter(),
    ACCESS_TEAM_DOMAIN:'offline.cloudflareaccess.com', ACCESS_AUD:'trial-test',
    ALLOWED_EMAILS:'operator@example.test', SESSION_SECRET:'test-only-runtime-generated-in-memory',
    OPENAI_API_KEY:'synthetic-never-used-outside-tests',
  };
  const shared = quotaBinding(env, initial);
  env.USAGE_QUOTA = shared.binding;
  const {key, token} = await accessFixture(env);
  const calls = [];
  const handle = createTrialHandler(async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const payload = JSON.parse(init.body);
    calls.push(payload);
    if (response) return response(init);
    const sample = await syntheticResponse({
      guideNumber:'Test', loadingWarehouse:'Braga', unloadingWarehouse:'Negrais', index:1,
    }, true);
    const data = await sample.json();
    const output = data.output[0].content[0];
    const doc = JSON.parse(output.text);
    Object.assign(doc.pages[0], {printedPage:2, printedPageCount:3, lines:[{
      q:'1', u:'ch', d:'MATERIAL TESTE 20 mm', m:'MATERIAL TESTE', t:'20 mm', f:null,
      r:null, c:null, w:null, l:null, n:'STOCK', i:[], a:'000TEST',
    }]});
    output.text = JSON.stringify(doc);
    return Response.json(data);
  }, async url => {
    assert.equal(url, 'https://offline.cloudflareaccess.com/cdn-cgi/access/certs');
    return Response.json({keys:[key]});
  });
  const auth = (overrides = {}) => handle(new Request(worker+'/auth?nonce='+crypto.randomUUID(),
    {headers:{'Cf-Access-Jwt-Assertion':token}}), {...env,...overrides});
  const login = async (probe) => {
    const page = await auth();
    assert.equal(page.status, 200);
    const html = await page.text();
    assert(html.includes('"target":"'+app+'"'));
    const bearer = html.match(/"token":"([^"]+)"/)[1];
    const headers = {Authorization:'Bearer '+bearer, 'Cf-Access-Jwt-Assertion':token, Origin:worker};
    const check = await handle(new Request(worker+'/session-check', {method:'POST', headers}), {...env,...probe});
    if (probe) return check;
    assert.equal(check.status, 200);
    assert.deepEqual(await check.json(), {authenticated:true, trial:true});
    return (body, extra = {}, config = {}) => handle(new Request(worker+'/extract', {
      method:'POST', body, headers:{
        ...headers,
        'Content-Type':body === png ? 'image/png' : 'application/pdf',
        'X-Guide-Name':body === png ? 'sample.png' : 'sample.pdf',
        'X-Guide-Layout':'desktop', 'X-Guide-Request':crypto.randomUUID(), ...extra,
      },
    }), {...env,...config});
  };
  const dispatch = (url, opts = {}) => handle(new Request(url, {...opts, headers:{
    ...opts.headers, Origin:worker, 'Cf-Access-Jwt-Assertion':token,
  }}), {...env,TRIAL_ROUND:'2'});
  return {login, auth, dispatch, send:await login(), calls, entries:shared.entries, rows:env.TRIAL_LIMIT.entries};
}

test('published bundle exposes only the independent desktop handler and TrialLimit', async () => {
  const workerModule = await load(false);
  assert.deepEqual(Object.keys(workerModule).sort(), ['TrialLimit','default']);
  assert.equal(typeof workerModule.default.fetch, 'function');
});

test('same authenticated desktop bridge, exact origin, one account, no bypass or disabled upstream', async () => {
  const {send, auth, rows, calls, entries} = await fixture();
  assert.equal((await auth({ALLOWED_EMAILS:'other@example.test'})).status,403);
  assert.equal((await auth({ACCESS_AUD:'not-this-trial'})).status,401);
  assert.equal((await auth({ALLOWED_EMAILS:'operator@example.test,other@example.test'})).status,503);
  for (const [headers, expected] of [
    [{Origin:app},403], [{Origin:'https://other.invalid'},403], [{'X-Guide-Layout':''},403],
    [{'X-Guide-Layout':'mobile'},403], [{'Cf-Access-Jwt-Assertion':''},401], [{Authorization:''},401],
    [{'X-Guide-Request':'bad-id'},400],
  ]) assert.equal((await send(png, headers)).status,expected);
  for (const config of [
    {APP_ORIGIN:'https://invalid.example.test'}, {USAGE_QUOTA:null}, {TRIAL_LIMIT:null},
    {QUOTA_PER_USER_DAILY:'26'}, {QUOTA_GLOBAL_DAILY:'51'}, {EXTRACTION_ENABLED:'false'}, {OPENAI_API_KEY:''},
  ]) assert.equal((await send(png,{},config)).status,503);
  assert.equal((await send(Buffer.from('invalid'))).status,415);
  assert.equal(rows.size + entries.size + calls.length,0);
});

test('session handshake never asks for an attachment when the trial cannot run', async () => {
  const {login, entries, calls, rows} = await fixture();
  for (const settings of [{OPENAI_API_KEY:undefined}, {OPENAI_API_KEY:'  '}, {EXTRACTION_ENABLED:'false'},
    {TRIAL_LIMIT:null}, {USAGE_QUOTA:null}]) {
    const response = await login(settings);
    assert.equal(response.status,503);
    assert.equal((await response.json()).authenticated,undefined);
  }
  assert.equal(entries.size + calls.length + rows.size,0);
});

test('simultaneous repeated bytes and reused UUID spend one slot across sessions and filenames', async () => {
  const {send, login, calls, rows, entries} = await fixture();
  const another = await login();
  const id = crypto.randomUUID();
  const results = await Promise.all([send(png, {'X-Guide-Request':id}),
    another(png, {'X-Guide-Name':'renamed.png','X-Digest':crypto.randomUUID()})]);
  assert.deepEqual(results.map(r=>r.status).sort(), [200,409]);
  const success = await results.find(r=>r.ok).json();
  assert(Number.isSafeInteger(success.trialUpstreamMs) && success.trialUpstreamMs >= 0);
  assert.equal(success.documents[0].pages[0].printedPage,2);
  assert.equal(success.documents[0].pages[0].printedPageCount,3);
  assert.equal(success.documents[0].pages[0].lines[0].articleCode,'000TEST');
  for (const field of ['authMs','readMs','quotaMs','prepareMs','workerMs','upstreamMs']) {
    assert(Number.isSafeInteger(success.trialMetrics[field]) && success.trialMetrics[field] >= 0);
  }
  assert.equal(success.trialMetrics.providerStatus,200);
  assert.equal((await results.find(r=>!r.ok).json()).code,'duplicate_request');
  // Probe UUID replay with different contents using a known newly reserved ID.
  const secondId = crypto.randomUUID();
  assert.equal((await send(files[1], {'X-Guide-Request':secondId})).status,200);
  assert.equal((await another(files[2], {'X-Guide-Request':secondId})).status,409);
  assert.equal(calls.length,2);
  assert.equal(entries.get('daily').total,2);
  assert.equal(rows.get('reserved').length,2);
  for (const row of rows.get('reserved')) {
    assert.deepEqual(Object.keys(row).sort(),['attempt','file']);
    assert(Object.values(row).every(v=>/^[a-f0-9]{64}$/.test(v)));
  }
  assert.equal(calls[0].model,'gpt-6-luna');
  assert.equal(calls[0].reasoning.effort,'medium');
  assert.equal(calls[0].store,false);
  assert.equal(calls[0].input[0].content[1].detail,'original');
});

test('hard cap persists across object restarts, sessions and daily counter rollovers', async () => {
  const {send, login, calls, entries} = await fixture();
  const results = await Promise.all(files.map(file=>send(file)));
  assert.deepEqual(results.map(r=>r.status).sort(), [200,200,200,429,429,429]);
  assert.equal(entries.get('daily').total,3);
  assert.equal(calls.length,3);
  entries.clear();
  const again = await login();
  assert.equal((await (await again(png)).json()).code,'trial_limit');
  assert.equal(calls.length,3);
  assert.equal(entries.size,0);
});

test('shared 25/50 daily limits and missing quota transport block all provider calls', async () => {
  const {send, entries, calls} = await fixture();
  entries.set('daily',{day:Math.floor(Date.now()/86400000), total:50, users:{}, attempts:[]});
  assert.equal((await send(png)).status,429);
  const key = Buffer.from(await crypto.subtle.digest('SHA-256',Buffer.from('operator@example.test'))).toString('base64url');
  entries.set('daily',{day:Math.floor(Date.now()/86400000), total:25, users:{[key]:25}, attempts:[]});
  assert.equal((await send(files[0])).status,429);
  assert.equal((await send(files[1],{},{USAGE_QUOTA:{}})).status,503);
  assert.equal((await send(files[2],{},{TRIAL_LIMIT:{}})).status,503);
  assert.equal(calls.length,0);
});

test('a provider failure stays reserved and has no automatic or manual repeat charge', async () => {
  const {send, calls, entries} = await fixture([],()=>new Response(null,{status:503}));
  const failed = await send(png);
  assert.equal(failed.status,502);
  const body = await failed.json();
  assert.equal(body.code, undefined);
  assert.equal(body.diagnosticCode,'extraction_rejected');
  assert.equal(body.trialMetrics.providerStatus,503);
  assert.equal(body.trialMetrics.phase,'upstream');
  assert.equal(body.trialUpstreamMs,body.trialMetrics.upstreamMs);
  assert.match(body.error,/reservada/);
  assert.equal((await send(png)).status,409);
  assert.equal(entries.get('daily').total,1);
  assert.equal(calls.length,1);
});

test('second round requires the intact first ledger, a new UUID, an image and explicit consent per comparison', async () => {
  const {send, calls, rows, entries} = await fixture();
  const config = {TRIAL_ROUND:'2'};
  const fresh = {'X-Guide-Trial':'2'};
  const comparison = {'X-Guide-Trial':'2-compare'};
  const request = {'X-Guide-Request':crypto.randomUUID()};
  assert.equal((await send(png, comparison, config)).status,503);
  assert.equal((await send(png, request)).status,200);
  for (const pdf of files.slice(0,2)) assert.equal((await send(pdf)).status,200);
  const before = structuredClone(rows.get('reserved'));
  assert.equal((await send(png, {}, config)).status,403);
  assert.equal((await send(png, comparison)).status,403);
  assert.equal((await send(png, {...comparison,...request}, config)).status,409);
  assert.equal((await send(png, fresh, config)).status,409);
  assert.equal((await send(files[1], comparison, config)).status,415);
  const image = i => {
    const data = Buffer.concat([Buffer.from('IDAT'), deflateSync(Buffer.from([0,i,255]))]);
    const size = Buffer.alloc(4), checksum = Buffer.alloc(4);
    size.writeUInt32BE(data.length - 4);
    checksum.writeUInt32BE(crc32(data));
    return Buffer.concat([png.subarray(0,33),size,data,checksum,png.subarray(-12)]);
  };
  const header = {'Content-Type':'image/png', 'X-Guide-Name':'test.png'};
  const notOriginal = await send(image(1), {...header,...comparison}, config);
  assert.equal(notOriginal.status,422);
  assert.equal((await notOriginal.json()).code,'trial_mismatch');
  assert.equal(calls.length,3);
  const attempts = await Promise.all(Array.from({length:5}, () => send(png, comparison, config)));
  assert.deepEqual(attempts.map(r => r.status).sort(),[200,409,409,409,409]);
  const others = await Promise.all([1,2,3,4].map(i => send(image(i), {...header,...fresh}, config)));
  assert.deepEqual(others.map(r => r.status).sort(),[200,200,429,429]);
  assert.deepEqual(rows.get('reserved'),before);
  assert.equal(rows.get('reserved-v040-round-2').length,3);
  assert.equal(calls.length,6);
  assert.equal(entries.get('daily').total,6);
  entries.clear();
  assert.equal((await send(png, comparison, config)).status,409);
  assert.equal((await send(image(7), {...header,...fresh}, config)).status,429);
  assert.equal(entries.size,0);
});

test('compiled trial, popup and app negotiate 90/105/110 seconds and relay a timeout without another reservation', async t => {
  const webTimers = [];
  const timeouts = [];
  const createTimeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => {
    timeouts.push(ms);
    // No real wait. The provider stub observes the same reason as expiry.
    return ms === 90_000 ? AbortSignal.abort(new DOMException('Expired','TimeoutError')) : createTimeout(ms);
  });
  const {dispatch, calls, entries, rows} = await fixture([], init => init.signal.throwIfAborted());
  rows.set('reserved', ['1','2','3'].map(d => ({file:d.repeat(64), attempt:d.repeat(64)})));
  const page = Object.assign(new EventTarget(), {
    crypto, setInterval, clearInterval, clearTimeout,
    setTimeout(cb, ms) { webTimers.push(ms); return setTimeout(cb, ms); },
  });
  const popup = Object.assign(new EventTarget(), {opener:page,closed:false});
  const deliver = (target,source,origin,data) => queueMicrotask(() =>
    target.dispatchEvent(Object.assign(new Event('message'),{source,origin,data})));
  page.postMessage = (data, origin) => {
    assert.equal(origin,app);
    deliver(page,popup,worker,data);
  };
  popup.postMessage = (data, origin) => {
    assert.equal(origin,worker);
    deliver(popup,page,app,data);
  };
  let opened;
  page.open = url => {
    opened = dispatch(url).then(async response => {
      const [, script] = (await response.text()).match(/<script nonce="[^"]+">([\s\S]+)<\/script>/u);
      return runInNewContext(script, {
        window:popup, document:{getElementById:()=>({})}, AbortSignal, File, performance,
        fetch:(path,opts) => dispatch(worker+path,opts),
      });
    });
    return popup;
  };
  const client = createExtractionClient(worker,page);
  const login = client.login({desktop:true,trialRound:2});
  await opened;
  const handle = await login;
  const request = client.extract(new File([png],'test.png',{type:'image/png'}),handle,crypto.randomUUID());
  await assert.rejects(request, error => {
    assert.equal(error.diagnostic.status,504);
    assert.equal(error.diagnostic.phase,'upstream');
    assert.equal(error.diagnostic.code,'extraction_timeout');
    assert.equal(error.diagnostic.attempt,'reserved');
    assert(Number.isSafeInteger(error.diagnostic.bridgeMs));
    assert(Number.isSafeInteger(error.diagnostic.upstreamMs));
    assert(error.alreadyAccepted && !error.canStartNewAttempt);
    return true;
  });
  assert.deepEqual(timeouts.filter(n=>n>20_000),[105_000,90_000]);
  assert(webTimers.includes(110_000));
  assert.equal(calls.length,1);
  assert.equal(entries.get('daily').total,1);
});

test('incomplete, truncated, malformed, busy and lost responses retain safe codes without details or retry', async () => {
  for (const [provider,code] of [
    [()=>Response.json({status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}),'extraction_token_limit'],
    [()=>Response.json({status:'incomplete'}),'extraction_incomplete'],
    [()=>new Response('private-test-details'),'invalid_extraction'],
    [()=>new Response('private-test-details',{status:429}),'extraction_busy'],
    [()=>{throw Error('private-test-details');},'extraction_transport'],
  ]) {
    const {calls,send} = await fixture([],provider);
    const response = await send(png);
    const result = await response.json();
    assert.equal(result.code,undefined);
    assert.equal(result.diagnosticCode,code);
    assert.equal(result.trialMetrics.phase,'upstream');
    assert.doesNotMatch(JSON.stringify(result),/private-test-details|sample\.png|token.*secret/);
    assert.equal((await send(png)).status,409);
    assert.equal(calls.length,1);
  }
});
