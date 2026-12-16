import {connect,digest,limit} from './link.mjs';
const secret = location.hash.slice(1);
history.replaceState(null,'',location.pathname);
const get = s=>document.querySelector(s);
const preview=get('#preview'), capture=get('#capture'), send=get('#send'), input=get('input'), status=get('p');
let file, timer, active=true, close;
function clear() {
  clearTimeout(timer);
  if (preview.src) URL.revokeObjectURL(preview.src);
  preview.removeAttribute('src');
  preview.hidden = send.hidden = true;
  file = null;
  input.value = '';
}
function end(message) {
  active = false;
  clear();
  status.textContent = message+' Leia um novo QR no computador.';
  capture.hidden = get('#end').hidden = true;
}
async function jpeg(original) {
  if (!original.size || original.size > 32*1024*1024) throw Error();
  preview.src = URL.createObjectURL(original);
  await preview.decode();
  const w = preview.naturalWidth, h = preview.naturalHeight;
  if (!w || !h || w*h>50000000) throw Error();
  if (original.type === 'image/jpeg' && original.size<=limit) return original;
  const canvas = document.createElement('canvas');
  const scale = Math.min(1,4096/Math.max(w,h));
  canvas.width = Math.round(w*scale);
  canvas.height = Math.round(h*scale);
  canvas.getContext('2d').drawImage(preview,0,0,canvas.width,canvas.height);
  const blob = await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.9));
  if (!blob?.size || blob.size>limit) throw Error();
  URL.revokeObjectURL(preview.src);
  preview.src = URL.createObjectURL(blob);
  return blob;
}
function ready(dc,refresh,stop) {
  capture.disabled = false;
  status.textContent = 'Computador ligado. Enquadre a guia inteira.';
  capture.onclick = ()=>input.click();
  input.onchange = async ()=>{
    const original = input.files[0];
    if (!original || !active) return;
    clear();
    capture.disabled = true;
    try {
      const photo = await jpeg(original);
      if (!active) return clear();
      file = photo;
      preview.hidden = send.hidden = send.disabled = false;
      capture.textContent = 'Repetir fotografia';
      status.textContent = 'Confirme se o texto está legível.';
    } catch {
      clear();
      if (active) status.textContent = 'Imagem incompatível ou demasiado grande. Tente outra fotografia em JPEG.';
    } finally { capture.disabled = false; }
  };
  send.onclick = async ()=>{
    if (!file || send.disabled) return;
    capture.disabled = send.disabled = true;
    status.textContent = 'A enviar…';
    timer = setTimeout(()=>stop('Sem confirmação. Confira a lista no computador.'),50000);
    try {
      dc.send(JSON.stringify({size:file.size,hash:await digest(file)}));
      for(let i=0;i<file.size;i+=16384) {
        while (active && dc.bufferedAmount>262144) await new Promise(resolve=>setTimeout(resolve,15));
        if (!active) return;
        dc.send(await file.slice(i,i+16384).arrayBuffer());
      }
    } catch { stop('Envio interrompido. Confira a lista no computador.'); }
  };
  dc.onmessage = ({data})=>{
    if (!file || !send.disabled || !['ok','duplicate'].includes(data)) return stop();
    refresh();
    clear();
    capture.disabled = false;
    capture.textContent = 'Fotografar outra guia';
    status.textContent = data==='ok' ? 'Guia recebida no computador.' : 'Esta fotografia já está na lista.';
  };
}
if (/^[a-f0-9]{64}$/.test(secret) && window.top===window.self) {
  close = connect(secret,false,ready,end);
  get('#end').onclick = ()=>close();
  window.addEventListener('pagehide',()=>close());
} else end('QR inválido.');
