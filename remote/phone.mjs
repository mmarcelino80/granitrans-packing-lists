import {connect, readInvite} from './link.mjs';
import {preparePhoto} from './images.mjs';
import {sendPhoto} from './transfer.mjs';

const get = s => document.querySelector(s);
const preview = get('#preview'), capture = get('#capture'), send = get('#send');
const input = get('input'), status = get('#status'), bar = get('progress');
const disconnect = get('#end'), connection = get('#connection'), hint = get('#hint');
let file, timer, active = true, sending = false, attempt = 0, retired = 0, expected;
let preparationMs, sendStart;
function clear() {
  clearTimeout(timer);
  if (preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
  preview.removeAttribute('src');
  preview.hidden = send.hidden = bar.hidden = true;
  file = expected = null;
  preparationMs = sendStart = undefined;
  sending = false;
  input.value = '';
}
function end(message) {
  active = false;
  const uncertain = sending || expected;
  clear();
  connection.textContent = 'Desligado';
  connection.classList.remove('online');
  status.textContent = uncertain ? 'Envio sem confirmação. Confira a lista no computador.' : message;
  hint.textContent = 'Para voltar a ligar, leia um novo QR no computador.';
  capture.hidden = disconnect.hidden = true;
}

function ready(dc, session) {
  capture.disabled = false;
  connection.classList.add('online');
  connection.textContent = 'Computador ligado';
  status.textContent = 'Enquadre a guia inteira e evite reflexos.';
  capture.onclick = () => { if (!sending && session.check()) input.click(); };
  input.onchange = async () => {
    const original = input.files[0];
    if (!original || !active || sending || capture.disabled || !session.touch()) return;
    retired = attempt;
    clear();
    capture.disabled = true;
    status.textContent = 'A preparar a fotografia…';
    try {
      const start = performance.now();
      const photo = await preparePhoto(original, preview);
      if (!session.check()) return clear();
      preparationMs = Math.round(performance.now() - start);
      file = photo.file;
      preview.hidden = send.hidden = send.disabled = false;
      capture.textContent = 'Repetir fotografia';
      send.textContent = 'Enviar para o computador';
      status.textContent = photo.notice || 'Confirme se os códigos e as letras pequenas estão legíveis.';
      hint.textContent = 'A fotografia só segue quando tocar em enviar.';
    } catch (error) {
      clear();
      if (active) {
        status.textContent = error.message;
        capture.textContent = 'Repetir fotografia';
      }
    } finally { capture.disabled = false; }
  };
  send.onclick = async () => {
    if (!file || sending || send.disabled || !session.touch()) return;
    sendStart = performance.now();
    sending = capture.disabled = send.disabled = true;
    expected = null;
    status.textContent = 'A enviar…';
    hint.textContent = 'Mantenha esta página aberta até receber a confirmação.';
    bar.value = 0;
    bar.hidden = false;
    const until = Date.now() + 45000;
    const valid = () => active && sending && session.check() && Date.now() < until && dc.readyState === 'open';
    timer = setTimeout(() => session.stop(), 45000);
    try {
      expected = await sendPhoto(dc, file, ++attempt, valid, value => { bar.value = value; }, preparationMs);
      if (!active) return;
      clearTimeout(timer);
      status.textContent = 'A aguardar confirmação do computador…';
      timer = setTimeout(() => {
        if (!session.check()) return;
        // A lost ACK is not success. Retain the photo for explicit retry. The PC
        // checks its digest against every attachment, also across new sessions.
        sending = send.disabled = capture.disabled = false;
        bar.hidden = true;
        status.textContent = 'Sem confirmação. Confira a lista no computador.';
        send.textContent = 'Tentar novamente';
      }, 46000);
    } catch { session.stop(); }
  };
  dc.onmessage = ({data}) => {
    if (!session.check()) return;
    try {
      if (typeof data !== 'string' || data.length > 200) throw Error();
      const {id, hash, result} = JSON.parse(data);
      if (Number.isSafeInteger(id) && id > 0 && (id < attempt || id <= retired)) return;
      if (!file || !expected || id !== attempt || hash !== expected ||
          !['ok','duplicate'].includes(result)) throw Error();
      // Local round trip, including hashing, PC validation and acknowledgement.
      // A missing User Timing implementation must never affect delivery.
      try {
        performance.clearMeasures('granitrans-camera-roundtrip');
        performance.measure('granitrans-camera-roundtrip', {start:sendStart});
      } catch {}
      session.touch();
      clear();
      capture.disabled = false;
      capture.textContent = 'Fotografar outra guia';
      status.textContent = result === 'ok' ? 'Guia recebida no computador.' : 'Esta fotografia já está na lista.';
      hint.textContent = 'Pode continuar sem voltar a ler o QR.';
    } catch { session.stop('Resposta inválida. Confira os anexos no computador.'); }
  };
}

function launch() {
  const ticket = readInvite(location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
  if (!ticket || window.top !== window.self) return end('QR inválido ou já utilizado.');
  if (!window.RTCPeerConnection || !crypto.subtle) return end('Use o Safari ou Chrome atualizado em HTTPS.');
  const stop = connect({ticket, onOpen: ready, onEnd: end});
  disconnect.onclick = () => stop();
}
// A second scan can navigate the same Safari tab by fragment only. A fresh
// document discards callbacks from the previous peer. Never replace a live link.
window.addEventListener('hashchange', () => {
  if (!active && readInvite(location.hash.slice(1))) location.reload();
  else history.replaceState(null, '', location.pathname);
});
launch();
