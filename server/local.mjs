import { localAccounts } from './accounts.mjs';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { api } from '../src/service.mjs';
import { storeDB } from '../src/storage.mjs';
export function openDB(file) {
  const db = new DatabaseSync(file);
  db.exec(readFileSync(new URL('../drizzle/0001_reviews.sql', import.meta.url), 'utf8'));
  const prepare = (s) => ({
    bind: (...a) => {
      const st = db.prepare(s);
      return {
        all: () => ({ results: st.all(...a) }),
        first: () => st.get(...a),
        run: () => st.run(...a),
      };
    },
  });
  return {
    prepare,
    batch(ops) {
      db.exec('BEGIN');
      try {
        for (const op of ops) op.run();
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    close() {
      db.close();
    },
  };
}
const files = {
  '/reviewdesk.yml': ['../.github/workflows/reviewdesk.yml', 'text/plain'],
  '/insights.mjs': ['../src/insights.mjs', 'text/javascript'],
  '/repository.mjs': ['../src/repository.mjs', 'text/javascript'],
  '/service.mjs': ['../src/service.mjs', 'text/javascript'],
  '/': ['index.html', 'text/html'],
  '/ui.js': ['ui.js', 'text/javascript'],
  '/theme.css': ['theme.css', 'text/css'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/stream.mjs': ['../src/stream.mjs', 'text/javascript'],
  '/flow.mjs': ['../src/flow.mjs', 'text/javascript'],
  '/engine.mjs': ['../src/engine.mjs', 'text/javascript'],
};
export function makeServer({ db, net = fetch, ollama = null, sql = null, settings = {} }) {
  const accounts = sql ? localAccounts(sql, db, net, settings) : null;
  return http.createServer(async (req, res) => {
    try {
      const expected = '127.0.0.1:' + req.socket.localPort;
      const host = req.headers.host;
      if (host !== expected && host !== 'localhost:' + req.socket.localPort) {
        res.writeHead(403);
        return res.end('Loopback host only');
      }
      const url = new URL(req.url, 'http://' + host);
      let response;
      if (url.pathname.startsWith('/api/')) {
        const init = { method: req.method, headers: req.headers };
        if (!['GET', 'HEAD'].includes(req.method)) {
          init.body = req;
          init.duplex = 'half';
        }
        const request = new Request(url, init);
        response = await accounts?.route(request);
        if (!response) {
          const user = accounts?.identity(request);
          response = await api(request, {
            owner: user?.owner || 'local-workspace',
            db,
            net: user ? accounts.authenticatedNet(user) : net,
            ollama,
          });
        }
      } else if (req.method === 'GET' && files[url.pathname]) {
        const [f, type] = files[url.pathname];
        response = new Response(readFileSync(new URL('../public/' + f, import.meta.url)), {
          headers: {
            'Content-Type': type + '; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
          },
        });
      } else response = new Response('Not found', { status: 404 });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500);
      res.end('Request failed');
    }
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const envPath = fileURLToPath(new URL('../.env', import.meta.url));
  if (existsSync(envPath)) process.loadEnvFile(envPath);
  const folder = new URL('../data/', import.meta.url);
  mkdirSync(folder, { recursive: true });
  const db = openDB(fileURLToPath(new URL('reviews.sqlite', folder)));
  const port = Number(process.env.PORT || 4173);
  const server = makeServer({
    db: storeDB(db),
    sql: db,
    ollama: process.env.OLLAMA_MODEL || null,
    settings: {
      clientID: process.env.GITHUB_CLIENT_ID,
      secret: process.env.GITHUB_CLIENT_SECRET,
      allowComments: process.env.GITHUB_COMMENTS === 'true',
    },
  });
  server.on('error', (err) => {
    console.error(
      err.code === 'EADDRINUSE'
        ? 'Port ' +
            port +
            ' is already in use. Open the existing window or choose a different PORT in .env.'
        : err.message,
    );
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    const address = 'http://127.0.0.1:' + server.address().port;
    console.log('ReviewDesk is ready at ' + address);
    if (process.platform === 'win32' && process.argv.includes('--open')) {
      const browser = spawn('explorer.exe', [address], { windowsHide: true, stdio: 'ignore' });
      browser.on('error', () => console.log('Open ' + address + ' in your browser.'));
      browser.unref();
    }
  });
}
