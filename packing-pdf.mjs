import * as library from './assets/pdf-lib.min.js';
import * as fontkitLibrary from './assets/fontkit.min.js';

const PAGE_SIZE = [595.28, 841.89];
const MARGIN = 43;
const TEXT_WIDTH = PAGE_SIZE[0] - MARGIN * 2;
const ROW_BREAK = /\r\n|[\n\r\f\v\u0085\u2028\u2029]/u;

async function localAsset(name) {
  const response = await fetch(new URL('./assets/' + name, import.meta.url));
  if (!response.ok) throw new Error('Recurso do PDF indisponível.');
  return response.arrayBuffer();
}

function* wrapRow(text, font, size, width) {
  let line = '';
  for (const word of text.match(/[^ ]+ *| +/gu) ?? []) {
    if (line && font.widthOfTextAtSize(line + word, size) > width) {
      yield line;
      line = '';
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

export async function packingPDF(title, text, { logo, fonts } = {}) {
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
  };

  // Style only the approved text. Preserve free edits and the original order.
  const rows = [];
  function append(value, kind, gap = 0) {
    const row = value.normalize('NFC').replaceAll('\t', '    ');
    const { font, size, step, inset = 0, color = black } = styles[kind];
    const glyphs = font === bold ? boldGlyphs : regularGlyphs;
    for (const character of row) {
      if (!glyphs.has(character.codePointAt(0))) throw new RangeError('O texto contém um carácter sem representação no PDF.');
    }
    const lines = [...wrapRow(row, font, size, TEXT_WIDTH - inset)];
    rows.push({ kind, lines, gap, font, size, step, inset, color });
  }

  for (const line of title.split(ROW_BREAK)) append(line, 'title');
  let space = 0;
  for (const row of text.split(ROW_BREAK)) {
    if (!row.trim()) {
      space += 11;
      continue;
    }
    const kind = /^De \S/iu.test(row) ? 'origin'
      : /^(?:Para |Pour |-)[^:]+:$/u.test(row) ? 'destination'
      : /^(?:Data de carga|Fecha de carga)(?: \/ Date de chargement)?:/u.test(row) ? 'date'
      : 'material';
    const previous = rows.at(-1)?.kind;
    const gap = previous === 'title' ? 14 : kind === 'origin' ? 24 : kind === 'destination' ? 10 : 0;
    append(row, kind, Math.max(space, gap));
    space = 0;
  }

  let page = pdf.addPage(PAGE_SIZE);
  const dimensions = mark.scaleToFit(156, 42);
  page.drawImage(mark, { ...dimensions, x: MARGIN, y: PAGE_SIZE[1] - MARGIN - dimensions.height });
  let y = PAGE_SIZE[1] - MARGIN - dimensions.height - 41;
  for (const [index, row] of rows.entries()) {
    const { kind, lines, gap, font, size, step, inset, color } = row;
    y -= gap;
    // Keep headings with the first material, including wrapped destinations.
    let reserve = size;
    if (kind === 'origin' || kind === 'destination') {
      reserve = (lines.length - 1) * step + size;
      let previous = row;
      for (let next = index + 1; next < rows.length; next++) {
        const following = rows[next];
        reserve += previous.step - previous.size + following.gap + following.size;
        if (following.kind !== 'destination') break;
        reserve += (following.lines.length - 1) * following.step;
        previous = following;
      }
    }
    // One printable box per slab row, in the existing gutter. Leave the
    // approved text and its wrapping untouched, including French list markers.
    let checkSlabs = kind === 'material' && /^\s*[-–•]?\s*\d+\s*(?:ch(?:s|apas?)?|tablas?|tranches?)\b/iu.test(lines[0]);
    for (const line of lines) {
      if (y < MARGIN + reserve) {
        page = pdf.addPage(PAGE_SIZE);
        y = PAGE_SIZE[1] - MARGIN - size - 4;
      }
      if (checkSlabs) {
        page.drawRectangle({ x: MARGIN, y: y - 1, width: 10, height: 10, borderWidth: 0.9, borderColor: black });
        checkSlabs = false;
      }
      if (line.trim()) page.drawText(line, { font, size, x: MARGIN + inset, y, color });
      y -= step;
      reserve = size;
    }
  }
  pdf.setTitle(title.normalize('NFC'));
  return pdf.save();
}
