// The fragment never enters HTTP. Only a hash and encrypted SDP reach the rendezvous.
const enc = new TextEncoder();
const hex = data => Array.from(new Uint8Array(data), b => b.toString(16).padStart(2,'0')).join('');
export const newSecret = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export async function digest(file) {
  return hex(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
}
export const limit = 10 * 1024 * 1024;
const endpoint = 'wss://granitrans-camera.mmarcelino-pt.workers.dev';
export function connect(secret, desktop, opened, ended) {
  let socket, channel, peer, stopped = false, connected = false;
  const timeout = setTimeout(() => stop('Ligação expirada. Gere outro QR e confirme a rede Wi-Fi.'),120000);
  let idle;
  function refresh() {
    clearTimeout(idle);
    idle = setTimeout(() => stop('Sessão terminada por inatividade.'),600000);
  }
  function stop(message='Ligação terminada.') {
    if (stopped) return;
    stopped = true;
    clearTimeout(timeout);
    clearTimeout(idle);
    channel?.close();
    peer?.close();
    socket?.close();
    ended(message);
  }
  const fail = () => stop('Sem ligação. Confirme a mesma rede Wi-Fi e gere outro QR.');
  function setup(dc) {
    channel = dc;
    dc.binaryType = 'arraybuffer';
    dc.onclose = () => stop();
    dc.onerror = fail;
    dc.onopen = () => {
      if (stopped) return;
      connected = true;
      clearTimeout(timeout);
      refresh();
      socket.close();
      opened(dc, refresh, stop);
    };
  }
  async function start() {
    if (!/^[0-9a-f]{64}$/.test(secret)) throw Error();
    const raw = Uint8Array.from(secret.match(/../g), v => parseInt(v,16));
    const key = await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
    const room = hex(await crypto.subtle.digest('SHA-256',raw));
    if (stopped) return;
    peer = new RTCPeerConnection({iceServers: []});
    peer.onconnectionstatechange = () => { if (peer.connectionState === 'failed') fail(); };
    if (desktop) setup(peer.createDataChannel('guides'));
    else peer.ondatachannel = e => {
      if (channel || e.channel.label !== 'guides') return fail();
      setup(e.channel);
    };
    socket = new WebSocket(endpoint + '/' + room + (desktop ? '/pc' : '/phone'));
    socket.binaryType = 'arraybuffer';
    socket.onclose = () => { if (!connected && (!received || !sent || peer.signalingState !== 'stable')) fail(); };
    socket.onerror = fail;
    let sent = false, received = false, started = false;
    peer.onicecandidate = async e => {
      if (e.candidate || stopped || sent) return;
      sent = true;
      try {
        const {type,sdp} = peer.localDescription;
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const cipher = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(type)},key,enc.encode(sdp));
        socket.send(new Blob([iv,cipher]));
      } catch { fail(); }
    };
    socket.onmessage = async ({data}) => {
      try {
        if (desktop && data === 'ready' && !started) {
          started = true;
          return await peer.setLocalDescription(await peer.createOffer());
        }
        if (received || !(data instanceof ArrayBuffer) || data.byteLength > 32768) return fail();
        received = true;
        const type = desktop ? 'answer' : 'offer';
        const bytes = await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12),additionalData:enc.encode(type)},key,data.slice(12));
        const sdp = new TextDecoder().decode(bytes);
        if (!/^m=application /m.test(sdp) || /^m=(?!application )/m.test(sdp)) return fail();
        await peer.setRemoteDescription({type,sdp});
        if (!desktop) await peer.setLocalDescription(await peer.createAnswer());
      } catch { fail(); }
    };
  }
  start().catch(fail);
  return stop;
}
