import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { makeServer, openDB } from '../server/local.mjs';
import { storeDB } from '../src/storage.mjs';
import {
  analyseFile,
  projectFiles,
  testCases,
  dependencyLinks,
  repositoryRef,
  localAnswer,
} from '../src/insights.mjs';
import { repositorySnapshot, commentText } from '../src/repository.mjs';
import { workflowSource } from '../scripts/workflow.mjs';

const code =
  'long long sum(const vector<int>& nums) {\nlong long total=0;\nfor(int i=0; i<=nums.size(); ++i){total+=nums[i];}\nreturn total;\n}';
const snippet = { kind: 'snippet', language: 'cpp', code };
const xfile = (code, path = 'test.cpp') => projectFiles([{ code, path }])[0];
const sha = 'a'.repeat(40),
  baseSha = 'b'.repeat(40);
const meta = {
  head: { sha },
  base: { sha: baseSha },
  state: 'open',
  title: 'Add loop',
  changed_files: 1,
};
const patch = {
  filename: 'src/sum.cpp',
  additions: 5,
  deletions: 0,
  patch:
    '@@ -0,0 +1,5 @@\n' +
    code
      .split('\n')
      .map((x) => '+' + x)
      .join('\n'),
};
const entries = [
  { path: 'src/app.js', code: "import { sum } from './sum.js';\nconsole.log(sum([1,2]));" },
  { path: 'src/sum.js', code: 'export function sum(arr){return arr.reduce((a,b)=>a+b,0)}' },
];

test('C++ parameters by reference do not allocate a new vector', () => {
  const file = xfile(code),
    info = analyseFile(file);
  assert.equal(info.time, 'O(n)');
  assert.equal(info.space, 'O(1) visible');
  assert.match(analyseFile(xfile('vector<int> tmp(n);')).space, /O\(n\)/);
  assert.match(
    localAnswer('What is the time complexity?', { files: [file], findings: [] }, 0),
    /O\(n\)/,
  );
  assert.ok(testCases(file).some((x) => x.expect.includes('2147483648')));
  assert.ok(testCases(file).some((x) => x.input === '[]'));
});
test('Nested, sequential, geometric and recursive control flow have distinct estimates', () => {
  const inspect = (s) => analyseFile(xfile(s));
  assert.equal(inspect('for(int i=0;i<n;i++){for(int j=0;j<n;j++){total++;}}').time, 'O(n^2)');
  assert.equal(inspect('for(int i=0;i<n;i++){a++;}\nfor(int j=0;j<n;j++){b++;}').time, 'O(n)');
  assert.equal(inspect('for(int i=1;i<n;i*=2){a++;}').time, 'O(log n)');
  assert.equal(inspect('int f(int n) { return n ? f(n-1) : 0; }').time, 'Needs recurrence');
  assert.equal(
    analyseFile(xfile('for x in a:\n  for y in b:\n    print(x,y)', 'f.py')).time,
    'O(n^2)',
  );
  assert.match(inspect('sort(v.begin(),v.end());').time, /n log n/);
  assert.ok(testCases(xfile('int search(int target);')).some((x) => x.name === 'Absent target'));
});
test('Snapshot pins the tree, skips generated files and traces a relative import', async () => {
  const seen = [];
  const result = await repositorySnapshot('https://github.com/org/repo.git', async (url) => {
    seen.push(url);
    if (url.endsWith('commits/HEAD'))
      return Response.json({ sha, commit: { tree: { sha: baseSha } } });
    if (url.includes('trees/' + baseSha))
      return Response.json({
        tree: [...entries, { path: 'node_modules/omit.js' }].map((x, i) => ({
          path: x.path,
          size: 40,
          type: 'blob',
          sha: String(i).repeat(40),
        })),
      });
    const entry = entries[Number(url.at(-1))];
    return Response.json({
      encoding: 'base64',
      content: Buffer.from(entry.code).toString('base64'),
    });
  });
  assert.equal(seen.length, 4);
  assert.equal(result.sha, sha);
  assert.deepEqual(dependencyLinks(result.files), [{ from: 'src/app.js', to: 'src/sum.js' }]);
  assert.throws(() => repositoryRef('https://github.com/org/..'));
  assert.throws(() => repositoryRef('https://github.com/org/...git'));
  assert.throws(() => projectFiles(Array(41).fill(entries[0])));
  assert.throws(() => projectFiles([{ path: 'dist/bundle.js', code: 'secret' }]));
});

