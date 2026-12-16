// Synthetic Access and rate-limit fixtures for local.capnp only. Never deploy.
import worker from './worker.mjs';
import {accessFixture} from '../../worker/runtime-tests/fixtures.mjs';
export {Room} from './worker.mjs';

const allow = {limit: async () => ({success:true})};
let current;
async function authorize(env) {
  if (!current || current.until < Date.now()) {
    const {token, key} = await accessFixture(env);
    await fetch('https://' + env.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs', {
      method:'PUT', body:JSON.stringify(key),
    });
    current = {token, until:Date.now() + 600_000};
  }
  return {'Cf-Access-Jwt-Assertion':current.token};
}

function assert(ok, message) {
  if (!ok) throw new Error(message);
}
function receive(ws) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No frame')), 2000);
    ws.addEventListener('message', event => {
      clearTimeout(timer);
      resolve(event.data);
    }, {once:true});
  });
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).origin !== 'http://127.0.0.1:8787') return new Response(null, {status:403});
    const headers = new Headers(request.headers);
    if (new URL(request.url).pathname.startsWith('/pc')) {
      for (const [k,v] of Object.entries(await authorize(env))) headers.set(k,v);
    }
    return worker.fetch(new Request(request, {headers}), {...env, LIMIT:allow});
  },
  async test(_controller, env) {
    const invoke = (path, headers, vars = {}) => worker.fetch(
      new Request(env.SIGNAL_ORIGIN + path, {headers}), {...env, LIMIT:allow, ...vars});
    const pc = {Upgrade:'websocket', Origin:env.SIGNAL_ORIGIN};
    assert((await invoke('/pc', {})).status === 403, 'anonymous popup');
    assert((await invoke('/pc/socket', pc)).status === 403, 'anonymous PC');
    const auth = await authorize(env);
    const page = await invoke('/pc', auth);
    assert(page.ok && page.headers.get('Cache-Control').includes('no-store'), 'authorized popup');
    assert((await invoke('/pc', auth, {ACCESS_AUD:'wrong'})).status === 403, 'wrong audience');
    assert((await invoke('/pc', auth, {ALLOWED_EMAILS:'other@example.test'})).status === 403, 'wrong email');
    const signed = {...pc, ...auth};
    assert((await invoke('/pc/socket', {...signed,Origin:env.APP_ORIGIN})).status === 403, 'wrong socket origin');
    const upgrade = await invoke('/pc/socket', signed);
    assert(upgrade.status === 101, 'PC upgrade ' + upgrade.status);
    const desktop = upgrade.webSocket;
    desktop.binaryType = 'arraybuffer';
    const room = receive(desktop);
    desktop.accept();
    const id = (await room).slice(5);
    assert(/^[a-f0-9]{64}$/.test(id), 'room identifier');
    const join = id => invoke('/phone', {
      Upgrade:'websocket', Origin:env.APP_ORIGIN, 'Sec-WebSocket-Protocol':'gtr.' + id,
    });
    assert((await join('0'.repeat(64))).status === 403, 'invalid namespace before DO');
    assert((await join(env.ROOM.newUniqueId().toString())).status === 409, 'room never created');
    const ready = receive(desktop);
    const reply = await join(id);
    assert(reply.status === 101 && reply.headers.get('Sec-WebSocket-Protocol') === 'gtr.' + id, 'phone join');
    const phone = reply.webSocket;
    phone.binaryType = 'arraybuffer';
    phone.accept();
    assert((await ready) === 'ready', 'ready message');
    assert((await join(id)).status === 409, 'second phone');
    const offer = receive(phone);
    desktop.send(new Uint8Array(256).fill(45));
    assert(new Uint8Array(await offer)[0] === 45, 'offer');
    const answer = receive(desktop);
    phone.send(new Uint8Array(128).fill(67));
    assert(new Uint8Array(await answer)[0] === 67, 'answer');
    const closed = Promise.all([desktop, phone].map(ws => new Promise(resolve =>
      ws.addEventListener('close', event => resolve(event.code), {once:true}))));
    desktop.close(1000);
    const codes = await closed;
    assert(codes.every(code => code === 1000), 'clean shutdown');
    assert((await join(id)).status === 409, 'closed room');
  },
};
