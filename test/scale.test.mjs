import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { checks, parseDiff, snippetDiff, modelInput } from '../src/engine.mjs';
import { analyseFile, projectFiles, testCases } from '../src/insights.mjs';
import { api, github } from '../src/service.mjs';
import {
  scanLarge,
  readLines,
  readPage,
  pageFor,
  modelBatches,
  reviewBatches,
} from '../src/stream.mjs';

const challenge = readFileSync(
  new URL('../examples/ranges.cpp', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');
const files = (text, lang = 'cpp') => parseDiff(snippetDiff(text, lang));
const inspect = (text, lang) => checks(files(text, lang));
const entry = (text, path = 'x.cpp') => ({ path, file: new Blob([text]) });
const large = (text, kind = 'files') => scanLarge({ kind, entries: [entry(text)] });

test('range search example flags all nine locations including the two wrong search directions', () => {
  const sample = files(challenge);
  const issues = checks(sample);
  assert.deepEqual(
    issues.map((x) => x.line),
    [10, 13, 16, 19, 31, 34, 42, 47, 48],
  );
  assert.match(issues[1].detail, /line 17/i);
  assert.match(issues[3].detail, /right = mid - 1/);
  assert.match(issues[5].detail, /left = mid \+ 1/);
  assert.match(issues[7].detail, /last - first \+ 1/);
  assert.equal(analyseFile(sample[0]).time, 'O(q log n)');
  assert.ok(testCases(sample[0]).some((x) => x.expect.includes('count 3')));
  const fixed = challenge
    .replace('q <=', 'q <')
    .replace('nums.size());', 'nums.size()) - 1;')
    .replaceAll('(left + right) / 2', 'left + (right - left) / 2')
    .replace(/(first = mid;\s*)left = mid \+ 1/, '$1right = mid - 1')
    .replace(/(last = mid;\s*)right = mid - 1/, '$1left = mid + 1')
    .replace('if (first =', 'if (first ==')
    .replace('last - first;', 'last - first + 1;')
    .replace('if (count = 0) count = 1;', '');
  assert.deepEqual(inspect(fixed), []);
});
test('renamed variables, aliased size, multiple statements per line, split condition and half-open controls', () => {
  const code =
    'int n=v.size(); int low=0, high=n;\nwhile(low <=\n high) {\n int k=low+(high-low)/2;\n if(v[k]==key){firstIndex=k;low=k+1;}\n}';
  assert.deepEqual(
    inspect(code).map((x) => x.line),
    [1, 5],
  );
  assert.deepEqual(inspect(code.replace('low <=', 'low <')), []);
  assert.deepEqual(inspect(code.replace('v[k]', 'other[k]').replace('low=k+1', 'high=k-1')), []);
  assert.deepEqual(inspect(code.replace('high=n', 'high=n-1').replace('low=k+1', 'high=k-1')), []);
  assert.ok(inspect(code.replace('low=k+1', 'low=k')).some((f) => /progress/.test(f.title)));
});
test('comments, strings, literal divisors, safe bounds, and multiline controls', () => {
  assert.deepEqual(
    inspect(
      '/*\nif(x=1) x/=0;\n*/\nconst char* s="if(n=2)"; // if(x=1)\nfor(int i=0;i<=a.size()-1;i++) {}',
    ),
    [],
  );
  assert.deepEqual(inspect("'''doc\nexcept:\n'''\n# return n / 0", 'python'), []);
  assert.deepEqual(inspect('const code = "console.log(x)";\n// values.sort()', 'javascript'), []);
  assert.deepEqual(
    inspect('if (\n x = 1) {}\nint y=x/0;\nif(a>b);\nint z=v[v.size()];\nif(i<i) return;').map(
      (f) => f.line,
    ),
    [2, 3, 4, 5, 6],
  );
  assert.equal(inspect('if(a) run();').length, 0);
  assert.equal(inspect('for(int i=0;i<n;--i) {}').length, 1);
  assert.equal(inspect('for i in range(len(a)+1):', 'python').length, 1);
});
test('diff uses context for reasoning but anchors only on changes and resets across gaps', () => {
  const diff =
    '--- a/a.cpp\n+++ b/a.cpp\n@@ -40,4 +40,5 @@\n int hi=a.size();\n while(lo<=hi){\n int mid=lo+(hi-lo)/2;\n+if(a[mid]==x)break;\n }';
  assert.deepEqual(
    checks(parseDiff(diff)).map((f) => f.line),
    [43],
  );
  assert.deepEqual(
    checks(
      parseDiff(
        '--- a/a.cpp\n+++ b/a.cpp\n@@ -1 +1 @@\n int hi=a.size();\n@@ -50,0 +51 @@\n+while(lo<=hi){int k=lo+(hi-lo)/2; if(a[k]==x)break;}',
      ),
    ),
    [],
  );
});
test('ordinary snippets, local projects and long minified lines no longer stop at old limits', () => {
  const text = 'int a=0;\n'.repeat(23000) + ' '.repeat(15000) + 'if(n=0) return;';
  assert.equal(inspect(text)[0].line, 23001);
  assert.equal(checks(projectFiles([{ path: 'x.cpp', code: text }]))[0].line, 23001);
  assert.equal(modelInput(files(text)).rows.at(-1).line, 23001);
});
test('byte offsets survive Unicode, CRLF, BOM, empty lines and one-byte reads', async () => {
  const bytes = new TextEncoder().encode('\uFEFFa\r\nπ\r🐈\n\nend');
  const mock = {
    stream: () =>
      new ReadableStream({
        start(c) {
          for (const byte of bytes) c.enqueue(Uint8Array.of(byte));
          c.close();
        },
      }),
  };
  const values = [];
  await readLines(mock, (text, offset) => values.push([text, offset]));
  assert.deepEqual(values, [
    ['a', 0],
    ['π', 6],
    ['🐈', 9],
    ['', 14],
    ['end', 15],
  ]);
  const doc = await large('// π\r\n'.repeat(160) + 'if(n=0) return;\r\n');
  assert.equal((await readPage(doc.files[0], 1))[0].text, 'if(n=0) return;');
});
test('stream every line and retrieve the final context after 100,000 source lines', async () => {
  const doc = await large('sum += a[i];\n'.repeat(100000) + challenge);
  const f = doc.files[0];
  assert.equal(f.added, 100052);
  assert.equal(doc.count, 9);
  assert.ok(f.rows.length <= 200);
  assert.equal(doc.findings.at(-1).line, 100048);
  const last = await readPage(f, pageFor(f, 100048));
  assert.match(last.find((x) => x.line === 100048).text, /count = 0/);
});
test('streamed diffs validate counts and preserve removed lines and hunk coordinates', async () => {
  const diff =
    '--- a/a.cpp\n+++ b/a.cpp\n@@ -30,1 +30,501 @@\n-removed\n' +
    '+sum++;\n'.repeat(500) +
    '+if (a = 1) return;\n';
  const doc = await large(diff, 'diff');
  const f = doc.files[0];
  assert.equal(f.removed, 1);
  assert.deepEqual(doc.findings, checks(parseDiff(diff)));
  assert.equal((await readPage(f, 0))[0].old, 30);
  assert.equal((await readPage(f, pageFor(f, 530))).at(-1).line, 530);
  await assert.rejects(large(diff.replace('+30,501', '+30,502'), 'diff'), /incomplete/);
});
test('dense reports keep counting after the visible limit and export every detection', async () => {
  const doc = await large('if (x = 0) return;\n'.repeat(10002));
  assert.equal(doc.count, 10002);
  assert.equal(doc.findings.length, 10000);
  const json = (await doc.allIssues.text()).trim().split('\n');
  assert.equal(json.length, 10002);
  assert.equal(JSON.parse(json.at(-1)).line, 10002);
});
test('more than 40 local files stream, empty files are counted and state is isolated', async () => {
  const entries = Array.from({ length: 72 }, (_, i) =>
    entry(i === 0 ? '/*' : i === 1 ? '' : 'if(x=1){}', i + '.cpp'),
  );
  const doc = await scanLarge({ kind: 'files', entries });
  assert.equal(doc.files.length, 71);
  assert.equal(doc.omitted, 1);
  assert.equal(doc.count, 70);
});
test('full model pass covers every line, reassembles long Unicode text, and rejects unrelated suggestions', async () => {
  const line = 'a'.repeat(439) + '🐈' + 'b'.repeat(5100);
  const doc = await large('a++;\n'.repeat(10000) + line);
  const added = [],
    notes = [];
  const result = await reviewBatches(
    doc.files,
    async ({ rows }) => {
      added.push(...rows);
      const item = {
        file: 'x.cpp',
        line: 10001,
        title: 'Check',
        detail: 'Example',
        severity: 'warning',
      };
      return { findings: [item, { ...item, line: 10002 }] };
    },
    (s) => notes.push(s),
  );
  assert.equal(result.ai.reviewed, 10001);
  assert.equal(result.findings.length, 1);
  assert.equal(new Set(added.map((x) => x.line)).size, 10001);
  assert.equal(
    added
      .filter((x) => x.line === 10001)
      .map((x) => x.code)
      .join(''),
    line,
  );
  assert.equal(notes.at(-1).reviewed, 10001);
  assert.ok(notes.length > 100);
  const batches = [];
  for await (const b of modelBatches(
    parseDiff('--- a/a.js\n+++ b/a.js\n@@ -5,2 +5,2 @@\n-old\n+new\n same'),
  ))
    batches.push(...b.rows);
  assert.deepEqual(
    batches.map((x) => x.code),
    ['new'],
  );
});
test('cancelling a model pass stops requests and never reports an incomplete success', async () => {
  const ctl = new AbortController();
  let requests = 0;
  await assert.rejects(
    reviewBatches(
      files('a++;\n'.repeat(200)),
      async () => {
        requests++;
        ctl.abort();
        return { findings: [] };
      },
      () => {},
      ctl.signal,
    ),
    { name: 'AbortError' },
  );
  assert.equal(requests, 1);
});
test('local model batch endpoint accepts only bounded samples and checks evidence', async () => {
  const post = async (rows) =>
    api(
      new Request('https://unit.test/api/model-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows, context: [] }),
      }),
      {
        owner: 'test',
        ollama: 'unit',
        net: async (url, opts) => {
          assert.equal(url, 'http://127.0.0.1:11434/api/chat');
          assert.equal(opts.redirect, 'error');
          return Response.json({
            message: {
              content: JSON.stringify({
                findings: [1, 2].map((line) => ({
                  file: 'a.cpp',
                  line,
                  title: 'Check',
                  detail: 'Detail',
                  severity: 'warning',
                })),
              }),
            },
          });
        },
      },
    );
  const row = { file: 'a.cpp', line: 2, code: 'x++;' };
  assert.deepEqual(
    (await (await post([row])).json()).findings.map((x) => x.line),
    [2],
  );
  assert.equal((await post(Array(49).fill(row))).status, 400);
});
test('GitHub import paginates past 100 files and 2,000 lines while verifying revision', async () => {
  const patches = Array.from({ length: 101 }, (_, i) => ({
    filename: i + '.cpp',
    patch: '@@ -0,0 +1,21 @@\n' + '+x++;\n'.repeat(20) + '+if(n=0) return;',
    additions: 21,
    deletions: 0,
  }));
  const review = await github('https://github.com/o/r/pull/1', async (url) => {
    return Response.json(
      url.includes('/files?')
        ? url.endsWith('page=1')
          ? patches.slice(0, 100)
          : patches.slice(100)
        : { changed_files: 101, head: { sha: 'a'.repeat(40) } },
    );
  });
  assert.equal(review.omitted, 0);
  assert.equal(checks(parseDiff(review.raw)).length, 101);
});
test('CLI emits line-addressed JSONL without running the input', () => {
  const child = spawnSync(process.execPath, ['scripts/scan.mjs', 'examples/ranges.cpp'], {
    encoding: 'utf8',
  });
  assert.equal(child.status, 0);
  assert.match(child.stderr, /52 lines/);
  assert.deepEqual(
    child.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).line)
      .sort((a, b) => a - b),
    [10, 13, 16, 19, 31, 34, 42, 47, 48],
  );
});

test('numeric, matrix, vector and async checks distinguish safer alternatives', () => {
  const text =
    'int a=50000,b=50000;\nlong long product=a*b;\nstd::vector<int> dp;\ndp.reserve(50);\ndp[1]=3;\nlong long sum=std::accumulate(a.begin(), a.end(), 0);';
  assert.deepEqual(
    inspect(text).map((x) => x.line),
    [2, 5, 6],
  );
  assert.deepEqual(
    inspect(
      text.replace('a*b', '1LL*a*b').replace('reserve', 'resize').replace(', 0);', ', 0LL);'),
    ),
    [],
  );
  assert.equal(inspect('std::sort(v.begin(),v.end(),[](int a,int b){return a<=b;});').length, 1);
  assert.equal(inspect('dp=[[0]*m]*n', 'python').length, 1);
  assert.equal(inspect('dp=[[0]*m for _ in range(n)]', 'python').length, 0);
  assert.equal(
    inspect('items.filter(async x=>valid(x));\nif(items.indexOf(x)) return;', 'typescript').length,
    2,
  );
  assert.equal(inspect('console.log(x)\nconsole.log(y)', 'javascript').length, 2);
});
