import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { github, bounded } from '../src/service.mjs';
import { commentText } from '../src/repository.mjs';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const engine = ['src/flow.mjs', 'src/engine.mjs']
  .map((path) => readFileSync(resolve(rootDir, path), 'utf8').replaceAll('\r\n', '\n'))
  .join('\n')
  .replace(/^import .*$/gm, '')
  .split('export function modelInput')[0]
  .replace(/^export /gm, '');
async function runAction() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const repo = process.env.GITHUB_REPOSITORY;
  const publish = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  const number = String(publish ? event.inputs.pr : event.number);
  if (!/^[1-9]\d{0,9}$/.test(number)) throw Error('Invalid pull request number.');
  const client = (url, options = {}) => {
    if (new URL(url).origin !== 'https://api.github.com') throw Error('Unexpected API origin.');
    return fetch(url, {
      ...options,
      redirect: 'error',
      headers: { ...options.headers, Authorization: 'Bearer ' + process.env.REVIEW_TOKEN },
    });
  };
  const pr = await github('https://github.com/' + repo + '/pull/' + number, client);
  if (!publish && event.pull_request.head.sha !== pr.sha)
    throw Error('The pull request changed. Open the latest check.');
  const files = parseDiff(pr.raw);
  const report = commentText({ ...pr, files, findings: checks(files) });
  const fingerprint = createHash('sha256').update(report).digest('hex');
  const marker = '<!-- reviewdesk-' + fingerprint + ' -->';
  if (!publish) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      report +
        '\n\n**Approval fingerprint** \n\n' +
        fingerprint +
        '\n\nTo publish the report, run the ReviewDesk workflow from the default branch with PR ' +
        number +
        ', this commit and this fingerprint.\n',
    );
    return;
  }
  if (process.env.GITHUB_REF !== 'refs/heads/' + event.repository.default_branch)
    throw Error('Run approvals on the default branch.');
  if (event.inputs.commit !== pr.sha || event.inputs.fingerprint !== fingerprint)
    throw Error('This approval does not match the current report. Check the latest run.');
  const base = 'https://api.github.com/repos/' + repo;
  const comments = base + '/issues/' + number + '/comments';
  for (let page = 1; page <= 10; page++) {
    const resp = await client(comments + '?per_page=100&page=' + page);
    if (!resp.ok) throw Error('Could not verify prior submissions.');
    const rows = await resp.json();
    if (rows.some((x) => x.user.login === 'github-actions[bot]' && x.body.includes(marker))) {
      console.log('Report already posted.');
      return;
    }
    if (rows.length < 100) break;
    if (page === 10) throw Error('Could not confirm unique submission on this long thread.');
  }
  const live = await client(base + '/pulls/' + number);
  if (!live.ok) throw Error('Cannot confirm the pull request.');
  const current = await live.json();
  if (current.state !== 'open' || current.head.sha !== pr.sha || current.base.sha !== pr.baseSha)
    throw Error('PR changed or closed. Review again.');
  const posted = await client(comments, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: report + '\n\n' + marker }),
  });
  if (posted.status !== 201)
    throw Error('GitHub did not confirm submission. Check the pull request.');
  console.log('Posted approved review.');
}
const body = [
  "import {readFileSync,appendFileSync} from 'node:fs';",
  "import {createHash} from 'node:crypto';",
  engine,
  bounded.toString(),
  github.toString(),
  commentText.toString(),
  runAction.toString(),
  'await runAction();',
].join('\n');
if (body.includes('${{')) throw Error('Unexpected workflow expression in embedded source.');
const header = `name: ReviewDesk
on:
  pull_request:
    types: [opened, reopened, synchronize, ready_for_review]
  workflow_dispatch:
    inputs:
      pr:
        description: Pull request number
        required: true
        type: string
      commit:
        description: Full reviewed head SHA
        required: true
        type: string
      fingerprint:
        description: Approved report fingerprint from the check summary
        required: true
        type: string
permissions: {}
concurrency:
  group: reviewdesk-\${{ github.event_name }}-\${{ github.event.pull_request.number || inputs.pr }}
  cancel-in-progress: false
jobs:
  inspect:
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    permissions:
      pull-requests: read
      contents: read
    steps: &review_steps
      - name: Check changed lines
        env:
          REVIEW_TOKEN: \${{ github.token }}
        shell: bash
        run: |
          node --input-type=module <<'REVIEWDESK_SCRIPT'
`;
const yaml =
  header +
  body
    .split('\n')
    .map((l) => (l ? '          ' + l : ''))
    .join('\n') +
  '\n' +
  `          REVIEWDESK_SCRIPT
  approve:
    if: github.event_name == 'workflow_dispatch'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps: *review_steps
`;
mkdirSync(resolve(rootDir, '.github/workflows'), { recursive: true });
writeFileSync(resolve(rootDir, '.github/workflows/reviewdesk.yml'), yaml);
export const workflowSource = yaml;
