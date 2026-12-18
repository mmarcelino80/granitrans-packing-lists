import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {bridge} from './popup.mjs';
import {accessFixture} from '../../worker/runtime-tests/fixtures.mjs';
import worker, {Room} from './worker.mjs';

const settings = {
  APP_ORIGIN:'https://app.example.test',
  SIGNAL_ORIGIN:'https://camera.example.test',
  ACCESS_TEAM_DOMAIN:'camera-example.cloudflareaccess.com',
  ACCESS_AUD:'signal-only',
  ALLOWED_EMAILS:'operator@example.test',
};
const pc = {Origin:settings.SIGNAL_ORIGIN, Upgrade:'websocket'};
const phone = {Origin:settings.APP_ORIGIN, Upgrade:'websocket'};
const field = 'Sec-WebSocket-Protocol';
const valid = 'a'.repeat(64);

function harness(limiter = () => true) {
  const events = [];
  const env = {
    ...settings,
    LIMIT:{limit:async ({key}) => {
      events.push(['limit',key]);
      return {success:limiter(key)};
    }},
    ROOM:{
      idFromString(id) {
        events.push(['validate',id]);
        if (id !== valid) throw new TypeError('bad namespace');
      },
      idFromName:name => name,
      get(name) {
        return {fetch:(url, init) => {
          events.push(['fetch', name, url, init.headers]);
          return new Response(null,{status:204});
        }};
      },
    },
  };
  return {
    events,
    async request(path, headers = {}, method = 'GET', overrides = {}) {
      return worker.fetch(new Request(settings.SIGNAL_ORIGIN + path, {headers, method}), {...env, ...overrides});
    },
  };
}

test('signal denies unrecognized routes, roles, origins, protocols and methods before allocation', async () => {
  const {request, events} = harness();
  for (const [path, headers, method] of [
    ['/phone',phone], ['/phone',{...phone,[field]:'gtr.' + valid + ',test'}],
    ['/phone',{...pc,[field]:'gtr.' + valid}], ['/phone',{...phone,[field]:'gtr.' + valid},'POST'],
    ['/phone?room=1',{...phone,[field]:'gtr.' + valid}], ['/pc/socket',phone],
    ['/pc/socket',{...pc,[field]:'gtr.' + valid}], ['/pc',pc], ['/pc/socket',{}],
    ['/' + valid + '/pc',pc], ['/extract',pc],
  ]) assert.equal((await request(path, headers, method)).status,403);
  assert.deepEqual(events,[]);
  assert.equal((await request('/pc',{},'GET',{SIGNAL_ORIGIN:'http://app.example.test'})).status,503);
  assert.equal((await request('/pc',{},'GET',{APP_ORIGIN:'*'})).status,503);
  assert.equal((await request('/pc',{},'GET',{LIMIT:undefined})).status,503);
});

test('signal requires Access JWT on both PC routes, filters audience, signature and user', async t => {
  const {request, events} = harness();
  const {key,token} = await accessFixture(settings);
  const auth = {'Cf-Access-Jwt-Assertion':token};
  t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.equal(url,'https://' + settings.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs');
    assert.equal(options.redirect,'manual');
    return Response.json({keys:[key]});
  });
  assert.equal((await request('/pc')).status,403);
  assert.equal((await request('/pc/socket',pc)).status,403);
  for (const vars of [{ACCESS_AUD:'extraction-only'},{ALLOWED_EMAILS:'other@example.test'}]) {
    assert.equal((await request('/pc/socket',{...pc,...auth},'GET',vars)).status,403);
  }
  const parts = token.split('.');
  parts[2] = (parts[2][0] === 'a' ? 'b' : 'a') + parts[2].slice(1);
  assert.equal((await request('/pc',{'Cf-Access-Jwt-Assertion':parts.join('.')})).status,403);
  assert.equal(events.some(([k]) => k === 'fetch'),false);
  const page = await request('/pc',auth);
  const html = await page.text();
  assert.equal(page.status,200);
  assert.match(page.headers.get('Cache-Control'),/no-store/);
  assert.match(page.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);
  assert.equal(page.headers.get('Referrer-Policy'),'no-referrer');
  assert.equal(html.includes(token),false);
  assert.doesNotMatch(html,/example\.test@|operator@|\/extract/);
  assert.match(html,/source !== pc/);
  assert.match(html,/origin !== app/);
  assert.equal((await request('/pc/socket',{...pc,...auth,Cookie:'ignored'})).status,204);
  assert.deepEqual(events.at(-1),['fetch','rendezvous-v1','https://room.invalid/pc',{Upgrade:'websocket'}]);
});

