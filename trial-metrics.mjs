// Isolated HTTPS trial. Only measured numbers and closed technical codes are exported.
// Never serialise a File, a client diagnostic, a request or a response object.
import { validatePhoto } from './remote/images.mjs';
import { trialDiagnosticFields } from './extraction-client.mjs';

const value = n => Number.isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : null;
const now = () => performance.now();
const counters = [
  'bridgeMs', 'workerMs', 'authMs', 'readMs', 'receiveMs',
  'quotaMs', 'prepareMs', 'providerRoundTripMs', 'providerProcessingMs', 'responseValidationMs',
  'upstreamMs', 'responseHeadersMs', 'inputTokens', 'outputTokens', 'reasoningTokens', 'cachedTokens',
];

async function imageMetrics(row, file, timing) {
  row.bytes = file.size;
  row.width = value(timing?.width);
  row.height = value(timing?.height);
  row.phonePreparationMs = value(timing?.preparationMs);
  row.transferMs = value(timing?.transferMs);
  row.validationMs = value(timing?.validationMs);
  if (timing) return true; // Already validated before acknowledging delivery.
  // Inspect manual attachments locally during login, even if a PDF or a
  // damaged image has been renamed to look like a photo.
  const start = now();
  try {
    const photo = file.type === 'image/jpg' ? file.slice(0, file.size, 'image/jpeg') : file;
    const {width, height} = await validatePhoto(photo);
    row.width = width;
    row.height = height;
    return true;
  } catch {
    return false;
  } finally {
    row.validationMs = value(now() - start);
  }
}

function transport(row, diagnostic) {
  Object.assign(row, trialDiagnosticFields(diagnostic));
  for (const key of counters) row[key] = value(diagnostic?.[key]);
  // Fetch cannot observe the exact upload boundary. The envelope includes
  // request setup, transit, Access and receipt/inspection of the body.
  const {responseHeadersMs, workerMs, receiveMs} = row;
  row.uploadEstimateMs = [responseHeadersMs, workerMs, receiveMs].every(Number.isFinite)
    ? value(Math.max(0, responseHeadersMs - workerMs + receiveMs)) : null;
}

export function measureBatch(files, camera, start) {
  const rows = new WeakMap();
  const validation = new WeakMap();
  const report = { firstResultReadyMs: null, firstResultVisibleMs: null, peakRequests: 0, photos: [] };
  let active = 0;
  for (const file of files) {
    const row = { position: report.photos.length + 1, outcome:'removed', lines:null,
      requestMs:null, elapsedMs:null, preparationMs:null, catalogMs:null, groupingMs:null, displayMs:null };
    validation.set(file, imageMetrics(row, file, camera.get(file)));
    rows.set(file, row);
    report.photos.push(row);
  }
  return {
    async validate(file) {
      if (!await validation.get(file)) throw Error('Fotografia inválida ou demasiado grande. Selecione um JPEG ou PNG até 10 MiB.');
    },
    prepare(file, duration, duplicate) {
      const row = rows.get(file);
      row.preparationMs = value(duration);
      if (duplicate) row.outcome = 'duplicate';
    },
    sent() {
      report.peakRequests = Math.max(report.peakRequests, ++active);
    },
    received(file, duration, diagnostic) {
      active--;
      const row = rows.get(file);
      row.requestMs = value(duration);
      transport(row, diagnostic);
    },
    failed(file, diagnostic) {
      const row = rows.get(file);
      // A failure before dispatch has no timing callback from the bridge.
      if (row.requestMs === null && diagnostic) Object.assign(row, trialDiagnosticFields(diagnostic));
      row.outcome = 'failed';
      row.elapsedMs = value(now() - start);
    },
    presented(file, doc, reused, before, after, rendered) {
      const row = rows.get(file);
      row.outcome = reused ? 'reused' : rendered ? 'completed' : 'presentation_failed';
      row.lines = doc.pages.reduce((n, page) => n + page.lines.length, 0);
      row.elapsedMs = value(now() - start);
      // The list is rebuilt incrementally. Each delta is the work triggered
      // by this reply, including re-grouping earlier rows where necessary.
      for (const key of ['catalogMs', 'groupingMs', 'displayMs']) row[key] = value(after[key] - before[key]);
      if (reused || !rendered || !row.lines || report.firstResultReadyMs !== null) return;
      report.firstResultReadyMs = row.elapsedMs;
      // Do not block the analysis clock or guess a paint while hidden.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!document.hidden) report.firstResultVisibleMs = value(now() - start);
      }));
    },
    finish(total, login, refresh) {
      const durations = report.photos.filter(p => ['completed', 'presentation_failed'].includes(p.outcome)
        && p.requestMs !== null).map(p => p.requestMs);
      report.batchMs = value(total);
      report.loginMs = value(login);
      report.catalogRefreshMs = value(refresh);
      report.failures = report.photos.filter(p => p.outcome === 'failed').length;
      report.meanCompletedRequestMs = durations.length ? value(durations.reduce((a,b) => a+b,0)/durations.length) : null;
      return report;
    },
  };
}

export function trialControls(note, status, small) {
  const camera = new WeakMap();
  const batches = [];
  const permission = document.createElement('label');
  permission.id = 'trial-permission';
  permission.className = 'helper-text';
  const compare = document.createElement('input');
  compare.type = 'checkbox';
  compare.id = 'trial-compare';
  compare.autocomplete = 'off';
  permission.append(compare, 'Ensaio 2 · Autorizo uma nova análise paga das fotografias do primeiro ensaio');
  note.before(permission);
  const save = document.createElement('button');
  save.type = 'button';
  save.id = 'trial-save-metrics';
  save.textContent = 'Guardar medições do ensaio';
  save.className = 'outline';
  status.after(save);
  let confirmed = false;
  function reset() {
    confirmed = compare.checked = false;
    permission.hidden = small.matches;
    save.hidden = small.matches || compare.disabled || !batches.length;
  }
  reset();
  small.addEventListener('change', reset);
  window.addEventListener('pageshow', reset);
  permission.addEventListener('click', event => {
    if (!event.isTrusted) event.preventDefault();
    if (event.target === compare) confirmed = event.isTrusted && compare.checked;
  });
  save.onclick = event => {
    if (!event.isTrusted || small.matches || !batches.length) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify({batches}, null, 2)], {type:'application/json'}));
    link.download = 'Granitrans-ensaio-2-medicoes.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  return {
    reset,
    camera: (file, timing) => camera.set(file, timing),
    begin(files, start) {
      const trialRound = confirmed && compare.checked ? '2-compare' : 2;
      reset();
      compare.disabled = true;
      save.hidden = true;
      return {trialRound, timing:measureBatch(files, camera, start)};
    },
    done(report, trialRound) {
      // Keep the same object. The first paint may follow a fast final reply.
      report.trialRound = trialRound;
      if (report.photos.some(p => p.requestMs !== null || p.outcome === 'failed')) batches.push(report);
      compare.disabled = false;
      reset();
    },
  };
}
