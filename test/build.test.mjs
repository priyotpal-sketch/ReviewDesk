import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDB } from '../server/local.mjs';
import '../scripts/build.mjs';

const html = readFileSync(new URL('../dist/ReviewDesk.html', import.meta.url), 'utf8');
const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];

test('standalone file embeds assets and compiles without imports', () => {
  assert.doesNotMatch(html, /(?:src|href)="\/(?:ui\.js|icon\.svg|theme\.css)"/);
  assert.doesNotMatch(source, /^import /m);
  assert.match(source, /await offlineFetch\('\/api\//);
  assert.doesNotThrow(() => new Function(source));
  const markup = html.split('<script>')[0];
  const ids = Array.from(markup.matchAll(/\sid="([^"]+)"/g), (m) => m[1]);
  assert.equal(ids.length, new Set(ids).size);
  for (const match of source.matchAll(/\$\('#([\w-]+)'\)/g))
    assert.ok(ids.includes(match[1]), 'Missing element ' + match[1]);
});
test('portable in-memory API isolates sessions and handles the README example', async () => {
  const core = source.split('const offlineFetch = makePortableFetch')[0];
  // Exercise the built API adapter independently of the DOM.
  const create = new Function(core + '\nreturn () => makePortableFetch(api,temporaryStorage());')();
  const local = create();
  const post = async (code) =>
    (
      await local('/api/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'snippet', code, language: 'cpp' }),
      })
    ).json();
  const code = 'for (int i = 0; i <= nums.size(); ++i) total += nums[i];';
  const report = await post(code);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].line, 1);
  const fixed = await post(code.replace('<=', '<'));
  assert.equal(fixed.findings.length, 0);
  const history = async (app) => (await (await app('/api/reviews')).json()).items;
  assert.equal((await history(local)).length, 2);
  assert.equal((await history(create())).length, 0);
  await local('/api/reviews/' + report.id, { method: 'DELETE' });
  assert.equal((await history(local)).length, 1);
});
test('built Worker serves assets and requires a verified visitor for review endpoints', async (t) => {
  const { default: worker } = await import('../dist/server/index.js');
  const conn = openDB(':memory:');
  t.after(() => conn.close());
  const env = { DB: conn };
  const get = (path, headers = {}) =>
    worker.fetch(new Request('https://unit.test' + path, { headers }), env);
  assert.equal((await get('/')).status, 200);
  assert.equal((await get('/api/reviews')).status, 401);
  assert.equal((await get('/api/reviews', { 'oai-authenticated-user-id': 'unit' })).status, 200);
});

test('embedded standalone worker scans late defects and retains page access without imports', async () => {
  const core = source.split('const offlineFetch = makePortableFetch')[0];
  const workerText = new Function(core + '\nreturn scanWorkerText;')();
  assert.doesNotMatch(workerText, /^import /m);
  const messages = [];
  class WorkerGlobalScope {}
  const self = new WorkerGlobalScope();
  self.postMessage = (msg) => messages.push(structuredClone(msg));
  new Function('WorkerGlobalScope', 'self', workerText)(WorkerGlobalScope, self);
  const file = new Blob(['sum++;\n'.repeat(6100) + 'if(x=1) return;']);
  await self.onmessage({ data: { kind: 'files', entries: [{ file, path: 'x.cpp' }] } });
  const { result } = messages.at(-1);
  assert.equal(result.findings[0].line, 6101);
  assert.equal(messages.at(-2).stats.scanned, 6101);
  const page = new Function(core + '\nreturn readPage;')();
  assert.equal((await page(result.files[0], 38)).at(-1).line, 6101);
});
