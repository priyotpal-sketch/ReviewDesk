import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { ReviewError } from '../src/engine.mjs';
import { bounded } from '../src/service.mjs';
import { submitComment } from '../src/repository.mjs';

const derive = promisify(scrypt);
const random = () => randomBytes(32).toString('base64url');
const digest = (s) => createHash('sha256').update(s).digest('base64url');
const cookie = (req, name) =>
  req.headers
    .get('cookie')
    ?.split(/;\s*/)
    .find((p) => p.startsWith(name + '='))
    ?.slice(name.length + 1);
const setCookie = (name, value, age) =>
  name + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + age;
const response = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
const redirect = (url, headers = {}) =>
  new Response(null, {
    status: 303,
    headers: {
      Location: url,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      ...headers,
    },
  });
const sessionSeconds = 12 * 60 * 60;
export function localAccounts(sql, db, net, settings = {}) {
  const sessions = new Map(),
    pending = new Map(),
    failures = [];
  const { clientID, secret, allowComments = false } = settings;
  const githubReady = Boolean(clientID && secret);
  const query = (s, ...values) => sql.prepare(s).bind(...values);
  query(
    'CREATE TABLE IF NOT EXISTS local_users (name TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL)',
  ).run();
  query(
    'CREATE TABLE IF NOT EXISTS sent_comments (owner TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY(owner,revision))',
  ).run();
  function identity(req) {
    const key = digest(cookie(req, 'rd_session') || '');
    const session = sessions.get(key);
    if (!session || session.until < Date.now()) {
      sessions.delete(key);
      return { owner: 'local-workspace', name: 'Guest', type: 'guest' };
    }
    return session;
  }
  function issue(req, user) {
    sessions.delete(digest(cookie(req, 'rd_session') || ''));
    const token = random();
    sessions.set(digest(token), { ...user, until: Date.now() + sessionSeconds * 1000 });
    return { 'Set-Cookie': setCookie('rd_session', token, sessionSeconds) };
  }
  function authenticatedNet(user) {
    if (!user.token) return net;
    return (url, opts = {}) => {
      if (new URL(url).origin !== 'https://api.github.com') return net(url, opts);
      return net(url, {
        ...opts,
        redirect: 'error',
        headers: { ...opts.headers, Authorization: 'Bearer ' + user.token },
      });
    };
  }
  async function handle(req) {
    const u = new URL(req.url),
      path = u.pathname;
    for (const map of [sessions, pending])
      for (const [key, s] of map) if (s.until < Date.now()) map.delete(key);
    const user = identity(req);
    if (req.method === 'GET' && path === '/api/account')
      return response({
        name: user.name,
        type: user.type,
        githubReady,
        canPost: !!user.write,
        local: true,
      });
    if (path === '/api/auth/github' && req.method === 'GET') {
      if (!githubReady)
        throw new ReviewError('Configure the GitHub OAuth app in .env before signing in.');
      const verifier = random(),
        state = random(),
        callback = u.origin + '/api/auth/callback';
      pending.set(digest(state), { verifier, callback, until: Date.now() + 600000 });
      const params = new URLSearchParams({
        client_id: clientID,
        redirect_uri: callback,
        state,
        code_challenge: digest(verifier),
        code_challenge_method: 'S256',
        scope: allowComments ? 'read:user public_repo' : 'read:user',
      });
      return redirect('https://github.com/login/oauth/authorize?' + params, {
        'Set-Cookie': setCookie('rd_oauth', state, 600),
      });
    }
    if (path === '/api/auth/callback' && req.method === 'GET') {
      const key = cookie(req, 'rd_oauth'),
        attempt = pending.get(digest(key || ''));
      if (!attempt || attempt.callback !== u.origin + path || key !== u.searchParams.get('state'))
        return redirect('/?login=expired');
      pending.delete(digest(key));
      if (!u.searchParams.get('code')) return redirect('/?login=cancelled');
      try {
        const exchange = await net('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
          body: JSON.stringify({
            client_id: clientID,
            client_secret: secret,
            code: u.searchParams.get('code'),
            redirect_uri: attempt.callback,
            code_verifier: attempt.verifier,
          }),
        });
        const result = await exchange.json();
        if (!exchange.ok || !result.access_token) throw Error();
        const profile = await net('https://api.github.com/user', {
          headers: { Authorization: 'Bearer ' + result.access_token, 'User-Agent': 'ReviewDesk' },
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
        });
        const account = await profile.json();
        if (!profile.ok || !account.id || !account.login) throw Error();
        const grant =
          allowComments &&
          String(result.scope || '')
            .split(/[,\s]+/)
            .some((s) => s === 'public_repo' || s === 'repo');
        return redirect(
          '/',
          issue(req, {
            owner: 'github:' + account.id,
            name: account.login,
            type: 'github',
            token: result.access_token,
            write: grant,
          }),
        );
      } catch {
        return redirect('/?login=failed');
      }
    }
    const comment = /^\/api\/reviews\/([a-f0-9-]{36})\/publish$/.exec(path);
    if (
      !comment &&
      !['/api/account/register', '/api/account/login', '/api/account/logout'].includes(path)
    )
      return null;
    if (
      req.method !== 'POST' ||
      req.headers.get('origin') !== u.origin ||
      !/^application\/json\b/.test(req.headers.get('content-type') || '')
    )
      throw new ReviewError('Use the ReviewDesk form on this device.', 403);
    const raw = await bounded(req, 32000);
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new ReviewError('Invalid form.');
    }
    if (!body || typeof body !== 'object') throw new ReviewError('Invalid form.');
    if (comment) {
      if (!user.token || !user.write)
        throw new ReviewError('Sign in with GitHub and enable comment access first.', 403);
      const doc = await db.get(user.owner, comment[1]);
      if (!doc) throw new ReviewError('Review unavailable.', 404);
      const claims = {
        reserve: (revision) =>
          query(
            'INSERT OR IGNORE INTO sent_comments(owner,revision) VALUES(?,?)',
            user.owner,
            revision,
          ).run().changes === 1,
        release: (revision) =>
          query(
            'DELETE FROM sent_comments WHERE owner=? AND revision=?',
            user.owner,
            revision,
          ).run(),
      };
      return response(await submitComment(doc, body, authenticatedNet(user), claims));
    }
    if (path.endsWith('/logout')) {
      sessions.delete(digest(cookie(req, 'rd_session') || ''));
      return response({ ok: true }, 200, { 'Set-Cookie': setCookie('rd_session', '', 0) });
    }
    const name = String(body.name ?? '')
      .trim()
      .toLowerCase();
    if (
      !/^[a-z0-9_.-]{3,32}$/.test(name) ||
      typeof body.password !== 'string' ||
      body.password.length < 10 ||
      body.password.length > 128
    )
      throw new ReviewError('Use a 3–32 character username and a 10–128 character password.');
    while (failures.length && failures[0] < Date.now() - 60000) failures.shift();
    if (failures.length >= 12)
      throw new ReviewError('Please wait one minute before signing in again.', 429);
    failures.push(Date.now());
    const row = query('SELECT * FROM local_users WHERE name=?', name).first();
    const salt = row?.salt || random();
    const hash = await derive(body.password, salt, 64);
    if (path.endsWith('/register')) {
      if (
        !query(
          'INSERT OR IGNORE INTO local_users(name,salt,hash) VALUES(?,?,?)',
          name,
          salt,
          hash.toString('hex'),
        ).run().changes
      )
        throw new ReviewError('That username is taken.', 409);
    } else if (!row || !timingSafeEqual(Buffer.from(row.hash, 'hex'), hash))
      throw new ReviewError('Check your username and password.', 401);
    failures.pop();
    return response({ ok: true }, 200, issue(req, { name, type: 'local', owner: 'user:' + name }));
  }
  return {
    identity,
    authenticatedNet,
    async route(req) {
      try {
        return await handle(req);
      } catch (e) {
        return response(
          { error: e instanceof ReviewError ? e.message : 'Account action failed.' },
          e.status || 500,
        );
      }
    },
  };
}
