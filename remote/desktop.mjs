import {connect} from './link.mjs';
import {draw} from './qr.mjs';
import {receive, clearCameraTimings} from './transfer.mjs';

export function install({button, small, files, attach, busy, pending, measure}) {
  const panel = document.createElement('div');
  panel.className = 'remote-panel';
  panel.innerHTML = `
    <strong>Câmara remota</strong>
    <canvas aria-label="Código QR de ligação" hidden></canvas>
    <span role="status"></span>
    <small></small>
    <progress max="100" aria-label="Receção da fotografia" hidden></progress>
    <button type="button" class="outline">Desligar</button>`;
  button.after(panel);
  const canvas = panel.querySelector('canvas'), status = panel.querySelector('span');
  const title = panel.querySelector('strong'), detail = panel.querySelector('small');
  const action = panel.querySelector('button'), bar = panel.querySelector('progress');
  let stop, cancel, countdown, number = 0;
  function hideQR() {
    clearInterval(countdown);
    canvas.hidden = true;
    canvas.width = canvas.height = 0;
    detail.textContent = '';
  }
  function reset() {
    stop?.();
    hideQR();
    panel.hidden = true;
    button.hidden = small.matches;
  }
  action.onclick = () => { reset(); button.focus(); };
  small.addEventListener('change', reset);
  window.addEventListener('pagehide', reset);
  reset();

  function start(popup) {
    if (busy() || small.matches || stop || !popup || popup.closed) {
      popup?.close();
      return;
    }
    button.hidden = true;
    panel.hidden = false;
    title.textContent = 'Câmara remota';
    action.textContent = 'Cancelar';
    status.textContent = 'A autorizar este computador…';
    stop = connect({
      popup,
      onInvite(token, deadline) {
        draw(canvas, new URL('./remote/#' + token, location.href).href);
        canvas.hidden = false;
        status.textContent = 'Na mesma rede Wi-Fi, leia o QR com a câmara do telemóvel.';
        const tick = () => {
          const left = Math.ceil((deadline - Date.now()) / 1000);
          if (left <= 0) return stop('O código QR expirou.');
          detail.textContent = 'Válido por ' + left + ' s · Não partilhe este código.';
        };
        tick();
        countdown = setInterval(tick, 1000);
        panel.scrollIntoView({block:'nearest'});
      },
      onPairing() {
        hideQR();
        status.textContent = 'A ligar ao telemóvel…';
      },
      onOpen(dc, session) {
        hideQR();
        panel.classList.add('linked');
        title.textContent = 'Telemóvel ligado';
        status.textContent = 'Fotografe a primeira guia.';
        action.textContent = 'Desligar';
        cancel = receive(dc, session, {
          files, attach, pending, measure, busy: () => small.matches || busy(),
          next: () => number + 1,
          progress(value) {
            bar.hidden = false;
            bar.value = value;
            status.textContent = value === 100 ? 'A verificar a fotografia…' : 'A receber fotografia…';
          },
          received(file) {
            bar.hidden = true;
            if (file) number++;
            status.textContent = file ? file.name + ' recebida.' : 'Fotografia já anexada.';
          },
        });
      },
      onEnd(message) {
        cancel?.();
        cancel = stop = null;
        hideQR();
        bar.hidden = true;
        panel.classList.remove('linked');
        title.textContent = 'Câmara desligada';
        status.textContent = message;
        action.textContent = 'Fechar';
        button.hidden = panel.hidden = small.matches;
      },
    });
  }
  return {start, reset, newList() { reset(); number = 0; clearCameraTimings(); }};
}
