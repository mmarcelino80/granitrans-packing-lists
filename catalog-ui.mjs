import { MAX_CSV_BYTES, openCatalog, parseCatalog, removeCatalog, replaceCatalog } from './article-catalog.mjs';
import { indexCatalogNames } from './catalog-match.mjs';

const number = new Intl.NumberFormat('pt-PT');
const date = new Intl.DateTimeFormat('pt-PT', { dateStyle: 'short', timeStyle: 'short' });
const id = (name) => document.getElementById('catalog-' + name);

export function createCatalogUI({ small, analyzing, changed }) {
  const panel = id('panel');
  const settings = id('settings');
  const picker = id('file');
  const status = id('status');
  let current = null;
  let preview = null;
  let removing = false;
  let working = false;
  let failed = false;
  let loading;

  function display(message = '') {
    const installed = Boolean(current);
    status.textContent = failed ? 'Armazenamento indisponível'
      : installed ? 'Catálogo instalado' : 'Catálogo não instalado';
    id('info').hidden = !installed;
    id('updated').hidden = !installed;
    id('count').textContent = installed ? number.format(current.articles.size) : '';
    id('date').textContent = installed ? date.format(current.imported) : '';
    id('summary').hidden = !preview;
    id('question').hidden = !removing;
    id('choose').textContent = installed ? 'Atualizar catálogo' : 'Importar catálogo';
    id('choose').hidden = failed || Boolean(preview) || removing;
    id('remove').hidden = failed || !installed || Boolean(preview) || removing;
    id('accept').hidden = !preview || !preview.summary.valid;
    id('accept').textContent = installed ? 'Substituir catálogo' : 'Instalar catálogo';
    id('delete').hidden = !removing;
    id('close').textContent = preview || removing ? 'Cancelar' : 'Fechar';
    id('message').textContent = message;
    id('message').hidden = !message;
    for (const button of panel.querySelectorAll('button')) button.disabled = working;
    panel.setAttribute('aria-busy', String(working));
  }

  function apply(value) {
    if (value === current) return;
    if (value) indexCatalogNames(value.articles);
    current = value;
    changed();
  }

  // Never block extraction when storage is disabled. Compare the revision
  // again before receiving a batch, in case another window changed the data.
  function refresh() {
    if (small.matches) return;
    if (!loading) {
      loading = openCatalog(current).then((value) => {
        failed = false;
        apply(value);
      }, () => {
        failed = true;
        apply(null);
      }).finally(() => { loading = undefined; });
    }
    return loading;
  }

  function layout() {
    settings.hidden = small.matches;
    settings.disabled = analyzing();
    if (small.matches) {
      if (panel.open && !working) panel.close();
    } else if (!analyzing() && !panel.open) {
      refresh();
    }
  }

  function discard() {
    preview = null;
    removing = false;
    picker.value = '';
  }
  panel.addEventListener('close', discard);
  panel.addEventListener('cancel', (event) => {
    if (working) event.preventDefault();
  });
  id('close').addEventListener('click', () => {
    if (!preview && !removing) panel.close();
    else {
      discard();
      display();
      id('choose').focus();
    }
  });
  settings.addEventListener('click', async () => {
    if (analyzing() || small.matches || working) return;
    discard();
    working = true;
    display('A verificar o catálogo local…');
    panel.showModal();
    await refresh();
    working = false;
    display(failed ? 'Pode continuar sem catálogo. Verifique o armazenamento deste perfil e volte a abrir as definições.' : '');
    if (small.matches) panel.close();
    else id('close').focus();
  });
  id('choose').addEventListener('click', () => picker.click());
  picker.addEventListener('change', async () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file || working || !panel.open || small.matches) return;
    if (file.size > MAX_CSV_BYTES) return display('O ficheiro excede o limite de 16 MiB. O catálogo não foi alterado.');
    working = true;
    display('A validar o ficheiro neste dispositivo…');
    let message = '';
    try {
      preview = await parseCatalog(await file.arrayBuffer());
      const { summary } = preview;
      for (const [field, value] of Object.entries(summary)) id(field).textContent = number.format(value);
      if (!summary.valid) message = 'Sem artigos utilizáveis. O catálogo não foi alterado.';
      else {
        const notes = [];
        if (summary.conflicts) notes.push('Os códigos com designações contraditórias ficam excluídos.');
        if (current && summary.valid < current.articles.size) notes.push('O novo catálogo contém menos artigos.');
        if (current) notes.push('A substituição remove todos os artigos anteriores, incluindo os que faltam neste ficheiro.');
        message = notes.join(' ');
      }
    } catch {
      preview = null;
      message = 'Não foi possível validar o CSV. Verifique a codificação, o cabeçalho e as duas colunas. O catálogo não foi alterado.';
    } finally {
      working = false;
      display(message);
      if (small.matches) panel.close();
      else id('close').focus();
    }
  });
  id('remove').addEventListener('click', () => {
    if (!current) return;
    removing = true;
    display();
    id('close').focus();
  });
  async function commit(remove) {
    if (analyzing() || working || small.matches || !panel.open
        || (remove ? !removing || !current : !preview?.summary.valid)) return;
    working = true;
    display('A guardar as alterações…');
    let message;
    try {
      const updated = remove ? await removeCatalog(current) : await replaceCatalog(current, preview.articles);
      message = remove ? 'Catálogo removido deste perfil.' : current ? 'Catálogo atualizado.' : 'Importação concluída.';
      apply(updated);
    } catch {
      await refresh();
      message = 'Alteração não guardada. Verifique o armazenamento e se o catálogo mudou noutra janela.';
    } finally {
      discard();
      working = false;
      display(message);
      if (small.matches) panel.close();
      else id('close').focus();
    }
  }
  id('delete').addEventListener('click', () => commit(true));
  id('accept').addEventListener('click', () => commit(false));
  small.addEventListener('change', layout);
  window.addEventListener('focus', () => {
    if (!panel.open && !analyzing() && !working) refresh();
  });
  layout();
  return {
    get articles() { return small.matches ? undefined : current?.articles; },
    refresh,
    updateControls() { settings.disabled = analyzing(); },
  };
}
