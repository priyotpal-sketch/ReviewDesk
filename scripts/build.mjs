import { workflowSource } from './workflow.mjs';
import { mkdirSync, readFileSync, writeFileSync, cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url)),
  read = (p) => readFileSync(path.join(root, p), 'utf8');
const output = path.join(root, 'dist/server');
mkdirSync(output, { recursive: true });
mkdirSync(path.join(root, 'dist/.openai'), { recursive: true });
const assets = { '/reviewdesk.yml': ['text/plain', workflowSource] };
for (const [url, file, type] of [
  ['/insights.mjs', 'src/insights.mjs', 'text/javascript'],
  ['/repository.mjs', 'src/repository.mjs', 'text/javascript'],
  ['/service.mjs', 'src/service.mjs', 'text/javascript'],
  ['/', 'public/index.html', 'text/html'],
  ['/ui.js', 'public/ui.js', 'text/javascript'],
  ['/theme.css', 'public/theme.css', 'text/css'],
  ['/icon.svg', 'public/icon.svg', 'image/svg+xml'],
  ['/stream.mjs', 'src/stream.mjs', 'text/javascript'],
  ['/flow.mjs', 'src/flow.mjs', 'text/javascript'],
  ['/engine.mjs', 'src/engine.mjs', 'text/javascript'],
])
  assets[url] = [type, read(file)];
const core = [
  'src/flow.mjs',
  'src/engine.mjs',
  'src/storage.mjs',
  'src/insights.mjs',
  'src/repository.mjs',
  'src/service.mjs',
]
  .map((f) =>
    read(f)
      .replace(/^import\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?\s*/gm, '')
      .replace(/^export /gm, ''),
  )
  .join('\n');
const handler = `export default {async fetch(req,env){const pathname=new URL(req.url).pathname;if(pathname.startsWith('/api/'))return api(req,{owner:req.headers.get('oai-authenticated-user-id'),db:storeDB(env.DB)});if(req.method==='GET'&&Object.hasOwn(assets,pathname)){const [type,data]=assets[pathname];return new Response(data,{headers:{'Content-Type':type+'; charset=utf-8','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});}return new Response('Not found',{status:404});}};`;
writeFileSync(
  path.join(output, 'index.js'),
  core + '\nconst assets=' + JSON.stringify(assets) + ';\n' + handler,
);
cpSync(path.join(root, '.openai/hosting.json'), path.join(root, 'dist/.openai/hosting.json'));
cpSync(path.join(root, 'drizzle'), path.join(root, 'dist/.openai/drizzle'), { recursive: true });
console.log('Built self-contained worker and migrations.');

await import('./portable.mjs');
