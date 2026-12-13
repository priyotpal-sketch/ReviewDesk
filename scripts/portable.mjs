import { workflowSource } from './workflow.mjs';
// The standalone edition shares the review pipeline and UI with the HTTP server.
// Its storage adapter lives only as long as this document. No code is cached.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = fileURLToPath(new URL('../', import.meta.url));
const read = (name) => readFileSync(resolve(base, name), 'utf8');
const bundle = (name) =>
  read(name)
    .replace(/^import\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?\s*/gm, '')
    .replace(/^export /gm, '');

function temporaryStorage() {
  const records = new Map();
  return {
    async list() {
      return [...records.values()]
        .reverse()
        .map(({ id, created, title }) => ({ id, created, title }));
    },
    async get(owner, id) {
      return records.has(id) ? structuredClone(records.get(id)) : null;
    },
    async put(owner, record) {
      records.set(record.id, structuredClone(record));
      while (records.size > 40) records.delete(records.keys().next().value);
    },
    async update(owner, record) {
      if (records.has(record.id)) records.set(record.id, structuredClone(record));
    },
    async remove(owner, id) {
      records.delete(id);
    },
  };
}

function makePortableFetch(api, db) {
  const net = async (url, opts) => {
    const { headers, ...rest } = opts;
    return globalThis.fetch(url, {
      ...rest,
      headers: { Accept: headers.Accept },
      credentials: 'omit',
    });
  };
  return async (path, init) => {
    // Construct a Request for the shared route handler. The synthetic origin
    // never goes over the network. The GitHub adapter above handles live imports.
    const req = new Request('https://offline.invalid' + path, init);
    return api(req, { owner: 'this-tab', db, net });
  };
}

const js = [
  '"use strict";',
  bundle('src/flow.mjs'),
  bundle('src/engine.mjs'),
  bundle('src/stream.mjs'),
  'const scanWorkerText=' +
    JSON.stringify(['src/flow.mjs', 'src/engine.mjs', 'src/stream.mjs'].map(bundle).join('\n')) +
    ';',
  bundle('src/insights.mjs'),
  bundle('src/repository.mjs'),
  bundle('src/service.mjs'),
  temporaryStorage.toString(),
  makePortableFetch.toString(),
  'const offlineFetch = makePortableFetch(api,temporaryStorage());',
  '(() => {',
  'const portableWorkflow=' + JSON.stringify(workflowSource) + ';',
  bundle('public/ui.js').replace(/\bfetch\s*\(/g, 'offlineFetch('),
  '})();',
].join('\n');
const icon = 'data:image/svg+xml;base64,' + Buffer.from(read('public/icon.svg')).toString('base64');
const html = read('public/index.html')
  .replaceAll('/icon.svg', icon)
  .replace(
    /<link\s+rel="stylesheet"\s+href="\/theme.css"\s*\/?>/,
    () => '<style>' + read('public/theme.css') + '</style>',
  )
  .replace(
    /<script\s+type="module"\s+src="\/ui.js"><\/script>/,
    () => '<script>' + js.replace(/<\/script/gi, '<\\/script') + '</script>',
  )
  .replace(
    'Open a saved review or delete it from your private workspace.',
    'This tab keeps up to 40 reviews. Export your work before refreshing or closing it.',
  )
  .replace('Private workspace', 'Temporary workspace')
  .replace(
    /History retains the newest 40 reviews per workspace\./g,
    'This standalone edition keeps up to 40 reviews in memory until you reload or close the tab.',
  )
  .replace('A pasted diff is saved in this workspace,', 'A pasted diff is held in this tab,')
  .replace('Review saved to your history.', 'Review added to this tab. Export to keep a copy.')
  .replace('Read-only code review workspace', 'Standalone edition')
  .replace('Developer tools', 'Standalone edition')
  .replace(
    'Review a pull request, a project or a code snippet.',
    'Review code or a pull request. Export your findings before closing this tab.',
  );
if (
  !html.includes('const offlineFetch') ||
  !html.includes('<style>') ||
  html.includes('src="/ui.js"')
)
  throw Error('Missing embedded assets');
mkdirSync(resolve(base, 'dist'), { recursive: true });
writeFileSync(resolve(base, 'dist/ReviewDesk.html'), html);
console.log('Created dist/ReviewDesk.html');