async function start(
  t,
  net = () => {
    throw Error('Unexpected request');
  },
  options = {},
) {
  const sql = openDB(':memory:');
  const server = makeServer({ db: storeDB(sql), sql, net, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    sql.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  return (path, body, cookie = '', origin = base) =>
    fetch(base + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { origin, cookie, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    });
}
const cookie = (r) => r.headers.get('set-cookie').split(';')[0];
test('SQLite accounts keep guest and personal reviews separate and expire sessions on logout', async (t) => {
  const call = await start(t);
  const cred = { name: 'qa-user', password: 'test-only-2026' };
  const guest = await (await call('reviews', snippet)).json();
  assert.equal((await call('account/register', cred, '', 'https://invalid.test')).status, 403);
  const reg = await call('account/register', cred);
  assert.equal(reg.status, 200);
  assert.match(reg.headers.get('set-cookie'), /HttpOnly/);
  const sid = cookie(reg);
  assert.equal((await call('reviews/' + guest.id, null, sid)).status, 404);
  const doc = await (await call('reviews', snippet, sid)).json();
  assert.equal((await call('reviews/' + doc.id)).status, 404);
  const summary = await (await call('dashboard', null, sid)).json();
  assert.equal(summary.data.length, 1);
  assert.equal(summary.data[0].warnings, 1);
  await call('account/logout', {}, sid);
  assert.equal((await call('reviews/' + doc.id, null, sid)).status, 404);
  assert.equal((await call('account/login', { ...cred, password: 'incorrect-123' })).status, 401);
  const active = cookie(await call('account/login', cred));
  assert.equal((await call('reviews/' + doc.id, null, active)).status, 200);
});

test('Model chat sends selected code and its dependency to the configured local model', async (t) => {
  let request;
  const call = await start(
    t,
    async (url, opt) => {
      assert.equal(url, 'http://127.0.0.1:11434/api/chat');
      request = JSON.parse(opt.body);
      return Response.json({ message: { content: 'Check line 2.' } });
    },
    { ollama: 'test-model' },
  );
  const doc = await (await call('reviews', { kind: 'files', entries })).json();
  const path = 'reviews/' + doc.id + '/chat';
  assert.equal((await call(path, { question: 'Explain this', index: 3 })).status, 400);
  const result = await (
    await call(path, {
      question: 'Explain this',
      index: 0,
      history: [{ role: 'system', text: 'example' }],
    })
  ).json();
  assert.equal(result.answer, 'Check line 2.');
  const payload = JSON.parse(request.messages[1].content);
  assert.equal(request.model, 'test-model');
  assert.equal(payload.selected.path, entries[0].path);
  assert.equal(payload.related[0].path, entries[1].path);
  assert.equal(payload.history[0].role, 'user');
});
test('OAuth callback checks state and PKCE, posting needs the exact preview and a fresh PR', async (t) => {
  const posts = [];
  let current = meta,
    verifier = '';
  const net = async (url, opt) => {
    const path = new URL(url).pathname;
    if (path === '/login/oauth/access_token') {
      verifier = JSON.parse(opt.body).code_verifier;
      return Response.json({ access_token: 'test-only', scope: 'read:user,public_repo' });
    }
    assert.equal(opt.headers.Authorization, 'Bearer test-only');
    if (path === '/user') return Response.json({ id: 123, login: 'test-account' });
    if (path.endsWith('/files')) return Response.json([patch]);
    if (path.endsWith('/pulls/1')) return Response.json(current);
    if (path.endsWith('/comments') && opt.method === 'POST') {
      posts.push(JSON.parse(opt.body).body);
      return Response.json(
        { html_url: 'https://github.com/org/repo/pull/1#issuecomment-1' },
        { status: 201 },
      );
    }
    throw Error('Unexpected remote request');
  };
  const call = await start(t, net, {
    settings: { clientID: 'test', secret: 'test-only', allowComments: true },
  });
  const init = await call('auth/github');
  const params = new URL(init.headers.get('location')).searchParams;
  const state = params.get('state');
  assert.ok(state);
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.equal(
    (await call('auth/callback?code=a&state=bad', null, cookie(init))).headers.get('location'),
    '/?login=expired',
  );
  const callback = 'auth/callback?code=a&state=' + state;
  const signed = await call(callback, null, cookie(init));
  assert.equal(signed.headers.get('location'), '/');
  assert.equal(
    createHash('sha256').update(verifier).digest('base64url'),
    params.get('code_challenge'),
  );
  const session = cookie(signed);
  assert.equal(
    (await call(callback, null, cookie(init))).headers.get('location'),
    '/?login=expired',
  );
  const profile = await (await call('account', null, session)).json();
  assert.equal(profile.canPost, true);
  assert.doesNotMatch(JSON.stringify(profile), /test-only/);
  const doc = await (
    await call('reviews', { kind: 'github', url: 'https://github.com/org/repo/pull/1' }, session)
  ).json();
  assert.equal(doc.sha, sha);
  const path = 'reviews/' + doc.id + '/publish';
  const approval = { approved: true, text: commentText(doc), sha };
  assert.equal((await call(path, approval)).status, 403);
  assert.equal((await call(path, { ...approval, approved: false }, session)).status, 409);
  assert.equal((await call(path, { ...approval, text: 'altered' }, session)).status, 409);
  current = { ...meta, base: { sha: 'c'.repeat(40) } };
  assert.equal((await call(path, approval, session)).status, 409);
  assert.equal(posts.length, 0);
  current = meta;
  assert.equal((await call(path, approval, session)).status, 200);
  assert.equal((await call(path, approval, session)).status, 409);
  assert.deepEqual(posts, [approval.text]);
});

test('Embedded Actions script reviews automatically and publishes an approved report only once', async () => {
  const script = workflowSource
    .split("<<'REVIEWDESK_SCRIPT'\n")[1]
    .split('\n          REVIEWDESK_SCRIPT')[0]
    .replace(/^          /gm, '')
    .replace(/^import .+$/gm, '');
  const AsyncFunction = (async () => {}).constructor;
  const run = new AsyncFunction(
    'process',
    'fetch',
    'readFileSync',
    'appendFileSync',
    'createHash',
    script,
  );
  let summary = '';
  const comments = [];
  const net = async (url, opt) => {
    assert.match(url, /^https:\/\/api\.github\.com\/repos\/org\/repo\//);
    if (url.includes('/comments')) {
      if (opt.method === 'POST') {
        comments.push({ user: { login: 'github-actions[bot]' }, body: JSON.parse(opt.body).body });
        return Response.json({}, { status: 201 });
      }
      return Response.json(comments);
    }
    return Response.json(url.includes('/files?') ? [patch] : meta);
  };
  const execute = (inputs, ref = 'main') =>
    run(
      {
        env: {
          GITHUB_REPOSITORY: 'org/repo',
          GITHUB_REF: 'refs/heads/' + ref,
          GITHUB_EVENT_NAME: inputs ? 'workflow_dispatch' : 'pull_request',
          REVIEW_TOKEN: 'unit-test',
        },
      },
      net,
      () =>
        JSON.stringify({
          number: 1,
          pull_request: meta,
          repository: { default_branch: 'main' },
          inputs,
        }),
      (_, report) => {
        summary = report;
      },
      createHash,
    );
  await execute();
  assert.match(summary, /Check the upper boundary/);
  assert.equal(comments.length, 0);
  const fingerprint = summary.match(/[a-f0-9]{64}/)[0];
  const inputs = { pr: '1', commit: sha, fingerprint };
  await assert.rejects(execute({ ...inputs, fingerprint: 'different' }), /approval/);
  await assert.rejects(execute(inputs, 'feature'), /default branch/);
  assert.equal(comments.length, 0);
  await execute(inputs);
  await execute(inputs);
  assert.equal(comments.length, 1);
  assert.ok(comments[0].body.includes(fingerprint));
});
