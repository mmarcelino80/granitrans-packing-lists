import {
  desktopGuideSuffix, desktopPDFExport, desktopPDFPlans, desktopReviewIssue,
  documentLanguage, organizeGuides, validGuideNumber,
} from './logistics.mjs';
import { DESKTOP_WAREHOUSE_NAMES, warehouse } from './worker/warehouses.mjs';
import { loadSummary, readLoad, normalizeChanges } from './desktop-totals.mjs';
import { normalizeEditedArticle } from './catalog-match.mjs';

export const small = matchMedia(document.documentElement.classList.contains('desktop-pwa')
  ? 'not all' : document.documentElement.classList.contains('handset') ? 'all' : '(max-width: 860px)');
const make = (tag, value) => Object.assign(document.createElement(tag), { textContent: value });

function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function resizeEditor(editor) {
  editor.style.height = 'auto';
  editor.style.height = editor.scrollHeight + editor.offsetHeight - editor.clientHeight + 'px';
}

function choices(label, placeholder, options, selected, disabled, apply) {
  const field = make('label', '');
  const select = make('select', '');
  select.disabled = disabled;
  select.add(new Option(placeholder, ''));
  for (const value of options) select.add(new Option(value, value));
  select.value = selected ?? '';
  select.addEventListener('change', () => apply(select.value));
  field.append(make('span', label), select);
  return field;
}

// Keep only unresolved fields in the main view. Existing decisions can
// still be changed or undone inside the guide details.
function reviewChoices(result, sources, overrides, details, busy, apply) {
  const fields = make('div', '');
  fields.className = 'logistics-decisions';
  const byId = new Map(result.sheets.map((sheet) => [sheet.id, []]));
  for (const row of result.rows) byId.get(row.guideId).push(row);
  for (const sheet of result.sheets) {
    const { id, name } = sheet;
    const original = sources.get(id);
    const values = overrides.get(id) ?? {};
    function show(label, placeholder, options, value, update, optional = false) {
      const field = choices((sheet.unloadingWarehouse ? name + ' · ' : '') + label, placeholder, options, value, busy, update);
      (value || optional ? details : fields).append(field);
    }
    for (const [key, title] of [['loadingWarehouse', 'Carga'], ['unloadingWarehouse', 'Descarga']]) {
      if (sheet[key] && !values[key] && !sheet.conflicts?.includes(key) && !sheet.inherited?.[key]) continue;
      const label = title + ' lida · ' + (original[key] || 'por identificar');
      show(label, sheet.inherited?.[key] ? 'Usar ' + sheet[key] : 'Selecionar armazém', DESKTOP_WAREHOUSE_NAMES, values[key],
        value => apply(id, { [key]: value || undefined }), Boolean(sheet.inherited?.[key]));
    }
    for (const [field, donor] of Object.entries(sheet.inherited ?? {})) {
      const label = { loadingDate: 'Data de carga', loadingWarehouse: 'Carga', unloadingWarehouse: 'Descarga' }[field];
      details.append(make('p', name + ' · ' + label + ' conforme ' + donor.name + ' · ' + donor.value));
    }
    for (const issue of sheet.readingNotes ?? []) details.append(make('p', name + ' · ' + issue.detail));
    const suggestions = new Map();
    for (const row of byId.get(id)) {
      const location = row.page + ':' + row.lineNumber;
      const site = values.destinations?.[location];
      // Resolve the discharge first. Unmarked destinations then inherit it.
      if (sheet.unloadingWarehouse && (site || row.destination === 'Destino por confirmar')) {
        const label = 'Destino · p. ' + row.page + ', linha ' + row.lineNumber + ' · ' + row.description;
        show(label, 'Selecionar armazém', DESKTOP_WAREHOUSE_NAMES, site,
          value => apply(id, { destinations: { ...values.destinations, [location]: value || undefined } }));
      }
      const codes = row.codeSuggestions;
      if (!codes?.length || (codes.length === 1 && row.catalogMatch === 'matched' && row.catalogCode)) continue;
      const selected = codes.includes(values.articleCodes?.[location]) ? values.articleCodes[location] : undefined;
      const key = JSON.stringify([row.description, row.reference, row.thickness, row.finish, codes, selected]);
      if (!suggestions.has(key)) suggestions.set(key, { description: row.description, codes, selected, lines: [], optional:true });
      if (row.catalogMatch !== 'matched') suggestions.get(key).optional = false;
      suggestions.get(key).lines.push(location);
    }
    for (const { description, codes, selected, lines, optional } of suggestions.values()) {
      const count = lines.length > 1 ? ' · ' + lines.length + ' linhas' : '';
      const label = 'Código do catálogo · ' + description + count;
      const prompt = codes.length === 1 ? 'Confirmar ' + codes[0] + '?' : 'Escolher código';
      show(label, selected ? 'Retirar código' : prompt, codes, selected, value => {
        const articleCodes = { ...values.articleCodes };
        for (const line of lines) articleCodes[line] = value || undefined;
        apply(id, { articleCodes });
      }, optional);
    }
  }
  return fields;
}

