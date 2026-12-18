import * as library from './assets/pdf-lib.min.js';
import * as fontkitLibrary from './assets/fontkit.min.js';
import { desktopLoadingDate, documentTitle } from './logistics.mjs';
import { readLoad } from './desktop-totals.mjs';

const PAGE_SIZE = [595.28, 841.89];
const MARGIN = 43;
const TEXT_WIDTH = PAGE_SIZE[0] - MARGIN * 2;
const ROW_BREAK = /\r\n|[\n\r\f\v\u0085\u2028\u2029]/u;
const GUIDE_SUFFIX = /\s+(\(Gu[ií]as?(?: \/ Bons?)?\s+.+\))\s*$/iu;

async function localAsset(name) {
  const response = await fetch(new URL('./assets/' + name, import.meta.url));
  if (!response.ok) throw new Error('Recurso do PDF indisponível.');
  return response.arrayBuffer();
}

function* wrapRow(text, font, size, width, available = width) {
  let line = '';
  for (const word of text.match(/[^ ]+ *| +/gu) ?? []) {
    if ((line || available < width) && font.widthOfTextAtSize(line + word, size) > available) {
      yield line;
      line = '';
      available = width;
    }
    // Very long references can run across multiple lines within the page.
    if (font.widthOfTextAtSize(word, size) > width) {
      for (const character of word) {
        if (line && font.widthOfTextAtSize(line + character, size) > width) {
          yield line;
          line = '';
        }
        line += character;
      }
    } else {
      line += word;
    }
  }
  yield line;
}

