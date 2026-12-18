// Offline transport for Node tests and browser interception. No external fetch.
// CLI: node worker/runtime-tests/parallel-fixture.mjs
// The first JSON line describes the loopback base URL, virtual origins and five
// synthetic PDFs. Forward the browser's /auth, /session-check and /extract paths
// to this base, including their original headers. GET /metrics returns counters.
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { createHandler } from '../index.mjs';
import { accessFixture, quotaBinding, syntheticResponse } from './fixtures.mjs';

const app = 'https://packing.example.test';
const worker = 'https://packing.preview-fixture.workers.dev';

async function guide(index, loadingWarehouse, unloadingWarehouse) {
  const guideNumber = 'GT 00' + index + '/26';
  const articleCode = '00-DEMO-' + index;
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText([
    'N.º da guia: ' + guideNumber,
    'Local de Carga: ' + loadingWarehouse,
    'Local de Descarga: ' + unloadingWarehouse,
    'Data de carga: 10/12/2026',
    'Código                  Qnt        Designação',
    articleCode + '             ' + index + ' ch       MATERIAL TESTE 20 mm STOCK',
  ].join('\n'), { x: 35, y: 740, size: 14 });
  return {
    name: 'guia-teste-' + index + '.pdf', type: 'application/pdf', base64: await pdf.saveAsBase64(),
    index, guideNumber, loadingWarehouse, unloadingWarehouse, articleCode,
  };
}

export async function createFixture() {
  const env = {
    APP_ORIGIN: app, WORKER_ORIGIN: worker, EXTRACTION_ENABLED: 'true',
    ACCESS_TEAM_DOMAIN: 'offline.cloudflareaccess.com', ACCESS_AUD: 'offline-operator',
    ALLOWED_EMAILS: 'operator@example.test', SESSION_SECRET: 'synthetic-only-temporary-session-key',
    OPENAI_API_KEY: 'synthetic-never-sent', QUOTA_PER_USER_DAILY: '25', QUOTA_GLOBAL_DAILY: '50',
  };
  const { key, token } = await accessFixture(env);
  const { binding, entries } = quotaBinding(env);
  env.USAGE_QUOTA = binding;
  const files = await Promise.all([
    guide(1, 'Penafiel', 'Negrais'), guide(2, 'Braga', 'Negrais'), guide(3, 'Penafiel', 'Negrais'),
    guide(4, 'Braga', 'Santiago'), guide(5, 'Coimbra', 'Paris'),
  ]);
  const stats = { active: 0, peak: 0, started: [], completed: [], uploads: [], openAI: [] };
  let rejectSecond = true;
  async function provider(url, options) {
    if (url !== 'https://api.openai.com/v1/responses') throw new Error('Unexpected provider');
    const request = JSON.parse(options.body);
    const payload = request.input[0].content[1].file_data;
    const file = files.find((item) => payload === 'data:application/pdf;base64,' + item.base64);
    const { index } = file;
    stats.openAI.push({ index, model: request.model, effort: request.reasoning.effort, store: request.store });
    stats.started.push(index);
    stats.peak = Math.max(stats.peak, ++stats.active);
    try {
      // The first reply belongs to a later guide. One explicit provider error
      // gives the app a chance to retry only that guide with a fresh attempt.
      await delay([700, 100, 370, 140, 180][index - 1]);
      if (index === 2 && rejectSecond) {
        rejectSecond = false;
        return new Response(null, { status: 500 });
      }
      return syntheticResponse(file, request.text.format.schema.required.includes('guideNumber'), Boolean(request.text.format.schema.$defs));
    } finally {
      stats.active--;
      stats.completed.push(index);
    }
  }
  const handle = createHandler(provider, {
    accessFetcher: async (url) => {
      if (url !== 'https://' + env.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs') throw new Error('Unexpected issuer');
      return Response.json({ keys: [key] });
    },
  });
  const metrics = () => ({ ...stats, quota: entries.get('daily')?.total ?? 0 });
  async function dispatch(path, options = {}) {
    if (path === '/metrics') return Response.json(metrics());
    const headers = new Headers(options.headers);
    headers.set('Cf-Access-Jwt-Assertion', token);
    const request = new Request(worker + path, { ...options, headers });
    if (path !== '/extract') return handle(request, env);
    const base64 = Buffer.from(await request.clone().arrayBuffer()).toString('base64');
    const file = files.find((item) => item.base64 === base64);
    if (!file) return new Response(null, { status: 403 });
    const start = performance.now();
    const upload = { index: file.index, requestId: headers.get('X-Guide-Request'),
      desktop: headers.get('X-Guide-Layout') === 'desktop' };
    stats.uploads.push(upload);
    const response = await handle(request, env);
    upload.status = response.status;
    upload.ms = Math.round(performance.now() - start);
    return response;
  }
  return { app, worker, files, dispatch, metrics };
}

async function serve() {
  const { files, dispatch } = await createFixture();
  const prefix = '/' + crypto.randomUUID();
  const server = createServer(async (req, res) => {
    try {
      if (!req.url.startsWith(prefix + '/')) return res.writeHead(404).end();
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 65536) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      const response = await dispatch(req.url.slice(prefix.length), {
        method: req.method, headers: req.headers, body: size ? Buffer.concat(chunks) : undefined,
      });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1', () => {
    const url = 'http://127.0.0.1:' + server.address().port + prefix;
    process.stdout.write(JSON.stringify({ url, app, worker, files }) + '\n');
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await serve();