test('signal rejects IP and per-location abuse, and invalid namespace IDs before DO', async () => {
  const headers = {...phone,[field]:'gtr.' + valid,'CF-Connecting-IP':'192.0.2.1', Cookie:'ignored'};
  for (const denyKey of ['ip:192.0.2.1','phones']) {
    const {events,request} = harness(key => key !== denyKey);
    assert.equal((await request('/phone',headers)).status,429);
    assert.equal(events.some(([k]) => k === 'fetch'),false);
  }
  const {events, request} = harness();
  assert.equal((await request('/phone',{...headers,[field]:'gtr.' + '0'.repeat(64)})).status,403);
  assert.equal(events.some(([k]) => k === 'fetch'),false);
  assert.equal((await request('/phone',headers)).status,204);
  assert.deepEqual(events.at(-1),['fetch','rendezvous-v1','https://room.invalid/phone',
    {Upgrade:'websocket',[field]:'gtr.' + valid}]);
});

function setup(t) {
  let seq = 0;
  const namespace = {newUniqueId:() => (++seq).toString(16).padStart(64,'0')};
  const sockets = [];
  class Endpoint extends EventTarget {
    readyState = 1;
    messages = [];
    closed = false;
    accept() {}
    send(data) { this.messages.push(data); }
    close() { this.closed = true; }
    incoming(data) { this.dispatchEvent(new MessageEvent('message',{data})); }
  }
  const original = globalThis.WebSocketPair;
  globalThis.WebSocketPair = class {
    constructor() {
      const server = new Endpoint();
      sockets.push(server);
      return {client:{},server};
    }
  };
  t.after(() => {
    if (original) globalThis.WebSocketPair = original;
    else delete globalThis.WebSocketPair;
    for (const ws of sockets) ws.dispatchEvent(new Event('close'));
  });
  // Node's Fetch Response cannot represent WebSocket upgrades.
  t.mock.method(globalThis, 'Response', function (_, init) { return init; });
  let room;
  const reset = () => { room = new Room({}, {ROOM:namespace}); };
  reset();
  const start = () => room.fetch(new Request('https://room.invalid/pc'));
  const join = id => room.fetch(new Request('https://room.invalid/phone',{headers:{[field]:'gtr.' + id}}));
  const open = () => {
    assert.equal(start().status,101);
    const pc = sockets.at(-1);
    const id = pc.messages[0].slice(5);
    assert.equal(join(id).status,101);
    assert.equal(pc.messages[1],'ready');
    return {pc, phone:sockets.at(-1), id};
  };
  return {sockets,start,join,open,reset};
}

test('coordinator enforces one phone and exactly one frame in each direction', t => {
  const {open,join,reset} = setup(t);
  const {pc,phone,id} = open();
  assert.equal(join(id).status,409);
  const offer = new ArrayBuffer(32768), answer = new ArrayBuffer(128);
  pc.incoming(offer);
  phone.incoming(answer);
  assert.equal(pc.messages.at(-1),answer);
  assert.equal(phone.messages.at(-1),offer);
  assert.equal(pc.closed,false);
  pc.incoming(offer);
  assert.ok(pc.closed && phone.closed);
  assert.equal(phone.messages.length,1);
  assert.equal(join(id).status,409);
  reset();
  assert.equal(join(id).status,409);
});