export async function packingPDF(title, text, { logo, fonts, logistics } = {}) {
  if (logistics) {
    if (title !== documentTitle('Negrais') || logistics.title !== documentTitle('Logística')) {
      throw new RangeError('Só é possível juntar a descarga de Logística depois da descarga de Negrais.');
    }
    const date = desktopLoadingDate(text);
    if (!date || date !== desktopLoadingDate(logistics.text ?? '')) {
      throw new RangeError('As descargas de Negrais e Logística requerem a mesma data de carga.');
    }
  }
  const { PDFDocument, rgb } = globalThis.PDFLib ?? library.default;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(globalThis.fontkit ?? fontkitLibrary.default);
  const [logoBytes, fontBytes] = await Promise.all([
    logo ?? localAsset('granitrans-logo.png'),
    fonts ?? Promise.all([localAsset('NotoSans-Regular.ttf'), localAsset('NotoSans-Bold.ttf')]),
  ]);
  // Fontkit's TrueType subsets can truncate odd loca offsets and damage glyph
  // outlines. Embedding the full shipped fonts preserves the tables and IDs.
  const names = ['NotoSans-Regular', 'NotoSans-Bold'];
  const [regular, bold] = await Promise.all(fontBytes.map((bytes, index) => pdf.embedFont(bytes, {
    subset: false, customName: names[index], features: { liga: false, clig: false },
  })));
  const mark = await pdf.embedPng(logoBytes);
  const regularGlyphs = new Set(regular.getCharacterSet());
  const boldGlyphs = new Set(bold.getCharacterSet());

  const black = rgb(0.08, 0.08, 0.08);
  const red = rgb(150 / 255, 2 / 255, 11 / 255);
  const indent = 15;
  const styles = {
    title: { font: bold, size: 19, step: 25 },
    date: { font: regular, size: 10.7, step: 19 },
    origin: { font: bold, size: 15, step: 20, color: red },
    destination: { font: bold, size: 12, step: 19, inset: indent },
    material: { font: regular, size: 10.7, step: 19, inset: indent },
    total: { font: bold, size: 12, step: 18, color: rgb(0, 0, 0) },
  };

  function linesFor(value, { font, size, inset = 0 }, available = TEXT_WIDTH - inset) {
    const glyphs = font === bold ? boldGlyphs : regularGlyphs;
    for (const character of value) {
      if (!glyphs.has(character.codePointAt(0))) throw new RangeError('O texto contém um carácter sem representação no PDF.');
    }
    return [...wrapRow(value, font, size, TEXT_WIDTH - inset, available)];
  }

  // Only style the approved text. The guide list starts on the warehouse
  // baseline, then flows across the full width of subsequent lines.
  const rows = [];
  function append(value, kind, gap = 0, subtotal) {
    const row = value.normalize('NFC').replaceAll('\t', '    ');
    const style = styles[kind];
    const suffix = kind === 'origin' && GUIDE_SUFFIX.exec(row);
    const main = suffix ? row.slice(0, suffix.index) : row;
    // Keep bilingual units together. Prefer a break between units to
    // splitting a quantity from its label on a long total.
    const totalLine = kind === 'total' && main.includes(' · ')
      ? main.split(' · ').map(part => part.replaceAll(' ', '\u00a0')).join(' · ')
      : main;
    const lines = linesFor(totalLine, style).map((text) => [{
      text: kind === 'total' ? text.replaceAll('\u00a0', ' ') : text, ...style,
    }]);
    if (suffix) {
      const guide = { font: regular, size: styles.material.size, color: rgb(0, 0, 0) };
      const baseline = lines.at(-1);
      const inset = style.font.widthOfTextAtSize(baseline[0].text, style.size) + 5;
      const [first, ...rest] = linesFor(suffix[1], guide, TEXT_WIDTH - inset);
      if (first) baseline.push({ text: first, ...guide, inset });
      for (const text of rest) lines.push([{ text, ...guide }]);
    }
    if (subtotal) {
      const style = { font: bold, size: 11, color: rgb(0, 0, 0) };
      for (const part of linesFor(subtotal, style)) {
        const text = part.trimEnd();
        const inset = TEXT_WIDTH - bold.widthOfTextAtSize(text, style.size);
        const last = lines.at(-1);
        const tail = last.at(-1);
        const end = (tail.inset ?? 0) + tail.font.widthOfTextAtSize(tail.text, tail.size);
        const run = { text, ...style, inset };
        if (end + 15 <= inset) last.push(run);
        else lines.push([run]);
      }
    }
    rows.push({ kind, lines, gap, size: style.size, step: style.step });
  }

  function appendSection(heading, body) {
    // Reconcile every physical section independently, using precisely the
    // approved text. The low-level typesetting fixtures have no date header.
    const load = desktopLoadingDate(body) ? readLoad(body) : null;
    if (load?.issue) throw new RangeError(load.issue);
    const subtotals = new Map(load?.origins.map(origin => [origin.index, origin.subtotal]));
    const start = rows.length;
    for (const line of heading.split(ROW_BREAK)) append(line, 'title');
    rows[start].sectionStart = true;
    let space = 0;
    for (const [index, raw] of body.split(ROW_BREAK).entries()) {
      const row = load ? raw.trim() : raw;
      if (!row.trim()) {
        space += 11;
        continue;
      }
      const kind = /^De[ \t]+\S/iu.test(row) ? 'origin'
        : /^(?:Para |Pour |-(?!\s*\d))[^:]+:\s*$/iu.test(row) ? 'destination'
        : /^\s*(?:Data de carga|Fecha de carga)(?: \/ Date de chargement)?\s*:/iu.test(row) ? 'date'
        : 'material';
      const previous = rows.at(-1)?.kind;
      const gap = previous === 'title' ? 14 : kind === 'origin' ? 24 : kind === 'destination' ? 10 : 0;
      append(row, kind, Math.max(space, gap), subtotals.get(index));
      space = 0;
    }
    if (load) append(load.total, 'total', 17);
  }

  appendSection(title, text);
  if (logistics) appendSection(logistics.title, logistics.text);

  let page, y;
  const dimensions = mark.scaleToFit(156, 42);
  for (const [index, row] of rows.entries()) {
    const { kind, lines, gap, size, step } = row;
    if (row.sectionStart) {
      page = pdf.addPage(PAGE_SIZE);
      page.drawImage(mark, { ...dimensions, x: MARGIN, y: PAGE_SIZE[1] - MARGIN - dimensions.height });
      y = PAGE_SIZE[1] - MARGIN - dimensions.height - 41;
    }
    y -= gap;
    // Keep the entire heading with its first material whenever it fits.
    // Large guide lists may span pages. Keep their last line with the stop.
    const followingTotal = rows[index + 1]?.kind === 'total' ? rows[index + 1] : null;
    const endSpace = total => total.gap + total.size + (total.lines.length - 1) * total.step;
    let tail = followingTotal ? step + endSpace(followingTotal) : size;
    const heading = kind === 'origin' || kind === 'destination';
    if (heading) {
      let previous = row;
      for (let next = index + 1; next < rows.length; next++) {
        const following = rows[next];
        if (following.sectionStart) break;
        tail += previous.step - previous.size + following.gap + following.size;
        if (following.kind !== 'destination') {
          if (following.kind === 'material' && rows[next + 1]?.kind === 'total') {
            const extra = following.lines.length * following.step - following.size + endSpace(rows[next + 1]);
            if (tail + extra <= PAGE_SIZE[1] - 2 * MARGIN - size - 4) tail += extra;
          }
          break;
        }
        tail += (following.lines.length - 1) * following.step;
        previous = following;
      }
    }
    const block = heading || followingTotal ? (lines.length - 1) * step + tail : size;
    const top = PAGE_SIZE[1] - MARGIN - size - 4;
    // One box per material, even if its description wraps onto another page.
    for (const [i, line] of lines.entries()) {
      const reserve = i === 0 && block <= top - MARGIN ? block : i === lines.length - 1 ? tail : size;
      if (y < MARGIN + reserve) {
        page = pdf.addPage(PAGE_SIZE);
        y = top;
      }
      if (kind === 'material' && i === 0) {
        page.drawRectangle({ x: MARGIN + 2, y, width: 8, height: 8, borderWidth: 0.9, borderColor: black });
      }
      if (kind === 'total' && i === 0) {
        page.drawLine({ start: { x:MARGIN, y:y + 20 }, end: { x:MARGIN + TEXT_WIDTH, y:y + 20 },
          thickness:0.55, color:black });
      }
      for (const { text, font, size: fontSize, inset = 0, color = black } of line) {
        if (text.trim()) page.drawText(text, { font, size: fontSize, x: MARGIN + inset, y, color });
      }
      y -= step;
    }
  }
  pdf.setTitle((logistics ? title + ' e Logística' : title).normalize('NFC'));
  return pdf.save();
}