// A manual association uses the same official number, loading site and
// discharge as the other sheet. It never replaces files or merges their rows.
function sheetEditor(details, sheets, corrections, apply, editing) {
  const toggle = make('button', 'Associar e ordenar folhas');
  toggle.className = 'outline sheet-toggle';
  toggle.type = 'button';
  details.append(toggle);
  toggle.addEventListener('click', () => {
    editing(true);
    toggle.hidden = true;
    const form = make('form', '');
    form.className = 'sheet-editor';
    const file = make('select', '');
    for (const sheet of sheets) file.add(new Option(sheet.name));
    const target = make('select', '');
    const position = make('input', '');
    const count = make('input', '');
    for (const input of [position, count]) {
      input.type = 'number';
      input.min = 1;
      input.max = 9999;
      input.placeholder = 'Desconhecido';
    }
    const number = sheet => corrections.get(sheet.id) ?? sheet.guideNumber;
    const current = () => sheets[file.selectedIndex];
    function load() {
      const selected = current();
      target.replaceChildren(new Option('Manter número atual', ''));
      for (const other of sheets) {
        if (other !== selected && selected.loadingWarehouse && selected.unloadingWarehouse
          && other.loadingWarehouse === selected.loadingWarehouse && validGuideNumber(number(other))
          && number(other) !== number(selected)) {
          target.add(new Option(number(other) + ' · ' + other.name, number(other)));
        }
      }
      target.disabled = target.length === 1;
      position.value = selected.sheetNumber ?? '';
      count.value = selected.sheetCount ?? '';
    }
    file.addEventListener('change', load);
    load();
    for (const [input, text] of [[file, 'Ficheiro'], [target, 'Associar à guia'], [position, 'Folha n.º'], [count, 'Total de folhas']]) {
      const label = make('label', text);
      label.append(input);
      form.append(label);
    }
    const save = make('button', 'Aplicar');
    const cancel = make('button', 'Cancelar');
    save.className = cancel.className = 'outline';
    cancel.type = 'button';
    cancel.addEventListener('click', () => {
      form.remove();
      toggle.hidden = false;
      editing(false);
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      const selected = current();
      const sheetNumber = position.valueAsNumber || null;
      const sheetCount = count.valueAsNumber || null;
      if ((selected.sheetNumber && !sheetNumber || selected.sheetCount && !sheetCount)
        && !window.confirm('Confirma que verificou as folhas e pretende retirar a paginação indicada?')) return;
      if (target.value) corrections.set(selected.id, target.value);
      apply(selected.id, { sheetNumber, sheetCount });
    });
    form.append(save, cancel);
    details.append(form);
    file.focus();
  });
}

