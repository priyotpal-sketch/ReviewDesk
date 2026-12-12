import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sample,
  parseDiff,
  checks,
  pullRef,
  modelInput,
  validateAI,
  decodeModel,
} from '../src/engine.mjs';
import { api } from '../src/service.mjs';
import { storeDB } from '../src/storage.mjs';
import { openDB, makeServer } from '../server/local.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
function rig(t) {
  const conn = openDB(':memory:');
  t.after(() => conn.close());
  const db = storeDB(conn);
  async function call(method, url, body, who = 'test-owner', extra = {}) {
    const r = await api(
      new Request('https://review.test/api/' + url, {
        method,
        headers: { 'Content-Type': 'application/json', ...extra.headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { owner: who, db, ...extra },
    );
    return { status: r.status, data: await r.json() };
  }
  return { db, call };
}
test('unified diff keeps real old and new coordinates', () => {
  const files = parseDiff(sample);
  assert.deepEqual(
    files.map((f) => [f.path, f.added, f.removed]),
    [
      ['src/scores.js', 3, 1],
      ['src/cache.py', 2, 1],
    ],
  );
  assert.deepEqual(
    checks(files).map((x) => [x.file, x.line]),
    [
      ['src/scores.js', 2],
      ['src/scores.js', 3],
      ['src/cache.py', 1],
    ],
  );
});
test('multiple hunks and file delimiters appearing in content', () => {
  const f = parseDiff(
    '--- a/a.js\n+++ b/a.js\n@@ -2 +2 @@\n-x\n+++ syntax\n@@ -30 +30 @@\n-y\n+debugger;',
  );
  assert.equal(f[0].rows[1].text, '++ syntax');
  assert.equal(checks(f)[0].line, 30);
});
test('rejects incomplete, huge and invalid patches', () => {
  for (const s of ['text', '', 'a'.repeat(120001), '--- a/x\n+++ b/x\n@@ -0,0 +1,2 @@\n+one'])
    assert.throws(() => parseDiff(s));
});
test('deletion-only patches do not produce AI or rule evidence', () => {
  const f = parseDiff('--- a/foo.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-except:');
  assert.equal(f[0].path, 'foo.py');
  assert.deepEqual(checks(f), []);
  assert.equal(modelInput(f).total, 0);
});
test('accepts canonical GitHub PR links only', () => {
  assert.equal(pullRef('https://github.com/x/y/pull/123/files#abc').number, '123');
  for (const s of [
    'https://github.com.example/x/y/pull/1',
    'http://github.com/x/y/pull/1',
    'https://github.com/x/../pull/1',
    'file:///x',
  ])
    assert.throws(() => pullRef(s));
});
test('model output must have valid structure, source and added-line evidence', () => {
  const { rows } = modelInput(parseDiff(sample));
  const good = {
    file: rows[0].file,
    line: rows[0].line,
    title: 'Check order',
    detail: 'Confirm numeric ordering.',
    severity: 'warning',
  };
  assert.deepEqual(
    validateAI(
      {
        findings: [
          good,
          good,
          { ...good, line: 999 },
          { ...good, file: 'not.js' },
          { ...good, severity: 'unexpected' },
        ],
      },
      rows,
    ),
    [{ ...good, source: 'AI' }],
  );
  assert.throws(() => decodeModel('not JSON'));
  assert.throws(() => validateAI({}, rows));
  assert.deepEqual(decodeModel('\x60\x60\x60json\n{"findings":[]}\n\x60\x60\x60'), {
    findings: [],
  });
});
test('sample creates a real saved review; re-open and delete are scoped', async (t) => {
  const { call } = rig(t);
  const { data: r, status } = await call('POST', 'reviews', { kind: 'sample' });
  assert.equal(status, 201);
  assert.equal((await call('GET', 'reviews/' + r.id)).data.id, r.id);
  assert.equal((await call('GET', 'reviews', undefined, 'other')).data.items.length, 0);
  assert.equal((await call('DELETE', 'reviews/' + r.id, undefined, 'other')).status, 404);
  assert.equal((await call('DELETE', 'reviews/' + r.id)).status, 200);
  assert.equal((await call('GET', 'reviews/' + r.id)).status, 404);
});
test('pasted changes have no dummy AI findings', async (t) => {
  const { call } = rig(t);
  const r = await call('POST', 'reviews', { kind: 'diff', diff: sample });
  assert.equal(r.status, 201);
  assert.equal(r.data.ai, null);
  assert.ok(r.data.findings.every((f) => f.source === 'Rule'));
});
test('private API requires a visitor, rejects cross-origin writes and wrong content type', async (t) => {
  const { call } = rig(t);
  assert.equal((await call('GET', 'reviews', undefined, '')).status, 401);
  assert.equal(
    (
      await call('POST', 'reviews', { kind: 'sample' }, 'ok', {
        headers: { Origin: 'https://other.test' },
      })
    ).status,
    403,
  );
  assert.equal(
    (await call('POST', 'reviews', {}, 'ok', { headers: { 'Content-Type': 'text/plain' } })).status,
    415,
  );
});
test('only newest forty reviews are kept per owner', async (t) => {
  const { call } = rig(t);
  for (let i = 0; i < 42; i++) await call('POST', 'reviews', { kind: 'sample' });
  assert.equal((await call('GET', 'reviews')).data.items.length, 40);
});
test('public GitHub file import reports skipped files and verifies head', async (t) => {
  const { call } = rig(t);
  const net = async (u) =>
    Response.json(
      u.includes('/files?')
        ? [
            { filename: 'a.js', patch: '@@ -1 +1 @@\n-x\n+debugger;', additions: 1, deletions: 1 },
            { filename: 'photo.png' },
          ]
        : {
            title: 'Improve scores',
            head: { sha: 'abc123' },
            base: { sha: 'def456' },
            changed_files: 3,
          },
    );
  const r = await call(
    'POST',
    'reviews',
    { kind: 'github', url: 'https://github.com/org/repo/pull/1' },
    'test-owner',
    { net },
  );
  assert.equal(r.status, 201);
  assert.equal(r.data.omitted, 2);
  assert.equal(r.data.sha, 'abc123');
  assert.equal(r.data.findings[0].line, 1);
});
test('GitHub error messages preserve recovery route', async (t) => {
  const { call } = rig(t);
  for (const [code, status] of [
    [404, 404],
    [429, 503],
  ])
    assert.equal(
      (
        await call(
          'POST',
          'reviews',
          { kind: 'github', url: 'https://github.com/org/repo/pull/1' },
          'ok',
          { net: async () => new Response('', { status: code }) },
        )
      ).status,
      status,
    );
});
test('PR revision changes abort without storing stale data', async (t) => {
  const { call } = rig(t);
  let i = 0;
  const net = async (u) =>
    Response.json(u.includes('files?') ? [] : { head: { sha: String(i++) }, base: { sha: 'b' } });
  const r = await call(
    'POST',
    'reviews',
    { kind: 'github', url: 'https://github.com/org/repo/pull/1' },
    'ok',
    { net },
  );
  assert.equal(r.status, 409);
  assert.equal((await call('GET', 'reviews', undefined, 'ok')).data.items.length, 0);
});
test('Ollama adapter consumes documented chat format and preserves rules', async (t) => {
  const { call } = rig(t),
    doc = (await call('POST', 'reviews', { kind: 'sample' })).data,
    route = 'reviews/' + doc.id + '/ollama';
  const net = async (url, opts) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    const q = JSON.parse(opts.body);
    assert.equal(q.stream, false);
    assert.equal(q.format, 'json');
    return Response.json({
      message: {
        content: JSON.stringify({
          findings: [
            {
              file: 'src/scores.js',
              line: 2,
              title: 'Verify numeric ordering',
              detail: 'Use an explicit numeric comparator if required.',
              severity: 'warning',
            },
          ],
        }),
      },
    });
  };
  assert.equal((await call('POST', route, {})).status, 503);
  const r = await call('POST', route, {}, 'test-owner', { net, ollama: 'test-model' });
  assert.equal(r.status, 200);
  assert.equal(r.data.findings.filter((f) => f.source === 'AI').length, 1);
  assert.equal(r.data.findings.filter((f) => f.source === 'Rule').length, 3);
  const other = await call('POST', 'reviews/' + doc.id + '/ai', { result: { findings: [] } });
  assert.equal(other.data.findings.length, 3);
});
test('local SQLite survives connection restarts', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'reviewdesk-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'r.sqlite');
  let conn = openDB(file);
  const stored = { id: 'one', created: new Date().toISOString(), title: 'Persistence' };
  await storeDB(conn).put('local', stored);
  conn.close();
  conn = openDB(file);
  assert.deepEqual(await storeDB(conn).get('local', 'one'), stored);
  conn.close();
});
test('loopback HTTP serves the UI, static modules and working REST routes', async (t) => {
  const conn = openDB(':memory:'),
    s = makeServer({ db: storeDB(conn) });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(async () => {
    await new Promise((r) => s.close(r));
    conn.close();
  });
  const base = 'http://127.0.0.1:' + s.address().port;
  for (const url of ['/', '/theme.css', '/ui.js', '/engine.mjs'])
    assert.equal((await fetch(base + url)).status, 200);
  const r = await fetch(base + '/api/reviews', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'diff', diff: sample }),
  });
  assert.equal(r.status, 201);
  assert.equal((await r.json()).findings.length, 3);
});
