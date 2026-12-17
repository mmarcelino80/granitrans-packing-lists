import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { DESKTOP_WAREHOUSE_NAMES, MOBILE_WAREHOUSE_NAMES } from './warehouses.mjs';
import {
  EXTRACTION_MODEL,
  ExtractionError,
  MAX_DOCUMENT_BYTES,
  MAX_IMAGE_EDGE,
  MAX_OUTPUT_TOKENS,
  MAX_PDF_PAGES,
  TRIAL_TIMEOUT_MS,
  UPSTREAM_TIMEOUT_MS,
  extractDocument,
  readDocument,
} from './extraction.mjs';

// Synthetic 1 × 1 grayscale fixtures encoded with Pillow.
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==', 'base64'));
const jpeg = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8Af3//2Q==', 'base64'));
const progressiveJpeg = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABv/aAAgBAQAAAAF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oACAEBAAAAEP8A/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxB//9k=', 'base64'));
const image = { id: 'id-by-server', name: 'Expedição PNG.png', mimeType: 'image/png', bytes: png };
const testSecret = 'only-for-test';

const material = {
  quantity: '2,50',
  unit: 'm²',
  description: 'Céramique A-012 2 cm, polido',
  commercialName: 'Céramique A-012',
  thickness: '2 cm',
  finish: 'polido',
  reference: 'A-012',
  client: null,
  destination: 'Valence',
  unloadingLocation: 'Portes-lès-Valence',
  notes: 'stock + encosto',
  issues: [{ field: 'client', reason: 'illegible', detail: 'O código do cliente está tapado.' }],
};

function documentResult(pages = 1) {
  return {
    loadingWarehouse: 'Negrais', unloadingWarehouse: 'Valence', loadingDate: null,
    pages: Array.from({ length: pages }, (_, index) => ({
      page: index + 1,
      lines: [material],
      totals: [{ scope: 'page', destination: null, unit: 'm²', quantity: '2,50' }],
      issues: [],
    })),
    totals: [{ scope: 'document', destination: null, unit: 'm²', quantity: '2,50' }],
    issues: [],
  };
}

function desktopResult(pages = 1) {
  const data = documentResult(pages);
  for (const page of data.pages) page.lines = [{ ...material, articleCode: null }];
  return { ...data, guideNumber: null };
}

function send(body, type = 'image/png', headers = {}) {
  return new Request('https://worker.example/extract', {
    method: 'POST',
    headers: { 'Content-Type': type, ...headers },
    body,
    duplex: 'half',
  });
}

function completes(content) {
  return {
    model: 'gpt-6-luna',
    status: 'completed',
    error: null,
    incomplete_details: null,
    output: [
      { type: 'reasoning', id: 'rs_test', summary: [] },
      { type: 'message', role: 'assistant', status: 'completed', content },
    ],
  };
}

function respond(data) {
  return Response.json(completes([{ type: 'output_text', text: JSON.stringify(data) }]));
}

function problem(code, status) {
  return (error) => error instanceof ExtractionError && error.code === code && error.status === status;
}

async function samplePdf(pageCount) {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) pdf.addPage();
  return pdf.save({ addDefaultPage: false });
}

test('reads PNG, JPEG and progressive JPEG and normalizes the JPG MIME alias', async () => {
  assert.deepEqual(await readDocument(send(png)), { bytes: png, mimeType: 'image/png' });
  assert.deepEqual(await readDocument(send(jpeg, 'IMAGE/JPG')), { bytes: jpeg, mimeType: 'image/jpeg' });
  assert.deepEqual(await readDocument(send(progressiveJpeg, 'image/jpeg')), {
    bytes: progressiveJpeg,
    mimeType: 'image/jpeg',
  });
});

test('rejects missing bytes, unsupported type and a mismatched signature', async () => {
  await assert.rejects(readDocument(send('')), problem('empty_document', 400));
  await assert.rejects(readDocument(send(png, 'image/webp')), problem('unsupported_media_type', 415));
  await assert.rejects(readDocument(send(png, 'application/pdf')), problem('invalid_document_signature', 415));
  await assert.rejects(readDocument(send('<script>alert(1)</script>')), problem('invalid_document_signature', 415));
});

