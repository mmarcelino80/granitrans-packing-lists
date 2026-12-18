import {
  DEFAULT_DESTINATIONS,
  DEFAULT_INTRODUCTION,
  addCustomDestination,
  buildPackingList,
  localDateValue,
  materialTotals,
  packingListFilename,
  toggleDestination,
  validatePackingList,
} from './packing-list.mjs';
import { clipboardGuides, collectGuides } from './guides.mjs';
import * as extractionConfig from './extraction-config.mjs';
import { warehouse, WAREHOUSES } from './worker/warehouses.mjs';
import { mobileEmail, mobileList } from './logistics.mjs';
import { createLogisticsUI, small } from './logistics-ui.mjs';
import { createCatalogUI } from './catalog-ui.mjs';
import { createDesktopFiles, batchSummary } from './desktop-files.mjs';

const { extractionWorkerUrl } = extractionConfig;
import { createExtractionClient } from './extraction-client.mjs';
import {
  activeReviewRows, appendReviewDocuments, prepareReview, reviewIssues, reviewMaterials, reviewTotals,
  resolveReviewIssue, excludeReviewRow, excludeReviewDocument,
} from './review.mjs';

const ui = Object.fromEntries(Array.from(document.querySelectorAll('[id]'), (element) => [element.id, element]));
const state = {
  route: [],
  customDestinations: [],
  guides: [],
  materials: [],
  approved: null,
  demo: false,
  review: null,
  analyzing: false,
  failedAnalysis: false,
  extractedEditsPending: false,
  importedGuides: new Set(),
  completedGuides: new Map(),
  guideAttempts: new Map(),
};
let emptyDate = localDateValue();
// The Worker checks the current and previous UTC day. Use the minimum guaranteed window.
const safeRetryWindow = 24 * 60 * 60 * 1000;
let extractionClient;
let logistics, phone;
let desktopFiles;
// This opt-in view exists only in the isolated trial. Nothing opened here
// may be passed to the extraction bridge, even after a viewport change.
const reviewing = Boolean(extractionConfig.cameraTrial && location.hash === '#conferencia');
const secureTrial = Boolean(extractionConfig.cameraTrial && extractionConfig.analysisEnabled
  && location.protocol === 'https:' && !reviewing);
let trial;
let catalog;
let camera, openingCamera, receivingPhoto = false;
let guidePreview;
let previewRequest = 0;

async function previewGuide(file, opener) {
  if (!state.guides.includes(file)) return;
  const request = ++previewRequest;
  try {
    const { createGuidePreview } = await import('./guide-preview.mjs');
    if (request !== previewRequest || !state.guides.includes(file)) return;
    guidePreview ??= createGuidePreview({
      files: () => state.guides, remove: removeGuide, canRemove: () => !state.analyzing,
    });
    guidePreview.open(file, opener);
  } catch {
    if (request === previewRequest) setMessage(ui['file-error'], 'Não foi possível abrir o visualizador local.');
  }
}

function removeGuide(file) {
  const index = state.guides.indexOf(file);
  if (index < 0) return;
  if (desktopFiles?.get(file)?.phase === 'failed' &&
    !window.confirm('Excluir ' + file.name + ' da Packing List? Os materiais desta folha ficarão de fora.')) return;
  state.guides.splice(index, 1);
  trial?.reset();
  renderGuides();
  logistics?.render();
  if (!document.querySelector('dialog[open]')) {
    const row = ui['file-list'].children[Math.min(index, state.guides.length - 1)];
    (row?.querySelector('.remove-button') ?? ui.guides).focus();
  }
}

small.addEventListener('change', () => {
  ++previewRequest;
  guidePreview?.close();
  if (state.guides.length) renderGuides();
});
function closeCamera(newList = false) {
  openingCamera?.close();
  openingCamera = null;
  if (newList) camera?.newList();
  else camera?.reset();
}
let desktopDate = '';
if (extractionWorkerUrl) {
  ui['analysis-actions'].hidden = false;
  try {
    extractionClient = createExtractionClient(extractionWorkerUrl);
    ui['guides-processing-note'].textContent =
      'Ao selecionar Analisar guias, os ficheiros são enviados para tratamento. Também pode introduzir os materiais manualmente.';
  } catch (error) {
    setMessage(ui['analysis-status'], error.message);
  }
}
const recipient = 'mralo@granitrans.pt';
const demoMaterials = [
  { destination: 'Paris', quantity: '12', unit: 'un', description: 'Bancadas Série Alpha 2 cm, polido', notes: 'stock' },
  { destination: 'Paris', quantity: '4', unit: 'un', description: 'Tampos Série Alpha 3 cm, acetinado', notes: 'Cliente DEMO-01' },
  { destination: 'Paris', quantity: '2', unit: 'un', description: 'Encostos Série Alpha 2 cm', notes: 'encosto' },
  { destination: 'Thionville', quantity: '6', unit: 'un', description: 'Bancadas Série Beta 3 cm, polido', notes: 'stock' },
  { destination: 'Thionville', quantity: '1', unit: 'un', description: 'Tampo de ilha Série Beta 3 cm', notes: 'Referência DEMO-02' },
  { destination: 'Valence', quantity: '5', unit: 'un', description: 'Bancadas Série Gama 2 cm, polido', notes: 'stock' },
  { destination: 'Valence', quantity: '3', unit: 'un', description: 'Tampos Série Gama 3 cm, acetinado', notes: 'Cliente DEMO-03' },
];

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  svg.classList.add('icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', './assets/app-icons.svg#' + name);
  svg.append(use);
  return svg;
}

function action(className, label, iconName) {
  const button = element('button', className);
  button.type = 'button';
  if (iconName) button.append(icon(iconName));
  button.append(label);
  return button;
}

function setMessage(node, message) {
  node.textContent = message;
  node.hidden = !message;
}

function documentData() {
  return {
    date: ui.date.value,
    introduction: ui.introduction.value,
    route: state.route,
    materials: state.materials,
    demo: state.demo,
  };
}

function canLoadDemo() {
  return !state.demo && !state.analyzing && !state.review && !state.failedAnalysis
    && !state.extractedEditsPending
    && !state.route.length && !state.customDestinations.length
    && !state.guides.length && !state.materials.length && !ui['custom-name'].value
    && ui.date.value === emptyDate && ui.introduction.value === DEFAULT_INTRODUCTION;
}

function renderDemoControls() {
  ui['demo-warning'].hidden = !state.demo;
  ui['clear-demo'].hidden = !state.demo;
  ui['load-demo'].hidden = !canLoadDemo();
}

function renderRoute() {
  for (const button of document.querySelectorAll('[data-destination]')) {
    button.setAttribute('aria-pressed', String(state.route.includes(button.dataset.destination)));
  }
  ui['route-text'].textContent = state.route.join(' → ');
  ui['route-summary'].hidden = !state.route.length;
  ui['review-destinations'].replaceChildren(...state.route.map((destination) => {
    const option = element('option');
    option.value = destination;
    return option;
  }));
}

function changeRoute(destination) {
  state.route = toggleDestination(state.route, destination);
  renderRoute();
  renderMaterials();
  renderReviewSummary();
  refreshDocument();
}

function addDestination(event) {
  event.preventDefault();
  const input = ui['custom-name'];
  let name;
  try {
    if (phone && small.matches && (warehouse(input.value) ||
      /^(?:lyon\s+valence|valence\s+lyon)$/iu.test(input.value.trim()))) {
      throw new Error('Escolhe o armazém francês na lista. Lyon corresponde a Valence.');
    }
    name = addCustomDestination([...DEFAULT_DESTINATIONS, ...state.customDestinations], input.value);
  } catch (error) {
    setMessage(ui['custom-error'], error.message);
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    return;
  }
  if (phone && small.matches && state.customDestinations.length) {
    state.route = state.route.filter(stop => !state.customDestinations.includes(stop));
    state.customDestinations = [];
    ui['custom-list'].replaceChildren();
  }
  state.customDestinations.push(name);
  const button = action('destination-btn', name);
  button.dataset.destination = name;
  button.addEventListener('click', () => changeRoute(name));
  const item = element('li');
  item.append(button);
  ui['custom-list'].append(item);
  ui['custom-list'].hidden = false;
  input.value = '';
  if (phone && small.matches) {
    ui['custom-destination'].hidden = true;
    ui['custom-toggle'].setAttribute('aria-expanded','false');
  }
  changeRoute(name);
  if (!ui['custom-destination'].hidden) input.focus();
  else button.focus();
}

