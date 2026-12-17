import {digest, idleLifetime} from './link.mjs';
import {limit, validatePhoto} from './images.mjs';

export const chunkSize = 16384;
const timeout = 45000;
const maxFiles = 50;
const maxBatch = 150 * 1024 * 1024;
const hashes = new WeakMap();
const identity = /^[0-9a-f]{64}$/;
const cameraMeasure = 'granitrans-camera';

function validPreparation(ms) {
  return Number.isSafeInteger(ms) && ms >= 0 && ms <= idleLifetime;
}

export function clearCameraTimings() {
  try { performance.clearMeasures(cameraMeasure); } catch {}
}

function recordTiming(preparationMs, start, lastByte, validated, measure, file, dimensions) {
  // The phone and PC have independent clocks. Only the optional preparation
  // duration comes from the phone. Never record the header, file or digest.
  try {
    if (performance.getEntriesByName(cameraMeasure, 'measure').length >= maxFiles) clearCameraTimings();
    const detail = {
      transferMs: Math.round(lastByte - start),
      validationMs: Math.round(validated - lastByte),
    };
    if (validPreparation(preparationMs)) detail.preparationMs = preparationMs;
    measure?.(file, { ...dimensions, ...detail });
    performance.measure(cameraMeasure, {start, end:validated, detail});
  } catch { /* Optional diagnostics must not interrupt the connection. */ }
}

export async function isDuplicate(file, hash, files) {
  // A paste, drop or removal can happen while a large file is being hashed.
  const checked = new Set();
  for (;;) {
    const other = files().find(f => f.size === file.size && !checked.has(f));
    if (!other) return false;
    checked.add(other);
    if (!hashes.has(other)) hashes.set(other, digest(other));
    if (await hashes.get(other) === hash && files().includes(other)) return true;
  }
}

export function header(data) {
  if (typeof data !== 'string' || data.length > 200) throw Error();
  const meta = JSON.parse(data);
  if (!Number.isSafeInteger(meta?.size) || meta.size < 1 || meta.size > limit ||
      !['image/jpeg','image/png'].includes(meta.type) ||
      typeof meta.hash !== 'string' || !identity.test(meta.hash) ||
      !Number.isSafeInteger(meta.id) || meta.id < 1) throw Error();
  return meta;
}

export function receive(dc, session, {files, attach, busy, pending, progress, next, received, measure}) {
  let meta, chunks = [], total = 0, checking = false, transfers = 0, timer, deadline;
  let cancelled = false, start;
  function clear() {
    clearTimeout(timer);
    meta = null;
    chunks = [];
    total = 0;
    checking = false;
    pending(false);
  }
  const cancel = () => {
    cancelled = true;
    dc.onmessage = null;
    clear();
  };
  const available = () => !cancelled && session.check() && !busy() && dc.readyState === 'open';
  const interrupt = () => {
    cancel();
    session.stop('Envio interrompido. Confira os anexos e volte a ligar.');
  };
  dc.onmessage = async ({data}) => {
    try {
      if (checking || !available()) throw Error();
      if (!meta) {
        start = performance.now();
        meta = header(data);
        if (++transfers !== meta.id || transfers > 100) throw Error();
        session.touch();
        pending(true);
        progress(0);
        deadline = Date.now() + timeout;
        timer = setTimeout(interrupt, timeout);
        return;
      }
      if (Date.now() >= deadline || !(data instanceof ArrayBuffer) ||
          data.byteLength !== Math.min(chunkSize, meta.size - total)) throw Error();
      total += data.byteLength;
      chunks.push(data);
      progress(Math.floor(100 * total / meta.size));
      if (total !== meta.size) return;
      checking = true;
      const lastByte = performance.now();
      const {id, hash, type, preparationMs} = meta;
      const name = 'Câmara-' + String(next()).padStart(3, '0') + (type === 'image/png' ? '.png' : '.jpg');
      const file = new File(chunks, name, {type});
      chunks = [];
      if (await digest(file) !== hash || !available()) throw Error();
      const dimensions = await validatePhoto(file);
      if (!available()) throw Error();
      const duplicate = await isDuplicate(file, hash, files);
      if (!available() || Date.now() >= deadline) throw Error();
      if (!duplicate) {
        if (files().length >= maxFiles || files().reduce((n, f) => n + f.size, file.size) > maxBatch) {
          cancel();
          return session.stop('Limite de 50 anexos ou 150 MiB atingido. Confira a lista.');
        }
        hashes.set(file, hash);
        attach(file);
        if (!files().includes(file)) throw Error();
      }
      received(duplicate ? null : file);
      const validated = performance.now();
      dc.send(JSON.stringify({id, hash, result: duplicate ? 'duplicate' : 'ok'}));
      if (!duplicate) recordTiming(preparationMs, start, lastByte, validated, measure, file, dimensions);
      clear();
      session.touch();
    } catch { if (!cancelled) interrupt(); }
  };
  return cancel;
}

export async function sendPhoto(dc, file, id, valid, progress, preparationMs) {
  // Read once for hashing and slicing. Hundreds of asynchronous Blob reads can
  // stall when the phone throttles the page. A file is capped at 10 MiB.
  if (!file.size || file.size > limit) throw Error();
  const data = await file.arrayBuffer();
  const hash = await digest(data);
  if (!valid()) throw Error();
  const meta = {id, size:file.size, hash, type:file.type};
  if (validPreparation(preparationMs)) meta.preparationMs = preparationMs;
  dc.send(JSON.stringify(meta));
  for (let i = 0; i < file.size; i += chunkSize) {
    // Limit both the JS working set and SCTP's outbound queue.
    // Start gently on a new path before filling the steady-state queue.
    const high = i < 512 * 1024 ? 65536 : 262144;
    while (dc.bufferedAmount > high) {
      await new Promise(resolve => {
        dc.bufferedAmountLowThreshold = high / 2;
        const resume = () => {
          clearTimeout(timer);
          dc.removeEventListener('bufferedamountlow', resume);
          dc.removeEventListener('close', resume);
          resolve();
        };
        const timer = setTimeout(resume, 500);
        dc.addEventListener('bufferedamountlow', resume);
        dc.addEventListener('close', resume);
      });
      if (!valid()) throw Error();
    }
    const part = data.slice(i, i + chunkSize);
    if (!valid()) throw Error();
    dc.send(part);
    const offset = i + part.byteLength;
    progress(Math.floor(100 * offset / file.size));
    // Give SCTP and the preview time to drain between bursts. Never wait after
    // the final send: arm the acknowledgement handler before the PC can reply.
    if (offset < file.size && offset % 65536 === 0 && !globalThis.document?.hidden) {
      await new Promise(resolve => setTimeout(resolve, 8));
    }
  }
  return hash;
}
