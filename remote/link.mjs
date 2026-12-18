// The PC authorizes a short-lived room in a first-party Access window. Only
// encrypted, data-only SDP crosses that window. Files use the ordered SCTP channel.
const service = 'https://granitrans-camera.mmarcelino-pt.workers.dev';
// Preview packages point both roles at their own isolated endpoint.
const pcService = new URL(service).hostname.split('.')[0] === 'granitrans-camera'
  ? service.replace('granitrans-camera.', 'granitrans-packing-list-extraction.') : service;
const enc = new TextEncoder();
const hex = data => Array.from(new Uint8Array(data), b => b.toString(16).padStart(2, '0')).join('');
const bytes = value => Uint8Array.from(value.match(/../g), v => parseInt(v, 16));
export const newSecret = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export async function digest(file) {
  const data = file instanceof ArrayBuffer ? file : await file.arrayBuffer();
  return hex(await crypto.subtle.digest('SHA-256', data));
}

export function invite(room, secret) {
  return btoa(String.fromCharCode(...bytes(room + secret)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
export function readInvite(value) {
  if (typeof value !== 'string' || !/^[\w-]{86}$/.test(value)) return null;
  const raw = hex(Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0)));
  const room = raw.slice(0, 64), secret = raw.slice(64);
  return invite(room, secret) === value ? {room, secret} : null;
}

export const qrLifetime = 120000;
export const idleLifetime = 600000;
const connectionError = 'Sem ligação direta. Confirme se a rede Wi-Fi permite comunicação entre dispositivos.';
const expired = 'O código QR expirou.';

export function connect({popup, ticket, onInvite, onPairing, onOpen, onEnd}) {
  const desktop = Boolean(popup);
  let secret = popup ? newSecret() : ticket?.secret;
  let room = ticket?.room, key;
  let socket, channel, peer, timer, watchdog, disconnectTimer, negotiationTimer;
  let stopped = false, connected = false, started = false, sent = false, received = false;
  let deadline = Date.now() + qrLifetime;
  const fail = () => stop(connectionError);
  const post = data => popup.postMessage(data, pcService);

  function releaseSignal() {
    clearInterval(watchdog);
    window.removeEventListener('message', fromPopup);
    if (popup && !popup.closed) {
      try { post('close'); popup.close(); } catch {}
    }
    if (socket) {
      socket.onclose = socket.onmessage = socket.onerror = null;
      socket.close();
      socket = null;
    }
    key = secret = room = null;
  }
  function stop(message = 'Ligação terminada.') {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    clearTimeout(negotiationTimer);
    clearTimeout(disconnectTimer);
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('pageshow', check);
    window.removeEventListener('pagehide', leave);
    window.removeEventListener('offline', fail);
    releaseSignal();
    if (channel) {
      channel.onmessage = channel.onopen = channel.onclose = channel.onerror = null;
      channel.close();
    }
    peer?.close();
    onEnd(message);
  }
  const leave = () => stop();
  function check() {
    if (!stopped && Date.now() >= deadline) {
      stop(connected ? 'Sessão terminada por inatividade.' : expired);
    }
    return !stopped;
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => { if (check()) schedule(); }, Math.max(1, deadline - Date.now()));
  }
  function touch() {
    if (!check() || !connected) return false;
    deadline = Date.now() + idleLifetime;
    schedule();
    return true;
  }
  function setup(dc) {
    channel = dc;
    dc.binaryType = 'arraybuffer';
    dc.onclose = leave;
    dc.onerror = fail;
    dc.onopen = () => {
      if (!check()) return;
      if (!received || !sent || connected) return fail();
      connected = true;
      clearTimeout(negotiationTimer);
      releaseSignal();
      touch();
      onOpen(dc, {check, touch, stop});
    };
  }
  async function sendDescription() {
    if (sent || !check() || !peer.localDescription || peer.iceGatheringState !== 'complete') return;
    sent = true;
    try {
      const {type, sdp} = peer.localDescription;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({
        name: 'AES-GCM', iv, additionalData: enc.encode(room + ':' + type),
      }, key, enc.encode(sdp));
      const frame = new Uint8Array(12 + data.byteLength);
      frame.set(iv);
      frame.set(new Uint8Array(data), 12);
      if (frame.byteLength > 32768 || !check()) return fail();
      if (desktop) post(frame.buffer);
      else socket.send(frame.buffer);
    } catch { fail(); }
  }
  async function local(description) {
    if (!check()) return;
    await peer.setLocalDescription(description);
    await sendDescription();
  }
  async function receive(data) {
    if (!check() || connected) return;
    try {
      if (desktop && typeof data === 'string' && /^room:[0-9a-f]{64}$/.test(data) && !room) {
        room = data.slice(5);
        onInvite(invite(room, secret), deadline);
        try { popup.blur(); window.focus(); } catch { /* Focus is best effort. */ }
        return;
      }
      if (!room || received) return fail();
      if (desktop && data === 'ready' && !started) {
        started = true;
        onPairing();
        negotiationTimer = setTimeout(fail, 20000);
        return await local(await peer.createOffer());
      }
      if ((desktop && !sent) || !(data instanceof ArrayBuffer) ||
          data.byteLength < 29 || data.byteLength > 32768) return fail();
      received = true;
      const type = desktop ? 'answer' : 'offer';
      const plain = await crypto.subtle.decrypt({
        name: 'AES-GCM', iv: data.slice(0, 12), additionalData: enc.encode(room + ':' + type),
      }, key, data.slice(12));
      const sdp = new TextDecoder('utf-8', {fatal:true}).decode(plain);
      const media = sdp.match(/^m=.*/gm);
      if (media?.length !== 1 || !media[0].startsWith('m=application ') ||
          !/^a=fingerprint:/m.test(sdp) || /^a=candidate:.* typ (?!host\b)/m.test(sdp)) return fail();
      if (!check()) return;
      await peer.setRemoteDescription({type, sdp});
      if (!desktop && check()) await local(await peer.createAnswer());
    } catch { fail(); }
  }
  function fromPopup(event) {
    if (event.origin !== pcService || event.source !== popup || connected) return;
    if (event.data === 'authorize' && !room && check()) {
      post('start');
      return;
    }
    if (event.data === 'closed' && sent && received) return;
    if (event.data === 'error' || event.data === 'closed') return fail();
    receive(event.data);
  }
  async function start() {
    if (!/^[a-f0-9]{64}$/.test(secret) || (!desktop && !/^[a-f0-9]{64}$/.test(room))) throw Error();
    key = await crypto.subtle.importKey('raw', bytes(secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
    if (!check()) return;
    peer = new RTCPeerConnection({iceServers: []});
    peer.onconnectionstatechange = () => {
      clearTimeout(disconnectTimer);
      if (peer.connectionState === 'failed') fail();
      if (peer.connectionState === 'disconnected') disconnectTimer = setTimeout(fail, 12000);
    };
    peer.oniceconnectionstatechange = () => { if (peer.iceConnectionState === 'failed') fail(); };
    peer.onicegatheringstatechange = sendDescription;
    peer.onicecandidate = event => { if (!event.candidate) sendDescription(); };
    if (desktop) {
      setup(peer.createDataChannel('guides', {ordered:true}));
      popup.location.replace(pcService + '/pc');
      watchdog = setInterval(() => {
        if (popup.closed && !(sent && received)) stop('Janela de autorização fechada.');
      }, 500);
    } else {
      peer.ondatachannel = ({channel: dc}) => {
        if (!check() || channel || dc.label !== 'guides' || !dc.ordered ||
            dc.maxRetransmits != null || dc.maxPacketLifeTime != null) return fail();
        setup(dc);
      };
      socket = new WebSocket(service.replace(/^http/, 'ws') + '/phone', 'gtr.' + room);
      socket.binaryType = 'arraybuffer';
      socket.onclose = () => {
        if (!connected && !(received && sent)) stop('QR expirado, já utilizado ou indisponível.');
      };
      socket.onerror = () => stop('Ligação indisponível. O QR pode já ter sido utilizado.');
      socket.onmessage = event => receive(event.data);
      negotiationTimer = setTimeout(fail, 20000);
    }
  }
  if (desktop) window.addEventListener('message', fromPopup);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', check);
  window.addEventListener('pagehide', leave);
  window.addEventListener('offline', fail);
  schedule();
  start().catch(fail);
  return stop;
}
