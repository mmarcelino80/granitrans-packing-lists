import { desktopReviewIssue, organizeGuides } from './logistics.mjs';

export const small = matchMedia(document.documentElement.classList.contains('desktop-pwa')
  ? 'not all' : '(max-width: 860px)');
const make = (tag, value) => Object.assign(document.createElement(tag), { textContent: value });
const fileName = (unloading, extension) =>
  `PACKING LIST - Descarga ${unloading === 'Santiago' ? 'en' : 'em'} ${unloading}.${extension}`;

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

export function createLogisticsUI(container, context) {
  const drafts = new Map();
  const files = new Map();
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

  function render() {
    const { route, date, guides, busy } = context();
    for (const file of files.keys()) if (!guides.includes(file)) files.delete(file);
    const documents = [...new Map([...files.values()].map((doc) => [doc.id, doc])).values()];
    const mobile = small.matches;
    const { results, blocked } = organizeGuides(documents, { mobile, route, date });
    const pending = guides.some((file) => !files.has(file));
    const safetyLock = busy || pending || blocked.length > 0;
    const layout = mobile ? 'mobile:' : 'desktop:';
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
    for (const result of results) {
      const { title, text, unloading, warnings, guideIds } = result;
      const key = layout + unloading;
      const signature = JSON.stringify([guideIds, text, warnings]);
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
      const save = make('button', mobile ? 'Descarregar TXT' : 'Descarregar PDF');
      const share = make('a', 'Preparar email');
      const attachment = make('p', 'Descarregue o TXT e anexe-o ao email.');
      const confirm = make('button', 'Confirmar conferência dos avisos');
      const reconcile = make('button', 'Conferi o texto com as guias atualizadas');
      confirm.addEventListener('click', () => {
        if (!confirm.hidden && window.confirm('Confirma que verificou os avisos nas guias desta descarga e corrigiu o texto?')) {
          draft.confirmed = true;
          controls();
        }
      });
      reconcile.addEventListener('click', () => {
        if (!reconcile.hidden && window.confirm('Confirma que o texto editado contempla todas as guias desta descarga?')) {
          draft.stale = false;
          controls();
        }
      });
      if (!mobile) {
        approve.className = confirm.className = reconcile.className = 'outline';
        save.className = 'primary';
        output.value = draft.text;
        output.spellcheck = false;
        output.setAttribute('aria-label', 'Texto · ' + title);
        output.addEventListener('input', () => {
          draft.text = output.value;
          draft.edited = true;
          draft.approved = false;
          draft.confirmed = false;
          resizeEditor(output);
          controls();
        });
      }
      function controls() {
        approve.textContent = draft.approved ? 'Aprovado' : 'Aprovar';
        const unresolved = mobile ? /(?:^\? |Destino por confirmar|\[Descrição por confirmar\])/mu.test(draft.text)
          : desktopReviewIssue(draft.text, result.originCount);
        if (!mobile) {
          issue.textContent = unresolved;
          issue.hidden = !unresolved;
        }
        approve.disabled = draft.approved || draft.stale || unresolved || !draft.text.trim() || !result.rows.length
          || safetyLock || (warnings.length > 0 && (mobile || !draft.confirmed));
        confirm.hidden = mobile || !warnings.length || draft.confirmed || safetyLock;
        reconcile.hidden = mobile || !draft.stale || safetyLock;
        save.disabled = safetyLock || !draft.approved;
        share.hidden = save.disabled || !mobile;
        attachment.hidden = share.hidden;
      }
      approve.addEventListener('click', () => {
        if (approve.disabled) return;
        draft.approved = true;
        controls();
      });
      save.addEventListener('click', async () => {
        if (save.disabled) return;
        const approved = draft.text;
        if (mobile) return download(approved, fileName(unloading, 'txt'), 'text/plain;charset=utf-8');
        try {
          const { packingPDF } = await import('./packing-pdf.mjs');
          const bytes = await packingPDF(title, approved);
          if (draft.approved && draft.text === approved && cards.contains(card)) {
            download(bytes, fileName(unloading, 'pdf'), 'application/pdf');
          }
        } catch {
          status.textContent = 'Não foi possível gerar o PDF. Verifique os caracteres do texto.';
        }
      });
      share.href = 'mailto:mralo@granitrans.pt?subject=' + encodeURIComponent('Packing List — ' + unloading)
        + '&body=' + encodeURIComponent('Bom dia,\r\n\r\nSegue a Packing List em anexo.\r\n\r\nObrigado / Merci');
      actions.append(approve, save);
      card.append(output);
      if (!mobile) card.append(issue);
      card.append(reconcile, confirm, actions);
      if (mobile) card.append(share, attachment);
      controls();
      cards.append(card);
      if (!mobile) resizeEditor(output);
    }
  }
  small.addEventListener('change', render);
  return { render, receive: (entries) => {
    for (const { document, files: received } of entries) {
      for (const file of received) files.set(file, document);
    }
    render();
  } };
}
