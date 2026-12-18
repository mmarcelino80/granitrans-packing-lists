// Both the dialog and its stylesheet are imported on demand by the desktop.
// Only an actual PDF needs the local PDF renderer and its separate worker.
await new Promise((resolve, reject) => {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./guide-preview.css', import.meta.url).href;
  link.onload = resolve;
  link.onerror = reject;
  document.head.append(link);
});

const paths = {
  file: 'M6 2h8l5 5v15H5V2h1m8 0v6h5M9 12h6m-6 4h6',
  prev: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  'prev-page': 'M5 15l7-7 7 7',
  'next-page': 'M5 9l7 7 7-7',
  'zoom-out': 'M5 12h14',
  'zoom-in': 'M5 12h14M12 5v14',
  fit: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5M9 9h6v6H9z',
  rotate: 'M20 10a8 8 0 1 0-.8 6M20 4v6h-6',
  remove: 'M3 6h18M9 6V3h6v3m-9 0 1 15h10l1-15m-8 4v7m4-7v7',
  close: 'M5 5l14 14M19 5 5 19',
};
function icon(name) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;
}
function button(name, label, title = label) {
  return `<button type="button" data-gp="${name}" title="${title}" aria-label="${label}">
    ${name === 'original' ? '1:1' : icon(name)}${name === 'remove' ? '<span>Remover</span>' : ''}
  </button>`;
}

// The manual transcription embeds this viewer in its own modal. It is
// pinned to one original and exposes page controls, never file actions.
function createViewer(host) {
  const panel = host ?? document.createElement('dialog');
  panel.classList.add('gp-view');
  if (!host) panel.id = 'guide-preview';
  panel.setAttribute('aria-label', 'Pré-visualização da guia');
  // Only constants go into the markup. Filenames are assigned as text below.
  panel.innerHTML = `
    <div class="gp-tools">
      <div class="gp-group" role="group" aria-label="Guias">
        ${button('prev', 'Guia anterior', 'Guia anterior (←)')}
        <span class="gp-position"></span>
        ${button('next', 'Guia seguinte', 'Guia seguinte (→)')}
      </div>
      <span class="gp-divider"></span>
      <div class="gp-file" aria-live="polite">${icon('file')}<h2 class="gp-name" dir="auto"></h2></div>
      <div class="gp-group gp-pages" role="group" aria-label="Páginas do PDF" hidden>
        ${button('prev-page', 'Página anterior', 'Página anterior (Page Up)')}
        Página <span class="gp-page" aria-live="polite"></span>
        ${button('next-page', 'Página seguinte', 'Página seguinte (Page Down)')}
      </div>
      <div class="gp-group gp-zoom" role="group" aria-label="Visualização">
        ${button('zoom-out', 'Reduzir', 'Reduzir (−)')}
        <span class="gp-percent"></span>
        ${button('zoom-in', 'Ampliar', 'Ampliar (+)')}
        ${button('fit', 'Ajustar à janela', 'Ajustar à janela (0)')}
        ${button('original', 'Dimensão original', 'Dimensão original (1)')}
        ${button('rotate', 'Rodar 90°', 'Rodar 90° (R)')}
      </div>
      <span class="gp-divider"></span>
      <div class="gp-group">
        ${button('remove', 'Remover anexo')}
        ${button('close', 'Fechar', 'Fechar (Esc)')}
      </div>
    </div>
    <div class="gp-stage"><p class="gp-status" role="status"></p></div>`;
  if (!host) document.body.append(panel);
  return panel;
}

const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
const pdfScale = 96 / 72; // CSS pixels per PDF point at 100%.

export function mountSheetPreview(host, file) {
  const viewer = createGuidePreview({ files: () => [file], canRemove: () => false, host });
  viewer.open(file);
  return viewer.close;
}

