import test from 'node:test';
import assert from 'node:assert/strict';
import { snippetDiff, parseDiff, checks, validateAI, modelInput } from '../src/engine.mjs';
import { api } from '../src/service.mjs';
import { openDB } from '../server/local.mjs';
import { storeDB } from '../src/storage.mjs';

test('C++ snippet preserves indentation, line numbers and content', () => {
  const code =
    'int f(vector<int>& nums) {\r\n  for (int i=0; i <= nums.size(); i++) {}\r\n  return 0;\r\n}\r\n';
  const files = parseDiff(snippetDiff(code, 'cpp'));
  assert.equal(files[0].added, 4);
  assert.equal(files[0].rows[1].text, '  for (int i=0; i <= nums.size(); i++) {}');
  assert.equal(checks(files)[0].line, 2);
});
test('C++ countdown, midpoint and comparison checks have known controls', () => {
  const check = (code) => checks(parseDiff(snippetDiff(code, 'cpp'))).map((f) => f.title);
  assert.equal(check('for (size_t i = n; i >= 0; --i) {}').length, 1);
  assert.equal(check('int mid = (low + high) / 2;').length, 1);
  assert.equal(check('if (n = 1) return;').length, 1);
  assert.deepEqual(
    check(
      'if (n == 1) return;\nint mid = low + (high - low) / 2;\nfor(int i=0; i < nums.size(); i++) {}',
    ),
    [],
  );
});
test('bad language, empty code and duplicated paths are rejected', () => {
  assert.throws(() => snippetDiff('ignored', 'constructor'));
  assert.throws(() => snippetDiff('   ', 'cpp'));
  const diff = snippetDiff('x=1', 'python');
  assert.throws(() => parseDiff(diff + diff));
});
test('snippet-like diff headers cannot create extra files', () => {
  const code = '--- a/e.cpp\n+++ b/e.cpp\n@@ -1 +1 @@\n<script>alert(1)</script>';
  const files = parseDiff(snippetDiff(code, 'javascript'));
  assert.equal(files.length, 1);
  assert.equal(files[0].rows[3].text, '<script>alert(1)</script>');
});
test('manual response import only accepts lines in the prompt and preserves provenance', async (t) => {
  const conn = openDB(':memory:');
  t.after(() => conn.close());
  const opts = { owner: 'unit', db: storeDB(conn) };
  const post = async (path, body) => {
    const response = await api(
      new Request('https://unit.test/api/reviews' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      opts,
    );
    assert.ok(response.ok);
    return response.json();
  };
  const doc = await post('', {
    kind: 'snippet',
    language: 'cpp',
    code: 'int average(int total,int n){\n  return total / n;\n}',
  });
  const item = {
    title: 'Guard the divisor',
    detail: 'Decide how to handle an empty collection.',
    file: 'snippet.cpp',
    line: 2,
    severity: 'warning',
  };
  const result = await post('/' + doc.id + '/ai', {
    imported: true,
    result: { findings: [item, { ...item, line: 99 }] },
  });
  assert.equal(result.ai.engine, 'Imported response');
  assert.equal(result.findings.length, 1);
  assert.equal(result.ai.discarded, 1);
  assert.deepEqual(result.findings, validateAI({ findings: [item] }, modelInput(doc.files).rows));
});
