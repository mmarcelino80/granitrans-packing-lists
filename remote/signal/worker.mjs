// No extraction bindings, cookies forwarded to the coordinator, or persistent rooms.
import {verifyAccessToken} from '../../worker/security.mjs';
import {bridge} from './popup.mjs';

const QR_TTL = 120_000;
const COORDINATOR = 'rendezvous-v1';
const MAX_ROOMS = 4;
const MAX_STARTS = 12;
const protocol = /^gtr\.([a-f0-9]{64})$/;
const deny = (status = 403) => new Response(null, {status, headers: {'Cache-Control': 'no-store'}});

function origin(value) {
  const url = new URL(value);
  return value === url.origin && (url.protocol === 'https:' ||
    (url.protocol === 'http:' && url.hostname === '127.0.0.1'));
}

async function serve(request, env) {
  const url = new URL(request.url);
  const phone = url.pathname === '/phone';
  if (!phone && env.PHONE_ONLY === 'true') return deny();
  const page = url.pathname === '/pc';
  const socket = request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
  if (!origin(env.APP_ORIGIN) || !origin(env.SIGNAL_ORIGIN)) return deny(503);
  if (url.origin !== env.SIGNAL_ORIGIN || request.method !== 'GET' || url.search ||
      !(page || phone || url.pathname === '/pc/socket') || page === socket) return deny();

  const headers = {Upgrade: 'websocket'};
  const sub = request.headers.get('Sec-WebSocket-Protocol');
  if (socket && request.headers.get('Origin') !== (phone ? env.APP_ORIGIN : env.SIGNAL_ORIGIN)) return deny();
  if (phone ? !protocol.test(sub) : sub !== null) return deny();

  // Limits are defence in depth. Neither a shared office IP nor Origin authorizes a PC.
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (!(await env.LIMIT.limit({key:'ip:' + ip})).success) return deny(429);
  if (phone) {
    // Reject random identifiers without touching any DO. A valid namespace ID
    // does not imply the room is still live or that it has not already been claimed.
    try { env.ROOM.idFromString(sub.slice(4)); } catch { return deny(); }
    headers['Sec-WebSocket-Protocol'] = sub;
  } else {
    try {
      await verifyAccessToken(request.headers.get('Cf-Access-Jwt-Assertion'), env);
    } catch (error) {
      return deny(error.status === 503 ? 503 : 403);
    }
    if (page) return bridge(env.APP_ORIGIN, env.SIGNAL_ORIGIN);
  }
  if (!(await env.LIMIT.limit({key:phone ? 'phones' : 'desktops'})).success) return deny(429);
  const coordinator = env.ROOM.get(env.ROOM.idFromName(COORDINATOR));
  return coordinator.fetch('https://room.invalid/' + (phone ? 'phone' : 'pc'), {headers});
}

export default {
  async fetch(request, env) {
    try { return await serve(request, env); } catch { return deny(503); }
  },
};

// One in-memory coordinator for this two-operator service. A restart loses all
// live IDs. Only the server can mint new ones, never from a caller-selected ID.
export class Room {
  sessions = new Map();
  starts = [];
  constructor(_state, env) { this.namespace = env.ROOM; }

  fetch(request) {
    const phone = request.url === 'https://room.invalid/phone';
    if (!phone && request.url !== 'https://room.invalid/pc') return deny();
    const now = Date.now();
    const sub = request.headers.get('Sec-WebSocket-Protocol');
    let session;
    if (phone) {
      const match = protocol.exec(sub);
      session = match && this.sessions.get(match[1]);
      if (!session || session.phone) return deny(409);
      if (now >= session.expires) {
        this.finish(session);
        return deny(409);
      }
    } else {
      this.starts = this.starts.filter(start => now - start < 60_000);
      if (this.sessions.size >= MAX_ROOMS || this.starts.length >= MAX_STARTS) return deny(429);
      this.starts.push(now);
      session = {id:this.namespace.newUniqueId().toString(), expires:now + QR_TTL, phase:'waiting'};
      this.sessions.set(session.id, session);
      session.timer = setTimeout(() => this.finish(session), QR_TTL);
    }

    try {
      const [client, server] = Object.values(new WebSocketPair());
      server.binaryType = 'arraybuffer';
      server.accept();
      const finish = () => this.finish(session);
      server.addEventListener('error', finish);
      server.addEventListener('close', finish);
      server.addEventListener('message', ({data}) => {
        if (Date.now() >= session.expires || session.phase !== (phone ? 'answer' : 'offer') ||
            !(data instanceof ArrayBuffer) || data.byteLength < 29 || data.byteLength > 32768) {
          return finish();
        }
        session.phase = phone ? 'done' : 'answer';
        try { (phone ? session.pc : session.phone).send(data); } catch { finish(); }
      });
      if (phone) {
        session.phone = server;
        session.phase = 'offer';
        session.pc.send('ready');
      } else {
        session.pc = server;
        server.send('room:' + session.id);
      }
      return new Response(null, {
        status:101, webSocket:client,
        headers:phone ? {'Sec-WebSocket-Protocol':sub} : {},
      });
    } catch {
      this.finish(session);
      return deny(503);
    }
  }

  finish(session) {
    if (!this.sessions.delete(session.id)) return;
    session.phase = 'closed';
    clearTimeout(session.timer);
    for (const ws of [session.pc, session.phone]) {
      try { if (ws?.readyState === 1) ws.close(1000); } catch {}
    }
  }
}