// Keep corrections on the source guide, even if several files share the same
// printed number or their material rows collapse into a single grouped line.
function guideEditor(result, sources, corrections, draft, output, changed, busy, onNumber) {
  const details = make('details', '');
  details.className = 'guide-numbers';
  const language = documentLanguage(result.unloading);
  const origins = new Map();
  const seen = new Set();
  const multiple = result.sheets.length > 1 || result.sheets.some(sheet =>
    sheet.sheetCount > 1 || sheet.sheetNumber > 1 || sources.get(sheet.id).pages.length > 1);
  const summary = make('summary', 'Conferir números das guias' + (multiple ? ' e folhas' : ''));
  if (multiple && result.incomplete && result.sheets.some(sheet => sheet.sheetCount || sheet.sheetNumber)) details.open = true;
  details.append(summary);
  const numberOf = (row) => corrections.get(row.guideId) ?? row.guideNumber ?? '';
  const suffix = (group) => desktopGuideSuffix(group.map(numberOf), language);
  const withNumbers = (line, group) => line.replace(/ \(Gu[ií]as? .*$/iu, () => ' ' + suffix(group));
  for (const row of result.rows) {
    if (seen.has(row.guideId)) continue;
    seen.add(row.guideId);
    const key = row.loadingWarehouse ?? row.guideId;
    if (!origins.has(key)) origins.set(key, []);
    const group = origins.get(key);
    group.push(row);
    const label = make('label', '');
    const name = sources.get(row.guideId).name;
    const input = document.createElement('input');
    input.type = 'text';
    input.disabled = busy;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.placeholder = 'Número da guia';
    input.setAttribute('aria-label', 'Número da guia · ' + name);
    input.value = numberOf(row);
    if (!validGuideNumber(input.value)) details.open = true;
    const sheet = result.sheets.find(part => part.id === row.guideId);
    const page = sheet?.sheetNumber ? ' · folha ' + sheet.sheetNumber
      + (sheet.sheetCount ? ' de ' + sheet.sheetCount : '') : '';
    label.append(make('span', (row.loadingLabel ?? 'Origem por confirmar') + ' · ' + name + page), input);
    details.append(label);
    input.addEventListener('input', () => {
      corrections.set(row.guideId, input.value);
      const target = [...origins.keys()].indexOf(key);
      let index = 0;
      draft.text = draft.text.replace(/^De .+$/gimu, (line) => index++ === target ? withNumbers(line, group) : line);
      output.value = draft.text;
      changed();
      onNumber(row.guideId, input);
    });
  }
  function issue() {
    const headers = draft.text.match(/^De .+$/gimu) ?? [];
    if (headers.length !== origins.size) return 'Confirme as origens das guias. Mantenha uma linha por origem.';
    for (const [index, group] of [...origins.values()].entries()) {
      if (group.some((row) => !validGuideNumber(numberOf(row)))) {
        return 'Complete o número de cada ficheiro em «Conferir números das guias».';
      }
      const expected = suffix(group);
      if (!headers[index]?.endsWith(expected)) {
        return 'Corrija o número em «Conferir números das guias». A linha da origem deve terminar em ' + expected + '.';
      }
    }
    return desktopReviewIssue(draft.text, result.originCount);
  }
  return { details, issue, multiple };
}

export function createLogisticsUI(container, context, onReviewChange = () => {}, phone) {
  const drafts = new Map();
  const files = new Map();
  const corrections = new Map();
  const overrides = new Map();
  const states = new Map();
  const movedEdits = new Map();
  const heading = make('h2', 'Resultado');
  const status = make('p', '');
  status.setAttribute('role', 'status');
  const notices = make('ul', '');
  notices.className = 'logistics-global-notices';
  const cards = make('div', '');
  container.replaceChildren(heading, status, notices, cards);
  let lastWidth;
  new ResizeObserver(([entry]) => {
    const width = entry.contentRect.width;
    if (width === lastWidth) return;
    lastWidth = width;
    cards.querySelectorAll('textarea').forEach(resizeEditor);
  }).observe(cards);

  function render(phases, renumbered) {
    const measure = Boolean(phases);
    const { route, date, desktopDate, guides, busy, catalog, fingerprint } = context();
    for (const file of files.keys()) if (!guides.includes(file)) files.delete(file);
    const mobile = small.matches;
    const received = mobile ? [...files.values()] : guides.map((file) => files.get(file)).filter(Boolean);
    const unique = new Map(received.map((doc) => [doc.id, doc]));
    for (const map of [corrections, overrides, movedEdits]) {
      for (const id of map.keys()) if (!unique.has(id)) map.delete(id);
    }
    const documents = [...unique.values()];
    if (mobile && phone) {
      if (!guides.length) {
        drafts.clear();
        states.clear();
        cards.replaceChildren();
        notices.replaceChildren();
        status.textContent = '';
      }
      phone.review(documents, guides.some(file => !files.has(file)));
      return;
    }
    const start = measure && performance.now();
    const prior = measure && phases.catalogMs;
    const { results, blocked } = organizeGuides(documents, { mobile, route, date, desktopDate, catalog,
      ...(!mobile && { corrections, overrides }),
      phases: measure ? phases : undefined });
    const organized = measure && performance.now();
    if (measure) phases.groupingMs = (phases.groupingMs ?? 0) + Math.max(0, organized - start - (phases.catalogMs - prior));
    const plans = mobile ? results.map((result) => ({ results: [result] })) : desktopPDFPlans(results);
    const layout = mobile ? 'mobile:' : 'desktop:';
    const getDraft = (result) => drafts.get(layout + result.unloading);
    const updates = [];
    const updateButtons = () => updates.forEach((update) => update());
    const pending = guides.some((file) => !files.has(file));
    const unprocessed = mobile ? [] : [...new Map(guides.filter(file => !files.has(file))
      .map(file => [fingerprint?.(file) ?? file, file])).entries()]
      .filter(([id]) => !unique.has(id)).map(([,file]) => file);
    const safetyLock = busy || pending || blocked.length > 0;
    states.clear();
    function apply(id, patch) {
      if (busy) return;
      if (Object.hasOwn(patch, 'unloadingWarehouse')) {
        const previous = getDraft(results.find(result => result.guideIds.includes(id)));
        if (previous.edited) movedEdits.set(id, previous.text);
      }
      overrides.set(id, { ...overrides.get(id), ...patch });
      render();
      onReviewChange();
    }
    const currentKeys = new Set(results.map(({ unloading }) => layout + unloading));
    for (const key of drafts.keys()) {
      if (!guides.length || (key.startsWith(layout) && !currentKeys.has(key))) drafts.delete(key);
    }

    status.textContent = !mobile && busy ? (results.length ? 'Resultado parcial · a análise continua.' : '')
      : results.length ? '' : 'Anexe e analise as guias para preparar a Packing List.';
    const unresolvedSite = blocked.length && results.some(result => !result.unloading.startsWith('pending:'));
    const dischargeNotices = mobile ? blocked : unresolvedSite ? ['Confirme a descarga em falta antes de aprovar.'] : [];
    notices.replaceChildren(...[
      ...dischargeNotices, ...(documents.length && pending && (mobile || !busy)
        ? ['Existem guias por analisar com descarga ainda desconhecida.'
          + (mobile ? '' : ' Confira se faltam folhas antes de aprovar.')] : []),
    ].map((message) => make('li', message)));
    notices.hidden = !notices.childNodes.length;
    cards.replaceChildren();
    function renderSection(plan, result) {
      const paired = plan.results.length === 2;
      const last = result === plan.results.at(-1);
      const { title, text, unloading, guideIds } = result;
      const warnings = [...result.warnings];
      const previousEdits = mobile ? [] : [...new Set(guideIds.map(id => movedEdits.get(id)).filter(Boolean))];
      if (!mobile) {
        for (const sheet of result.sheets) {
          const source = unique.get(sheet.id);
          if (sheet.guideNumber && !validGuideNumber(source.guideNumber)) {
            warnings.push(sheet.name + ' · Confira o número de guia indicado manualmente.');
          }
          states.set(sheet.id, { pending: sheet.needsReview || !result.loadingDate, manual: sheet.manual,
            number: sheet.guideNumber, slabs: 0 });
        }
        for (const row of result.rows) {
          if (row.unit === 'Chapa' && Number.isSafeInteger(Number(row.quantity))) {
            states.get(row.guideId).slabs += Number(row.quantity);
          }
        }
      }
      const key = layout + unloading;
      const sheetOrder = mobile ? null : JSON.stringify(result.sheets.map(sheet => sheet.id));
      const signature = JSON.stringify([guideIds, text, warnings, mobile ? null : [
        result.incomplete, result.sheets, guideIds.map(id => overrides.get(id)),
        result.rows.map(row => [row.guideId, row.guideNumber, row.loadingWarehouse, row.destination, row.articleCode]),
      ]]);
      let draft = drafts.get(key);
      if (!draft) {
        draft = { text, signature, approved: false, edited: false, confirmed: false, stale: previousEdits.length > 0 };
        drafts.set(key, draft);
      } else if (draft.signature !== signature) {
        draft.signature = signature;
        draft.approved = false;
        draft.confirmed = false;
        if (!draft.edited) {
          draft.text = text;
          draft.stale = previousEdits.length > 0;
        } else if (!renumbered || draft.sheetOrder !== sheetOrder) draft.stale = true;
      }
      draft.sheetOrder = sheetOrder;
      draft.editingSheet = false;

      const card = make('article', '');
      card.className = 'logistics-document';
      card.append(make('h3', title));
      const summary = make('p', '');
      if (!mobile) {
        summary.className = 'load-summary helper-text';
        card.append(summary);
      }
      if (!mobile && result.sheets.length > 1) {
        const related = new Map();
        for (const sheet of result.sheets) {
          if (!sheet.guideNumber || !sheet.loadingWarehouse) continue;
          const family = [sheet.loadingWarehouse, sheet.guideNumber].join(' · ');
          related.set(family, (related.get(family) ?? 0) + 1);
        }
        for (const [family, count] of related) {
          if (count < 2) continue;
          const note = make('p', family + ' · ' + count + ' ficheiros da mesma guia');
          note.className = 'helper-text';
          card.append(note);
        }
      }
      if (warnings.length) {
        const localNotices = make('ul', '');
        localNotices.className = 'logistics-document-notices';
        localNotices.setAttribute('aria-label', 'Avisos · ' + (unloading.startsWith('pending:') ? title : unloading));
        localNotices.append(...warnings.map((message) => make('li', message)));
        card.append(localNotices);
      }
      const output = make(mobile ? 'pre' : 'textarea', draft.text);
      const issue = make('p', '');
      issue.className = 'field-error';
      issue.setAttribute('role', 'status');
      const actions = make('div', '');
      actions.className = 'logistics-document-actions';
      const approve = make('button', '');
      const save = make('button', mobile ? 'Descarregar TXT' : paired ? 'Descarregar PDF conjunto' : 'Descarregar PDF');
      const joint = make('p', '');
      joint.className = 'helper-text';
      joint.setAttribute('role', 'status');
      const share = make('a', 'Preparar email');
      const attachment = make('p', 'Descarregue o TXT e anexe-o ao email.');
      const confirm = make('button', 'Confirmar conferência dos avisos');
      const reconcile = make('button', 'Conferi o texto com as guias atualizadas');
      confirm.addEventListener('click', () => {
        if (!confirm.hidden && window.confirm('Confirma que verificou os avisos nas guias desta descarga e corrigiu o texto?')) {
          draft.confirmed = true;
          updateButtons();
          onReviewChange();
        }
      });
      reconcile.addEventListener('click', () => {
        if (!reconcile.hidden && window.confirm('Confirma que o texto editado contempla todas as guias desta descarga?')) {
          draft.stale = false;
          for (const id of guideIds) movedEdits.delete(id);
          updateButtons();
          onReviewChange();
        }
      });
      let guideReview;
      function changed() {
        draft.approved = false;
        draft.confirmed = false;
        resizeEditor(output);
        updateButtons();
      }
      if (!mobile) {
        approve.className = confirm.className = reconcile.className = 'outline';
        save.className = 'primary';
        output.value = draft.text;
        output.spellcheck = false;
        output.translate = false;
        output.setAttribute('aria-label', 'Texto · ' + title);
        output.addEventListener('input', () => {
          draft.text = output.value;
          draft.edited = true;
          changed();
        });
        output.addEventListener('blur', () => {
          if (!draft.edited || draft.approved || draft.stale || output.readOnly) return;
          const normalized = normalizeChanges(output.value, text, (row, language) =>
            normalizeEditedArticle(row, catalog, language));
          if (normalized !== draft.text) {
            output.value = draft.text = normalized;
            changed();
          }
        });
        output.readOnly = busy || !result.sheets.every(sheet => sheet.unloadingWarehouse);
        const onNumber = (id, input) => {
          // A number can associate or separate pages and change the sequence or
          // printed totals. Preserve keyboard focus while those checks re-run.
          render(undefined, { id, start: input.selectionStart, end: input.selectionEnd });
          onReviewChange();
        };
        guideReview = guideEditor(result, unique, corrections, draft, output, changed, busy, onNumber);
        const fields = reviewChoices(result, unique, overrides, guideReview.details, busy, apply);
        if (fields.childElementCount) card.append(fields);
        if (!busy && guideReview.multiple) {
          sheetEditor(guideReview.details, result.sheets, corrections, apply, editing => {
            draft.editingSheet = editing;
            for (const field of card.querySelectorAll('select, input[type="text"]')) field.disabled = editing;
            updateButtons();
          });
        }
        card.append(guideReview.details);
      }
      let exporting = false;
      function controls() {
        approve.textContent = draft.approved ? 'Aprovado' : 'Aprovar';
        const unresolved = mobile ? /(?:^\? |Destino por confirmar|\[Descrição por confirmar\])/mu.test(draft.text)
          : guideReview.issue();
        if (!mobile) {
          const load = readLoad(draft.text);
          summary.textContent = loadSummary(result.sheets, unprocessed, load, {
            stale:draft.stale, incomplete:result.incomplete, unassigned:results.length > 1,
          });
          summary.title = 'Ficheiros distintos nesta descarga · ' + result.sheets.length;
          issue.textContent = result.incomplete ? '' : unresolved;
          issue.hidden = !issue.textContent;
          for (const sheet of result.sheets) {
            states.get(sheet.id).pending = !draft.approved && (draft.stale
              || (sheet.needsReview || !result.loadingDate) && (!draft.confirmed || unresolved !== ''));
          }
        }
        approve.disabled = draft.approved || draft.stale || unresolved || !draft.text.trim() || !result.rows.length || result.incomplete
          || safetyLock || draft.editingSheet || (warnings.length > 0 && (mobile || !draft.confirmed));
        confirm.hidden = mobile || !warnings.length || draft.confirmed || safetyLock || result.incomplete;
        reconcile.hidden = mobile || !draft.stale || safetyLock;
        const pdf = mobile ? null : desktopPDFExport(plan, getDraft);
        save.disabled = exporting || safetyLock || plan.results.some(part => getDraft(part).editingSheet)
          || (mobile ? !draft.approved : !pdf.ready);
        if (paired && last) {
          joint.textContent = pdf.issue || (pdf.ready ? pdf.fileName
            : 'Para descarregar o PDF conjunto, aprove Negrais e Logística com a mesma data de carga.');
        }
        share.hidden = save.disabled || !mobile;
        attachment.hidden = share.hidden;
      }
      approve.addEventListener('click', () => {
        if (approve.disabled) return;
        draft.approved = true;
        updateButtons();
        if (!mobile) onReviewChange();
      });
      save.addEventListener('click', async () => {
        if (save.disabled) return;
        if (mobile) return download(draft.text, `PACKING LIST - Descarga em ${unloading}.txt`, 'text/plain;charset=utf-8');
        const pdf = desktopPDFExport(plan, getDraft);
        if (!pdf.ready) return;
        const sections = plan.results.map((part) => ({ title: part.title, text: getDraft(part).text }));
        exporting = true;
        save.disabled = true;
        try {
          const { packingPDF } = await import('./packing-pdf.mjs');
          const bytes = await packingPDF(sections[0].title, sections[0].text, { logistics: sections[1] });
          if (cards.contains(card) && plan.results.every((part, i) =>
            getDraft(part).approved && getDraft(part).text === sections[i].text)) {
            download(bytes, pdf.fileName, 'application/pdf');
          }
        } catch {
          if (cards.contains(card)) status.textContent = 'Não foi possível gerar o PDF. Verifique os caracteres do texto.';
        } finally {
          exporting = false;
          if (cards.contains(card)) updateButtons();
        }
      });
      share.href = 'mailto:mralo@granitrans.pt?subject=' + encodeURIComponent('Packing List — ' + unloading)
        + '&body=' + encodeURIComponent('Bom dia,\r\n\r\nSegue a Packing List em anexo.\r\n\r\nObrigado / Merci');
      actions.append(approve);
      if (last) actions.append(save);
      card.append(output);
      for (const previous of previousEdits) {
        const edits = make('details', '');
        edits.className = 'review-comparison';
        edits.append(make('summary', 'Texto editado antes de alterar a descarga'), make('pre', previous));
        card.append(edits);
        updates.push(() => { edits.hidden = !draft.stale; });
      }
      if (!mobile && draft.stale && draft.text !== text) {
        const comparison = make('details', '');
        comparison.className = 'review-comparison';
        comparison.open = true;
        const proposal = make('pre', text);
        proposal.translate = false;
        comparison.append(make('summary', 'Comparar com o texto recalculado'), proposal);
        card.append(comparison);
        updates.push(() => { comparison.hidden = !draft.stale; });
      }
      if (!mobile) card.append(issue);
      card.append(reconcile, confirm, actions);
      if (mobile) card.append(share, attachment);
      if (paired && last) card.append(joint);
      if (paired && !last) {
        const note = make('p', 'O PDF conjunto fica disponível na secção Logística depois de aprovar as duas descargas.');
        note.className = 'helper-text';
        card.append(note);
      }
      updates.push(controls);
      cards.append(card);
      if (!mobile) {
        resizeEditor(output);
        if (renumbered && guideIds.includes(renumbered.id)) {
          const ids = [...new Set(result.rows.map(row => row.guideId))];
          const input = guideReview.details.querySelectorAll('input')[ids.indexOf(renumbered.id)];
          if (input) {
            guideReview.details.open = true;
            input.focus({ preventScroll: true });
            input.setSelectionRange(renumbered.start, renumbered.end);
          }
        }
      }
    }
    for (const plan of plans) {
      for (const result of plan.results) renderSection(plan, result);
    }
    updateButtons();
    if (measure) phases.displayMs = (phases.displayMs ?? 0) + performance.now() - organized;
  }
  small.addEventListener('change', () => {
    render();
    // The attachment list may have been rebuilt before the desktop counts.
    if (!small.matches && files.size) onReviewChange();
  });
  function revisitManual(previous, next) {
    // A replacement may have a fresh ID when authentication failed before the
    // file was hashed. The photograph and its page order are still the same.
    const saved = overrides.get(previous.id) ?? {};
    const from = warehouse(saved.unloadingWarehouse ?? previous.unloadingWarehouse);
    const draft = drafts.get('desktop:' + from);
    const before = from !== warehouse(next.unloadingWarehouse) && draft?.edited
      ? draft.text : movedEdits.get(previous.id);
    if (before) movedEdits.set(next.id, before);
    if (previous.guideNumber === next.guideNumber && corrections.has(previous.id)) {
      corrections.set(next.id, corrections.get(previous.id));
    } else corrections.delete(next.id);
    // Line numbers no longer identify the same text. Recheck all materials
    // against the local catalogue and retain only sheet-level corrections.
    const page = previous.pages[0];
    overrides.set(next.id, {
      sheetNumber: saved.sheetNumber === undefined ? page?.printedPage : saved.sheetNumber,
      sheetCount: saved.sheetCount === undefined ? page?.printedPageCount : saved.sheetCount,
    });
  }
  return { render, status: file => states.get(files.get(file)?.id), receive: (entries, phases) => {
    for (const { document, files: received } of entries) {
      const previous = received.map(file => files.get(file)).find(doc => doc?.manual && doc !== document);
      if (previous && document.manual) revisitManual(previous, document);
      for (const file of received) files.set(file, document);
    }
    render(phases);
  } };
}
