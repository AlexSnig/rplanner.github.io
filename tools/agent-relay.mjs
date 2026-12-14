// Passes agent commands from local processes (the MCP server) to open editor tabs.
// A tab listens on an event stream and posts results back, so no WebSocket package is needed.
import { randomUUID } from 'node:crypto';

const CALL_TIMEOUT = 60_000;

export function createAgentRelay({ send, readBody }) {
  const tabs = new Map();

  function fail(status, message) {
    throw Object.assign(new Error(message), { status });
  }

  function listen(req, res) {
    const id = randomUUID().slice(0, 8);
    const tab = { id, res, pending: new Map(), connectedAt: new Date().toISOString() };
    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    });
    const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
    res.on('close', () => {
      clearInterval(ping);
      tabs.delete(id);
      for (const call of tab.pending.values()) call.reject(Object.assign(
        new Error('The editor tab was closed or reloaded. Read the project again before retrying.'), { status: 503 }));
    });
    tabs.set(id, tab);
    res.write(`event: connected\ndata: ${JSON.stringify({ id })}\n\n`);
  }

  function pick(id) {
    if (id) return tabs.get(id) ?? fail(404, `No connected editor tab "${id}". Open tabs: ${[...tabs.keys()].join(', ') || 'none'}.`);
    if (tabs.size === 1) return tabs.values().next().value;
    if (!tabs.size) fail(503, 'No editor tab is connected. Open the editor in a browser (open_editor) and check that its "Агент" button is on.');
    fail(409, `Several editor tabs are open. Pass one of these as "tab": ${[...tabs.keys()].join(', ')}.`);
  }

  function call(tab, command, args) {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => settle(reject)(Object.assign(
        new Error('The editor did not answer in time. Read the project again before retrying.'), { status: 504 })), CALL_TIMEOUT);
      const settle = done => value => { clearTimeout(timer); tab.pending.delete(id); done(value); };
      tab.pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      tab.res.write(`event: call\ndata: ${JSON.stringify({ id, command, args })}\n\n`);
    });
  }

  async function json(req) {
    if (!req.headers['content-type']?.startsWith('application/json')) fail(415, 'Expected application/json');
    try { return JSON.parse(await readBody(req)); } catch (error) {
      if (error.status) throw error;
      fail(400, 'Invalid JSON');
    }
  }

  // Returns false when the path is not an agent endpoint.
  return async function handle(req, res, url) {
    if (!url.pathname.startsWith('/agent/')) return false;
    const route = `${req.method} ${url.pathname}`;
    const browser = req.headers['sec-fetch-site'] || req.headers.origin;
    if (route === 'GET /agent/events' || route === 'POST /agent/result') {
      // Only the editor page itself may act as a tab.
      if (req.headers['sec-fetch-site'] !== 'same-origin') fail(403, 'Origin not allowed');
    } else if (browser) {
      // Web pages, including other local ones, must not issue commands.
      fail(403, 'Browser requests are not allowed');
    }
    switch (route) {
      case 'GET /agent/events':
        listen(req, res);
        break;
      case 'POST /agent/result': {
        const { tab, id, result, error } = await json(req);
        const pending = tabs.get(tab)?.pending.get(id);
        if (pending && error) pending.reject(Object.assign(new Error(error), { status: 422 }));
        else pending?.resolve(result);
        send(res, 200, { received: Boolean(pending) });
        break;
      }
      case 'GET /agent/tabs':
        send(res, 200, [...tabs.values()].map(({ id, connectedAt }) => ({ id, connectedAt })));
        break;
      case 'POST /agent/call': {
        const { tab, command, args = {} } = await json(req);
        send(res, 200, { result: await call(pick(tab), command, args) ?? null });
        break;
      }
      default:
        send(res, 404, { error: 'Not found' });
    }
    return true;
  };
}
