import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { ProjectStore } from './store.mjs';
import { CATALOG, diagnostics } from '../electrical/model.mjs';
import { renderPlan } from '../electrical/render.mjs';
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const WORKSPACE_ID = createHash('sha256').update(ROOT).digest('hex').slice(0, 16);
export const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
// Fingerprint of the code a running server executes. The MCP adapter compares it to detect a server left running from older code.
const SERVER_CODE = ['package.json', 'tools/server.mjs', 'tools/store.mjs', 'electrical/model.mjs', 'electrical/render.mjs'];
export const CODE_VERSION = SERVER_CODE.reduce((hash, file) => hash.update(readFileSync(join(ROOT, file))), createHash('sha256')).digest('hex').slice(0, 16);
export const VIEW_MODES = ['plan', 'wiring'];
const MAX_BODY = 16_000_000;
const assets = new Map([['index.html','text/html'],['styles.css','text/css'],['app.mjs','text/javascript'],['model.mjs','text/javascript'],['render.mjs','text/javascript']]);
// launchedBy 'mcp' marks a background server started by tools/mcp.mjs; only such a server accepts POST /api/shutdown.
export async function startServer({ port = 4319, directory = join(ROOT, '.rplanner'), launchedBy = 'manual', codeVersion = CODE_VERSION, onShutdown } = {}) {
  const store = await new ProjectStore(directory).open();
  const clients = new Set();
  const send = (response, status, value, type = 'application/json', headers = {}) => {
    response.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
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
        if (url.pathname === '/api/health') return send(response, 200, { app: 'rplanner-electrical', workspaceId: WORKSPACE_ID, version: VERSION, codeVersion, launchedBy });
        if (url.pathname === '/api/state') return send(response, 200, store.get());
        if (url.pathname === '/api/catalog') return send(response, 200, CATALOG);
        if (url.pathname === '/api/diagnostics') return send(response, 200, diagnostics(store.get().project));
        if (url.pathname === '/api/view') {
          const { project } = store.get();
          const floorId = url.searchParams.get('floorId') || project.floors[0].id;
          const mode = url.searchParams.get('mode') || 'plan';
          if (!VIEW_MODES.includes(mode)) return send(response, 400, { error: `mode: очікується ${VIEW_MODES.join(' або ')}` });
          return send(response, 200, renderPlan(project, { floorId, mode, grid: false }), 'image/svg+xml', { 'X-RPlanner-Floor': floorId });
        }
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
      if (url.pathname === '/api/shutdown') {
        if (launchedBy !== 'mcp' || !onShutdown) return send(response, 403, { error: 'Сервер запущено вручну. Зупиніть його в терміналі (Ctrl+C).' });
        if (body?.workspaceId !== WORKSPACE_ID) return send(response, 403, { error: 'Інший робочий простір' });
        send(response, 202, { stopping: true });
        setImmediate(onShutdown); return;
      }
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
  const launchedBy = process.env.RPLANNER_LAUNCHED_BY === 'mcp' ? 'mcp' : 'manual';
  let app;
  const stop = () => { void app.close().then(() => process.exit(0)); };
  app = await startServer({ port, directory: process.env.RPLANNER_DATA_DIR || undefined, launchedBy, onShutdown: stop });
  console.error(`Електроплан: http://127.0.0.1:${port}/electrical/`);
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, stop);
}