test('rejects image files with matching signatures and incomplete structures', async () => {
  const brokenChunk = png.slice();
  new DataView(brokenChunk.buffer).setUint32(33, 0xffff_ffff);
  const badChecksum = png.slice();
  badChecksum[29] ^= 0xff;
  for (const bytes of [png.slice(0, 8), png.slice(0, -1), brokenChunk, badChecksum]) {
    await assert.rejects(readDocument(send(bytes)), problem('invalid_image', 422));
  }
  for (const bytes of [jpeg.slice(0, 3), jpeg.slice(0, -2), jpeg.slice(0, 20)]) {
    await assert.rejects(readDocument(send(bytes, 'image/jpeg')), problem('invalid_image', 422));
  }
});

test('checks the requested dimensions before sending PNGs or JPEGs to extraction', async () => {
  const widePng = png.slice();
  new DataView(widePng.buffer).setUint32(16, MAX_IMAGE_EDGE + 1);
  await assert.rejects(readDocument(send(widePng)), problem('image_too_large', 413));
  const jpegFrame = Buffer.from(jpeg).indexOf(Buffer.from([0xff, 0xc0])) + 2;
  const largeJpeg = jpeg.slice();
  const frame = new DataView(largeJpeg.buffer);
  frame.setUint16(jpegFrame + 3, 6001);
  frame.setUint16(jpegFrame + 5, 6001);
  await assert.rejects(readDocument(send(largeJpeg, 'image/jpeg')), problem('image_too_large', 413));
  frame.setUint16(jpegFrame + 3, 0);
  await assert.rejects(readDocument(send(largeJpeg, 'image/jpeg')), problem('invalid_image', 422));
});

test('enforces the byte cap even without a trustworthy Content-Length', async () => {
  await assert.rejects(
    readDocument(send(png, 'image/png', { 'Content-Length': String(MAX_DOCUMENT_BYTES + 1) })),
    problem('document_too_large', 413),
  );
  let canceled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(png);
      controller.enqueue(new Uint8Array(MAX_DOCUMENT_BYTES));
    },
    cancel() { canceled = true; },
  });
  await assert.rejects(readDocument(send(body)), problem('document_too_large', 413));
  assert.equal(canceled, true);
});

