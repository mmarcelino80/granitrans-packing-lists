import {
  desktopGuideSuffix, desktopPDFExport, desktopPDFPlans, desktopReviewIssue,
  documentLanguage, organizeGuides, validGuideNumber,
} from './logistics.mjs';

export const small = matchMedia(document.documentElement.classList.contains('desktop-pwa')
  ? 'not all' : '(max-width: 860px)');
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

// Keep corrections on the source guide, even if several files share the same
// printed number or their material rows collapse into a single grouped line.
function guideEditor(result, documents, corrections, draft, output, changed) {
  const details = make('details', '');
  details.className = 'guide-numbers';
  const language = documentLanguage(result.unloading);
  const sources = new Map(documents.map((doc) => [doc.id, doc.name]));
  const origins = new Map();
  const seen = new Set();
  const summary = make('summary', 'Conferir números das guias');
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
    const name = sources.get(row.guideId);
    const input = document.createElement('input');
    input.type = 'text';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.placeholder = 'Número da guia';
    input.setAttribute('aria-label', 'Número da guia · ' + name);
    input.value = numberOf(row);
    if (!validGuideNumber(input.value)) details.open = true;
    label.append(make('span', (row.loadingLabel ?? 'Origem por confirmar') + ' · ' + name), input);
    details.append(label);
    input.addEventListener('input', () => {
      corrections.set(row.guideId, input.value);
      const target = [...origins.keys()].indexOf(key);
      let index = 0;
      draft.text = draft.text.replace(/^De .+$/gimu, (line) => index++ === target ? withNumbers(line, group) : line);
      output.value = draft.text;
      changed();
    });
  }
  // A change of date or attachments regenerates pristine material text. Restore
  // previously corrected identifiers from the original documents, not by position.
  if (!draft.edited && corrections.size) {
    const groups = [...origins.values()];
    let index = 0;
    draft.text = result.text.replace(/^De .+$/gimu, (line) => {
      const group = groups[index++];
      return group ? withNumbers(line, group) : line;
    });
    output.value = draft.text;
  }
  function issue() {
    const headers = draft.text.match(/^De .+$/gimu) ?? [];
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
  return { details, issue };
}

export function createLogisticsUI(container, context) {
  const drafts = new Map();
  const files = new Map();
  const corrections = new Map();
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

  function render(phases) {
    const measure = Boolean(phases);
    const { route, date, desktopDate, guides, busy, catalog } = context();
    for (const file of files.keys()) if (!guides.includes(file)) files.delete(file);
    const mobile = small.matches;
    const received = mobile ? [...files.values()] : guides.map((file) => files.get(file)).filter(Boolean);
    const unique = new Map(received.map((doc) => [doc.id, doc]));
    for (const id of corrections.keys()) if (!unique.has(id)) corrections.delete(id);
    const documents = [...unique.values()];
    const start = measure && performance.now();
    const prior = measure && phases.catalogMs;
    const { results, blocked } = organizeGuides(documents, { mobile, route, date, desktopDate, catalog,
      phases: measure ? phases : undefined });
    const organized = measure && performance.now();
    if (measure) phases.groupingMs = Math.max(0, organized - start - (phases.catalogMs - prior));
    const plans = mobile ? results.map((result) => ({ results: [result] })) : desktopPDFPlans(results);
    const layout = mobile ? 'mobile:' : 'desktop:';
    const getDraft = (result) => drafts.get(layout + result.unloading);
    const updates = [];
    const updateButtons = () => updates.forEach((update) => update());
    const pending = guides.some((file) => !files.has(file));
    const safetyLock = busy || pending || blocked.length > 0;
    const currentKeys = new Set(results.map(({ unloading }) => layout + unloading));
    for (const key of drafts.keys()) {
      if (!guides.length || (key.startsWith(layout) && !currentKeys.has(key))) drafts.delete(key);
    }

    status.textContent = results.length ? '' : 'Anexe e analise as guias para preparar a Packing List.';
    notices.replaceChildren(...[
      ...blocked, ...(documents.length && pending ? ['Existem guias por analisar com descarga ainda desconhecida.'] : []),
    ].map((message) => make('li', message)));
    notices.hidden = !notices.childNodes.length;
    cards.replaceChildren();
    function renderSection(plan, result) {
      const paired = plan.results.length === 2;
      const last = result === plan.results.at(-1);
      const { title, text, unloading, warnings, guideIds } = result;
      const key = layout + unloading;
      const signature = JSON.stringify([guideIds, text, warnings, mobile ? null : result.rows.map(
        ({ guideId, guideNumber, loadingWarehouse }) => [guideId, guideNumber, loadingWarehouse],
      )]);
      let draft = drafts.get(key);
      if (!draft) {
        draft = { text, signature, approved: false, edited: false, confirmed: false, stale: false };
        drafts.set(key, draft);
      } else if (draft.signature !== signature) {
        draft.signature = signature;
        draft.approved = false;
        draft.confirmed = false;
        if (draft.edited) draft.stale = true;
        else draft.text = text;
      }

      const card = make('article', '');
      card.className = 'logistics-document';
      card.append(make('h3', title));
      if (warnings.length) {
        const localNotices = make('ul', '');
        localNotices.className = 'logistics-document-notices';
        localNotices.setAttribute('aria-label', 'Avisos · ' + unloading);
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
        }
      });
      reconcile.addEventListener('click', () => {
        if (!reconcile.hidden && window.confirm('Confirma que o texto editado contempla todas as guias desta descarga?')) {
          draft.stale = false;
          updateButtons();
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
        guideReview = guideEditor(result, documents, corrections, draft, output, changed);
        card.append(guideReview.details);
      }
      let exporting = false;
      function controls() {
        approve.textContent = draft.approved ? 'Aprovado' : 'Aprovar';
        const unresolved = mobile ? /(?:^\? |Destino por confirmar|\[Descrição por confirmar\])/mu.test(draft.text)
          : guideReview.issue();
        if (!mobile) {
          issue.textContent = unresolved;
          issue.hidden = !unresolved;
        }
        approve.disabled = draft.approved || draft.stale || unresolved || !draft.text.trim() || !result.rows.length
          || safetyLock || (warnings.length > 0 && (mobile || !draft.confirmed));
        confirm.hidden = mobile || !warnings.length || draft.confirmed || safetyLock;
        reconcile.hidden = mobile || !draft.stale || safetyLock;
        const pdf = mobile ? null : desktopPDFExport(plan, getDraft);
        save.disabled = exporting || safetyLock || (mobile ? !draft.approved : !pdf.ready);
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
      if (!mobile && draft.stale && draft.text !== text) {
        const comparison = make('details', '');
        comparison.className = 'review-comparison';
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
      if (!mobile) resizeEditor(output);
    }
    for (const plan of plans) {
      for (const result of plan.results) renderSection(plan, result);
    }
    updateButtons();
    if (measure) phases.displayMs = performance.now() - organized;
  }
  small.addEventListener('change', () => render());
  return { render, receive: (entries, phases) => {
    for (const { document, files: received } of entries) {
      for (const file of received) files.set(file, document);
    }
    render(phases);
  } };
}
