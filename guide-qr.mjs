// Portuguese fiscal QR. Only the guide identity leaves the local decoder.
// These are consistency checks, not a digital signature or an online lookup.
export function fiscalGuide(text) {
  if (typeof text !== 'string' || text.length > 4096 || /[\p{Cc}]/u.test(text)) return null;
  const fields = new Map();
  for (const token of text.split('*')) {
    const m = /^([A-Z]\d?):(.+)$/u.exec(token);
    if (!m || fields.has(m[1])) return null;
    fields.set(m[1], m[2]);
  }
  const date = fields.get('F') || '';
  const iso = date.replace(/^(\d{4})(\d\d)(\d\d)$/u, '$1-$2-$3');
  const id = fields.get('G') || '';
  if (!/^\d{9}$/u.test(fields.get('A')) || !fields.has('B') || !fields.has('C') ||
      fields.get('D') !== 'GT' || fields.get('E') !== 'N' || !fields.has('H') ||
      !/^\d{8}$/u.test(date) || !Number.isFinite(Date.parse(iso)) ||
      new Date(iso).toISOString().slice(0,10) !== iso ||
      !/^GT [\p{L}\d][\p{L}\d._ -]{0,100}\/\d{1,40}$/u.test(id)) return null;
  return id.slice(3);
}

export function reconcileQR(doc, numbers) {
  const values = [...new Set(numbers.filter(Boolean))];
  if (!values.length) return doc;
  const qr = values[0], read = doc.guideNumber;
  const mismatch = values.length > 1 || (read && read !== qr &&
    (!read.includes('/') || read.slice(read.lastIndexOf('/')) !== qr.slice(qr.lastIndexOf('/'))
      || read.replace(/\D/g,'') !== qr.replace(/\D/g,'')));
  const note = mismatch ? 'QR e leitura incompatíveis. Confira o número e as folhas antes de agrupar.'
    : read && read !== qr ? 'Número corrigido pelo QR. Confira a série.' : '';
  if (mismatch) return {...doc, guideNumber:null, qrNote:note, qrNumbers:values, printedReading:read};
  const keep = i => i.field !== 'guideNumber';
  return {...doc, guideNumber:qr, qrNote:note, printedReading:read, qrNumbers:values,
    issues:doc.issues.filter(keep),pages:doc.pages.map(page => ({...page,issues:page.issues.filter(keep),
      lines:page.lines.map(line=>({...line,issues:line.issues.filter(keep)}))}))};
}

export async function scanGuide(file) {
  let worker, timer, task;
  const numbers = [];
  let stopped = false;
  async function decode(bitmap) {
    if (stopped) { bitmap.close(); return; }
    await new Promise((resolve,reject) => {
      worker.onerror = reject;
      worker.onmessage = ({data}) => {
        for (const text of data) {
          const number = fiscalGuide(text);
          if (number) numbers.push(number);
        }
        resolve();
      };
      worker.postMessage(bitmap,[bitmap]);
    });
  }
  async function read() {
    worker = new Worker(new URL('./guide-qr-worker.js',import.meta.url));
    if (file.type !== 'application/pdf') return decode(await createImageBitmap(file));
    const lib = await import('./assets/pdfjs/pdf.mjs');
    lib.GlobalWorkerOptions.workerSrc = new URL('./assets/pdfjs/pdf.worker.mjs',import.meta.url).href;
    lib.GlobalWorkerOptions.rendererSrc = new URL('./assets/pdfjs/pdf.renderer.mjs',import.meta.url).href;
    const data = await file.arrayBuffer();
    if (stopped) return;
    task = lib.getDocument({data,isEvalSupported:false,enableXfa:false,useWasm:false,
      standardFontDataUrl:new URL('./assets/pdfjs/standard_fonts/',import.meta.url).href});
    const pdf = await task.promise;
    for (let i=1; i<=pdf.numPages && !stopped; i++) {
      const page = await pdf.getPage(i);
      const size = page.getViewport({scale:1});
      const viewport = page.getViewport({scale:2200/Math.max(size.width,size.height)});
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({canvas,viewport}).promise;
      await decode(await createImageBitmap(canvas));
      page.cleanup();
    }
  }
  try {
    await Promise.race([read(),new Promise((_,reject)=>{ timer=setTimeout(reject,8000); })]);
    return numbers;
  } catch { return []; }
  finally {
    stopped = true;
    clearTimeout(timer);
    worker?.terminate();
    task?.destroy().catch(()=>{});
  }
}