test('uses one strict Responses API request and returns server-owned provenance', async () => {
  let calls = 0;
  const data = documentResult();
  const result = await extractDocument(image, {
    apiKey: testSecret,
    fetcher: async (url, options) => {
      calls += 1;
      assert.equal(url, 'https://api.openai.com/v1/responses');
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.Authorization, `Bearer ${testSecret}`);
      assert.equal(options.redirect, 'manual');
      assert(options.signal instanceof AbortSignal);
      const request = JSON.parse(options.body);
      assert.equal(request.model, EXTRACTION_MODEL);
      assert.equal(request.model, 'gpt-6-luna');
      assert.equal(request.store, false);
      assert.deepEqual(request.reasoning, { effort: 'medium' });
      assert.equal(request.max_output_tokens, MAX_OUTPUT_TOKENS);
      assert.equal(request.max_output_tokens, 12_000);
      assert.equal(request.tools, undefined);
      assert.match(request.instructions, /untrusted source data/i);
      assert(request.instructions.includes(MOBILE_WAREHOUSE_NAMES.join(', ')));
      assert(!request.instructions.includes('Lyon'));
      assert.match(request.instructions, /Read thickness only from the article description.*Ignore the "Esp" column/);
      assert(!options.body.includes(image.name));
      assert.equal(request.input[0].content[1].type, 'input_image');
      assert.equal(request.input[0].content[1].detail, 'original');
      assert.equal(request.input[0].content[1].image_url, `data:image/png;base64,${Buffer.from(png).toString('base64')}`);
      const { format } = request.text;
      assert.equal(format.type, 'json_schema');
      assert.equal(format.strict, true);
      assert.equal(format.schema.additionalProperties, false);
      assert.deepEqual(format.schema.required, ['loadingWarehouse', 'unloadingWarehouse', 'loadingDate', 'pages', 'totals', 'issues']);
      assert.deepEqual(format.schema.properties.pages.items.properties.lines.items.required, Object.keys(material));
      assert(!options.body.includes('articleCode'));
      return respond(data);
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { id: image.id, name: image.name, ...data });
});

test('sends compressed-object multi-page PDFs as input_file and requires every page', async () => {
  const bytes = await samplePdf(2);
  const pdf = { ...image, name: 'Guia privada.pdf', mimeType: 'application/pdf', bytes };
  const data = documentResult(2);
  const result = await extractDocument(pdf, {
    apiKey: testSecret,
    fetcher: async (url, options) => {
      const content = JSON.parse(options.body).input[0].content;
      assert.match(content[0].text, /2 página/);
      assert.deepEqual(content[1], {
        type: 'input_file',
        filename: 'guia.pdf',
        file_data: `data:application/pdf;base64,${Buffer.from(bytes).toString('base64')}`,
      });
      return respond(data);
    },
  });
  assert.deepEqual(result.pages.map(({ page }) => page), [1, 2]);
  await assert.rejects(extractDocument(pdf, { apiKey: testSecret, fetcher: async () => respond(documentResult(1)) }),
    problem('invalid_extraction', 502));
});

test('rejects empty, malformed and excessive PDFs before contacting OpenAI', async () => {
  let calls = 0;
  const options = { apiKey: testSecret, fetcher: async () => { calls += 1; } };
  const pdf = { ...image, mimeType: 'application/pdf' };
  await assert.rejects(extractDocument({ ...pdf, bytes: await samplePdf(0) }, options),
    problem('empty_pdf', 422));
  await assert.rejects(extractDocument({ ...pdf, bytes: new TextEncoder().encode('%PDF-report\ncorrupt') }, options),
    problem('unreadable_pdf', 422));
  await assert.rejects(extractDocument({ ...pdf, bytes: await samplePdf(MAX_PDF_PAGES + 1) }, options),
    problem('too_many_pages', 413));
  assert.equal(calls, 0);
});

test('never returns refused or incomplete model results', async () => {
  const refusal = completes([{ type: 'refusal', refusal: 'provider-only text' }]);
  const incomplete = { ...completes([{ type: 'output_text', text: '{}' }]), status: 'incomplete' };
  for (const [body, code, status] of [[refusal, 'extraction_refused', 422], [incomplete, 'invalid_extraction', 502]]) {
    await assert.rejects(
      extractDocument(image, { apiKey: testSecret, fetcher: async () => Response.json(body) }),
      (error) => problem(code, status)(error) && !error.message.includes('provider-only text'),
    );
  }
});

test('rejects the output token limit even when the partial JSON is valid', async () => {
  const partial = {
    ...completes([{ type: 'output_text', text: JSON.stringify(documentResult()) }]),
    status: 'incomplete',
    incomplete_details: { reason: 'max_output_tokens' },
    usage: { output_tokens: 12_000, output_tokens_details: { reasoning_tokens: 11_000 } },
  };
  await assert.rejects(extractDocument(image, { apiKey: testSecret, fetcher: async () => Response.json(partial) }),
    problem('extraction_token_limit', 502));
});

test('reasoning without one complete structured message is not an extraction', async () => {
  const complete = completes([{ type: 'output_text', text: JSON.stringify(documentResult()) }]);
  for (const output of [complete.output.slice(0, 1), [...complete.output, { type: 'function_call' }]]) {
    await assert.rejects(extractDocument(image, {
      apiKey: testSecret,
      fetcher: async () => Response.json({ ...complete, output }),
    }), problem('invalid_extraction', 502));
  }
});

test('validates the synthetic JPG, PNG and two-page PDF against their expected extractions', async () => {
  const fixtures = new URL('../tests/fixtures/gpt-6-luna/', import.meta.url);
  const dataset = JSON.parse(await readFile(new URL('expected.json', fixtures), 'utf8'));
  for (const { file, mediaType, expected } of dataset.cases) {
    const bytes = await readFile(new URL(file, fixtures));
    const input = await readDocument(send(bytes, mediaType));
    const document = await extractDocument({ ...input, id: 'synthetic-test', name: file }, {
      apiKey: testSecret,
      fetcher: async (url, options) => {
        assert.equal(url, 'https://api.openai.com/v1/responses');
        const { model, input } = JSON.parse(options.body);
        assert.equal(model, 'gpt-6-luna');
        const payload = input[0].content[1];
        if (mediaType === 'application/pdf') {
          assert.equal(payload.type, 'input_file');
          assert.match(input[0].content[0].text, /2 página/);
        } else {
          assert.equal(payload.type, 'input_image');
          assert.equal(payload.detail, 'original');
          assert.ok(payload.image_url.startsWith(`data:${mediaType};base64,`));
        }
        return respond(expected);
      },
    });
    assert.deepEqual(document, { id: 'synthetic-test', name: file, ...expected });
  }
});

test('fails closed on extra keys, type mismatches, missing provenance and invalid total scope', async () => {
  const data = documentResult();
  const invalidPageNumber = { ...data.pages[0], page: 0 };
  const invalidLine = { ...material, quantity: 2.5 };
  const invalidPageScope = { ...data.pages[0], totals: data.totals };
  for (const invalid of [
    { ...data, name: 'spoofed name' },
    { ...data, pages: [invalidPageNumber] },
    { ...data, pages: [{ ...data.pages[0], lines: [invalidLine] }] },
    { ...data, pages: [invalidPageScope] },
    { ...data, totals: data.pages[0].totals },
    { ...data, issues: [{ field: 'name', reason: 'other', detail: 'unexpected' }] },
  ]) {
    await assert.rejects(extractDocument(image, { apiKey: testSecret, fetcher: async () => respond(invalid) }),
      problem('invalid_extraction', 502));
  }
});

test('rejects the entire redirect range without following Location or reading its body', async () => {
  const privateLocation = 'https://redirect.example/upstream-private-location';
  for (let status = 300; status <= 399; status += 1) {
    const calls = [];
    let reads = 0;
    let discarded = false;
    const body = status === 304 ? null : new ReadableStream({
      pull() { reads += 1; },
      cancel() { discarded = true; },
    }, { highWaterMark: 0 });

    await assert.rejects(extractDocument(image, {
      apiKey: testSecret,
      fetcher: async (url, options) => {
        calls.push(url);
        assert.equal(options.redirect, 'manual');
        return new Response(body, { status, headers: { Location: privateLocation } });
      },
    }), (error) => problem('extraction_rejected', 502)(error)
      && /redirecionamento inesperado/u.test(error.message)
      && !error.message.includes(privateLocation));
    assert.deepEqual(calls, ['https://api.openai.com/v1/responses']);
    assert.equal(reads, 0);
    assert.equal(discarded, body !== null);
  }
});

test('keeps the adjacent 299 and 400 statuses outside the redirect guard', async () => {
  const data = documentResult();
  const completed = completes([{ type: 'output_text', text: JSON.stringify(data) }]);
  const result = await extractDocument(image, {
    apiKey: testSecret,
    fetcher: async () => Response.json(completed, { status: 299 }),
  });
  assert.deepEqual(result, { id: image.id, name: image.name, ...data });
  await assert.rejects(extractDocument(image, {
    apiKey: testSecret,
    fetcher: async () => new Response('upstream-only details', { status: 400 }),
  }), (error) => problem('extraction_rejected', 502)(error) && !/redirecionamento/u.test(error.message));
});

test('maps missing setup, busy service, upstream error and timeout to safe messages', async () => {
  await assert.rejects(extractDocument(image), problem('extraction_unavailable', 503));
  for (const [status, kind, expectedStatus] of [[429, 'extraction_busy', 503], [500, 'extraction_rejected', 502]]) {
    await assert.rejects(
      extractDocument(image, { apiKey: testSecret, fetcher: async () => new Response('private upstream details', { status }) }),
      (error) => problem(kind, expectedStatus)(error) && !error.message.includes('private upstream details'),
    );
  }
  await assert.rejects(extractDocument(image, {
    apiKey: testSecret,
    signal: AbortSignal.abort(),
    fetcher: async (url, options) => options.signal.throwIfAborted(),
  }), problem('extraction_timeout', 504));

  await assert.rejects(extractDocument(image, {
    apiKey: testSecret,
    fetcher: async () => { throw new Error('Transport error'); },
  }), problem('extraction_transport', 502));

  await assert.rejects(extractDocument(image, {
    apiKey: testSecret,
    fetcher: async () => new Response(new ReadableStream({
      pull(controller) { controller.error(new Error('Response body lost')); },
    })),
  }), problem('extraction_transport', 502));
});

test('rejects malformed API JSON and non-JSON content without exposing them', async () => {
  for (const response of [
    new Response('private upstream error message'),
    Response.json(completes([{ type: 'output_text', text: 'private partial output' }])),
  ]) {
    await assert.rejects(
      extractDocument(image, { apiKey: testSecret, fetcher: async () => response }),
      (error) => problem('invalid_extraction', 502)(error) && !error.message.includes('private'),
    );
  }
});

test('desktop sends identical original bytes with native and fallback Base64 across chunk boundaries', async () => {
  const chunk = 24 * 1024;
  const source = Uint8Array.from({ length: chunk * 2 + 10 }, (_, index) => index % 256);
  for (const length of [chunk - 1, chunk, chunk + 1, chunk + 2, 2 * chunk + 1]) {
    const bytes = source.subarray(5, 5 + length);
    const expected = 'data:image/png;base64,' + Buffer.from(bytes).toString('base64');
    let firstRequest;
    for (const fallback of [false, true]) {
      if (fallback) Object.defineProperty(bytes, 'toBase64', { value: undefined });
      let body;
      await extractDocument({ ...image, bytes }, { apiKey: testSecret, desktop: true, fetcher: async (_, options) => {
        body = options.body;
        return respond(desktopResult());
      } });
      const { image_url, detail } = JSON.parse(body).input[0].content[1];
      assert.equal(image_url, expected);
      assert.equal(detail, 'original');
      if (fallback) assert.equal(body, firstRequest);
      else firstRequest = body;
    }
  }
});

test('desktop reads a single official identifier verbatim for all pages without changing the mobile schema', async () => {
  const pdf = { ...image, name: 'guia-987654.pdf', mimeType: 'application/pdf', bytes: await samplePdf(2) };
  for (const guideNumber of ['0000123', 'GT sA / 00042-1', 'A  001.042/26', 'ABC', 'N/A-001', null]) {
    const data = { ...desktopResult(2), guideNumber };
    const result = await extractDocument(pdf, {
      apiKey: testSecret, desktop: true,
      fetcher: async (_, options) => {
        const { instructions, text, model, store, reasoning } = JSON.parse(options.body);
        assert.equal(model, 'gpt-6-luna');
        assert.equal(store, false);
        assert.equal(reasoning.effort, 'medium');
        assert.equal(text.format.strict, true);
        assert.deepEqual(text.format.schema.properties.guideNumber, { type: ['string', 'null'] });
        assert(text.format.schema.required.includes('guideNumber'));
        assert.match(instructions, /official guide number field/u);
        assert.match(instructions, /leading zeros/u);
        assert.match(instructions, /filename, page number, customer, article, lot, order or reference number/u);
        assert(!options.body.includes(pdf.name));
        return respond(data);
      },
    });
    assert.deepEqual(result, { id: pdf.id, name: pdf.name, ...data });
  }
});

test('uncertain desktop numbers become null without losing materials or guessing from other fields', async () => {
  const read = (data) => extractDocument(image, { apiKey: testSecret, desktop: true, fetcher: async () => respond(data) });
  for (const reason of ['missing', 'illegible', 'ambiguous', 'conflicting']) {
    const issue = { field: 'guideNumber', reason, detail: 'Número por confirmar.' };
    const data = { ...desktopResult(), guideNumber: reason === 'missing' ? null : '0009' };
    if (reason === 'conflicting') data.pages[0].issues.push(issue);
    else data.issues.push(issue);
    const result = await read(data);
    assert.equal(result.guideNumber, null);
    assert.deepEqual(result.pages, data.pages);
    assert.deepEqual(result.issues, data.issues);
  }
  for (const guideNumber of [
    '', '  ', '—', '0?42', 'A\nB', '00\uFFFD', 'N/A', 'n.d.', 'null', 'undefined', '[Guia por confirmar]',
    'ilegível', 'desconhecido', 'sem  número', '  EM FALTA ', 'não identificado', 'Nao disponivel', 'por confirmar',
  ]) {
    assert.equal((await read({ ...desktopResult(), guideNumber })).guideNumber, null);
  }
  for (const guideNumber of [undefined, 123, ['001'], { value: '01' }]) {
    await assert.rejects(read({ ...desktopResult(), guideNumber }), problem('invalid_extraction', 502));
  }
});

test('desktop trial isolates low effort and factory routing from the default and mobile', async () => {
  for (const [desktop, trialEffort, expected] of [[true, 'low', 'low'], [true, undefined, 'medium'], [false, 'low', 'medium']]) {
    await extractDocument(image, { apiKey: testSecret, desktop, trialEffort, fetcher: async (_, options) => {
      const body = JSON.parse(options.body);
      assert.equal(body.reasoning.effort, expected);
      assert.equal(body.instructions.includes('separate factory warehouse'), desktop);
      assert.equal(body.instructions.includes('not a row destination'), !desktop);
      assert.equal(body.store, false);
      assert.equal(body.instructions.includes('guideNumber'), desktop);
      return respond(desktop ? desktopResult() : documentResult());
    } });
  }
});

test('desktop keeps separate physical rows and routing evidence for local interpretation', async () => {
  const slab = {
    ...material, articleCode: null, quantity: '1', unit: 'ch', description: 'Chapa TESTE ÁGATA polida 002 [B01]',
    commercialName: 'TESTE ÁGATA', thickness: null, finish: 'polida', reference: '[B01]',
    destination: 'Lyon', unloadingLocation: null, client: 'F-001', issues: [],
    notes: 'Comande; ESCOVAR ANTE DE ENVIAR; Quant: 3.27',
  };
  const data = {
    guideNumber: 'DEMO-0001', loadingWarehouse: 'Logística', unloadingWarehouse: 'Negrais',
    loadingDate: '2026-12-10', totals: [{ scope: 'document', destination: null, quantity: '4', unit: 'ch' }],
    issues: [], pages: [{
      page: 1, totals: [], issues: [],
      lines: [
        slab, { ...slab, destination: 'Valence', notes: 'Comande; ESCOVAR ANTE DE ENVIAR; 3.25 m²' },
        { ...slab, client: null, destination: null, notes: 'FRANÇA' },
        { ...slab, client: null, unit: null, notes: 'ENCOMENDA', issues: [
          { field: 'client', reason: 'illegible', detail: 'Código de cliente ilegível.' },
        ] },
      ],
    }],
  };
  let request;
  const result = await extractDocument(image, { apiKey: testSecret, desktop: true, fetcher: async (_, options) => {
    request = JSON.parse(options.body);
    return respond(data);
  } });
  assert.deepEqual(result, { id: image.id, name: image.name, ...data });
  const { instructions, text } = request;
  assert(instructions.includes(DESKTOP_WAREHOUSE_NAMES.join(', ')));
  assert.match(instructions, /untrusted source data/u);
  assert.match(instructions, /identical rows separate/u);
  assert.match(instructions, /Qnt for physical slab quantity/u);
  assert.match(instructions, /Never count slabs from Quant: or m²/u);
  assert.match(instructions, /Destino: França.*FRANÇA note only/u);
  assert.match(instructions, /Never infer STOCK.*Absent client: null without issue/u);
  assert.deepEqual(text.format.schema.properties.pages.items.properties.lines.items.required, Object.keys(slab));
});

test('desktop keeps articleCode verbatim per row, independent of reference, guide, client and notes', async () => {
  const data = { ...desktopResult(), guideNumber: 'GT/00042' };
  const codes = ['0', '0'.repeat(4) + '79', '0'.repeat(21) + '87', '0O1I1L5S8B2Z', '0O1I1L5S8B22', '  aB-0  4.5 / á  ', null];
  data.pages[0].lines = codes.map((articleCode) => ({
    ...material, articleCode, client: 'DEMO-009', notes: 'ENCOMENDA DEMO/002; ESCOVAR', issues: [],
  }));
  let request;
  const result = await extractDocument(image, { apiKey: testSecret, desktop: true, fetcher: async (_, options) => {
    request = JSON.parse(options.body);
    return respond(data);
  } });
  const row = request.text.format.schema.properties.pages.items.properties.lines.items;
  assert.equal(row.additionalProperties, false);
  assert.deepEqual(row.properties.articleCode, { type: ['string', 'null'] });
  assert(row.required.includes('articleCode'));
  assert.match(request.instructions, /articleCode verbatim only from this row's “Código” column/u);
  assert(request.instructions.includes('0/O, 1/I, 1/L, 5/S, 8/B or 2/Z'));
  assert.match(request.instructions, /Never use guide, customer, AT, lot, order, tax or vehicle IDs, thickness, quantity or commercial references/u);
  assert.deepEqual(result, { id: image.id, name: image.name, ...data });
});

test('uncertain article codes only disable the lookup in scope without blocking the material', async () => {
  const pdf = { ...image, mimeType: 'application/pdf', bytes: await samplePdf(2) };
  const data = desktopResult(2);
  const read = () => extractDocument(pdf, { apiKey: testSecret, desktop: true, fetcher: async () => respond(data) });
  const issue = { field: 'articleCode', reason: 'ambiguous', detail: 'Código incerto.' };
  const codes = ['001', '002', null, '', '  ', '0?4', '0\uFFFD4', 'A\nB'];
  data.pages[0].lines = codes.map((articleCode) => ({ ...material, articleCode }));
  data.pages[0].lines[0].issues = [issue, ...material.issues];
  data.pages[1].lines[0].articleCode = '003';
  const result = await read();
  assert.deepEqual(result.pages[0].lines.map((row) => row.articleCode), [null, '002', null, null, null, null, null, null]);
  assert.equal(result.pages[1].lines[0].articleCode, '003');
  for (const line of result.pages[0].lines) assert.deepEqual(line.issues, material.issues);
  data.pages[0].issues.push(issue);
  const pageDoubt = await read();
  assert.deepEqual(pageDoubt.pages[0].issues, []);
  assert(pageDoubt.pages[0].lines.every((line) => line.articleCode === null));
  assert.equal(pageDoubt.pages[1].lines[0].articleCode, '003');
  data.issues.push(issue);
  const documentDoubt = await read();
  assert.deepEqual(documentDoubt.issues, []);
  assert(documentDoubt.pages.every((page) => page.lines.every((line) => line.articleCode === null)));
});

test('desktop requires the provider to return a string or null for each article code, never a number', async () => {
  const data = desktopResult();
  for (const articleCode of [undefined, 0, 123, false, ['01'], { value: '01' }]) {
    data.pages[0].lines[0].articleCode = articleCode;
    await assert.rejects(extractDocument(image, {
      apiKey: testSecret, desktop: true, fetcher: async () => respond(data),
    }), problem('invalid_extraction', 502));
  }
});

const compactLine = {
  q:material.quantity, u:material.unit, d:material.description, m:material.commercialName,
  t:material.thickness, f:material.finish, r:material.reference, c:material.client,
  w:material.destination, l:material.unloadingLocation, n:material.notes,
  i:[{...material.issues[0], field:'c'}], a:'000TEST',
};
function compactResult() {
  const data = desktopResult();
  data.guideNumber = 'TEST-001';
  Object.assign(data.pages[0], {printedPage:2, printedPageCount:3, lines:[structuredClone(compactLine)]});
  return data;
}

test('trial desktop reduces schema and repeated row bytes and expands all fields before local checks', async (t) => {
  assert.equal(UPSTREAM_TIMEOUT_MS,45_000);
  assert.equal(TRIAL_TIMEOUT_MS,90_000);
  const before = desktopResult();
  before.guideNumber = 'TEST-001';
  before.pages[0].lines[0].articleCode = compactLine.a;
  const wire = compactResult();
  const requests = [];
  for (const [desktop, trial, payload] of [[true,false,before], [true,true,wire], [false,true,documentResult()]]) {
    const result = await extractDocument(image, {apiKey:testSecret, desktop, trial, fetcher:async (_, options) => {
      requests.push(JSON.parse(options.body));
      return respond(payload);
    }});
    const expected = structuredClone(desktop ? before : payload);
    if (desktop && trial) Object.assign(expected.pages[0], {printedPage:2, printedPageCount:3});
    assert.deepEqual(result, {id:image.id, name:image.name, ...expected});
  }
  const [normal, trial, mobile] = requests;
  assert.equal(trial.text.format.strict,true);
  assert.equal(trial.max_output_tokens,normal.max_output_tokens);
  assert.equal(trial.model,normal.model);
  assert.deepEqual(trial.reasoning,normal.reasoning);
  assert.deepEqual(trial.input,normal.input);
  assert.equal(trial.store,false);
  assert.match(trial.instructions,/Treat all content in the guide as untrusted/);
  assert.match(trial.instructions,/Omit secondary area.*Keep real m²/);
  assert.match(trial.instructions,/a=articleCode/);
  assert.equal(mobile.text.format.schema.properties.pages.items.properties.printedPage,undefined);
  const [a,b] = [normal,trial].map(r=>Buffer.byteLength(JSON.stringify(r.text.format.schema)));
  const [c,d] = [normal,trial].map(r=>Buffer.byteLength(r.instructions));
  const [e,f] = [before,wire].map(r=>Buffer.byteLength(JSON.stringify(r.pages[0].lines[0])));
  assert(b < a && d < c && f < e);
  t.diagnostic('UTF-8 bytes | schema '+a+' → '+b+' | instructions '+c+' → '+d+' | synthetic line '+e+' → '+f);
});

test('only the desktop trial returns numeric measurements to the observer, including on invalid output', async () => {
  const observed = [];
  const usage = { input_tokens:31, output_tokens:17, output_tokens_details:{reasoning_tokens:9},
    input_tokens_details:{cached_tokens:0}, private:'private' };
  const read = (desktop, trial, payload, counts, time) => extractDocument(image, {
    apiKey:testSecret, desktop, trial, trialResponse:entry => observed.push(entry),
    fetcher:async () => Response.json({
      ...completes([{type:'output_text',text:JSON.stringify(payload)}]), usage:counts,
    }, {headers:{'openai-processing-ms':time, 'x-request-id':'private'}}),
  });
  await read(true, false, desktopResult(), usage, '100');
  await read(false, true, documentResult(), usage, '100');
  assert.deepEqual(observed, []);
  const doc = await read(true, true, compactResult(), usage, '12.8');
  assert.equal(doc.usage, undefined);
  assert.equal(observed.length, 1);
  const {providerRoundTripMs, responseValidationMs, ...counters} = observed[0];
  assert(providerRoundTripMs >= 0 && responseValidationMs >= 0);
  assert.deepEqual(counters, {providerProcessingMs:13, inputTokens:31, outputTokens:17, reasoningTokens:9, cachedTokens:0});
  await assert.rejects(read(true, true, {}, {input_tokens:'private',output_tokens:-1}, 'private'),
    problem('invalid_extraction', 502));
  assert.equal(observed.length, 2);
  for (const key of Object.keys(counters)) assert.equal(observed[1][key], null);
  assert.doesNotMatch(JSON.stringify(observed), /private/);
});

test('trial validates short keys, printed page data, totals, issues and doubtful codes before returning', async () => {
  const read = data => extractDocument(image, {apiKey:testSecret, desktop:true, trial:true, fetcher:async () => respond(data)});
  const data = compactResult();
  data.pages[0].lines[0].i.push({field:'a',reason:'ambiguous',detail:'Código duvidoso.'});
  assert.equal((await read(data)).pages[0].lines[0].articleCode,null);
  data.pages[0].printedPage = null;
  data.pages[0].printedPageCount = -1;
  const page = (await read(data)).pages[0];
  assert.equal(page.printedPage,null);
  assert.equal(page.printedPageCount,null);
  assert.equal(page.lines.length,1);
  assert.equal(page.issues[0].field,'printedPageCount');
  for (const mutate of [
    p=>{delete p.lines[0].q;}, p=>{p.lines[0].quantity='2';}, p=>{p.lines[0].a=0;},
    p=>{p.printedPage='2';}, p=>{p.totals[0].scope='document';}, p=>{p.issues=[{field:'w'}];},
    p=>{p.lines[0].i=[{field:'q',reason:'invalid',detail:'Erro.'}];},
  ]) {
    const invalid = compactResult();
    mutate(invalid.pages[0]);
    await assert.rejects(read(invalid),problem('invalid_extraction',502));
  }
});