function renderGuides() {
  const list = ui['file-list'];
  list.hidden = !state.guides.length;
  list.replaceChildren(...state.guides.map((file) => {
    const item = element('li');
    item.append(icon('file-earmark-text'));
    if (small.matches && !phone) {
      item.append(element('span', 'file-name', file.name));
    } else if (small.matches) {
      const view = action('file-name', file.name, 'guide-eye');
      view.setAttribute('aria-label', 'Pré-visualizar ' + file.name);
      view.onclick = () => previewGuide(file, view);
      item.append(view);
    } else {
      const name = action('file-name', file.name);
      const eye = action('view-guide', '', 'guide-eye');
      eye.setAttribute('aria-label', 'Pré-visualizar ' + file.name);
      for (const control of [name, eye]) {
        control.title = 'Pré-visualizar ' + file.name;
        control.setAttribute('aria-haspopup', 'dialog');
        control.addEventListener('click', () => previewGuide(file, control));
      }
      item.append(name, eye);
      desktopFiles?.decorate(item, file);
    }
    const remove = action('remove-button', '', 'x-lg');
    remove.setAttribute('aria-label', 'Remover ' + file.name);
    remove.addEventListener('click', () => removeGuide(file));
    item.append(remove);
    return item;
  }));
  renderDemoControls();
  analysisControls();
}

function attachGuides(files) {
  if (reviewing) return;
  const { accepted, errors } = collectGuides(files);
  if (accepted.length) trial?.reset();
  state.guides.push(...accepted);
  setMessage(ui['file-error'], errors.join('\n'));
  renderGuides();
  logistics?.render();
}

const materialFields = [
  { name: 'quantity', label: 'Quantidade', inputMode: 'decimal', maxLength: 20 },
  { name: 'unit', label: 'Unidade', list: 'units', maxLength: 30 },
  { name: 'description', label: 'Descrição', placeholder: 'Designação, espessura, acabamento, referências' },
  { name: 'notes', label: 'Observações', placeholder: 'Stock, encosto, cliente…' },
];

function materialRow(material, destinationMaterials, totals) {
  const row = element('div', 'material-row');
  for (const field of materialFields) {
    const label = element('label', 'material-cell material-' + field.name);
    const name = element('span', 'label-text', field.label);
    const input = element('input');
    input.type = 'text';
    input.value = material[field.name];
    if (field.inputMode) input.inputMode = field.inputMode;
    if (field.list) input.setAttribute('list', field.list);
    if (field.maxLength) input.maxLength = field.maxLength;
    if (field.placeholder) input.placeholder = field.placeholder;
    input.addEventListener('input', () => {
      material[field.name] = input.value;
      if (material.documentId) state.extractedEditsPending = true;
      renderTotals(totals, destinationMaterials);
      refreshDocument();
    });
    label.append(name, input);
    row.append(label);
  }
  const index = state.materials.indexOf(material);
  const remove = action('remove-button', '', 'trash3');
  remove.setAttribute('aria-label', `Remover material ${index + 1} de ${material.destination}`);
  remove.addEventListener('click', () => {
    if (material.documentId) state.extractedEditsPending = true;
    state.materials.splice(index, 1);
    renderMaterials();
    refreshDocument();
    const group = Array.from(ui['material-groups'].children).find((node) => node.dataset.group === material.destination);
    (group?.querySelector('.add-button') ?? group?.querySelector('.remove-button') ?? ui.materials).focus();
  });
  row.append(remove);
  if (material.documentName && material.page) {
    row.append(element('small', 'material-source', `${material.documentName} · pág. ${material.page}`));
  }
  return row;
}

function renderTotals(node, materials) {
  const totals = materialTotals(materials);
  node.textContent = totals.length ? 'Total: ' + totals.map(({ quantity, unit }) => `${quantity} ${unit}`).join(' · ') : '';
}

function renderMaterials(materialToFocus = null) {
  let focusedInput;
  const destinations = new Set([...state.route, ...state.materials.map(({ destination }) => destination)]);
  const list = ui['material-groups'];
  ui['materials-empty'].hidden = destinations.size > 0;
  list.replaceChildren();
  for (const destination of destinations) {
    const materials = state.materials.filter((material) => material.destination === destination);
    const group = element('section', 'material-group');
    group.dataset.group = destination;
    const heading = element('h3', 'group-heading');
    const count = materials.length;
    heading.append(element('span', 'group-name', destination), element('span', 'item-count', count === 1 ? '1 linha' : `${count} linhas`));
    group.append(heading);
    const active = state.route.includes(destination);
    if (!active) {
      group.append(element('p', 'field-error', 'Destino fora da rota. Selecione-o novamente ou remova os seus materiais.'));
    }

    const totals = element('span', 'group-totals');
    renderTotals(totals, materials);
    for (const material of materials) {
      const row = materialRow(material, materials, totals);
      group.append(row);
      if (material === materialToFocus) focusedInput = row.querySelector('input');
    }
    const footer = element('div', 'group-footer');
    if (active) {
      const add = action('add-button outline', 'Adicionar material', 'plus-lg');
      add.setAttribute('aria-label', 'Adicionar material: ' + destination);
      add.addEventListener('click', () => {
        const material = { destination, quantity: '', unit: 'un', description: '', notes: '' };
        state.materials.push(material);
        renderMaterials(material);
        refreshDocument();
      });
      footer.append(add);
    }
    footer.append(totals);
    group.append(footer);
    list.append(group);
  }
  focusedInput?.focus();
}

function approvalControls() {
  const reviewPending = state.analyzing || state.review || state.failedAnalysis || state.extractedEditsPending;
  const approved = state.demo || reviewPending ? null : state.approved;
  const canShare = approved && supportsFileShare(approved.file);
  ui['preview-status'].textContent = state.demo ? 'Demonstração' : approved ? 'Aprovado' : 'Em tempo real';
  ui['preview-status'].classList.toggle('is-approved', Boolean(approved));
  ui.approve.disabled = state.demo || Boolean(reviewPending || approved);
  ui.download.disabled = !approved;
  ui.share.disabled = !approved;
  ui['share-label'].textContent = canShare ? 'Partilhar TXT' : 'Partilhar por email';
  ui['email-link'].hidden = !approved || !canShare;
  if (approved) ui['email-link'].href = approved.email;
  else ui['email-link'].removeAttribute('href');
  ui['confirm-extracted-edits'].hidden = !state.extractedEditsPending;
}

function refreshDocument() {
  logistics?.render();
  state.approved = null;
  ui['txt-preview'].textContent = buildPackingList(documentData());
  ui['validation-errors'].replaceChildren();
  ui['validation-errors'].hidden = true;
  setMessage(ui['share-feedback'], state.demo ? 'A exportação e a partilha estão indisponíveis na demonstração.' : '');
  renderDemoControls();
  approvalControls();
}

