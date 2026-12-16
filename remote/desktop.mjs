import {connect, newSecret, limit, digest} from './link.mjs';
import {draw} from './qr.mjs';

export function install({button, small, files, attach, busy}) {
  const panel = document.createElement('div');
  panel.className = 'remote-panel';
  panel.innerHTML = '<strong>Câmara remota</strong><canvas aria-label="Código QR de ligação"></canvas><span role="status"></span><button type="button" class="outline">Desligar</button>';
  button.after(panel);
  const canvas = panel.querySelector('canvas');
  const status = panel.querySelector('span');
  let stop, number = 0;
  panel.hidden = true;
  function reset() {
    stop?.();
    panel.hidden = true;
    button.hidden = small.matches;
  }
  panel.querySelector('button').onclick = reset;
  small.addEventListener('change',reset);
  window.addEventListener('pagehide',reset);
  reset();
  button.onclick = () => {
    if (busy() || small.matches || stop) return;
    if (!window.RTCPeerConnection || !crypto.subtle) return alert('A ligação requer WebRTC e HTTPS.');
    const secret = newSecret();
    draw(canvas, new URL('./remote/#'+secret,location.href).href);
    canvas.hidden = false;
    button.hidden = true;
    panel.hidden = false;
    panel.querySelector('button').textContent = 'Cancelar';
    status.textContent = 'Leia o QR com a câmara do telemóvel na mesma rede Wi-Fi. Válido por 2 minutos.';
    stop = connect(secret,true,(dc,refresh,close) => {
      canvas.hidden = true;
      canvas.width = 0;
      status.textContent = 'Telemóvel ligado. Fotografe a primeira guia.';
      panel.querySelector('button').textContent = 'Desligar';
      let meta, chunks = [], total = 0, checking = false, count = 0, timer;
      dc.addEventListener('close',()=>clearTimeout(timer));
      dc.onmessage = async ({data}) => {
        try {
          if (checking || busy() || ++count > 30000) throw Error();
          if (!meta) {
            if (typeof data !== 'string' || data.length > 200) throw Error();
            meta = JSON.parse(data);
            if (!Number.isInteger(meta.size) || meta.size < 1 || meta.size > limit ||
                !/^[a-f0-9]{64}$/.test(meta.hash)) throw Error();
            status.textContent = 'A receber fotografia…';
            timer = setTimeout(()=>close('Transferência incompleta. Volte a ligar.'),45000);
            return;
          }
          if (!(data instanceof ArrayBuffer) || !data.byteLength || data.byteLength>16384 ||
              (total+=data.byteLength)>meta.size || chunks.length>=640) throw Error();
          chunks.push(data);
          if (total !== meta.size) return;
          checking = true;
          const file = new File(chunks,'Câmara-'+String(number+1).padStart(3,'0')+'.jpg',{type:'image/jpeg'});
          if (await digest(file) !== meta.hash) throw Error();
          const head = new Uint8Array(await file.slice(0,3).arrayBuffer());
          if (head.join(',') !== '255,216,255') throw Error();
          const bitmap = await createImageBitmap(file);
          bitmap.close();
          const snapshot = files().slice();
          let duplicate = false;
          for (const other of snapshot) {
            if (file.size === other.size && await digest(other) === meta.hash && files().includes(other)) duplicate = true;
          }
          if (dc.readyState !== 'open' || busy() || small.matches || files().length>=50) throw Error();
          if (!duplicate) {
            number++;
            attach(file);
          }
          status.textContent = duplicate ? 'Fotografia já anexada.' : file.name+' recebida. Pode fotografar outra guia.';
          dc.send(duplicate ? 'duplicate' : 'ok');
          clearTimeout(timer);
          refresh();
          meta = null;
          chunks = [];
          total = 0;
          checking = false;
        } catch { clearTimeout(timer); close('Envio interrompido. Confira os anexos e volte a ligar.'); }
      };
    },message=>{
      stop = null;
      canvas.width = 0;
      canvas.hidden = true;
      status.textContent = message;
      panel.querySelector('button').textContent = 'Fechar';
      button.hidden = small.matches;
    });
  };
  return reset;
}
