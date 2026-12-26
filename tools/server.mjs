import upgradePlannerPlan from '../files/js/v2/legacy-plan.js';
import { createServer } from 'node:http';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join, resolve, sep } from 'node:path';
import { createAgentRelay } from './agent-relay.mjs';
import { createBackups } from './backups.mjs';

const PORT = Number(process.env.RPLANNER_PORT ?? 4319);
const HOME_DIR = process.env.HOME;
const REPO_DIR = resolve(process.env.RPLANNER_REPO_DIR ?? fileURLToPath(new URL('../', import.meta.url)));
const STATE_DIR = resolve(process.env.RPLANNER_STATE_DIR ?? join(HOME_DIR, '.local', 'share', 'rplanner-v2'));
const STATE_FILE = join(STATE_DIR, 'remplanner-state.json');
const LEGACY_FILE = join(HOME_DIR, '.local', 'share', 'rplanner-fork', 'remplanner-state.json');
const MAX_BODY = 32 * 1024 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.plan': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
};

// Use a separate data directory. An interrupted import must not replace either
// an existing project or the user's last 22.5 file with an empty canvas.
async function readState(path) {
  try {
    const state = JSON.parse(await readFile(path, 'utf8'));
    const plan = upgradePlannerPlan(JSON.parse(state.data));
    return { save_id: String(state.save_id ?? 0), data: JSON.stringify(plan), visual: state.visual ?? '' };
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function persistState(state) {
  const tmp = STATE_FILE + '.tmp';
  await writeFile(tmp, JSON.stringify(state), { mode: 0o600, flush: true });
  await rename(tmp, STATE_FILE);
}

await mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
let plannerState = await readState(STATE_FILE);
if (!plannerState) {
  const legacy = !process.env.RPLANNER_STATE_DIR && await readState(LEGACY_FILE);
  plannerState = legacy || {
    save_id: '0', data: JSON.stringify({ v: 3, walls: {}, items: {}, rooms2: {} }), visual: '',
  };
  await persistState(plannerState);
}
let saving = false;
const backUp = createBackups(join(STATE_DIR, 'backups'));

function readVisual() {
  const { visual } = plannerState;
  if (typeof visual === 'string' && visual) {
    try { return JSON.parse(visual); } catch { /* keep opaque legacy data */ }
  }
  return visual;
}

// The saved version as a standalone .plan file, or null for an empty canvas. Boards may be filled in before anything is drawn.
function savedDocument() {
  const plan = JSON.parse(plannerState.data);
  return [plan.walls, plan.items, plan.boards].some(list => Object.keys(list || {}).length) ? { plan, visual: readVisual() } : null;
}

function send(res, status, body, contentType = 'application/json; charset=utf-8', extraHeaders = {}, isHead = false) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  if (isHead) res.end();
  else res.end(payload);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY) {
      const err = new Error('Payload too large');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const agentRelay = createAgentRelay({ send, readBody });

const server = createServer(async (req, res) => {
  const isHead = req.method === 'HEAD';
  try {
    const actualPort = server.address()?.port || PORT;
    const allowedHosts = new Set([`127.0.0.1:${actualPort}`, `localhost:${actualPort}`]);
    if (req.headers.host && !allowedHosts.has(req.headers.host)) {
      return send(res, 403, { error: 'Host not allowed' });
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || `127.0.0.1:${actualPort}`}`);
    const pathname = url.pathname;

    if (await agentRelay(req, res, url)) return;

    if ((req.method === 'GET' || isHead) && pathname === '/api/health') {
      return send(res, 200, {
        app: 'rplanner-fork',
        title: 'RemPlanner v2 (Fork)',
        repoDir: REPO_DIR,
        port: actualPort,
      }, 'application/json; charset=utf-8', {}, isHead);
    }

    if (pathname === '/room') {
      res.writeHead(302, { Location: `/room/${url.search}` });
      return res.end();
    }

    const relPath = pathname === '/room/'
      ? '/'
      : pathname.startsWith('/room/')
        ? pathname.slice('/room'.length)
        : pathname;

    // RemPlanner local API endpoints (/setup/api/*)
    if (relPath.startsWith('/setup/api/')) {
      const apiPath = relPath.replace(/\/+$/, '');

      if ((req.method === 'GET' || isHead) && apiPath === '/setup/api/planner') {
        const objectId = String(url.searchParams.get('object_id') || '1');
        return send(res, 200, {
          local: true,
          object_id: objectId,
          visitor_id: '1',
          session_id: '0',
          client_id: '0',
          save_id: plannerState.save_id,
          data: plannerState.data,
          chat_new_messages: 0,
          direct: false,
        }, 'application/json; charset=utf-8', {}, isHead);
      }

      if (req.method === 'POST' && apiPath === '/setup/api/planner/save') {
        if (req.headers.origin && req.headers.origin !== url.origin) {
          return send(res, 403, { error: 'Origin not allowed' });
        }
        const body = await readBody(req);
        let fields, plan;
        try {
          fields = req.headers['content-type']?.includes('application/json')
            ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body));
          plan = JSON.parse(fields.plan_data);
        } catch {
          return send(res, 400, { error: 'Expected a JSON project' });
        }
        // Reject outdated tabs and malformed/zip payloads before touching the disk.
        if (plan?.v !== 3 || ![plan.walls, plan.items, plan.rooms2].every(value =>
          value && typeof value === 'object' && !Array.isArray(value))) {
          return send(res, 422, { error: 'Expected a v3 plan' });
        }
        if (saving || String(fields.save_id) !== plannerState.save_id) {
          return send(res, 409, { error: 'Project has changed in another window' });
        }
        const next = {
          data: fields.plan_data,
          visual: fields.parent_id ? fields.visual_data || '' : fields.visual_data || plannerState.visual,
          save_id: String(Number(plannerState.save_id) + 1),
        };
        saving = true;
        try {
          // File imports and New project replace the working copy. Preserve the
          // preceding version as a standalone file outside the static directory.
          if (fields.parent_id) {
            const previous = savedDocument();
            if (previous) {
              const history = join(STATE_DIR, 'history');
              await mkdir(history, { recursive: true, mode: 0o700 });
              await writeFile(join(history, 'project-' + plannerState.save_id + '.plan'),
                JSON.stringify(previous), { mode: 0o600 });
            }
          } else {
            // A full disk or a bad backup directory must not stop the user from saving.
            await backUp(savedDocument).catch(error => console.error('Backup failed:', error.message));
          }
          await persistState(next);
          plannerState = next;
        } finally {
          saving = false;
        }
        return send(res, 200, {
          result: 'success',
          save_id: plannerState.save_id,
          chat_new_messages: 0,
          direct: false,
        });
      }

      if ((req.method === 'GET' || isHead) && apiPath === '/setup/api/planner/load_visual') {
        return send(res, 200, JSON.stringify(readVisual()), 'application/json; charset=utf-8', {}, isHead);
      }

      if (req.method === 'POST') await readBody(req);
      return send(res, 200, { result: 'success' }, 'application/json; charset=utf-8', {}, isHead);
    }

    if (req.method !== 'GET' && !isHead) {
      return send(res, 405, { error: 'Method not allowed' });
    }

    let decodedPath;
    try {
      decodedPath = decodeURIComponent(relPath);
    } catch {
      return send(res, 400, { error: 'Invalid URL encoding' });
    }

    const segments = decodedPath.split('/').filter(Boolean);
    if (segments.some((seg) => seg.startsWith('.'))) {
      return send(res, 404, { error: 'Not found' });
    }

    let targetPath = resolve(REPO_DIR, `.${decodedPath}`);
    if (targetPath !== REPO_DIR && !targetPath.startsWith(REPO_DIR + sep)) {
      return send(res, 403, { error: 'Forbidden' });
    }

    let info;
    try {
      info = await stat(targetPath);
    } catch {
      return send(res, 404, { error: 'Not found' });
    }

    if (info.isDirectory()) {
      if (!pathname.endsWith('/')) {
        res.writeHead(302, { Location: `${pathname}/${url.search}` });
        return res.end();
      }
      targetPath = join(targetPath, 'index.html');
      try {
        info = await stat(targetPath);
      } catch {
        return send(res, 404, { error: 'Not found' });
      }
    }

    if (!info.isFile()) {
      return send(res, 404, { error: 'Not found' });
    }

    const mime = MIME_TYPES[extname(targetPath).toLowerCase()] || 'application/octet-stream';
    const data = await readFile(targetPath);
    return send(res, 200, data, mime, {}, isHead);
  } catch (err) {
    if (!res.headersSent) {
      send(res, err.status || 500, { error: err.message || 'Internal server error' });
    }
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.error(`RemPlanner v2 (Fork): http://127.0.0.1:${server.address().port}/`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
  server.closeAllConnections(); // Editor tabs keep an event stream open.
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
