import { DESKTOP_WAREHOUSE_NAMES } from './worker/warehouses.mjs';
import { validGuideNumber } from './logistics.mjs';
import { summarizeMovements } from './desktop-totals.mjs';
import { normalizeDesktopMaterial } from './desktop-materials.mjs';

const label = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const average = values => (values.reduce((s, n) => s + n, 0) / values.length / 1000).toFixed(1).replace('.', ',');

export function batchSummary({ completed, failed, reused, photos, durations, official }, detail) {
  const parts = [];
  if (completed) parts.push(photos ? label(completed, 'fotografia analisada', 'fotografias analisadas')
    : label(completed, 'documento analisado', 'documentos analisados'));
  if (failed) parts.push(label(failed, 'falha', 'falhas'));
  if (reused) parts.push(label(reused, 'resultado reutilizado', 'resultados reutilizados'));
  if (official) parts.push(label(official, 'guia oficial identificada', 'guias oficiais distintas'));
  if (durations.length) parts.push('Média por pedido concluído de ' + average(durations) + ' s');
  return [parts.length ? parts.join(' · ') + '.' : '', detail].filter(Boolean).join(' ');
}

// Preserve each physical movement. Do not infer a quantity, split by commas,
// or treat a decimal area in the designation as another movement.
export function manualLines(text) {
  const lines = text.split(/\r?\n/u).map(s => s.trim()).filter(Boolean);
  if (!lines.length || lines.length > 200) return null;
  const rows = [];
  for (const line of lines) {
    const match = /^(\d+(?:[.,]\d+)?)\s*([\p{L}²³0-9./-]+)\s+(.+)$/u.exec(line);
    if (!match || !/^\p{L}/u.test(match[2]) || !(Number(match[1].replace(',', '.')) > 0) || line.length > 2000) return null;
    rows.push({ quantity: match[1], unit: match[2], description: match[3], issues: [] });
  }
  return rows;
}

function node(tag, name, text) {
  const el = document.createElement(tag);
  if (name) el.className = name;
  if (text) el.textContent = text;
  return el;
}

function button(name, text, click) {
  const el = node('button', name, text);
  el.type = 'button';
  el.addEventListener('click', click);
  return el;
}

function manualSheet(file, draft, confirm) {
  const dialog = node('dialog', 'manual-sheet');
  dialog.id = 'manual-sheet';
  dialog.setAttribute('aria-labelledby', 'sheet-title');
  const viewer = node('section', 'sheet-view', 'A abrir o original…');
  const form = node('form');
  const title = node('h3', '', 'Conferir transcrição');
  title.id = 'sheet-title';
  const fields = node('div', 'sheet-fields');
  const footer = node('footer');
  const subtotal = node('output', 'sheet-subtotal');
  const actions = node('div', 'sheet-actions');
  form.append(title, fields, footer);
  fields.append(node('p', 'helper-text', 'Confirme os dados da guia e os movimentos de todas as páginas do ficheiro.'));
  function field(key, label, type, placeholder) {
    const wrap = node('label', '', label);
    const el = node(type === 'select' || type === 'textarea' ? type : 'input');
    if (type === 'select') {
      el.add(new Option('Selecionar armazém', ''));
      for (const site of DESKTOP_WAREHOUSE_NAMES) el.add(new Option(site, site));
    } else if (type === 'textarea') {
      el.rows = 7;
      el.spellcheck = false;
      el.placeholder = placeholder;
    } else el.type = type;
    el.name = key;
    el.autocomplete = 'off';
    el.required = true;
    el.value = draft[key] ?? '';
    el.oninput = () => el.setCustomValidity('');
    wrap.append(el);
    fields.append(wrap);
    return el;
  }
  field('loadingWarehouse', 'Armazém de carga', 'select').autofocus = true;
  field('unloadingWarehouse', 'Armazém de descarga', 'select');
  const number = field('guideNumber', 'Número oficial da guia', 'text');
  field('loadingDate', 'Data de carregamento', 'date');
  const materials = field('text', 'Materiais · uma linha por movimento', 'textarea', '2 ch Granito polido 002');
  const submit = node('button', 'primary', 'Confirmar transcrição manual');
  submit.type = 'submit';
  actions.append(button('outline', 'Voltar', back), submit);
  footer.append(subtotal, actions);

  const read = () => Object.fromEntries(new FormData(form));
  const original = read();
  const dirty = () => Object.entries(read()).some(([key, value]) => value !== original[key]);
  function back() {
    if (!dirty() || window.confirm('Descartar as alterações feitas nesta transcrição?')) dialog.close();
  }
  dialog.oncancel = event => {
    event.preventDefault();
    back();
  };
  function protect(event) {
    if (dialog.open && dirty()) {
      event.preventDefault();
      event.returnValue = true;
    }
  }

  function updateSubtotal() {
    const lines = manualLines(materials.value);
    // Match the physical unit used by the final list (e.g. "un Ladrilho").
    // Keep the raw description to detect two movements entered on one line.
    const total = lines && summarizeMovements(lines.map(line => {
      const { quantity, unit } = normalizeDesktopMaterial(line);
      return { quantity, unit, description: line.description };
    }));
    const invalid = materials.value.length > 0 && !total;
    subtotal.classList.toggle('is-invalid', invalid);
    subtotal.textContent = total ? 'Subtotal do ficheiro — ' + total : invalid
      ? 'Confira a quantidade, a unidade e o material de cada linha. Exemplo — 2 ch Granito polido.'
      : 'O subtotal aparece ao introduzir materiais.';
    materials.setCustomValidity(invalid ? subtotal.textContent : '');
    return total ? lines : null;
  }
  materials.addEventListener('input', updateSubtotal);
  updateSubtotal();
  form.onsubmit = event => {
    event.preventDefault();
    const data = read();
    const lines = updateSubtotal();
    if (!validGuideNumber(data.guideNumber.trim())) number.setCustomValidity('Confirme o número da guia.');
    if (!form.reportValidity() || !lines) return;
    confirm({ ...data, guideNumber: data.guideNumber.trim() }, lines);
    dialog.close();
  };
  let releaseViewer;
  dialog.addEventListener('close', () => {
    window.removeEventListener('beforeunload', protect);
    releaseViewer?.();
    dialog.remove();
  }, {once:true});
  dialog.append(viewer, form);
  document.body.append(dialog);
  dialog.showModal();
  window.addEventListener('beforeunload', protect);
  import('./guide-preview.mjs').then(({ mountSheetPreview }) => {
    if (dialog.open) releaseViewer = mountSheetPreview(viewer, file);
  }).catch(() => {
    viewer.textContent = 'Não foi possível abrir o visualizador local. Confira o ficheiro original antes de confirmar.';
  });
}

