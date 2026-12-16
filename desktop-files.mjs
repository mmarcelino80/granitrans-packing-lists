import { DESKTOP_WAREHOUSE_NAMES } from './worker/warehouses.mjs';
import { validGuideNumber } from './logistics.mjs';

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
  const form = node('form');
  const title = node('h3', '', 'Conferir ' + file.name);
  title.id = 'sheet-title';
  form.append(title, node('p', 'helper-text', 'Transcrição manual por confirmar. Confira a fotografia e as outras folhas da guia.'));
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
    el.oninput = () => { draft[key] = el.value; el.setCustomValidity(''); };
    wrap.append(el);
    form.append(wrap);
    return el;
  }
  field('loadingWarehouse', 'Carga', 'select');
  field('unloadingWarehouse', 'Descarga', 'select');
  const number = field('guideNumber', 'Guia oficial', 'text');
  field('loadingDate', 'Data de carregamento', 'date');
  const materials = field('text', 'Materiais · uma linha por movimento', 'textarea', '2 ch Granito polido 002');
  const submit = node('button', 'primary', 'Confirmar transcrição manual');
  submit.type = 'submit';
  form.append(button('secondary', 'Voltar', () => dialog.close()), submit);
  form.onsubmit = event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const lines = manualLines(data.text);
    if (!validGuideNumber(data.guideNumber.trim())) number.setCustomValidity('Confirme o número da guia.');
    if (!lines) materials.setCustomValidity('Indique quantidade, unidade e material em cada linha. Exemplo — 2 ch Granito polido.');
    if (!form.reportValidity()) return;
    confirm({ ...data, guideNumber: data.guideNumber.trim() }, lines);
    dialog.close();
  };
  dialog.addEventListener('close', () => dialog.remove(), {once:true});
  dialog.append(form);
  document.body.append(dialog);
  dialog.showModal();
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
        d.code, d.status && 'HTTP ' + d.status, d.phase, d.attempt,
        Number.isFinite(d.durationMs) && 'Pedido ' + d.durationMs + ' ms',
        Number.isFinite(d.upstreamMs) && 'Fornecedor e validação ' + d.upstreamMs + ' ms',
      ].filter(Boolean).join(' · ')));
      meta.append(info);
    }
  }
  return { get, put, decorate, official: () => new Set(state.guides.map(file => logistics.status(file)?.number).filter(Boolean)).size };
}