export function createGuidePreview({files, remove, canRemove, host}) {
  const panel = createViewer(host);
  const element = name => panel.querySelector('.gp-' + name);
  const stage = element('stage');
  const buttons = Object.fromEntries([...panel.querySelectorAll('button')].map(b => [b.dataset.gp, b]));
  if (host) {
    // Mouse actions must leave the typing caret and selection intact.
    panel.addEventListener('mousedown', event => event.preventDefault());
  } else buttons.close.autofocus = true;
  let current, view, opener, drag;

  // Edge drops focus to the body when the selected button becomes disabled
  // at a navigation or zoom limit. Keep the opposite shortcut available.
  function retainFocus() {
    if (panel.open && document.activeElement === document.body) panel.focus({preventScroll: true});
  }

  function status(state, message = '') {
    panel.dataset.state = state;
    element('status').textContent = message;
    for (const control of element('zoom').querySelectorAll('button')) control.disabled = state !== 'ready';
    retainFocus();
  }

  function endDrag() {
    if (drag && stage.hasPointerCapture(drag.id)) stage.releasePointerCapture(drag.id);
    drag = null;
    stage.classList.remove('dragging');
  }

  function releasePage() {
    endDrag();
    stage.classList.remove('can-pan');
    element('percent').textContent = '';
    if (!view) return;
    const old = view;
    view = null;
    clearTimeout(old.timer);
    old.render?.cancel();
    old.pdfPage?.cleanup();
    old.node?.remove();
    if (old.url) {
      old.node.removeAttribute('src');
      URL.revokeObjectURL(old.url);
    } else if (old.node) {
      old.node.width = old.node.height = 0;
    }
  }

  function releaseFile() {
    releasePage();
    // destroy() also terminates an unfinished load and its dedicated worker.
    current?.task?.destroy().catch(() => {});
    current = null;
  }

  function close() {
    if (!current) return;
    const index = current.index;
    releaseFile();
    observer.disconnect();
    if (host) {
      panel.replaceChildren();
      return;
    }
    panel.close();
    element('name').textContent = element('name').title = '';
    element('status').textContent = '';
    delete panel.dataset.state;
    const list = document.getElementById('file-list');
    const fallback = list?.children[index] ?? list?.lastElementChild;
    const target = opener?.isConnected ? opener : fallback?.querySelector('button') ?? document.getElementById('guides');
    opener = null;
    target?.focus({preventScroll: true});
  }

  function bounds(v) {
    const w = v.angle % 180 ? v.height : v.width;
    const h = v.angle % 180 ? v.width : v.height;
    const availableW = Math.max(1, stage.clientWidth - 28);
    const availableH = Math.max(1, stage.clientHeight - 28);
    const fit = Math.min(availableW / w, availableH / h);
    const min = Math.min(fit, .1);
    const max = Math.max(fit * 2, 8);
    return {w, h, availableW, availableH, fit, min, max};
  }

  function layout() {
    const v = view;
    if (!v?.width) return;
    const {w, h, availableW, availableH, fit, min, max} = bounds(v);
    v.zoom = v.fit ? fit : clamp(v.zoom, min, max);
    const dx = Math.max(0, (v.zoom * w - availableW) / 2);
    const dy = Math.max(0, (v.zoom * h - availableH) / 2);
    v.x = clamp(v.x, -dx, dx);
    v.y = clamp(v.y, -dy, dy);
    stage.classList.toggle('can-pan', dx > .5 || dy > .5);
    element('percent').textContent = Math.max(1, Math.round(v.zoom * 100)) + '%';
    buttons.fit.setAttribute('aria-pressed', String(v.fit));
    buttons.original.setAttribute('aria-pressed', String(!v.fit && v.zoom === 1));
    buttons['zoom-out'].disabled = !v.node || v.zoom <= min;
    buttons['zoom-in'].disabled = !v.node || v.zoom >= max;
    retainFocus();
    if (v.node) {
      v.node.style.transform = `translate(-50%, -50%) translate(${v.x}px, ${v.y}px) rotate(${v.angle}deg) scale(${v.zoom})`;
    }
    if (v.pdfPage) schedulePDF(v);
  }

  // Keep the PDF legible when magnified, without allocating an unbounded
  // canvas. Scale the last frame immediately, then redraw once zoom settles.
  function schedulePDF(v) {
    const density = Math.min(v.zoom * devicePixelRatio,
      8192 / Math.max(v.width, v.height), Math.sqrt(12_000_000 / (v.width * v.height)));
    if (density === v.density) return;
    v.density = density;
    clearTimeout(v.timer);
    v.render?.cancel();
    v.render = null;
    if (v.node) v.timer = setTimeout(() => paintPDF(v), 130);
    else paintPDF(v);
  }

  async function paintPDF(v) {
    const canvas = document.createElement('canvas');
    let task;
    try {
      const viewport = v.pdfPage.getViewport({scale: pdfScale * v.density});
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      canvas.style.width = v.width + 'px';
      canvas.style.height = v.height + 'px';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', 'Página ' + current.number);
      task = v.render = v.pdfPage.render({canvas, viewport});
      await task.promise;
      if (view !== v || task !== v.render) return;
      if (v.node) {
        v.node.remove();
        v.node.width = v.node.height = 0;
      }
      v.node = canvas;
      stage.append(canvas);
      status('ready');
      layout();
    } catch {
      if (view === v && (!task || task === v.render) && !v.node) fail();
    } finally {
      if (v.render === task) v.render = null;
      if (v.node !== canvas || view !== v) canvas.width = canvas.height = 0;
    }
  }

  function fail() {
    releasePage();
    status('error', 'Não foi possível mostrar a guia. Verifique se o ficheiro está danificado ou protegido.');
  }

  async function showPage(entry, number) {
    releasePage();
    entry.number = number;
    const v = view = {angle: 0, fit: true, x: 0, y: 0};
    status('loading', 'A abrir a guia…');
    sync();
    try {
      if (entry.pdf) {
        const page = await entry.pdf.getPage(number);
        if (view !== v) return;
        v.pdfPage = page;
        const {width, height} = page.getViewport({scale: pdfScale});
        if (![width, height].every(n => Number.isFinite(n) && n > 0)) throw new Error();
        v.width = width;
        v.height = height;
      } else {
        const img = v.node = new Image();
        img.alt = entry.file.name;
        img.draggable = false;
        v.url = URL.createObjectURL(entry.file);
        img.src = v.url;
        await img.decode();
        if (view !== v) return;
        v.width = img.naturalWidth;
        v.height = img.naturalHeight;
        stage.append(img);
        status('ready');
      }
      layout();
    } catch {
      if (view === v) fail();
    }
  }

  async function select(file) {
    releaseFile();
    const entry = current = {file, number: 1};
    element('name').textContent = element('name').title = file.name;
    status('loading', 'A abrir a guia…');
    sync();
    try {
      if (/\.pdf$/i.test(file.name)) {
        const pdfjs = await import('./assets/pdfjs/pdf.mjs');
        if (current !== entry) return;
        pdfjs.GlobalWorkerOptions.workerSrc = new URL('./assets/pdfjs/pdf.worker.mjs', import.meta.url).href;
        pdfjs.GlobalWorkerOptions.rendererSrc = new URL('./assets/pdfjs/pdf.renderer.mjs', import.meta.url).href;
        const data = await file.arrayBuffer();
        if (current !== entry) return;
        // Render into canvas only. No iframe, PDF links, actions, forms or external viewer.
        entry.task = pdfjs.getDocument({
          data, isEvalSupported: false, enableXfa: false, useWasm: false, useSystemFonts: true,
          wasmUrl: new URL('./assets/pdfjs/wasm/', import.meta.url).href, // JS fallbacks only
          standardFontDataUrl: new URL('./assets/pdfjs/standard_fonts/', import.meta.url).href,
          verbosity: pdfjs.VerbosityLevel.ERRORS,
        });
        entry.pdf = await entry.task.promise;
        if (current !== entry) return;
      }
      await showPage(entry, 1);
    } catch {
      if (current === entry) fail();
    }
  }

  // Remote transfers can append files while the dialog is open. Keep the
  // selected File by identity and keep its current page, zoom and pan.
  function sync() {
    if (!current) return;
    const list = files();
    if (!list.length) return close();
    const index = list.indexOf(current.file);
    if (index < 0) {
      select(list[Math.min(current.index, list.length - 1)]);
      return;
    }
    current.index = index;
    buttons.prev.disabled = index === 0;
    buttons.next.disabled = index === list.length - 1;
    buttons.remove.disabled = !canRemove();
    element('position').textContent = `${index + 1}/${list.length}`;
    const pages = current.pdf?.numPages ?? 1;
    buttons['prev-page'].disabled = current.number === 1;
    buttons['next-page'].disabled = current.number >= pages;
    element('page').textContent = `${current.number}/${pages}`;
    element('pages').hidden = pages <= 1;
    retainFocus();
  }

  function open(file, from) {
    if (!files().includes(file)) return;
    opener = from;
    if (!host && !panel.open) panel.showModal();
    observer.observe(stage);
    select(file);
  }

  function zoomBy(factor, x = 0, y = 0) {
    const {min, max} = bounds(view);
    const zoom = clamp(view.zoom * factor, min, max);
    if (zoom === view.zoom) return;
    // Keep the spot under the cursor still, even after a quarter turn.
    view.x = x + (view.x - x) * zoom / view.zoom;
    view.y = y + (view.y - y) * zoom / view.zoom;
    view.zoom = zoom;
    view.fit = false;
    layout();
  }

  const actions = {
    close,
    remove() {
      if (!current || !canRemove()) return;
      remove(current.file);
      sync();
    },
    prev: () => select(files()[current.index - 1]),
    next: () => select(files()[current.index + 1]),
    'prev-page': () => showPage(current, current.number - 1),
    'next-page': () => showPage(current, current.number + 1),
    'zoom-in': () => zoomBy(1.25),
    'zoom-out': () => zoomBy(.8),
    fit() {
      Object.assign(view, {fit: true, x: 0, y: 0});
      layout();
    },
    original() {
      Object.assign(view, {fit: false, zoom: 1, x: 0, y: 0});
      layout();
    },
    rotate() {
      Object.assign(view, {angle: (view.angle + 90) % 360, x: -view.y, y: view.x});
      layout();
    },
  };
  for (const [name, button] of Object.entries(buttons)) button.onclick = actions[name];
  if (!host) {
    panel.oncancel = event => {
      event.preventDefault();
      close();
    };
    panel.onclose = () => { if (!panel.open) close(); };
    window.addEventListener('pagehide', close);
  }
  panel.onkeydown = event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    const action = {
      ArrowLeft: 'prev', ArrowRight: 'next', PageUp: 'prev-page', PageDown: 'next-page',
      '+': 'zoom-in', '=': 'zoom-in', '-': 'zoom-out', '0': 'fit', '1': 'original', r: 'rotate', R: 'rotate',
    }[event.key];
    if (action) {
      event.preventDefault();
      buttons[action].click();
    }
  };

  stage.addEventListener('wheel', event => {
    event.preventDefault();
    if (!event.deltaY || panel.dataset.state !== 'ready') return;
    const rect = stage.getBoundingClientRect();
    zoomBy(event.deltaY < 0 ? 1.2 : 1 / 1.2,
      event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
  }, {passive: false});
  stage.onpointerdown = event => {
    if (event.button !== 0 || drag || !stage.classList.contains('can-pan')) return;
    stage.setPointerCapture(event.pointerId);
    drag = {id: event.pointerId, x: event.clientX - view.x, y: event.clientY - view.y};
    stage.classList.add('dragging');
  };
  stage.onpointermove = event => {
    if (event.pointerId !== drag?.id) return;
    view.x = event.clientX - drag.x;
    view.y = event.clientY - drag.y;
    layout();
  };
  stage.onpointerup = stage.onpointercancel = stage.onlostpointercapture = event => {
    if (event.pointerId === drag?.id) endDrag();
  };
  const observer = new ResizeObserver(layout);
  return {open, sync, close};
}
