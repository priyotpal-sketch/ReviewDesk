import { repositorySnapshot } from './repository.mjs';
import { projectFiles, chatContext, coachPrompt } from './insights.mjs';
import {
  sample,
  snippetDiff,
  parseDiff,
  checks,
  pullRef,
  modelInput,
  validateAI,
  decodeModel,
  systemPrompt,
  ReviewError,
  MAX_DIFF,
} from './engine.mjs';
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
export async function bounded(response, max) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const parts = [];
  let len = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((len += value.byteLength) > max) {
        await reader.cancel();
        throw new ReviewError('Input exceeds the review size limit. Try a smaller change.', 413);
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const b = new Uint8Array(len);
  let at = 0;
  for (const p of parts) {
    b.set(p, at);
    at += p.length;
  }
  return new TextDecoder().decode(b);
}
export async function github(url, net) {
  const ref = pullRef(url),
    base = 'https://api.github.com/repos/' + ref.owner + '/' + ref.repo + '/pulls/' + ref.number;
  const get = async (path, max) => {
    let r;
    try {
      r = await net(path, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ReviewDesk-Reviewer' },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new ReviewError('GitHub could not be reached. Try again or paste the diff.', 502);
    }
    if (!r.ok) {
      const msg =
        r.status === 404
          ? 'The pull request was not found. Private repositories require Paste diff.'
          : r.status === 403 || r.status === 429
            ? 'GitHub access is limited right now. Try Paste diff or retry later.'
            : 'GitHub could not return this pull request.';
      throw new ReviewError(msg, r.status === 404 ? 404 : 503);
    }
    return JSON.parse(await bounded(r, max));
  };
  const meta = await get(base, 180000);
  const items = [];
  let volume = 0;
  for (let page = 1; page <= 10; page++) {
    const batch = await get(base + '/files?per_page=100&page=' + page, 8 * 1024 * 1024);
    items.push(...batch);
    volume += batch.reduce((n, x) => n + (x.patch?.length || 0), 0);
    if (batch.length < 100 || items.length >= meta.changed_files || volume >= MAX_DIFF) break;
  }
  const verified = await get(base, 180000);
  if (
    !meta.head?.sha ||
    verified.head?.sha !== meta.head.sha ||
    verified.base?.sha !== meta.base?.sha
  )
    throw new ReviewError('The pull request changed during import. Run the review again.', 409);
  let raw = '',
    skipped = 0;
  for (const f of items) {
    const patch = f.patch;
    if (typeof patch !== 'string' || !patch || !f.filename || /[\r\n\t]/.test(f.filename)) {
      skipped++;
      continue;
    }
    const part = '--- a/' + f.filename + '\n+++ b/' + f.filename + '\n' + patch + '\n';
    if (part.length + raw.length > MAX_DIFF) {
      skipped++;
      continue;
    }
    try {
      const one = parseDiff(part);
      if (one[0].added !== f.additions || one[0].removed !== f.deletions) {
        skipped++;
        continue;
      }
    } catch {
      skipped++;
      continue;
    }
    raw += part;
  }
  const omitted = skipped + Math.max(0, (meta.changed_files ?? items.length) - items.length);
  if (!raw)
    throw new ReviewError(
      'No complete, reviewable text patch was returned. Paste a smaller unified diff.',
      422,
    );
  return {
    raw,
    title: String(meta.title || 'Pull request review').slice(0, 180),
    repo: ref.owner + '/' + ref.repo + ' #' + ref.number,
    url: ref.url,
    sha: meta.head.sha,
    baseSha: meta.base?.sha || null,
    omitted,
  };
}
async function localModel(input, ollama, net) {
  if (!ollama) throw new ReviewError('A local Ollama model is not configured on this server.', 503);
  try {
    const resp = await net('http://127.0.0.1:11434/api/chat', {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: ollama,
        stream: false,
        format: 'json',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: JSON.stringify(input) },
        ],
        options: { temperature: 0, num_predict: 650 },
      }),
      signal: AbortSignal.timeout(120000),
    });
    if (!resp.ok) throw Error();
    const result = decodeModel(JSON.parse(await bounded(resp, 90000)).message?.content);
    return { result, engine: 'Ollama · ' + ollama };
  } catch (e) {
    if (e instanceof ReviewError) throw e;
    throw new ReviewError(
      'Ollama could not complete the review. Check that it is running and the configured model is installed.',
      503,
    );
  }
}
export async function api(req, { owner, db, net = fetch, ollama = null }) {
  try {
    if (!owner) throw new ReviewError('Sign in to access this private workspace.', 401);
    const path = new URL(req.url).pathname,
      method = req.method;
    if (!['GET', 'POST', 'DELETE'].includes(method))
      throw new ReviewError('Unsupported method.', 405);
    if (method !== 'GET') {
      const origin = req.headers.get('Origin');
      if (origin && origin !== new URL(req.url).origin)
        throw new ReviewError('Please run this action from ReviewDesk.', 403);
      if (
        method === 'POST' &&
        !/^application\/json(?:;|$)/i.test(req.headers.get('Content-Type') || '')
      )
        throw new ReviewError('Send application/json.', 415);
    }
    const read = async () => {
      let body;
      const raw = await bounded(req, 6 * 1024 * 1024);
      try {
        body = JSON.parse(raw);
      } catch {
        throw new ReviewError('Invalid JSON request.');
      }
      if (!body || typeof body !== 'object' || Array.isArray(body))
        throw new ReviewError('An object is required.');
      return body;
    };
    if (path === '/api/model-batch' && method === 'POST') {
      if (!ollama) throw new ReviewError('Configure a local Ollama model first.', 503);
      const { rows, context } = await read();
      if (
        !Array.isArray(rows) ||
        !Array.isArray(context) ||
        rows.length < 1 ||
        rows.length > 48 ||
        context.length > 2 ||
        JSON.stringify({ rows, context }).length > 18000 ||
        [...rows, ...context].some(
          (r) =>
            typeof r?.file !== 'string' ||
            !Number.isSafeInteger(r.line) ||
            typeof r.code !== 'string' ||
            r.code.length > 440,
        )
      )
        throw new ReviewError('Invalid model batch.');
      const { result } = await localModel({ rows, context }, ollama, net);
      return json({ findings: validateAI(result, rows) });
    }
    if (path === '/api/account' && method === 'GET')
      return json({
        name: owner === 'this-tab' ? 'Temporary session' : 'Private account',
        type: owner === 'this-tab' ? 'portable' : 'hosted',
        local: false,
      });
    if (path === '/api/dashboard' && method === 'GET') {
      const items = await db.list(owner);
      const data = [];
      for (const item of items) {
        const rec = await db.get(owner, item.id);
        if (!rec) continue;
        data.push({
          id: rec.id,
          title: rec.title,
          created: rec.created,
          kind: rec.kind,
          files: rec.files.length,
          added: rec.files.reduce((n, f) => n + f.added, 0),
          warnings: rec.findings.filter((f) => f.severity === 'warning').length,
          notes: rec.findings.filter((f) => f.severity === 'note').length,
          issues: rec.findings.map((f) => f.title).slice(0, 100),
          model: !!rec.ai,
        });
      }
      return json({ data });
    }
    if (path === '/api/config' && method === 'GET') return json({ ollama: !!ollama });
    if (path === '/api/reviews' && method === 'GET') return json({ items: await db.list(owner) });
    if (path === '/api/reviews' && method === 'POST') {
      const b = await read();
      let input;
      if (b.kind === 'github') input = await github(b.url, net);
      else if (b.kind === 'repository') input = await repositorySnapshot(b.url, net);
      else if (b.kind === 'files') {
        const files = projectFiles(b.entries);
        input = {
          files,
          title: 'Local project · ' + files.length + ' files',
          repo: 'Selected files',
          url: null,
          omitted:
            b.entries.length -
            files.length +
            (Number.isSafeInteger(b.skipped) && b.skipped > 0 ? b.skipped : 0),
        };
      } else if (b.kind === 'snippet')
        input = {
          raw: snippetDiff(b.code, b.language),
          title:
            {
              cpp: 'C++',
              c: 'C',
              javascript: 'JavaScript',
              typescript: 'TypeScript',
              python: 'Python',
            }[b.language] + ' snippet',
          repo: 'Code snippet',
          url: null,
          omitted: 0,
        };
      else if (b.kind === 'sample' || b.kind === 'diff')
        input = {
          raw: b.kind === 'sample' ? sample : b.diff,
          title:
            b.kind === 'sample'
              ? 'Leaderboard utilities'
              : String(b.title || 'Pasted diff').slice(0, 120),
          repo: b.kind === 'sample' ? 'Example patch' : 'Manual import',
          url: null,
          omitted: 0,
        };
      else throw new ReviewError('Choose a pull request, pasted diff or example.');
      const files = input.files || parseDiff(input.raw),
        findings = checks(files),
        id = crypto.randomUUID(),
        created = new Date().toISOString();
      const record = {
        id,
        created,
        title: input.title,
        repo: input.repo,
        url: input.url,
        sha: input.sha || null,
        baseSha: input.baseSha || null,
        truncated: !!input.truncated,
        omitted: input.omitted,
        kind: b.kind,
        files,
        findings,
        ai: null,
      };
      // Leave headroom for additional model findings in a stored D1 row.
      if (new TextEncoder().encode(JSON.stringify(record)).byteLength > 1500000)
        return json({ ...record, transient: true }, 201);
      await db.put(owner, record);
      return json(record, 201);
    }
    const match = /^\/api\/reviews\/([\da-f-]{36})(?:\/(ai|ollama|chat))?$/.exec(path);
    if (!match) throw new ReviewError('Route not found.', 404);
    const [, id, action] = match;
    const doc = await db.get(owner, id);
    if (!doc) throw new ReviewError('Review not found in this workspace.', 404);
    if (!action && method === 'GET') return json(doc);
    if (!action && method === 'DELETE') {
      await db.remove(owner, id);
      return json({ deleted: true });
    }
    if (action === 'chat' && method === 'POST') {
      if (!ollama) throw new ReviewError('Configure Ollama before using local AI chat.', 503);
      const body = await read();
      if (
        typeof body.question !== 'string' ||
        !body.question.trim() ||
        body.question.length > 1600 ||
        !Number.isInteger(body.index) ||
        !doc.files[body.index]
      )
        throw new ReviewError('Choose a file and enter a short question.');
      const content = chatContext(
        doc,
        body.index,
        body.question,
        Array.isArray(body.history) ? body.history.filter(Boolean) : [],
      );
      try {
        const response = await net('http://127.0.0.1:11434/api/chat', {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(120000),
          body: JSON.stringify({
            model: ollama,
            stream: false,
            messages: [
              { role: 'system', content: coachPrompt },
              { role: 'user', content },
            ],
            options: { temperature: 0.15, num_predict: 900 },
          }),
        });
        if (!response.ok) throw Error();
        const answer = JSON.parse(await bounded(response, 90000)).message?.content;
        if (typeof answer !== 'string' || !answer.trim()) throw Error();
        return json({ answer: answer.slice(0, 12000), engine: ollama });
      } catch {
        throw new ReviewError(
          'Model unavailable. Start Ollama and verify the configured model.',
          503,
        );
      }
    }
    if (action && method === 'POST') {
      const input = modelInput(doc.files);
      if (!input.rows.length)
        throw new ReviewError('This patch contains no added lines to send to a model.', 422);
      let result, engine;
      if (action === 'ai') {
        const b = await read();
        result = b.result;
        engine = b.imported === true ? 'Imported response' : 'Browser model';
      } else {
        ({ result, engine } = await localModel(input.rows, ollama, net));
      }
      const ai = validateAI(result, input.rows);
      doc.findings = [...doc.findings.filter((f) => f.source !== 'AI'), ...ai];
      doc.ai = {
        engine,
        reviewed: input.rows.length,
        total: input.total,
        discarded: result.findings.length - ai.length,
      };
      await db.update(owner, doc);
      return json(doc);
    }
    throw new ReviewError('Unsupported method.', 405);
  } catch (e) {
    return json(
      {
        error:
          e instanceof ReviewError
            ? e.message
            : 'The review could not be completed. Please try again.',
      },
      e instanceof ReviewError ? e.status : 500,
    );
  }
}