function createEmail(date) {
  const dateLabel = date.split('-').reverse().join('/');
  const subject = `Packing List — ${dateLabel}`;
  const body = [
    'Bom dia,',
    '',
    'Segue em anexo a Packing List do carregamento de ' + dateLabel + '.',
    '',
    'Obrigado / Merci',
  ].join('\r\n');
  return `mailto:${recipient}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function approveDocument() {
  if (state.analyzing || state.review || state.failedAnalysis || state.extractedEditsPending) return;
  const data = documentData();
  const errors = validatePackingList(data);
  const list = ui['validation-errors'];
  list.hidden = !errors.length;
  list.replaceChildren(...errors.map((message) => element('li', '', message)));
  if (errors.length) {
    list.focus();
    return;
  }

  const text = buildPackingList(data);
  const file = new File([text], packingListFilename(data.date), { type: 'text/plain' });
  state.approved = { file, email: createEmail(data.date) };
  approvalControls();
  const feedback = supportsFileShare(file)
    ? 'TXT aprovado. No menu de partilha, se escolher email, indique mralo@granitrans.pt.'
    : 'Antes de preparar o email, descarregue o TXT. Poderá ter de o anexar manualmente.';
  setMessage(ui['share-feedback'], feedback);
  ui.download.focus();
}

function downloadDocument() {
  if (state.demo || !state.approved) return;
  const file = state.approved.file;
  const url = URL.createObjectURL(file);
  const link = element('a');
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function supportsFileShare(file) {
  try {
    return Boolean(navigator.share && navigator.canShare?.({ files: [file] }));
  } catch {
    return false;
  }
}

async function shareDocument() {
  const approval = state.approved;
  if (state.demo || !approval) return;
  if (supportsFileShare(approval.file)) {
    try {
      await navigator.share({ files: [approval.file], title: 'Packing List' });
      return;
    } catch (error) {
      if (error.name === 'AbortError' || state.approved !== approval) return;
      setMessage(ui['share-feedback'], 'Não foi possível abrir a partilha. Descarregue o TXT e anexe-o manualmente ao email.');
      ui['email-link'].hidden = false;
      ui['email-link'].focus();
      return;
    }
  }
  setMessage(ui['share-feedback'], 'Se necessário, descarregue o TXT e anexe-o manualmente ao email.');
  ui['email-link'].hidden = false;
  ui['email-link'].click();
}

ui.date.value = emptyDate;
ui.introduction.value = DEFAULT_INTRODUCTION;
ui.date.addEventListener('input', () => {
  if (logistics && !small.matches) desktopDate = ui.date.value;
  refreshDocument();
});
ui.introduction.addEventListener('input', refreshDocument);

for (const button of document.querySelectorAll('[data-destination]')) {
  button.addEventListener('click', () => changeRoute(button.dataset.destination));
}
ui['custom-toggle'].addEventListener('click', () => {
  const form = ui['custom-destination'];
  form.hidden = !form.hidden;
  ui['custom-toggle'].setAttribute('aria-expanded', String(!form.hidden));
  if (!form.hidden) ui['custom-name'].focus();
});
ui['custom-destination'].addEventListener('submit', addDestination);
ui['custom-name'].addEventListener('input', () => {
  setMessage(ui['custom-error'], '');
  ui['custom-name'].removeAttribute('aria-invalid');
  renderDemoControls();
});

for (const input of [ui.guides, ui.camera]) {
  input.addEventListener('change', () => {
    if (phone && small.matches) phone.attach([...input.files]);
    else attachGuides(input.files);
    input.value = '';
  });
}
let pastedCount = 0;
document.addEventListener('paste', (event) => {
  const data = event.clipboardData;
  if (small.matches || event.defaultPrevented || !data || document.querySelector('dialog[open]')) return;
  const editing = event.target.isContentEditable || event.target.closest?.('input:not([type=file]), textarea');
  if (editing && data.types.includes('text/plain')) return;
  const images = clipboardGuides(data, () => ++pastedCount);
  if (!images.length) return;
  event.preventDefault();
  attachGuides(images);
});

const dropTarget = ui['upload-target'];
for (const type of ['dragover', 'drop']) {
  dropTarget.addEventListener(type, (event) => {
    event.preventDefault();
    dropTarget.classList.toggle('drop-active', !small.matches && type === 'dragover');
    if (type === 'drop') attachGuides(event.dataTransfer.files);
  });
}
dropTarget.addEventListener('dragleave', (event) => {
  if (!dropTarget.contains(event.relatedTarget)) dropTarget.classList.remove('drop-active');
});

ui['load-demo'].addEventListener('click', () => {
  if (!canLoadDemo()) return;
  state.demo = true;
  state.route = [...DEFAULT_DESTINATIONS];
  state.materials = demoMaterials.map((material) => ({ ...material }));
  renderRoute();
  renderMaterials();
  analysisControls();
  refreshDocument();
  ui['clear-demo'].focus();
});
ui['clear-demo'].addEventListener('click', () => {
  if (!state.demo || !window.confirm(
    'Limpar a demonstração e começar uma expedição vazia? As alterações e os ficheiros desta demonstração serão eliminados.',
  )) return;

  emptyDate = localDateValue();
  resetShipment(emptyDate);
  ui['load-demo'].focus();
});

function resetShipment(date) {
  trial?.reset();
  ++previewRequest;
  guidePreview?.close();
  closeCamera(true);
  state.demo = false;
  state.route = [];
  state.customDestinations = [];
  state.guides = [];
  state.materials = [];
  ui.date.value = date;
  ui.introduction.value = DEFAULT_INTRODUCTION;
  ui['custom-name'].value = '';
  ui['custom-name'].removeAttribute('aria-invalid');
  ui['custom-destination'].hidden = true;
  ui['custom-toggle'].setAttribute('aria-expanded', 'false');
  ui['custom-list'].replaceChildren();
  ui['custom-list'].hidden = true;
  setMessage(ui['custom-error'], '');
  setMessage(ui['file-error'], '');
  renderRoute();
  renderGuides();
  renderMaterials();
  refreshDocument();
}

const reviewFields = [
  ['quantity', 'Quantidade'], ['unit', 'Unidade'], ['description', 'Descrição'],
  ['commercialName', 'Designação comercial'], ['thickness', 'Espessura'],
  ['finish', 'Acabamento'], ['reference', 'Referência'], ['client', 'Cliente'],
  ['destination', 'Destino final'], ['unloadingLocation', 'Local de descarga'], ['notes', 'Observações'],
];

function analysisControls() {
  guidePreview?.sync();
  ui['remote-camera'].disabled = reviewing || state.analyzing || state.demo || Boolean(openingCamera);
  catalog?.updateControls();
  ui['new-packing-list'].disabled = state.analyzing;
  ui['analyze-guides'].disabled = reviewing || !extractionClient || state.demo || phone?.preparing || receivingPhoto
    || (extractionConfig.cameraTrial && (small.matches || !extractionConfig.analysisEnabled))
    || !state.guides.length || state.analyzing || Boolean(state.review && !state.failedAnalysis);
  ui['continue-manual'].hidden = !state.failedAnalysis || state.analyzing;
  ui['discard-review'].disabled = state.analyzing;
  renderReviewSummary();
}

function renderReviewSummary() {
  if (!state.review) return;
  const blockers = reviewIssues(state.review, state.route);
  const list = ui['review-issues'];
  list.replaceChildren(...blockers.map((issue) => {
    const item = element('li');
    const source = [issue.documentName, issue.page ? `pág. ${issue.page}` : ''].filter(Boolean).join(' · ');
    item.append(element('span', 'file-name', [source, issue.message, issue.detail].filter(Boolean).join(' — ')));
    if (issue.resolvable) {
      const accept = action('outline', 'Conferido na guia');
      accept.addEventListener('click', () => {
        resolveReviewIssue(state.review, issue);
        renderReviewSummary();
      });
      item.append(accept);
    }
    return item;
  }));
  const totals = reviewTotals(state.review);
  const quantities = (items) => items.map(({ quantity, unit }) => `${quantity} ${unit}`).join(' · ');
  const lines = [];
  const byDocument = new Map();
  for (const row of activeReviewRows(state.review)) {
    if (!byDocument.has(row.documentId)) byDocument.set(row.documentId, new Map());
    const pages = byDocument.get(row.documentId);
    if (!pages.has(row.page)) pages.set(row.page, []);
    pages.get(row.page).push(row);
  }
  for (const [id, pages] of byDocument) {
    const rows = [...pages.values()].flat();
    const label = rows[0].documentName ?? id;
    lines.push(element('p', '', `${label} · total calculado: ${quantities(materialTotals(rows)) || 'por conferir'}`));
    for (const [page, pageRows] of pages) {
      lines.push(element('p', '', `${label} · pág. ${page}: ${quantities(materialTotals(pageRows)) || 'por conferir'}`));
    }
  }
  for (const { destination, totals: units } of totals.byDestination) {
    lines.push(element('p', '', `${destination}: ${quantities(units)}`));
  }
  for (const total of totals.declared) {
    const where = [total.documentName, total.page ? `pág. ${total.page}` : '', total.destination].filter(Boolean).join(' · ');
    lines.push(element('p', '', `${where} · guia: ${total.quantity ?? '?'} ${total.unit ?? ''} · calculado: ${total.calculated ?? '?'}`));
  }
  ui['review-totals'].replaceChildren(...lines);
  ui['apply-review'].disabled = state.analyzing || state.failedAnalysis
    || blockers.length > 0 || !activeReviewRows(state.review).length;
}

function renderReview() {
  ui['extraction-review'].hidden = !state.review;
  const list = ui['review-rows'];
  const openRows = new Set(Array.from(list.querySelectorAll('details[open]'), (row) => row.dataset.reviewRow));
  list.replaceChildren();
  if (!state.review) return;

  for (const document of state.review.documents) {
    const group = element('section', 'material-group');
    group.append(element('h4', 'group-heading', document.name));
    const exclude = action('outline', document.excluded ? 'Repor guia na revisão' : 'Excluir guia da revisão');
    exclude.addEventListener('click', () => {
      excludeReviewDocument(state.review, document.key, !document.excluded);
      renderReview();
    });
    group.append(exclude);
    if (!document.excluded) {
      const rows = state.review.rows.filter((row) => row.documentKey === document.key);
      for (const row of rows) {
        const details = element('details', 'review-detail');
        details.dataset.reviewRow = row.id;
        details.open = openRows.has(row.id);
        const summary = element('summary', '', `Pág. ${row.page} · ${row.description || row.commercialName || 'Material por rever'}`);
        details.append(summary);
        const toggle = action('outline', row.excluded ? 'Repor linha' : 'Excluir linha');
        toggle.addEventListener('click', () => {
          excludeReviewRow(state.review, row.id, !row.excluded);
          renderReview();
        });
        details.append(toggle);
        if (!row.excluded) {
          if (row.destinationHint && row.destinationHint !== row.destination) {
            details.append(element('p', 'helper-text', `Destino lido na guia: ${row.destinationHint}`));
          }
          const grid = element('div', 'review-fields');
          for (const [key, labelText] of reviewFields) {
            const label = element('label', 'material-cell', labelText);
            const input = element('input');
            input.value = row[key] ?? '';
            if (key === 'quantity') input.inputMode = 'decimal';
            if (key === 'unit') input.setAttribute('list', 'units');
            if (key === 'destination') input.setAttribute('list', 'review-destinations');
            input.addEventListener('input', () => {
              row[key] = input.value;
              summary.textContent = `Pág. ${row.page} · ${row.description || row.commercialName || 'Material por rever'}`;
              renderReviewSummary();
            });
            label.append(input);
            grid.append(label);
          }
          details.append(grid);
        }
        group.append(details);
      }
    }
    list.append(group);
  }
  renderReviewSummary();
}

function finishAnalysis(message) {
  state.review = null;
  state.failedAnalysis = false;
  renderReview();
  renderMaterials();
  refreshDocument();
  analysisControls();
  setMessage(ui['analysis-status'], message);
}

const seconds = (ms) => (ms / 1000).toFixed(1).replace('.', ',');

function startAnalysisTimer(started) {
  const display = ui['analysis-time'];
  function update() {
    // Background tabs can skip ticks while Access has focus. Always read the clock.
    const tenths = Math.floor((performance.now() - started) / 100);
    const minutes = String(Math.floor(tenths / 600)).padStart(2, '0');
    const whole = String(Math.floor(tenths / 10) % 60).padStart(2, '0');
    display.textContent = `${minutes}:${whole},${tenths % 10}`;
  }
  ui['analysis-timer'].hidden = false;
  update();
  const interval = setInterval(update, 100);
  document.addEventListener('visibilitychange', update);
  return () => {
    const total = performance.now() - started;
    clearInterval(interval);
    document.removeEventListener('visibilitychange', update);
    display.textContent = seconds(total) + ' s';
    return total;
  };
}

ui['analyze-guides'].addEventListener('click', event => analyze(event));

async function fileId(file) {
  if (file.size > 10 * 1024 * 1024) throw new Error('Cada guia pode ter até 10 MiB.');
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function analyze(event) {
  const started = performance.now();
  if (reviewing || !extractionClient || state.demo || state.analyzing || receivingPhoto
    || (state.review && !state.failedAnalysis) || !state.guides.length) return;
  const desktop = Boolean(logistics) && !small.matches;
  if (phone?.preparing || (phone && small.matches && !phone.canAnalyze())) return;
  if ((desktop || phone) && (!event.isTrusted || event.currentTarget !== ui['analyze-guides'])) return;
  const files = state.guides.filter(file => {
    const entry = desktopFiles?.get(file);
    return !['failed', 'manual'].includes(entry?.phase)
      || (desktop && entry.phase === 'failed' && entry.retryable);
  });
  if (!files.length) {
    setMessage(ui['analysis-status'], 'Confira os ficheiros com falha. Não foi feito outro pedido.');
    return;
  }
  if (extractionConfig.cameraTrial) {
    if (!event.isTrusted || !extractionConfig.analysisEnabled || small.matches) return;
    if (secureTrial && (!trial || !desktop || event.currentTarget !== ui['analyze-guides'])) return;
    if (extractionConfig.lowTrial && (!secureTrial || !trial.accepts(files) || catalog?.articles?.size !== 10375)) {
      setMessage(ui['analysis-status'], 'Confirme o catálogo local de 10 375 artigos, os três originais e a autorização do ensaio 4.');
      return;
    }
    if (files.length > 3) {
      setMessage(ui['analysis-status'], 'O ensaio permite até três guias. Retire os anexos a mais antes de analisar.');
      return;
    }
    if (secureTrial && files.some(file => !/^image\/(?:jpe?g|png)$/u.test(file.type))) {
      setMessage(ui['analysis-status'], 'Este ensaio só aceita fotografias JPEG ou PNG. Retire os restantes anexos.');
      return;
    }
  }
  if (!logistics && files.length > 5) {
    setMessage(ui['analysis-status'], 'Selecione até cinco guias por análise.');
    return;
  }
  closeCamera();
  state.analyzing = true;
  state.failedAnalysis = false;
  const stopTimer = (desktop || phone) && startAnalysisTimer(started);
  const { trialRound, timing } = trial?.begin(files, started) ?? {};
  const selected = (file) => state.guides.includes(file);
  const counts = { completed: 0, failed: 0, reused: 0, durations: [],
    photos: files.every(file => file.type.startsWith('image/')) };
  const timings = [];
  const upstreamMs = [];
  const phases = { preparationMs: 0, catalogMs: 0, groupingMs: 0, displayMs: 0 };
  let loginMs = 0;
  let refreshMs = 0;
  let token;
  let status = '';
  try {
    if (desktop) {
      for (const file of files) if (!logistics.status(file)) desktopFiles.put([file], { phase: 'queued' });
      renderGuides();
    }
    refreshDocument();
    analysisControls();
    setMessage(ui['analysis-status'], 'A analisar as guias selecionadas…');
    const loginStart = performance.now();
    try {
      token = await extractionClient.login({ desktop, trialRound });
    } finally {
      loginMs = performance.now() - loginStart;
    }
    if (desktop) {
      const start = performance.now();
      await catalog?.refresh();
      refreshMs = performance.now() - start;
      phases.catalogMs += refreshMs;
    }
    if (extractionConfig.lowTrial && catalog?.articles?.size !== 10375) {
      throw Error('Confirme o catálogo local. Nenhuma fotografia enviada.');
    }
    const ready = new Map();
    const preparing = performance.now();
    const failures = new Map();
    const existing = new Set(state.review?.documents.map(({ id }) => id));
    let skipped = false;
    // Hash in selection order. Identical attachments share one attempt, even
    // when the first reply is still in flight or an earlier request failed.
    const groups = new Map();
    for (const file of files) {
      if (!selected(file)) continue;
      let id;
      try {
        if (timing) await timing.validate(file);
        const hashing = timing && performance.now();
        id = await fileId(file);
        if (extractionConfig.lowTrial && !await trial.matches(file, id)) {
          throw Error('A impressão digital não corresponde ao original autorizado.');
        }
        timing?.prepare(file, performance.now() - hashing, groups.has(id));
        // No attachment captured before authentication is sent once it has been removed.
        if (!selected(file)) continue;
        if (state.importedGuides.has(id) || existing.has(id)) {
          skipped = true;
          continue;
        }
        if (groups.has(id)) skipped = true;
        else groups.set(id, []);
        groups.get(id).push(file);
      } catch (error) {
        const diagnostic = {code:'invalid_image',phase:'read',attempt:'not_sent'};
        timing?.failed(file, diagnostic);
        failures.set(file, { files: [file], message: error.message });
        if (desktop) desktopFiles.put([file], { phase:'failed', message:error.message, diagnostic });
      }
    }
    if (extractionConfig.lowTrial && groups.size !== 3) {
      throw Error('Lote incompleto ou diferente dos originais. Nenhuma fotografia enviada.');
    }
    const queue = [...groups];
    phases.preparationMs = performance.now() - preparing;
    // Keep original queue indices for diagnostics and ordering. A cached result
    // must not enter this run's progress, throughput or number of successes.
    const reused = new Set(queue.filter(([id]) => state.completedGuides.has(id)).map(([id]) => id));
    let cursor = 0;
    let total = queue.length - reused.size + failures.size;
    let done = failures.size;
    function progress() {
      if (!desktop || !total) return;
      const noun = counts.photos ? (total === 1 ? 'fotografia' : 'fotografias') : (total === 1 ? 'ficheiro' : 'ficheiros');
      setMessage(ui['analysis-status'], `A analisar · ${done} de ${total} ${noun}` +
        (failures.size ? ' · ' + failures.size + (failures.size === 1 ? ' falha' : ' falhas') : ''));
    }
    async function processGroup(index) {
      const [id, copies] = queue[index];
      const file = copies.find(selected);
      if (!file) return;
      const entry = desktop && desktopFiles.put(copies, {id, phase:'active', retryable:false});
      if (desktop) renderGuides();
      try {
        let document = state.completedGuides.get(id);
        if (!document) {
          // New lists discard the document, but identical bytes must not incur another charge.
          const previous = state.guideAttempts.get(id);
          if (previous?.completedAt !== undefined) {
            if (Date.now() - previous.completedAt < safeRetryWindow) {
              if (!desktop && phone) throw new Error('Esta guia já foi analisada nas últimas 24 horas. Remove a cópia e consulta a lista anterior.');
              throw new Error('Esta guia já foi analisada nas últimas 24 horas. Consulte o PDF guardado ou remova a guia e confira-a manualmente para evitar nova cobrança.');
            }
            state.guideAttempts.delete(id);
          }
          const attempt = state.guideAttempts.get(id) ?? { id: crypto.randomUUID(), startedAt: Date.now() };
          if (attempt.unavailable) throw new Error(attempt.unavailable);
          if (Date.now() - attempt.startedAt >= safeRetryWindow) {
            throw new Error('Não foi possível confirmar a tentativa anterior. Confira esta guia manualmente.');
          }
          state.guideAttempts.set(id, attempt);
          const sent = performance.now();
          const qr = desktop && extractionConfig.localGuideQR
            ? import('./guide-qr.mjs').then(async mod => ({mod,numbers:await mod.scanGuide(file)})).catch(()=>null)
            : null;
          timing?.sent();
          try {
            document = await extractionClient.extract(file, token, attempt.id, ms => { upstreamMs[index] = ms; },
              diagnostic => { if (entry) entry.diagnostic = diagnostic; });
          } finally {
            timings[index] = Math.round(performance.now() - sent);
            timing?.received(file, timings[index], entry?.diagnostic);
          }
          if (document?.id !== id) throw new Error('A resposta não corresponde à guia selecionada.');
          if (qr) {
            const result = await qr;
            if (result) document = result.mod.reconcileQR(document,result.numbers);
          }
          state.completedGuides.set(id, document);
          if (desktop && copies.some(selected)) counts.durations.push(timings[index]);
          // A narrow window can later switch to desktop and discard the cached result.
          if (logistics) state.guideAttempts.set(id, { completedAt: Date.now() });
          else state.guideAttempts.delete(id);
        }
        ready.set(id, { document, files: copies, ...(timing && {file}) });
        if (entry) entry.phase = document.manual ? 'manual' : 'completed';
      } catch (error) {
        const attempt = state.guideAttempts.get(id);
        if (entry) {
          const diagnostic = error.diagnostic ?? attempt?.diagnostic ?? { code:'unavailable', phase:'guard', attempt:'blocked' };
          timing?.failed(file, diagnostic);
          const retryable = diagnostic.attempt === 'not_sent' && !attempt?.unavailable;
          const message = diagnostic.attempt === 'unknown'
            ? 'Leitura não confirmada. A faturação é incerta. Confira a fotografia manualmente.' : error.message;
          if (attempt && !retryable && !attempt.completedAt) Object.assign(attempt, { unavailable:message, diagnostic });
          Object.assign(entry, { phase:'failed', diagnostic, message, retryable });
        } else {
          if (attempt && error?.alreadyAccepted) attempt.unavailable = error.message;
          if (attempt && phone && error.diagnostic?.code === 'invalid_extraction') {
            error.message = 'Resposta inválida. A leitura pode ter sido cobrada. Remove o ficheiro e confere a guia manualmente.';
            attempt.unavailable = error.message;
          } else if (attempt && error?.canStartNewAttempt) state.guideAttempts.delete(id);
        }
        failures.set(id, {
          files: copies,
          message: error instanceof Error ? error.message : 'Não foi possível analisar a guia.',
        });
      }
    }
    async function consume() {
      while (cursor < queue.length) {
        const index = cursor++;
        const [id] = queue[index];
        await processGroup(index);
        if (desktop) {
          const result = ready.get(id);
          // A presentation error must not turn a paid, cached extraction into a failed request.
          if (result) {
            const before = timing && { ...phases };
            let rendered = false;
            try {
              logistics.receive([result], phases);
              rendered = true;
            }
            catch { status = 'Leitura guardada. Não foi possível preparar a apresentação.'; }
            timing?.presented(result.file, result.document, reused.has(id), before, phases, rendered && result.files.some(selected));
          }
          renderGuides();
        }
        if (!reused.has(id)) {
          if (ready.has(id) || failures.has(id)) done++;
          else total--; // Removed from the queue before it was sent.
          progress();
        }
      }
    }
    progress();
    await Promise.all(Array.from({ length: Math.min(queue.length, desktop ? 3 : 1) }, consume));
    const ordered = queue.map(([id]) => ready.get(id)).filter(Boolean);
    const documents = ordered.filter(({ files }) => files.some(selected)).map(({ document }) => document);
    const pending = [...failures.values()].filter(({ files }) => files.some(selected));
    state.failedAnalysis = pending.length > 0;
    if (logistics) {
      if (!desktop) {
        const before = performance.now();
        logistics.receive(ordered);
        phases.displayMs = performance.now() - before;
      }
    } else if (documents.length) {
      const firstReview = !state.review;
      if (firstReview) state.review = prepareReview({ documents }, state.route);
      else appendReviewDocuments(state.review, documents, state.route);
      renderReview();
      if (firstReview) ui.materials.focus();
    }
    if (desktop) {
      counts.reused = documents.filter(({ id }) => reused.has(id)).length;
      counts.completed = documents.length - counts.reused;
      counts.failed = pending.length;
    } else {
      status = logistics && documents.length ? 'Guias analisadas. Confira a Packing List.' : state.review ? 'Guias analisadas. Confira os materiais antes da aprovação.' : 'Nenhuma guia nova para analisar.';
    }
    if (desktop && pending.length) {
      // Errors are already next to their files. Retain the cooling-off notice.
      status = pending.find(item => item.message.includes('24 horas'))?.message ?? '';
    } else if (pending.length === 1 && !state.review) {
      status = pending[0].message;
    } else if (pending.length) {
      const detail = pending.map(({ files, message }) => `${files.find(selected).name}: ${message}`).join(' ');
      status = desktop ? detail : `Guias por concluir: ${pending.length}. ${detail}`;
    }
    if (skipped) {
      const note = desktop ? 'As cópias idênticas foram ignoradas.'
        : 'As cópias idênticas e as guias já importadas foram ignoradas.';
      status = (status + ' ' + note).trim();
    }
  } catch (error) {
    state.failedAnalysis = files.some(selected);
    status = error instanceof Error ? error.message : 'Não foi possível analisar as guias.';
    if (desktop && !token) {
      // Authentication can fail before the normal fingerprint pass. Keep even
      // these manual corrections tied to the bytes, including renamed copies.
      const byId = new Map();
      for (const file of files.filter(selected)) {
        if (logistics.status(file)) continue;
        const id = await fileId(file).catch(() => undefined);
        const key = id ?? file;
        if (!byId.has(key)) byId.set(key, []);
        byId.get(key).push(file);
      }
      for (const [key, copies] of byId) {
        const id = typeof key === 'string' ? key : undefined;
        const cached = state.completedGuides.get(id);
        if (cached) {
          desktopFiles.put(copies, { id, phase:cached.manual ? 'manual' : 'completed' });
          logistics.receive([{document:cached,files:copies}]);
          counts.reused++;
          continue;
        }
        const previous = state.guideAttempts.get(id);
        const diagnostic = previous?.diagnostic ?? (timing && error.diagnostic)
          ?? {code:'authentication', phase:'auth', attempt:'not_sent', durationMs:Math.round(loginMs)};
        timing?.failed(copies[0], diagnostic);
        desktopFiles.put(copies, {id, phase:'failed', message:previous?.unavailable ?? status,
          retryable:Boolean(id && !previous?.unavailable && !previous?.completedAt), diagnostic});
        counts.failed++;
      }
    }
  } finally {
    state.analyzing = false;
    try {
      if (desktop && token) extractionClient.finish(token, () => {
        if (!files.some(selected)) return;
        const message = ui['analysis-status'];
        setMessage(message, message.textContent + ' Pode fechar a janela de autenticação.');
      });
      refreshDocument();
      if (desktop) renderGuides();
      analysisControls();
    } finally {
      if (desktop) {
        const total = stopTimer();
        if (timing) trial.done(timing.finish(total, loginMs, refreshMs), trialRound);
        counts.official = desktopFiles.official();
        status = files.some(selected) ? batchSummary(counts, status) : 'Análise cancelada. As guias foram removidas.';
        // Numeric diagnostics only, in memory for this page. No content or identifiers.
        performance.clearMeasures('granitrans-analysis');
        for (const key of Object.keys(phases)) phases[key] = Math.round(phases[key] * 10) / 10;
        performance.measure('granitrans-analysis', { start: started, duration: total,
          detail: { loginMs: Math.round(loginMs), requestMs: timings, upstreamMs,
            completedRequestMs:counts.durations, ...phases } });
      }
      if (!desktop && phone) {
        phone.finish();
        const total = stopTimer();
        performance.clearMeasures('granitrans-mobile');
        performance.measure('granitrans-mobile', {start: started, duration: total,
          detail: {loginMs, requestMs: timings, upstreamMs, ...phases, imageMs: phone.imageMs}});
        phone.elapsed(ui['analysis-time'].textContent);
      }
      setMessage(ui['analysis-status'], status);
    }
  }
}

ui['apply-review'].addEventListener('click', () => {
  if (state.analyzing || state.failedAnalysis || !state.review || reviewIssues(state.review, state.route).length) return;
  const materials = reviewMaterials(state.review, state.route);
  if (!materials.length) return;
  const fingerprint = (material) => JSON.stringify([
    material.destination, materialTotals([material])[0], material.description.trim(), material.notes?.trim() ?? '',
  ]);
  const existing = new Set(state.materials.map(fingerprint));
  if (materials.some((material) => existing.has(fingerprint(material))) && !window.confirm(
    'Já existem linhas iguais na expedição. Confirma que estas linhas correspondem a materiais distintos?',
  )) return;
  for (const row of activeReviewRows(state.review)) {
    state.importedGuides.add(row.documentId);
    state.completedGuides.delete(row.documentId);
  }
  state.materials.push(...materials);
  finishAnalysis('Os materiais revistos foram acrescentados à expedição.');
  ui.materials.focus();
});

ui['discard-review'].addEventListener('click', () => {
  if (state.analyzing || !state.review || !window.confirm('Descartar a análise e as correções feitas nesta revisão?')) return;
  for (const { id } of state.review.documents) state.completedGuides.delete(id);
  finishAnalysis('Análise descartada. Confira as guias manualmente antes de aprovar.');
  ui['analyze-guides'].focus();
});

ui['continue-manual'].addEventListener('click', () => {
  if (state.analyzing || !state.failedAnalysis || !window.confirm('Confirmar que vai conferir manualmente as guias sem análise?')) return;
  state.failedAnalysis = false;
  refreshDocument();
  analysisControls();
  setMessage(ui['analysis-status'], 'Conferência manual selecionada para as guias por concluir.');
});

ui['confirm-extracted-edits'].addEventListener('click', () => {
  if (!state.extractedEditsPending || !window.confirm('Confirma que voltou a conferir nas guias os materiais e totais alterados?')) return;
  state.extractedEditsPending = false;
  refreshDocument();
});

ui.approve.addEventListener('click', approveDocument);
ui.download.addEventListener('click', downloadDocument);
ui.share.addEventListener('click', shareDocument);

if (extractionClient && extractionConfig.logisticsEnabled) {
  document.body.classList.add('logistics-mode');
  const newList = ui['new-packing-list'];
  const dialog = ui['new-list-dialog'];
  function startNewList() {
    // Leave the authentication client, request safeguards and persistent settings intact.
    state.failedAnalysis = false;
    phone?.reset();
    state.completedGuides.clear();
    desktopDate = '';
    ui.guides.value = '';
    ui.camera.value = '';
    pastedCount = 0;
    dropTarget.classList.remove('drop-active');
    setMessage(ui['analysis-status'], '');
    ui['analysis-timer'].hidden = true;
    ui['analysis-time'].textContent = '';
    performance.clearMeasures('granitrans-analysis');
    // Rendering with no attachments also clears drafts, approvals and guide corrections.
    resetShipment('');
    if (!small.matches) ui.date.focus();
  }
  newList.hidden = small.matches;
  small.addEventListener('change', () => {
    newList.hidden = small.matches;
    if (extractionConfig.cameraTrial) analysisControls();
    if (small.matches) dialog.close();
  });
  newList.addEventListener('click', () => {
    if (small.matches || state.analyzing || dialog.open) return;
    const hasWork = receivingPhoto || state.guides.length || ui.date.value || ui.date.validity.badInput || desktopDate
      || pastedCount || state.completedGuides.size || state.failedAnalysis || !ui['analysis-status'].hidden
      || !ui['file-error'].hidden || state.route.length || state.customDestinations.length || ui['custom-name'].value;
    if (hasWork) dialog.showModal();
    else startNewList();
  });
  ui['cancel-new-list'].addEventListener('click', () => dialog.close());
  ui['confirm-new-list'].addEventListener('click', () => {
    if (!dialog.open || small.matches || state.analyzing) return;
    dialog.close();
    startNewList();
  });
  ui.date.value = '';
  const container = element('section', 'card logistics-results');
  // Keep the manual-only controls out of the tab order and accessibility tree in both layouts.
  for (const node of [ui.materials, ui['continue-manual'], ui.introduction.closest('.intro-card'),
    ui.approve.closest('.document-actions'), document.querySelector('.mobile-nav')]) node.remove();
  ui.preview.replaceWith(container);
  if (!extractionConfig.cameraTrial) phone = createPhoneFlow(startNewList);
  logistics = createLogisticsUI(container, () => ({
    route: state.route, guides: state.guides, date: ui.date.value, desktopDate, busy: state.analyzing,
    catalog: catalog?.articles, fingerprint:file => desktopFiles?.get(file)?.id,
  }), renderGuides, phone);
  // A retry that never left this browser still requires the main analysis
  // button and a fresh choice of trial round, never an inline retry action.
  desktopFiles = createDesktopFiles({state, logistics, redraw:renderGuides});
  const cameraButton = ui['remote-camera'];
  cameraButton.hidden = small.matches;
  small.addEventListener('change', () => {
    if (small.matches) closeCamera();
    cameraButton.hidden = small.matches;
    analysisControls();
  });
  window.addEventListener('pagehide', () => closeCamera());
  window.addEventListener('pageshow', analysisControls);
  cameraButton.onclick = async () => {
    if (small.matches || state.analyzing || state.demo || openingCamera) return;
    if (!window.RTCPeerConnection || !crypto.subtle || window.top !== window.self) {
      setMessage(ui['file-error'], 'A câmara requer HTTPS e um navegador com WebRTC.');
      return;
    }
    // Reserve the Access window synchronously while the click is still trusted.
    const popup = window.open('about:blank', '_blank', 'popup,width=460,height=560');
    if (!popup) {
      setMessage(ui['file-error'], 'A janela de autenticação não abriu. Verifique a permissão de janelas de pop-up.');
      return;
    }
    openingCamera = popup;
    analysisControls();
    try {
      const {install} = await import('./remote/desktop.mjs');
      if (openingCamera !== popup || popup.closed) return;
      camera ??= install({
        button: cameraButton, small, files: () => state.guides,
        measure: trial?.camera,
        attach: file => attachGuides([file]), busy: () => state.analyzing || state.demo,
        pending(value) { receivingPhoto = value; analysisControls(); },
      });
      camera.start(popup);
    } catch {
      popup.close();
      if (openingCamera === popup) setMessage(ui['file-error'], 'Câmara indisponível. Volte a tentar ou anexe a guia manualmente.');
    } finally {
      if (openingCamera === popup) openingCamera = null;
      analysisControls();
    }
  };
  catalog = createCatalogUI({ small, analyzing: () => state.analyzing, changed: () => {
    logistics.render();
    if (!small.matches) renderGuides();
  } });
  ui['guides-processing-note'].textContent = 'Adicione as guias e selecione Analisar guias.';
  if (extractionConfig.cameraTrial) {
    ui['analysis-actions'].hidden = !extractionConfig.analysisEnabled;
    ui['guides-processing-note'].textContent = extractionConfig.analysisEnabled
      ? 'Ensaio · Até três guias. Só «Analisar guias» envia os anexos para leitura. O catálogo fica neste computador.'
      : 'Ensaio · Câmara, pré-visualização e catálogo local disponíveis. Análise desativada.';
    if (reviewing) prepareTrialReview();
    if (secureTrial) {
      const { trialControls } = await import('./trial-metrics.mjs');
      const note = ui['guides-processing-note'];
      trial = trialControls(note, ui['analysis-status'], small, extractionConfig.lowTrial, () => catalog?.articles);
      note.textContent = extractionConfig.lowTrial
        ? 'Selecione 001.jpeg, 002.jpeg e 003.jpeg. Só «Analisar guias» envia as fotografias. O catálogo fica neste computador.'
        : 'Sem esta autorização, só são aceites fotografias novas. Até três fotografias JPEG ou PNG. Só «Analisar guias» envia os anexos. O catálogo fica neste computador.';
    }
  }
}

// A private review starts from an explicit file selection. Never restore an
// approval, start a camera session or call the extraction service in this view.
function prepareTrialReview() {
  const note = ui['guides-processing-note'];
  note.textContent = 'Conferência local · Selecione os JPEG e os ficheiros JSON da cópia privada. Sem envio para análise.';
  dropTarget.parentElement.hidden = true;
  ui['remote-camera'].hidden = true;
  ui['analyze-guides'].hidden = true;
  const choose = action('secondary', 'Abrir cópia do ensaio');
  const input = element('input');
  input.type = 'file';
  input.accept = '.json,.jpeg,.jpg';
  input.multiple = true;
  input.hidden = true;
  choose.id = 'open-trial-copy';
  ui['file-list'].before(choose, input);
  const update = () => {
    choose.disabled = small.matches || state.analyzing || Boolean(state.guides.length);
    ui['remote-camera'].hidden = true;
  };
  choose.onclick = () => input.click();
  input.onchange = async () => {
    if (!input.files.length || small.matches || state.guides.length || state.analyzing) return;
    state.analyzing = true;
    update();
    analysisControls();
    try {
      const { readTrialReview } = await import('./trial-review.mjs');
      const { entries, durationMs } = await readTrialReview(input.files);
      await catalog?.refresh();
      if (small.matches) throw new Error();
      const completed = [];
      const durations = [];
      for (const {file, id, document, proposal, requestMs, upstreamMs} of entries) {
        state.guides.push(file);
        desktopFiles.put([file], {id, proposal, phase:document ? 'completed' : 'failed',
          message:document ? '' : 'Leitura não confirmada. A tentativa ficou reservada.',
          diagnostic: {durationMs:requestMs, upstreamMs, code:document ? 'completed' : 'ambiguous_request',
            attempt:document ? 'completed' : 'reserved', phase:document ? 'complete' : 'upstream'}});
        if (document) {
          completed.push({document, files:[file]});
          if (qr) {
            const result = await qr;
            if (result) document = result.mod.reconcileQR(document,result.numbers);
          }
          state.completedGuides.set(id, document);
          if (Number.isFinite(requestMs)) durations.push(requestMs);
        }
      }
      logistics.receive(completed);
      ui['analysis-time'].textContent = seconds(durationMs) + ' s';
      ui['analysis-timer'].hidden = false;
      setMessage(ui['file-error'], '');
      setMessage(ui['analysis-status'], 'Ensaio original · ' + batchSummary({completed:completed.length,
        failed:entries.length - completed.length, photos:true, durations, official:desktopFiles.official()}));
      note.textContent = 'Conferência local · Tempos da análise original. Não serão enviados documentos.';
    } catch {
      setMessage(ui['file-error'], 'Não foi possível abrir o ensaio. Confira os originais e os ficheiros de revisão.');
    } finally {
      input.value = '';
      state.analyzing = false;
      logistics.render();
      renderGuides();
      update();
    }
  };
  ui['confirm-new-list'].addEventListener('click', update);
  small.addEventListener('change', update);
  update();
}
renderMaterials();
refreshDocument();
analysisControls();

// Steps are presentation state only. The existing authenticated analysis button
// remains the sole entry point for sending files.
function createPhoneFlow(startNewList) {
  const root = document.querySelector('.workspace');
  const label = element('div','phone-progress');
  label.setAttribute('role','status');
  const version = document.querySelector('.app-version');
  const desktopVersion = version.textContent;
  const title = document.querySelector('.route-section h2');
  const hint = element('p','helper-text','Toca nos armazéns pela ordem de chegada.');
  title.after(hint);
  const review = element('section','phone-review');
  const heading = element('h2');
  const previous = element('details');
  const oldText = element('pre');
  previous.append(element('summary', '', 'Texto anterior à alteração das guias ou da rota'), oldText);
  previous.hidden = true;
  const pendingNotice = element('p','field-error phone-pending');
  ui['analysis-status'].after(pendingNotice);
  const warning = element('p','field-error');
  warning.setAttribute('role','alert');
  const editor = element('textarea');
  editor.setAttribute('aria-label','Packing List em português e francês');
  editor.spellcheck = false;
  const subject = element('p');
  const info = element('p','helper-text');
  const copy = action('outline','Copiar texto');
  const mail = element('a','primary','Abrir email');
  const fresh = action('outline','Novo Packing List');
  const nav = element('div','phone-buttons');
  const next = action('primary','Continuar para as guias →');
  const back = action('outline','Voltar');
  const check = action('outline','Conferir lista');
  const approve = action('primary','Aprovar lista');
  const status = element('p','helper-text');
  status.setAttribute('role','status');
  review.append(heading, warning, subject, editor, previous, info, status);
  root.before(label);
  root.after(review, nav);
  nav.append(back, next, check, approve, mail, copy, fresh);
  const valence = document.querySelector('[data-destination="Valence"]');
  let step = 1, data, signature, locked = true, edited = false;
  function show(value, scroll=true) {
    step = value;
    const active = small.matches;
    const busy = state.analyzing || preparing;
    [ui.guides,ui.camera].forEach((input,i) => {
      input.accept = filesAccept[i] + (active ? ',image/heic,image/heif,.heic,.heif' : '');
      input.disabled = active && busy;
    });
    document.body.classList.toggle('phone-flow', active);
    label.hidden = nav.hidden = hint.hidden = pendingNotice.hidden = !active;
    version.textContent = active ? 'v0.5.0' : desktopVersion;
    if (!active) {
      review.hidden = true;
      mail.removeAttribute('href');
      step = Math.min(step, 3);
      return;
    }
    document.body.dataset.step = String(step);
    label.textContent = 'Passo ' + step + ' de 4';
    label.style.setProperty('--progress', step * 25 + '%');
    title.textContent = 'Ordem de descarga:';
    ui['custom-name'].placeholder = 'Ex. Nantes';
    ui['custom-toggle'].setAttribute('aria-label','Outro destino');
    ui['custom-toggle'].hidden = state.customDestinations.some(stop => state.route.includes(stop));
    valence.textContent = 'Valence / Lyon';
    document.querySelector('#route-summary strong').textContent = 'Rota selecionada';
    for (const button of document.querySelectorAll('[data-destination]')) {
      const index = state.route.indexOf(button.dataset.destination);
      button.dataset.order = index < 0 ? '' : String(index + 1);
    }
    ui['route-text'].textContent = state.route.map(place => place === 'Valence' ? 'Valence / Lyon' : place).join(' → ');
    next.hidden = step !== 1;
    next.disabled = !state.route.length || busy || !ui['custom-destination'].hidden;
    back.hidden = step === 1;
    back.disabled = busy || adjustments.open;
    check.hidden = step !== 2 || !sources.length || busy;
    review.hidden = step < 3;
    heading.textContent = step === 4 ? 'Preparar email' : 'Conferir lista';
    approve.hidden = step !== 3;
    textError.textContent = validateDraft();
    textError.hidden = !textError.textContent;
    adjustments.hidden = step !== 3;
    confirmation.hidden = step !== 3 || !data?.warnings.length;
    approve.disabled = locked || busy || adjustments.open || !!textError.textContent || !editor.value.trim();
    editor.readOnly = step === 4;
    subject.hidden = mail.hidden = copy.hidden = step !== 4;
    fresh.hidden = state.analyzing || !(preparing || state.route.length || state.guides.length ||
      ui.date.value || state.customDestinations.length || ui['custom-name'].value);
    info.textContent = step === 4
      ? 'Confirma o envio na aplicação de email. Se faltar texto, usa «Copiar texto» e cola a lista completa na mensagem.'
      : 'Confere o texto em português e francês antes de aprovar.';
    if (step === 4) {
      subject.textContent = 'Para ' + recipient + '\nAssunto · ' + data.subject;
      const href = mobileEmail(data.subject, editor.value);
      longMail = href.length > 1800;
      mail.href = longMail ? href.split('&body=')[0] : href;
      if (longMail) info.textContent = 'Mensagem extensa. Copia primeiro a lista completa. Ao abrir o email, cola-a no corpo da mensagem antes de enviar.';
    } else {
      copyReady = false;
      mail.removeAttribute('href');
      subject.textContent = '';
    }
    if (scroll) {
      status.textContent = '';
      window.scrollTo(0,0);
    }
  }
  // Originals stay in the extraction cache. Corrections belong to this list only.
  const changes = new Map();
  const adjustments = element('details','phone-adjustments');
  const summary = element('summary','','Corrigir dados das guias');
  const form = element('form');
  const confirmation = element('label','phone-confirm');
  const accepted = element('input');
  accepted.type = 'checkbox';
  confirmation.append(accepted,' Conferi os avisos nas guias e confirmei os valores.');
  const elapsed = element('span','phone-time');
  const textError = element('p','field-error');
  adjustments.append(summary, form);
  warning.before(elapsed);
  warning.after(adjustments, confirmation, textError);
  const filesAccept = [ui.guides,ui.camera].map(input => input.accept);
  let sources = [], pending = false, preparing = false, generation = 0, imageMs = 0;
  let previousKeys = '', copyReady = false, longMail = false;
  function correct() {
    const drafts = sources.map(doc => structuredClone(changes.get(doc.id) ?? doc));
    form.replaceChildren();
    function field(parent, target, key, caption, choices) {
      const label = element('label','',caption);
      const input = element(choices ? 'select' : 'input');
      const raw = target[key] ?? '';
      if (choices) {
        const options = [...new Set(choices)];
        const current = warehouse(raw) || options.find(v => v.toLowerCase() === raw.toLowerCase());
        input.add(new Option(raw && !options.includes(current) ? 'Conferir · ' + raw : 'Selecionar', ''));
        for (const value of options) input.add(new Option(value === 'Valence' ? 'Valence / Lyon' : value,value));
        input.value = options.includes(current) ? current : '';
      } else {
        if (key === 'loadingDate') input.type = 'date';
        if (key === 'quantity') input.inputMode = 'decimal';
        input.value = raw;
      }
      input.oninput = () => { target[key] = input.value.trim(); };
      label.append(input);
      parent.append(label);
    }
    for (const doc of drafts) {
      const panel = element('fieldset');
      panel.append(element('legend','',doc.name));
      field(panel,doc,'loadingWarehouse','Armazém de carga',WAREHOUSES);
      field(panel,doc,'unloadingWarehouse','Descarga física',state.route);
      field(panel,doc,'loadingDate','Data de carregamento');
      const stops = [...state.route, ...WAREHOUSES];
      const addRow = (page,row) => {
        const item = element('details');
        item.append(element('summary','','Pág. ' + page.page + ' · ' + (row.quantity || '?') + ' ' +
          (row.unit || '') + ' ' + (row.description || 'Material por identificar')));
        field(item,row,'quantity','Quantidade');
        field(item,row,'unit','Unidade');
        field(item,row,'description','Designação');
        field(item,row,'destination','Destino final',stops);
        field(item,row,'notes','Observações');
        panel.append(item);
        return item;
      };
      for (const page of doc.pages) for (const row of page.lines) addRow(page,row);
      const add = action('outline','Adicionar material');
      add.onclick = () => {
        if (!doc.pages.length) doc.pages.push({page:1,lines:[],issues:[],totals:[]});
        const page = doc.pages.at(-1);
        const row = {quantity:'',unit:'',description:'',issues:[]};
        page.lines.push(row);
        const item = addRow(page,row);
        item.open = true;
        panel.append(add);
        item.querySelector('input').focus();
      };
      panel.append(add);
      form.append(panel);
    }
    const save = action('outline','Aplicar correções');
    save.type = 'submit';
    form.append(save);
    form.onsubmit = event => {
      event.preventDefault();
      for (const doc of drafts) changes.set(doc.id,doc);
      adjustments.open = false;
      refresh();
      heading.scrollIntoView();
    };
  }
  adjustments.ontoggle = () => {
    if (adjustments.open) correct();
    show(step,false);
  };
  function refresh() {
    const documents = sources.map(doc => changes.get(doc.id) ?? doc);
    data = mobileList(documents, state.route, ui.date.value);
    const key = JSON.stringify([documents.map(d => d.id), data, pending, state.route, ui.date.value]);
    if (key !== signature) {
      accepted.checked = false;
      if (!state.guides.length) {
        oldText.textContent = '';
        previous.hidden = true;
      } else if (edited && editor.value !== data.text && data.text !== previousKeys) {
        oldText.textContent = editor.value;
        previous.hidden = false;
      }
      if (!documents.length || previousKeys !== data.text) {
        edited = false;
        editor.value = data.text;
      }
      previousKeys = data.text;
      signature = key;
      if (step === 4) step = 3;
    }
    const problems = accepted.checked ? mobileList(documents,state.route,ui.date.value,true).errors : data.errors;
    locked = pending || !documents.length || !!problems.length;
    warning.textContent = [...problems, ...(pending ? ['Há guias por analisar. Volta às guias.'] : [])].join('\n');
    pendingNotice.textContent = documents.length ? warning.textContent : '';
    if (step > 2 && !documents.length) step = 2;
    show(step,false);
  }
  accepted.onchange = refresh;
  function validateDraft() {
    if (step !== 3 || !data?.text || locked) return '';
    const text = editor.value;
    const date = data.loadingDate.split('-').reverse().join('/');
    if (!text.includes(date)) return 'Confere a data de carregamento. Para a alterar, corrige a data nas guias e na rota.';
    let index = -1;
    const lines = text.split('\n').map(line => line.trim().toUpperCase());
    for (const place of state.route) {
      const stop = (place === 'Valence' ? 'Valence / Lyon' : place).toUpperCase();
      index = lines.indexOf(stop,index+1);
      if (index < 0 || !lines[index+1]) return 'Mantém cada destino e os materiais pela ordem da rota.';
    }
    return '';
  }
  async function attach(files) {
    if (state.analyzing || preparing || !files.length) return;
    const batch = generation;
    const ready = [], notices = [];
    const start = performance.now();
    preparing = true;
    show(step,false);
    analysisControls();
    setMessage(ui['file-error'],'A preparar as fotografias…');
    try {
      for (const file of files) {
        if (batch !== generation) return;
        if (!/\.(?:heic|heif|jpg|jpeg|png)$/i.test(file.name) && !/^image\/(?:heic|heif)$/i.test(file.type)) {
          ready.push(file);
          continue;
        }
        const image = new Image();
        try {
          const { preparePhoto } = await import('./remote/images.mjs');
          const result = await preparePhoto(file,image);
          const extension = result.file.type === 'image/png' ? '.png' : '.jpg';
          ready.push(result.file === file && /\.(jpe?g|png)$/i.test(file.name) ? file :
            new File([result.file],file.name.replace(/\.[^.]*$/,'') + extension,{type:result.file.type,lastModified:file.lastModified}));
          if (result.notice) notices.push(result.notice);
        } catch {
          notices.push(file.name + ' · Não foi possível ler a fotografia. Seleciona uma cópia JPEG ou PNG.');
        } finally {
          if (image.src.startsWith('blob:')) URL.revokeObjectURL(image.src);
        }
      }
      if (batch !== generation) return;
      imageMs += Math.round(performance.now()-start);
      attachGuides(ready);
      if (notices.length) setMessage(ui['file-error'],[ui['file-error'].textContent,...notices].filter(Boolean).join('\n'));
    } finally {
      if (batch === generation) {
        preparing = false;
        show(step,false);
        analysisControls();
      }
    }
  }
  next.onclick = () => show(2);
  back.onclick = () => {
    if (adjustments.open) adjustments.open = false;
    show(step - 1);
  };
  check.onclick = () => show(3);
  approve.onclick = () => {
    if (!approve.disabled && !adjustments.open && !locked && !validateDraft()) show(4);
  };
  editor.oninput = () => {
    edited = true;
    if (accepted.checked) {
      accepted.checked = false;
      refresh();
    }
    show(3,false);
  };
  async function copyAll() {
    const value = editor.value;
    try {
      await navigator.clipboard.writeText(value);
      if (step !== 4 || value !== editor.value) return;
      copyReady = true;
      status.textContent = longMail ? 'Lista copiada. Abre o email e cola o texto no corpo da mensagem.' : 'Lista copiada.';
    } catch {
      if (step !== 4 || value !== editor.value) return;
      editor.focus();
      editor.select();
      // A manual copy still needs a way to open the addressed draft.
      copyReady = true;
      status.textContent = 'Usa a opção Copiar do telemóvel e depois cola o texto na mensagem.';
    }
  }
  copy.onclick = copyAll;
  mail.onclick = event => {
    if (step !== 4 || !mail.hasAttribute('href')) return event.preventDefault();
    if (longMail && !copyReady) {
      event.preventDefault();
      copyAll();
    }
  };
  fresh.onclick = () => {
    if (!state.analyzing && window.confirm('Eliminar as guias e o texto desta lista e iniciar outra?')) {
      startNewList();
      show(1);
    }
  };
  ui['custom-toggle'].addEventListener('click', () => show(step,false));
  ui['custom-name'].addEventListener('input', () => show(step,false));
  small.addEventListener('change', () => show(step,false));
  show(1,false);
  return {
    attach, get preparing() { return preparing; }, get imageMs() { return imageMs; },
    canAnalyze() { return step === 2 && state.route.length > 0; },
    elapsed(value) { elapsed.textContent = 'Análise · ' + value; },
    reset() {
      generation++;
      imageMs = 0;
      preparing = false;
      changes.clear();
      sources = [];
      signature = undefined;
      step = 1;
      adjustments.open = false;
      form.replaceChildren();
      form.onsubmit = null;
      oldText.textContent = previousKeys = '';
      previous.hidden = true;
      data = undefined;
      subject.textContent = elapsed.textContent = editor.value = status.textContent = '';
      mail.removeAttribute('href');
      accepted.checked = edited = copyReady = false;
      performance.clearMeasures('granitrans-mobile');
    },
    finish() { if (small.matches) show(sources.length && !state.failedAnalysis ? 3 : 2); },
    review(documents, incomplete) {
      sources = documents;
      pending = incomplete;
      for (const id of changes.keys()) if (!sources.some(doc => doc.id === id)) changes.delete(id);
      refresh();
    },
  };
}