test('coordinator fails closed on incomplete, oversized, unpaired and out-of-order frames', t => {
  const {open,start,sockets,join} = setup(t);
  start();
  const lonely = sockets.at(-1);
  lonely.incoming(new ArrayBuffer(128));
  assert.equal(lonely.closed,true);
  for (const frame of ['sdp', new Blob(['text']), new ArrayBuffer(28), new ArrayBuffer(32769)]) {
    const {pc,phone,id} = open();
    pc.incoming(frame);
    assert.ok(pc.closed && phone.closed);
    assert.equal(phone.messages.length,0);
    assert.equal(join(id).status,409);
  }
  const {pc, phone} = open();
  phone.incoming(new ArrayBuffer(128));
  assert.ok(pc.closed && phone.closed);
});

test('QR cannot be claimed after 120 seconds even if timers have been throttled', t => {
  let now = 0;
  t.mock.method(Date,'now',() => now);
  const {start, sockets, join, open} = setup(t);
  start();
  const first = sockets.at(-1);
  now = 120000;
  assert.equal(join(first.messages[0].slice(5)).status,409);
  assert.equal(first.closed,true);
  const {pc,phone} = open();
  now += 120001;
  pc.incoming(new ArrayBuffer(128));
  assert.ok(pc.closed && phone.closed);
  assert.deepEqual(phone.messages,[]);
});

test('coordinator caps active rooms and starts across IPs, releasing both peers on error', t => {
  const {start,sockets,open} = setup(t);
  for (let i=0; i<4; i++) assert.equal(start().status,101);
  assert.equal(start().status,429);
  for (const socket of sockets) socket.dispatchEvent(new Event('close'));
  for (let i=0; i<8; i++) {
    const {pc,phone} = open();
    phone.dispatchEvent(new Event('error'));
    assert.ok(pc.closed && phone.closed);
  }
  assert.equal(start().status,429);
});

test('only the authorized opener can start the broker or relay a single encrypted offer', async () => {
  const calls = [], sockets = [], events = {};
  const pc = {postMessage:(data,target) => calls.push({data,target})};
  const page = {
    opener:pc,
    addEventListener:(type,fn) => { events[type] = fn; },
    close() { this.closed = true; },
  };
  page.self = page.top = page;
  class Socket {
    static OPEN = 1;
    readyState = 1;
    constructor(url) { this.url = url; sockets.push(this); }
    send(data) { this.frame = data; }
    close() { this.closed = true; }
  }
  const response = bridge(settings.APP_ORIGIN, settings.SIGNAL_ORIGIN);
  const html = await response.text();
  const [,nonce,code] = /<script nonce="([a-f0-9]+)">([\s\S]+?)<\/script>/.exec(html);
  assert.ok(response.headers.get('Content-Security-Policy').includes("'nonce-" + nonce + "'"));
  runInNewContext(code, {
    window:page, document:{querySelector:() => ({})}, WebSocket:Socket,
    ArrayBuffer, setTimeout:() => 1, clearTimeout() {},
  });
  assert.deepEqual(calls, [{data:'authorize',target:settings.APP_ORIGIN}]);
  const send = (data, origin = settings.APP_ORIGIN, source = pc) => events.message({data, origin, source});
  send('start', 'https://other.example.test');
  send('start', settings.APP_ORIGIN, {});
  assert.equal(sockets.length,0);
  send('start');
  const ws = sockets[0];
  assert.equal(ws.url,'wss://camera.example.test/pc/socket');
  ws.onmessage({data:'room:' + valid});
  ws.onmessage({data:'ready'});
  const offer = new ArrayBuffer(300), answer = new ArrayBuffer(150);
  send(offer);
  assert.equal(ws.frame,offer);
  ws.onmessage({data:answer});
  assert.equal(calls.at(-1).data,answer);
  assert.ok(calls.every(message => message.target === settings.APP_ORIGIN));
  send('close');
  assert.ok(page.closed && ws.closed);
  assert.equal(calls.length,4);
});
