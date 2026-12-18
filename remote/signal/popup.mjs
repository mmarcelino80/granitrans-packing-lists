// The PC's top-level Access window owns its same-origin WebSocket. The opener
// receives only a one-use room identifier and opaque signalling frames.
export function bridge(appOrigin, signalOrigin) {
  const nonce = crypto.randomUUID().replaceAll('-', '');
  const target = new URL('/pc/socket', signalOrigin);
  target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
  return new Response(`<!doctype html>
<html lang="pt-PT"><head>
<meta charset="utf-8"><title>Granitrans · Câmara remota</title></head>
<body><p id="state">Ligação autorizada. Volte à aplicação e mantenha esta janela aberta até concluir a ligação.</p>
<script nonce="${nonce}">
'use strict';
const app = ${JSON.stringify(appOrigin)};
const pc = window.opener;
let socket, ended = false, timer;
function finish(result) {
  if (ended) return;
  ended = true;
  clearTimeout(timer);
  if (result && pc && !pc.closed) pc.postMessage(result, app);
  socket?.close();
  document.querySelector('#state').textContent = 'Sinalização terminada. Pode fechar esta janela.';
  window.close();
}
if (pc && !pc.closed && window.top === window.self) {
  const room = /^room:[0-9a-f]{64}$/;
  let phase = 'authorize';
  const valid = value => value instanceof ArrayBuffer && value.byteLength >= 29 && value.byteLength <= 32768;
  timer = setTimeout(() => finish('closed'), 120000);
  function openSocket() {
    phase = 'room';
    socket = new WebSocket(${JSON.stringify(target.href)});
    socket.binaryType = 'arraybuffer';
    socket.onerror = () => finish('error');
    socket.onclose = () => finish('closed');
    socket.onmessage = ({data}) => {
      if (ended || pc.closed) return finish();
      if (phase === 'room' && typeof data === 'string' && room.test(data)) phase = 'ready';
      else if (phase === 'ready' && data === 'ready') phase = 'offer';
      else if (phase === 'answer' && valid(data)) phase = 'done';
      else return finish('error');
      pc.postMessage(data, app);
    };
  }
  window.addEventListener('message', ({origin, source, data}) => {
    if (ended || origin !== app || source !== pc) return;
    if (data === 'close') return finish();
    if (phase === 'authorize' && data === 'start') return openSocket();
    if (phase !== 'offer' || !valid(data) || socket.readyState !== WebSocket.OPEN) return finish('error');
    phase = 'answer';
    socket.send(data);
  });
  window.addEventListener('pagehide', () => finish('closed'), {once:true});
  pc.postMessage('authorize', app);
} else {
  document.querySelector('#state').textContent = 'Inicie a ligação na aplicação Granitrans.';
}
</script></body></html>`, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; connect-src ${target.origin}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Cross-Origin-Opener-Policy': 'unsafe-none',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