// File objects, rather than request completion order, identify UI entries.
// Identical attachments share one record and one manual correction.
export function createDesktopFiles({ state, logistics, retry, redraw, reviewing }) {
  const entries = new WeakMap();
  const get = file => entries.get(file);
  function put(files, changes) {
    const record = Object.assign(get(files[0]) ?? {}, changes);
    for (const file of files) entries.set(file, record);
    return record;
  }
  function manual(file, entry) {
    if (state.analyzing) return;
    entry.draft ??= { ...entry.proposal };
    manualSheet(file, entry.draft, ({text, ...fields}, lines) => {
      const current = state.guides.filter(f => get(f) === entry);
      if (!current.length || state.analyzing) return;
      const doc = { ...fields, manual: true, manualConfirmed: true, id: entry.id ?? crypto.randomUUID(),
        name: file.name, pages: [{ page: 1, lines, totals: [], issues: [] }], totals: [], issues: [] };
      entry.phase = 'manual';
      entry.draft = { ...fields, text };
      if (entry.id) state.completedGuides.set(entry.id, doc);
      logistics.receive([{document:doc, files:current}]);
      redraw();
    });
  }
  function decorate(item, file) {
    const entry = get(file) ?? {};
    const review = logistics.status(file);
    const duplicate = get(file) && state.guides.find(f => get(f) === entry) !== file;
    const failed = entry.phase === 'failed';
    let text = { queued:'A aguardar', active:'A analisar…', failed:'Falhou' }[entry.phase] ?? 'Por analisar';
    if (review) {
      text = review.manual ? 'Introduzido manualmente'
        : review.slabs ? label(review.slabs, 'chapa reconhecida', 'chapas reconhecidas') : 'Concluído';
      if (review.pending) text += ' · A confirmar';
    }
    const meta = node('div', 'file-meta');
    const name = item.querySelector('.file-name');
    name.replaceWith(meta);
    const status = node('span', 'file-state', duplicate ? 'Cópia idêntica · uma só leitura' : text);
    status.dataset.phase = failed ? 'failed' : review?.pending ? 'pending' : review ? 'done' : entry.phase ?? 'new';
    meta.append(name, status);
    if (duplicate) return;
    if (failed) meta.append(node('span', 'file-failure', entry.message));
    if (entry.proposal && failed) meta.append(node('span', 'file-failure', 'Transcrição manual por confirmar.'));
    if (state.analyzing) return;
    if (failed || review?.manual) {
      meta.append(button('manual-entry', review?.manual ? 'Rever transcrição' : entry.proposal
        ? 'Conferir transcrição' : 'Introduzir manualmente', () => manual(file, entry)));
    }
    if (failed && !reviewing && entry.retryable) {
      meta.append(button('retry-entry', 'Analisar só este ficheiro', event => {
        if (!event.isTrusted || state.analyzing || !window.confirm(
          'Analisar novamente apenas ' + file.name + '? Esta operação pode ser faturada e consumir quota.')) return;
        retry(event, state.guides.filter(f => get(f) === entry));
      }));
    }
    if (entry.diagnostic && failed) {
      const d = entry.diagnostic;
      const info = node('details', 'file-diagnostic');
      info.append(node('summary', '', 'Diagnóstico'), node('span', '', [
        d.code, d.status && (d.providerStatus ? 'Worker HTTP ' : 'HTTP ') + d.status,
        d.providerStatus && 'Fornecedor HTTP ' + d.providerStatus, d.phase, d.attempt,
        Number.isFinite(d.durationMs) && 'Pedido ' + d.durationMs + ' ms',
        Number.isFinite(d.upstreamMs) && 'Fornecedor e validação ' + d.upstreamMs + ' ms',
      ].filter(Boolean).join(' · ')));
      meta.append(info);
    }
  }
  return { get, put, decorate, official: () => new Set(state.guides.map(file => logistics.status(file)?.number).filter(Boolean)).size };
}
