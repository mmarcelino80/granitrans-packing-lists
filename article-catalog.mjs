// Local administrative data. Never put rows, filenames or storage exceptions
// into an error, a URL, a log, the extraction request or a diagnostic measure.
export const DATABASE = 'granitrans-packing-list-article-catalog';
export const MAX_CSV_BYTES = 16 * 1024 * 1024;
const invalid = () => new Error('CSV inválido.');
const unavailable = () => new Error('Armazenamento local indisponível.');

function decode(bytes) {
  if (!bytes?.byteLength || bytes.byteLength > MAX_CSV_BYTES) throw invalid();
  const data = new Uint8Array(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    // A BOM explicitly declares UTF-8. Never silently reinterpret a broken file.
    if (data[0] === 239 && data[1] === 187 && data[2] === 191) throw invalid();
    return new TextDecoder('windows-1252').decode(data);
  }
}

// Parse quoted delimiters, doubled quotes and multi-line fields in one pass.
// A header has two known names so its delimiter is unambiguous. Yield between
// batches, even inside large fields, to leave the interface responsive.
export async function parseCatalog(bytes) {
  const csv = decode(bytes);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ufffd]/u.test(csv)) throw invalid();
  const articles = new Map();
  const conflicts = new Set();
  const seen = new Set();
  const duplicates = new Set();
  let total = 0;
  let emptyNames = 0;
  let separator;
  let header = true;
  let fields = [];
  let field = '';
  let started = false;
  let quoted = false;
  let closed = false;
  function endField() {
    if (fields.length >= 2) throw invalid();
    fields.push(field.trim());
    field = '';
    started = false;
    closed = false;
  }
  function record() {
    const [code, name] = fields;
    const count = fields.length;
    fields = [];
    if (!code && count === 1) return;
    if (count !== 2) throw invalid();
    if (header) {
      if (code !== 'Cod.Codigo' || name !== 'Nome.0') throw invalid();
      header = false;
      return;
    }
    total++;
    if (!name) emptyNames++;
    if (!code) return;
    if (seen.has(code)) duplicates.add(code);
    seen.add(code);
    // Compare exact, case-sensitive strings. Never interpret leading digits.
    if (!name || conflicts.has(code)) return;
    if (articles.has(code) && articles.get(code) !== name) {
      articles.delete(code);
      conflicts.add(code);
    } else {
      articles.set(code, name);
    }
  }
  let nextBatch = 32768;
  for (let i = 0; i < csv.length; i++) {
    if (i >= nextBatch) {
      nextBatch = i + 32768;
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
      else await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const ch = csv[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (csv[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === '\r' || ch === '\n') {
      endField();
      record();
      if (ch === '\r' && csv[i + 1] === '\n') i++;
    } else if (ch === separator || (!separator && (ch === ',' || ch === ';'))) {
      separator ??= ch;
      endField();
    } else if (closed) {
      if (ch !== ' ' && ch !== '\t') throw invalid();
    } else if (ch === '"' && !started) {
      field = '';
      quoted = true;
    } else {
      // Some ERP exports use literal inch marks in otherwise unquoted
      // fields. Only a quote at the start opens a quoted CSV field.
      if (ch !== ' ' && ch !== '\t') started = true;
      field += ch;
    }
  }
  if (quoted) throw invalid();
  endField();
  record();
  if (header) throw invalid();
  return { articles, summary: { total, valid: articles.size, ignored: total - articles.size,
    emptyNames, duplicates: duplicates.size, conflicts: conflicts.size } };
}

const STORE = 'official-articles';

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(unavailable());
    request.onblocked = () => { blocked = true; reject(unavailable()); };
    request.onsuccess = () => {
      if (blocked) return request.result.close();
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

// Read the revision first. Copy the full Map only on a cold open or a change.
// Compare-and-swap and the two writes share one transaction across all tabs.
async function transaction(current, replacement, write) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, write ? 'readwrite' : 'readonly');
      const store = tx.objectStore(STORE);
      const revision = store.get('revision');
      let result = null;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(unavailable());
      revision.onsuccess = () => {
        try {
          const same = revision.result === current?.revision;
          if (!write) {
            if (same) result = current;
            else if (revision.result !== undefined) {
              const snapshot = store.get('snapshot');
              snapshot.onsuccess = () => {
                const value = snapshot.result;
                if (value?.revision !== revision.result || !(value?.articles instanceof Map)
                    || !value.articles.size || !Number.isFinite(value.imported)) tx.abort();
                else result = value;
              };
            }
          } else if (!same) {
            tx.abort();
          } else if (!replacement) {
            store.clear();
          } else {
            if (!(replacement instanceof Map) || !replacement.size) throw invalid();
            result = { revision: crypto.randomUUID(), imported: Date.now(), articles: replacement };
            store.put(result, 'snapshot');
            store.put(result.revision, 'revision');
          }
        } catch {
          tx.abort();
        }
      };
    });
  } finally {
    db.close();
  }
}

export const openCatalog = (current = null) => transaction(current, null, false);
export const replaceCatalog = (current, articles) => transaction(current, articles, true);
export const removeCatalog = (current) => transaction(current, null, true);
