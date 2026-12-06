import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { ProjectStore } from './store.mjs';
import { CATALOG, diagnostics } from '../electrical/model.mjs';
import { renderPlan } from '../electrical/render.mjs';
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const WORKSPACE_ID = createHash('sha256').update(ROOT).digest('hex').slice(0, 16);
const MAX_BODY = 16_000_000;
const assets = new Map([['index.html','text/html'],['styles.css','text/css'],['app.mjs','text/javascript'],['model.mjs','text/javascript'],['render.mjs','text/javascript']]);
export async function startServer({ port = 4319, directory = join(ROOT, '.rplanner') } = {}) {
  const store = await new ProjectStore(directory).open();
  const clients = new Set();
  const send = (response, status, value, type = 'application/json') => {
    response.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    response.end(type === 'application/json' ? JSON.stringify(value) : value);
  };
  const server = createServer(async (request, response) => {
    try {
      const actualPort = server.address().port;
      const hosts = [`127.0.0.1:${actualPort}`, `localhost:${actualPort}`];
      if (!hosts.includes(request.headers.host)) return send(response, 403, { error: 'Host not allowed' });
      const origin = request.headers.origin;
      if (origin && !hosts.map((host) => `http://${host}`).includes(origin)) return send(response, 403, { error: 'Origin not allowed' });
      if (request.headers['sec-fetch-site'] === 'cross-site') return send(response, 403, { error: 'Cross-site request refused' });
      const url = new URL(request.url, `http://${request.headers.host}`);
      if (request.method === 'GET') {
        if (url.pathname === '/api/health') return send(response, 200, { app: 'rplanner-electrical', workspaceId: WORKSPACE_ID, version: '0.1.0' });
        if (url.pathname === '/api/state') return send(response, 200, store.get());
        if (url.pathname === '/api/catalog') return send(response, 200, CATALOG);
        if (url.pathname === '/api/diagnostics') return send(response, 200, diagnostics(store.get().project));
        if (url.pathname === '/api/view') return send(response, 200, renderPlan(store.get().project, { floorId: url.searchParams.get('floorId') || undefined, mode: url.searchParams.get('mode') || 'plan', grid: false }), 'image/svg+xml');
        if (url.pathname === '/api/events') {
          response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
          response.write(`data: ${store.get().revision}\n\n`); clients.add(response);
          request.on('close', () => clients.delete(response)); return;
        }
        if (url.pathname === '/') { response.writeHead(302, { Location: '/electrical/' }); response.end(); return; }
        const name = url.pathname === '/electrical/' ? 'index.html' : url.pathname.replace(/^\/electrical\//, '');
        if (url.pathname.startsWith('/electrical/') && assets.has(name)) {
          response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
          return send(response, 200, await readFile(join(ROOT,'electrical',name)), assets.get(name));
        }
        return send(response, 404, { error: 'Not found' });
      }
      if (request.method !== 'POST') return send(response, 405, { error: 'Method not allowed' });
      if (!request.headers['content-type']?.startsWith('application/json')) return send(response, 415, { error: 'Use application/json' });
      const chunks = []; let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > MAX_BODY) { send(response, 413, { error: 'Проєкт перевищує 16 МБ' }); request.destroy(); return; }
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      let state;
      if (url.pathname === '/api/commands') state = await store.apply(body.expectedRevision, body.commands);
      else if (url.pathname === '/api/history') state = await store.history(body.expectedRevision, body.action);
      else if (url.pathname === '/api/import') state = await store.replace(body.expectedRevision, body.project);
      else return send(response, 404, { error: 'Not found' });
      for (const client of clients) client.write(`data: ${state.revision}\n\n`);
      send(response, 200, state);
    } catch (error) { if (!response.headersSent) send(response, error.status ?? 400, { error: error.message }); }
  });
  server.requestTimeout = 15000;
  const heartbeat = setInterval(() => { for (const client of clients) client.write(': ping\n\n'); }, 15000);
  heartbeat.unref();
  await new Promise((accept, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', accept); });
  return { server, store, close: async () => { clearInterval(heartbeat); for (const c of clients) c.end(); server.closeIdleConnections(); await new Promise((r) => server.close(r)); } };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.RPLANNER_PORT ?? 4319);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('RPLANNER_PORT must be 1024–65535');
  const app = await startServer({ port, directory: process.env.RPLANNER_DATA_DIR || undefined });
  console.error(`Електроплан: http://127.0.0.1:${port}/electrical/`);
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => { void app.close().then(() => process.exit(0)); });
}
