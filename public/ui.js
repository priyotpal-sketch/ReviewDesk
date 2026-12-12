import {
  analyseFile,
  testCases,
  dependencyLinks,
  localAnswer,
  chatContext,
  coachPrompt,
  supportedPath,
} from '/insights.mjs';
import { commentText } from '/repository.mjs';
import { sample, parseDiff, checks, modelInput, decodeModel, systemPrompt } from '/engine.mjs';
const $ = (s) => document.querySelector(s),
  all = (s) => [...document.querySelectorAll(s)],
  esc = (v) =>
    String(v ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
const paths = {
  chart: 'M4 3v18h17 M8 16v-4 M13 16V5 M18 16V9',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2',
  layout: 'M3 4h18v16H3z M9 4v16 M9 9h12',
  history: 'M3 11a9 9 0 1 1 2.5 7 M3 5v6h6 M12 7v5l3 2',
  book: 'M3 4h6q3 0 3 2 0-2 3-2h6v15h-6q-3 0-3 2 0-2-3-2H3z M12 6v15',
  shield: 'M12 2 4 5v6q0 6 8 10 8-4 8-10V5z M8 11l3 3 5-6',
  lock: 'M5 10h14v10H5z M8 10V7a4 4 0 0 1 8 0v3',
  pull: 'M6 8v10 M17 17v-4q0-6-6-6 M12 3l-4 4 4 4 M6 4a2 2 0 1 0 .01 0 M6 18a2 2 0 1 0 .01 0 M17 18a2 2 0 1 0 .01 0',
  branch:
    'M6 6v12 M6 13q12 0 12-7 M6 3a2 2 0 1 0 .01 0 M6 17a2 2 0 1 0 .01 0 M18 3a2 2 0 1 0 .01 0',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6 M14 4l-4 16',
  play: 'm7 4 13 8-13 8z',
  list: 'M8 6h13M8 12h13M8 18h13 M3 6h.1M3 12h.1M3 18h.1',
  files: 'M7 6V2h10l4 4v12h-3 M3 6h10l4 4v12H3z M12 7v4h4',
  file: 'M5 2h9l5 5v15H5z M14 2v6h5',
  spark: 'm12 2 2.8 7.3L22 12l-7.2 2.7L12 22l-2.8-7.3L2 12l7.2-2.7z',
  download: 'M12 2v13m-5-5 5 5 5-5 M3 16v5h18v-5',
  warn: 'm12 3 10 17H2z M12 9v5m0 3v.1',
  lines: 'M3 7h13 M3 12h9 M3 17h15 M18 10v6m-3-3h6',
};
const icon = (n) =>
  '<svg aria-hidden="true" viewBox="0 0 24 24" class="ico" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="' +
  paths[n] +
  '"/></svg>';
all('[data-icon]').forEach((x) => (x.innerHTML = icon(x.dataset.icon)));
const demoFiles = parseDiff(sample);
let doc = {
    id: null,
    title: 'Leaderboard utilities',
    repo: 'Example patch',
    kind: 'sample',
    omitted: 0,
    files: demoFiles,
    findings: checks(demoFiles),
    ai: null,
  },
  activeFile = 0,
  mode = 'github',
  working = false,
  clock,
  page = 'workbench',
  available = 'unavailable',
  useOllama = false,
  refresh = 0;
let activeView = 'findings',
  account = { type: 'guest' },
  messages = [],
  selection = [],
  skipped = 0;
let lastReview,
  chatBusy = false,
  serverConfig = {};
function notice(s, err = false) {
  const b = $('#status');
  b.textContent = s;
  b.className = err ? 'err' : '';
  b.hidden = false;
  clearTimeout(clock);
  clock = setTimeout(() => (b.hidden = true), err ? 11000 : 3500);
}
async function call(path, method = 'GET', data) {
  const resp = await fetch('/api/' + path, {
    method,
    headers: data !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  let body;
  try {
    body = await resp.json();
  } catch {
    throw Error('The server did not respond. Reopen the workspace and try again.');
  }
  if (!resp.ok) throw Error(body.error || 'Request failed.');
  return body;
}
function lock(on) {
  working = on;
  for (const id of [
    'run',
    'sample',
    'cpp-example',
    'ai-go',
    'git-tab',
    'diff-tab',
    'code-tab',
    'repo-tab',
    'files-tab',
    'publish-preview',
  ])
    $('#' + id).disabled = on;
  all('[data-page]').forEach((b) => (b.disabled = on));
}
function setMode(m) {
  mode = m;
  for (const [k, n] of [
    ['git', 'github'],
    ['code', 'snippet'],
    ['diff', 'diff'],
    ['repo', 'repository'],
    ['files', 'files'],
  ]) {
    const on = m === n;
    $('#' + k + '-fields').hidden = !on;
    $('#' + k + '-tab').classList.toggle('on', on);
    $('#' + k + '-tab').setAttribute('aria-pressed', on);
  }
  $('#pr').required = m === 'github';
  $('#pr').disabled = m !== 'github';
  $('#patch').disabled = m !== 'diff';
  $('#code-input').disabled = m !== 'snippet';
  $('#patch').required = m === 'diff';
  $('#code-input').required = m === 'snippet';
  $('#repository-url').disabled = m !== 'repository';
  $('#repository-url').required = m === 'repository';
  const target = {
    github: '#pr',
    snippet: '#code-input',
    diff: '#patch',
    repository: '#repository-url',
    files: '#files-input',
  };
  $(target[m]).focus();
}
$('#repo-tab').onclick = () => setMode('repository');
$('#files-tab').onclick = () => setMode('files');
$('#cpp-example').onclick = () => {
  setMode('snippet');
  $('#language').value = 'cpp';
  $('#code-input').value = [
    'long long sum(const vector<int>& nums) {',
    '    long long total = 0;',
    '    for (int i = 0; i <= nums.size(); ++i) {',
    '        total += nums[i];',
    '    }',
    '    return total;',
    '}',
  ].join('\n');
};
$('#code-tab').onclick = () => setMode('snippet');
$('#git-tab').onclick = () => setMode('github');
$('#diff-tab').onclick = () => setMode('diff');
async function make(kind) {
  if (working) return;
  lock(true);
  $('#run').textContent = 'Reviewing…';
  try {
    const payload = { kind };
    if (kind === 'github') payload.url = $('#pr').value.trim();
    if (kind === 'repository') payload.url = $('#repository-url').value.trim();
    if (kind === 'snippet')
      Object.assign(payload, { code: $('#code-input').value, language: $('#language').value });
    if (kind === 'diff') payload.diff = $('#patch').value;
    if (kind === 'files') {
      if (!selection.length) throw Error('Choose at least one supported code file.');
      payload.entries = await Promise.all(
        selection.map(async (f) => ({ path: f.path, code: await f.file.text() })),
      );
      payload.skipped = skipped;
    }
    doc = await call('reviews', 'POST', payload);
    activeView = 'findings';
    activeFile = 0;
    $('#filter').value = 'All findings';
    draw();
    notice('Review saved to your history.');
    $('#out-title').scrollIntoView({ block: 'center' });
  } catch (e) {
    notice(e.message, true);
  } finally {
    lock(false);
    $('#run').innerHTML = icon('play') + 'Run review';
  }
}
$('#review-form').onsubmit = (e) => {
  e.preventDefault();
  make(mode);
};
$('#sample').onclick = () => make('sample');
function draw() {
  if (lastReview !== doc.id) {
    messages = [];
    $('#chat-log').replaceChildren();
    $('#prompt-copy').hidden = true;
    lastReview = doc.id;
  }
  $('#publish-preview').hidden = doc.kind !== 'github';
  setView(activeView);
  $('#out-title').textContent = doc.title;
  $('#source-label').textContent = doc.id
    ? doc.kind === 'github'
      ? 'GitHub PR'
      : doc.kind === 'sample'
        ? 'Saved example'
        : doc.kind === 'snippet'
          ? 'Code snippet'
          : 'Pasted diff'
    : 'Example preview';
  $('#output-meta').textContent =
    (doc.id
      ? doc.kind === 'snippet'
        ? doc.files[0].path
        : doc.repo
      : 'Built-in example · not saved') +
    (doc.sha ? ' · ' + doc.sha.slice(0, 8) : '') +
    (doc.truncated ? ' · GitHub returned a partial repository tree' : '') +
    (doc.omitted ? ' · ' + doc.omitted + ' file(s) omitted from this review' : '');
  if (doc.kind === 'files' || doc.kind === 'repository')
    $('#source-label').textContent = doc.kind === 'files' ? 'Local files' : 'Repository scan';
  const additions = doc.files.reduce((n, f) => n + f.added, 0);
  const data = [
    ['files', 'Files reviewed', doc.files.length],
    [
      'lines',
      ['files', 'repository', 'snippet'].includes(doc.kind) ? 'Source lines' : 'Added lines',
      additions,
    ],
    ['list', 'Findings', doc.findings.length],
  ];
  $('#metrics').innerHTML = data
    .map(
      ([i, s, n]) =>
        '<div class="metric"><span class="metric-label">' +
        icon(i) +
        s +
        '</span><strong>' +
        n +
        '</strong></div>',
    )
    .join('');
  const type = $('#filter').value;
  const findings = doc.findings.filter(
    (x) =>
      type === 'All findings' ||
      (type === 'Warnings' && x.severity === 'warning') ||
      (type === 'Notes' && x.severity === 'note') ||
      (type === 'AI only' && x.source === 'AI'),
  );
  const list = $('#finding-list');
  list.innerHTML = findings.length
    ? findings
        .map(
          (f, i) =>
            '<button class="finding" data-idx="' +
            i +
            '"><span class="meta"><span class="badge ' +
            f.severity +
            '">' +
            (f.severity === 'warning' ? 'Warning' : 'Note') +
            '</span>' +
            esc(f.source) +
            ' · ' +
            esc(f.file) +
            ':' +
            f.line +
            '</span><strong>' +
            esc(f.title) +
            '</strong><p>' +
            esc(f.detail) +
            '</p></button>',
        )
        .join('')
    : '<p class="empty">No findings match this view. Review the changed lines for anything the checks may have missed.</p>';
  list.querySelectorAll('button').forEach(
    (b) =>
      (b.onclick = () => {
        const f = findings[+b.dataset.idx];
        messages = [];
        $('#chat-log').replaceChildren();
        $('#prompt-copy').hidden = true;
        activeFile = doc.files.findIndex((x) => x.path === f.file);
        drawFiles(f.line);
        const row = $('.diff-row.hit');
        if (row) {
          row.scrollIntoView({ block: 'center' });
          row.focus({ preventScroll: true });
        }
      }),
  );
  drawFiles();
  $('#ai-copy').textContent = doc.ai
    ? doc.ai.engine +
      ' · prompt used ' +
      doc.ai.reviewed +
      ' of ' +
      doc.ai.total +
      ' added lines. ' +
      doc.findings.filter((f) => f.source === 'AI').length +
      ' AI finding(s) retained.' +
      (doc.ai.discarded
        ? ' ' + doc.ai.discarded + ' unsupported or duplicate finding(s) discarded.'
        : '')
    : 'Run an optional second pass on the added lines.';
  $('#ai-go').textContent = doc.ai ? 'Run AI again' : 'Review with AI';
}
function drawFiles(hit = null) {
  $('#file-list').innerHTML = doc.files
    .map(
      (f, i) =>
        '<button class="file ' +
        (i === activeFile ? 'open' : '') +
        '" data-i="' +
        i +
        '" aria-pressed="' +
        (i === activeFile) +
        '">' +
        icon('file') +
        '<span class="filename">' +
        esc(f.path) +
        '</span><span class="mono plus">+' +
        f.added +
        '</span><span class="mono minus">−' +
        f.removed +
        '</span></button>',
    )
    .join('');
  all('#file-list button').forEach(
    (b) =>
      (b.onclick = () => {
        activeFile = +b.dataset.i;
        messages = [];
        $('#chat-log').replaceChildren();
        $('#prompt-copy').hidden = true;
        drawFiles();
        $('#diff-section').scrollIntoView({ block: 'center' });
      }),
  );
  const f = doc.files[activeFile];
  $('#diff-file').textContent = f.path;
  $('#diff-body').innerHTML = f.rows
    .map(
      (r) =>
        '<div ' +
        (r.kind === '+' && r.line === hit ? 'tabindex="-1" ' : '') +
        'class="diff-row ' +
        (r.kind === '+' ? 'add' : r.kind === '-' ? 'del' : 'ctx') +
        (r.kind === '+' && r.line === hit ? ' hit' : '') +
        '"><span class="ln">' +
        (r.old ?? '') +
        '</span><span class="ln">' +
        (r.line ?? '') +
        '</span><span>' +
        r.kind +
        '</span><span>' +
        esc(r.text) +
        '</span></div>',
    )
    .join('');
}
$('#filter').onchange = draw;
async function nav(p) {
  const seq = ++refresh;
  page = p;
  for (const el of ['workbench', 'history', 'guide', 'dashboard', 'account', 'automation'])
    $('#' + el).hidden = el !== p;
  all('[data-page]').forEach((b) => {
    b.classList.toggle('active', b.dataset.page === p);
    if (b.dataset.page === p) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  $('#crumb').textContent = {
    workbench: 'Workbench',
    history: 'Review history',
    guide: 'Field guide',
    dashboard: 'Code quality',
    automation: 'Automation',
    account: 'Account',
  }[p];
  window.scrollTo(0, 0);
  if (p === 'dashboard') return dashboard(seq);
  if (p === 'account') return getSettings();
  if (p !== 'history') return;
  const box = $('#history-list');
  box.innerHTML = '<p class="empty">Loading reviews…</p>';
  try {
    const { items } = await call('reviews');
    if (seq !== refresh) return;
    box.innerHTML = items.length
      ? items
          .map(
            (r) =>
              '<div class="history-row"><button class="hist-open" data-id="' +
              esc(r.id) +
              '"><strong>' +
              esc(r.title) +
              '</strong><small>' +
              esc(new Date(r.created).toLocaleString()) +
              '</small></button><button class="hist-del" data-id="' +
              esc(r.id) +
              '">Delete</button></div>',
          )
          .join('')
      : '<p class="empty">Your history is empty. Run a review to save it here.</p>';
    all('.hist-open').forEach(
      (b) =>
        (b.onclick = async () => {
          try {
            const saved = await call('reviews/' + b.dataset.id);
            if (page !== 'history') return;
            doc = saved;
            activeView = 'findings';
            activeFile = 0;
            $('#filter').value = 'All findings';
            draw();
            nav('workbench');
          } catch (e) {
            notice(e.message, true);
          }
        }),
    );
    all('.hist-del').forEach(
      (b) =>
        (b.onclick = async () => {
          if (!confirm('Delete this saved review and its patch?')) return;
          try {
            await call('reviews/' + b.dataset.id, 'DELETE');
            if (doc.id === b.dataset.id) {
              doc = {
                id: null,
                title: 'Leaderboard utilities',
                repo: 'Example patch',
                kind: 'sample',
                files: demoFiles,
                findings: checks(demoFiles),
                omitted: 0,
                ai: null,
              };
              activeFile = 0;
              draw();
            }
            nav('history');
          } catch (e) {
            notice(e.message, true);
          }
        }),
    );
  } catch (e) {
    if (seq === refresh) box.innerHTML = '<p class="empty">' + esc(e.message) + '</p>';
  }
}
all('[data-page]').forEach((b) => (b.onclick = () => nav(b.dataset.page)));
const langOpts = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};
$('#ai-go').onclick = async () => {
  if (working) return;
  const input = modelInput(doc.files);
  if (!input.rows.length) {
    notice('There are no added lines to review.', true);
    return;
  }
  const d = $('#ai-dialog');
  $('#model-reply').value = '';
  $('#model-prompt').value = systemPrompt + '\n\n' + JSON.stringify(input.rows, null, 2);
  $('#handoff').open = false;
  d.showModal();
  const button = $('#model-start');
  button.disabled = true;
  $('#model-note').textContent = 'Checking available models…';
  $('#model-progress').textContent = '';
  let config = {};
  try {
    config = await call('config');
  } catch {}
  useOllama = !!config.ollama;
  available = 'unavailable';
  if (!useOllama && globalThis.LanguageModel) {
    try {
      available = await LanguageModel.availability(langOpts);
    } catch {}
  }
  const enabled = useOllama || available !== 'unavailable';
  $('#handoff').open = !enabled;
  button.hidden = !enabled;
  $('#model-note').textContent = useOllama
    ? 'The local server will send the selected changed lines to your configured Ollama model on this computer.'
    : enabled
      ? 'Your browser will process the selected lines on this device.' +
        (available !== 'available'
          ? ' Starting may download the browser’s language model and use disk space.'
          : '')
      : 'No on-device model is available. Import a response below or configure Ollama in the local server.';
  button.disabled = !enabled;
  button.textContent = useOllama
    ? 'Run Ollama'
    : available === 'downloadable'
      ? 'Download and review'
      : 'Run model';
};
$('#copy-prompt').onclick = async () => {
  const field = $('#model-prompt');
  try {
    await navigator.clipboard.writeText(field.value);
    $('#model-progress').textContent = 'Prompt copied. Paste it into your chat.';
  } catch {
    field.focus();
    field.select();
    $('#model-progress').textContent = 'Press Ctrl+C to copy the selected prompt.';
  }
};
$('#apply-reply').onclick = async () => {
  if (working) return;
  lock(true);
  $('#model-close').disabled = true;
  $('#apply-reply').disabled = true;
  try {
    const payload = decodeModel($('#model-reply').value);
    if (!Array.isArray(payload?.findings))
      throw Error('Paste the complete JSON object with a findings array.');
    if (!doc.id) doc = await call('reviews', 'POST', { kind: 'sample' });
    doc = await call('reviews/' + doc.id + '/ai', 'POST', { result: payload, imported: true });
    $('#filter').value = 'All findings';
    draw();
    $('#ai-dialog').close();
    notice('Response checked against the changed lines.');
  } catch (e) {
    $('#model-progress').textContent = e.message;
  } finally {
    lock(false);
    $('#model-close').disabled = false;
    $('#apply-reply').disabled = false;
  }
};
$('#model-close').onclick = () => $('#ai-dialog').close();
$('#ai-dialog').addEventListener('cancel', (e) => {
  if (working) e.preventDefault();
});
$('#model-start').onclick = async () => {
  if (working) return;
  lock(true);
  $('#model-start').disabled = true;
  $('#model-close').disabled = true;
  let session;
  try {
    const el = $('#model-progress');
    el.textContent = 'Preparing model…';
    if (!useOllama)
      session = await LanguageModel.create({
        ...langOpts,
        initialPrompts: [{ role: 'system', content: systemPrompt }],
        monitor(m) {
          m.addEventListener('downloadprogress', (e) => {
            el.textContent = 'Downloading on-device model · ' + Math.round(e.loaded * 100) + '%';
          });
        },
      });
    if (!doc.id) doc = await call('reviews', 'POST', { kind: 'sample' });
    const target = doc.id;
    draw();
    el.textContent = 'Reviewing changed lines…';
    if (useOllama) doc = await call('reviews/' + target + '/ollama', 'POST', {});
    else {
      const input = modelInput(doc.files);
      if (!input.rows.length) throw Error('No added lines to review.');
      const raw = await session.prompt(JSON.stringify(input.rows));
      doc = await call('reviews/' + target + '/ai', 'POST', { result: decodeModel(raw) });
    }
    $('#filter').value = 'All findings';
    draw();
    $('#ai-dialog').close();
    notice('AI review complete. Check each suggestion against the diff.');
  } catch (e) {
    $('#model-progress').textContent = e.message || 'Model review failed.';
  } finally {
    session?.destroy();
    lock(false);
    $('#model-start').disabled = false;
    $('#model-close').disabled = false;
  }
};
$('#export').onclick = () => {
  const clean = (s) =>
    String(s ?? '')
      .replace(/[\r\n]/g, ' ')
      .replace(/[<>]/g, '')
      .replace(/([\[\]*_])/g, '\\$1');
  const lines = [
    '# ' + clean(doc.title),
    '',
    clean(doc.repo),
    doc.url || '',
    doc.sha ? 'Head commit ' + doc.sha : '',
    '',
    doc.files.length + ' files inspected. ' + (doc.omitted || 0) + ' omitted.',
    'Model: ' + (doc.ai ? clean(doc.ai.engine) : 'Not run'),
    '',
    ...doc.findings.map(
      (f) =>
        '- **' +
        clean(f.severity) +
        ' · ' +
        clean(f.source) +
        '** ' +
        clean(f.title) +
        ' (' +
        clean(f.file) +
        ':' +
        f.line +
        ') — ' +
        clean(f.detail),
    ),
  ];
  for (const f of doc.files) {
    const insight = analyseFile(f);
    lines.push(
      '',
      '## ' + clean(f.path),
      'Estimated time ' + insight.time + ' · space ' + insight.space,
      insight.reason,
      ...insight.tips.map((x) => '- ' + x),
      '',
      '### Suggested cases',
      ...testCases(f).map(
        (x) => '- ' + clean(x.name) + ' — ' + clean(x.input) + ' — ' + clean(x.expect),
      ),
    );
  }
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'reviewdesk-review.md';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

function chooseLocal(event) {
  const chosen = Array.from(event.target.files);
  let bytes = 0;
  selection = [];
  skipped = 0;
  for (const file of chosen) {
    const path = (file.webkitRelativePath || file.name).replace(/^[^/]+\//, '');
    if (!supportedPath(path)) continue;
    if (selection.length >= 40 || bytes + file.size > 120000) {
      skipped++;
      continue;
    }
    bytes += file.size;
    selection.push({ path, file });
  }
  $('#files-preview').textContent =
    selection.length +
    ' source files · ' +
    Math.ceil(bytes / 1024) +
    ' KB' +
    (skipped ? ' · ' + skipped + ' over the limit' : '') +
    ' — ' +
    selection.map((x) => x.path).join(', ');
}
$('#files-input').onchange = chooseLocal;
$('#folder-input').onchange = chooseLocal;

function saveText(name, value, mime = 'text/plain') {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([value], { type: mime }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function selectFile(index) {
  if (chatBusy) return;
  activeFile = index;
  messages = [];
  $('#chat-log').replaceChildren();
  $('#prompt-copy').hidden = true;
  drawFiles();
  setView(activeView);
}
$('#choose-file').onchange = (e) => selectFile(Number(e.target.value));
function setView(view) {
  activeView = view;
  const current = doc.files[activeFile];
  const isFindings = view === 'findings';
  $('.result-grid').hidden = !isFindings;
  $('#smart-panel').hidden = isFindings;
  all('[data-view]').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.view === view)),
  );
  for (const key of ['analysis', 'tests', 'chat']) $('#' + key + '-view').hidden = key !== view;
  if (isFindings) return;
  $('#choose-file').innerHTML = doc.files
    .map((f, i) => '<option value="' + i + '">' + esc(f.path) + '</option>')
    .join('');
  $('#choose-file').value = String(activeFile);
  $('#smart-title').textContent = {
    analysis: 'File analysis',
    tests: 'Suggested test cases',
    chat: 'Code assistant',
  }[view];
  if (view === 'analysis') {
    const result = analyseFile(current);
    const links = dependencyLinks(doc.files);
    const fixes = doc.findings.filter((f) => f.file === current.path).slice(0, 12);
    $('#analysis-view').innerHTML =
      '<div class="bounds"><div><small>Estimated time</small><strong>' +
      esc(result.time) +
      '</strong></div><div><small>Auxiliary space</small><strong>' +
      esc(result.space) +
      '</strong></div></div><p>' +
      esc(result.reason) +
      '</p><p class="help">Estimate based on visible control flow. Input size is n. Hidden calls, missing context and early exits can change the bound.</p><h3>Optimization ideas</h3><ul>' +
      result.tips.map((t) => '<li>' + esc(t) + '</li>').join('') +
      '</ul>' +
      (fixes.length
        ? '<h3>Changes to check</h3>' +
          fixes
            .map((f) => '<p><strong>Line ' + f.line + '</strong> · ' + esc(f.detail) + '</p>')
            .join('')
        : '') +
      (doc.files.length > 1
        ? '<h3>Project dependencies</h3>' +
          (links.length
            ? links
                .map(
                  (l) =>
                    '<p><code>' +
                    esc(l.from) +
                    '</code> imports <code>' +
                    esc(l.to) +
                    '</code></p>',
                )
                .join('')
            : '<p>No direct imports resolved among the selected files.</p>')
        : '');
  } else if (view === 'tests') {
    const rows = testCases(current);
    $('#tests-view').innerHTML =
      '<p class="help">Generated from the selected code. Confirm each expectation against your function’s contract before running it.</p><div class="case-list">' +
      rows
        .map(
          (r) =>
            '<div><strong>' +
            esc(r.name) +
            '</strong><code>' +
            esc(r.input) +
            '</code><p>' +
            esc(r.expect) +
            '</p></div>',
        )
        .join('') +
      '</div><button id="save-cases" class="light-btn">Download cases as JSON</button>';
    $('#tests-view').querySelector('#save-cases').onclick = () =>
      saveText(
        'reviewdesk-cases.json',
        JSON.stringify({ file: current.path, cases: rows }, null, 2),
        'application/json',
      );
  }
}
all('[data-view]').forEach((b) => (b.onclick = () => setView(b.dataset.view)));
function chatLine(role, text, label) {
  const node = document.createElement('div');
  const author = document.createElement('strong');
  author.textContent = label;
  const content = document.createElement('p');
  content.textContent = text;
  node.className = 'bubble ' + role;
  node.append(author, content);
  $('#chat-log').append(node);
  messages.push({ role, text });
  $('#chat-log').scrollTop = $('#chat-log').scrollHeight;
}
all('.question-chips button').forEach(
  (b) =>
    (b.onclick = () => {
      $('#ask').value = b.textContent;
      $('#ask-form').requestSubmit();
    }),
);
$('#copy-chat').onclick = async () => {
  const input = $('#prompt-text');
  try {
    await navigator.clipboard.writeText(input.value);
    notice('Prompt copied.');
  } catch {
    input.focus();
    input.select();
    notice('Press Ctrl+C to copy the prompt.');
  }
};
$('#ask-form').onsubmit = async (e) => {
  e.preventDefault();
  if (working || chatBusy) return;
  const question = $('#ask').value.trim();
  if (!question) return;
  const mode = $('#chat-mode').value;
  const past = messages.slice(-4);
  const context = chatContext(doc, activeFile, question, past);
  $('#prompt-copy').hidden = mode !== 'copy';
  if (mode === 'copy') {
    $('#prompt-text').value = coachPrompt + '\n\n' + context;
    $('#prompt-text').focus();
    return;
  }
  chatBusy = true;
  lock(true);
  $('#choose-file').disabled = true;
  $('#send-question').textContent = 'Thinking…';
  $('#send-question').disabled = true;
  all('[data-view],.question-chips button').forEach((b) => (b.disabled = true));
  let session;
  try {
    let answer, engine;
    if (mode === 'rules') {
      answer = localAnswer(question, doc, activeFile);
      engine = 'Built-in checks';
    } else if (serverConfig.ollama) {
      if (!doc.id) {
        doc = await call('reviews', 'POST', { kind: 'sample' });
        draw();
      }
      const reply = await call('reviews/' + doc.id + '/chat', 'POST', {
        index: activeFile,
        question,
        history: past,
      });
      answer = reply.answer;
      engine = reply.engine;
    } else {
      if (!globalThis.LanguageModel)
        throw Error(
          'This browser has no on-device model. Choose Copy prompt for ChatGPT or enable Ollama.',
        );
      const state = await LanguageModel.availability(langOpts);
      if (state === 'unavailable')
        throw Error('This model is unavailable. Choose Copy prompt for ChatGPT or enable Ollama.');
      if (state !== 'available' && !confirm('Download the browser language model on this device?'))
        return;
      session = await LanguageModel.create({
        ...langOpts,
        initialPrompts: [{ role: 'system', content: coachPrompt }],
      });
      answer = await session.prompt(context);
      engine = 'Browser AI';
    }
    chatLine('user', question, 'You');
    chatLine('assistant', answer, engine);
    $('#ask').value = '';
  } catch (err) {
    notice(err.message, true);
  } finally {
    session?.destroy();
    chatBusy = false;
    lock(false);
    $('#choose-file').disabled = false;
    $('#send-question').textContent = 'Ask';
    $('#send-question').disabled = false;
    all('[data-view],.question-chips button').forEach((b) => (b.disabled = false));
  }
};
async function dashboard(seq) {
  const box = $('#dashboard-content');
  box.innerHTML = '<p class="empty">Loading trends…</p>';
  try {
    const { data } = await call('dashboard');
    if (seq !== refresh) return;
    const entries = data.filter((r) => r.kind !== 'sample');
    if (!entries.length) {
      box.innerHTML =
        '<div class="card pad"><h2>Start with one review</h2><p>Run a review on your code to see warning counts and recurring issues.</p><button class="primary" id="first-review">Review code</button></div>';
      box.querySelector('#first-review').onclick = () => {
        nav('workbench');
        setMode('snippet');
      };
      return;
    }
    const sum = (key) => entries.reduce((n, r) => n + r[key], 0);
    const amount = (n, singular) => n + ' ' + singular + (n === 1 ? '' : 's');
    const counts = new Map();
    for (const e of entries)
      for (const issue of e.issues) counts.set(issue, (counts.get(issue) || 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
    const latest = entries.slice(0, 10).reverse(),
      max = Math.max(1, ...latest.map((r) => r.warnings + r.notes));
    box.innerHTML =
      '<div class="metrics">' +
      [
        ['Reviews', entries.length],
        ['Warnings', sum('warnings')],
        ['Notes', sum('notes')],
      ]
        .map(
          ([k, v]) => '<div class="metric"><span>' + k + '</span><strong>' + v + '</strong></div>',
        )
        .join('') +
      '</div>' +
      '<div class="card pad"><h2>Findings per review</h2><p class="help">Latest ' +
      amount(latest.length, 'review') +
      ', oldest first. Select a bar to open its review.</p><div class="bars">' +
      latest
        .map(
          (r, i) =>
            '<button data-review="' +
            esc(r.id) +
            '" title="' +
            esc(r.title) +
            '" aria-label="Open ' +
            esc(r.title) +
            ', ' +
            amount(r.warnings + r.notes, 'finding') +
            '"><strong>' +
            (r.warnings + r.notes) +
            '</strong><span style="height:' +
            Math.max(3, (115 * (r.warnings + r.notes)) / max) +
            'px"></span><small>' +
            new Date(r.created).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) +
            '</small></button>',
        )
        .join('') +
      '</div></div>' +
      '<div class="card pad"><h2>Frequent findings</h2>' +
      (top
        .map(
          ([label, n]) =>
            '<div class="freq"><span>' + esc(label) + '</span><strong>' + n + '</strong></div>',
        )
        .join('') || '<p>No flags in the saved reviews.</p>') +
      '<p class="help">' +
      amount(sum('files'), 'file') +
      ' · ' +
      amount(sum('added'), 'reviewed line') +
      ' · ' +
      amount(entries.filter((r) => r.model).length, 'model review') +
      '</p></div>';
    all('[data-review]').forEach(
      (b) =>
        (b.onclick = async () => {
          try {
            const result = await call('reviews/' + b.dataset.review);
            if (seq !== refresh) return;
            doc = result;
            activeFile = 0;
            activeView = 'findings';
            $('#filter').value = 'All findings';
            draw();
            nav('workbench');
            $('#out-title').scrollIntoView({ block: 'center' });
          } catch (err) {
            notice(err.message, true);
          }
        }),
    );
  } catch (err) {
    box.textContent = err.message;
  }
}
async function getSettings() {
  try {
    [account, serverConfig] = await Promise.all([call('account'), call('config')]);
    $('#user-name').textContent = account.name;
    $('#workspace-label').textContent =
      account.type === 'portable'
        ? 'Temporary session'
        : account.type === 'guest'
          ? 'Local guest'
          : account.type === 'hosted'
            ? 'Private workspace'
            : 'Signed in';
    $('#account-summary').textContent = account.local
      ? account.type === 'guest'
        ? 'Guest reviews are shared by people using the local guest workspace. Sign in to keep a personal history.'
        : 'Signed in as ' + account.name + ' · ' + account.type + ' account.'
      : account.type === 'portable'
        ? 'This standalone tab keeps temporary history. Run the Node.js app for local accounts and GitHub sign-in.'
        : 'Your signed-in workspace owns these reviews. The Windows app also supports local accounts and GitHub OAuth.';
    $('#local-account').hidden = !account.local;
    $('#sign-form').hidden = account.type !== 'guest';
    $('#logout').hidden = account.type === 'guest';
    $('#callback-url').textContent = location.origin + '/api/auth/callback';
    $('#github-connect').hidden = !account.githubReady || account.type === 'github';
    $('#github-state').textContent =
      account.type === 'github'
        ? account.canPost
          ? 'Connected with public comment access.'
          : 'Connected for sign-in. Enable GitHub comments in .env and sign in again to post.'
        : account.githubReady
          ? 'Sign in to open a separate GitHub workspace.'
          : 'Configure your OAuth app to enable GitHub sign-in.';
    $('#model-state').textContent = serverConfig.ollama
      ? 'Ollama is configured. The model runs when you request an AI review or choose on-device AI in chat.'
      : 'Rule checks run automatically. For AI review, choose Review with AI on a report.';
  } catch (e) {
    notice(e.message, true);
  }
}
$('#user-link').onclick = () => {
  if (!working) nav('account');
};
$('#sign-form').onsubmit = async (e) => {
  e.preventDefault();
  const action = e.submitter?.value === 'register' ? 'register' : 'login';
  const password = $('#password').value;
  $('#password').value = '';
  try {
    await call('account/' + action, 'POST', { name: $('#username').value, password });
    location.replace('/');
  } catch (err) {
    notice(err.message, true);
  }
};
$('#logout').onclick = async () => {
  try {
    await call('account/logout', 'POST', {});
    location.replace('/');
  } catch (err) {
    notice(err.message, true);
  }
};
$('#publish-preview').onclick = () => {
  $('#comment-body').textContent = commentText(doc);
  $('#publish-destination').textContent = doc.url;
  $('#publish-status').textContent = account.canPost
    ? 'This comment will be posted under your GitHub username.'
    : 'Posting requires GitHub sign-in with public comment access in the local app. You can also copy this text.';
  $('#confirm-publish').hidden = !account.canPost;
  $('#publish-dialog').showModal();
};
$('#close-publish').onclick = () => $('#publish-dialog').close();
$('#confirm-publish').onclick = async () => {
  const b = $('#confirm-publish');
  b.disabled = true;
  try {
    const result = await call('reviews/' + doc.id + '/publish', 'POST', {
      text: $('#comment-body').textContent,
      sha: doc.sha,
      approved: true,
    });
    $('#publish-status').textContent = 'Published on GitHub. ' + result.url;
    b.hidden = true;
  } catch (e) {
    $('#publish-status').textContent = e.message;
  } finally {
    b.disabled = false;
  }
};
$('#download-workflow').onclick = async () => {
  try {
    let source;
    if (typeof portableWorkflow === 'string') source = portableWorkflow;
    else {
      const result = await fetch('/reviewdesk.yml');
      if (!result.ok) throw Error('Workflow unavailable. Use the copy in the source package.');
      source = await result.text();
    }
    if (!source.startsWith('name: ReviewDesk'))
      throw Error('The workflow could not be loaded. Try the copy in the project folder.');
    saveText('reviewdesk.yml', source, 'text/yaml');
  } catch (e) {
    notice(e.message, true);
  }
};
const loginStatus = new URLSearchParams(location.search).get('login');
if (loginStatus) {
  history.replaceState({}, '', location.pathname);
  notice(
    'GitHub sign-in was cancelled, expired or failed. Check your configuration in Account.',
    true,
  );
}
draw();
getSettings();
