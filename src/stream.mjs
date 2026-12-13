import { validateAI, createScanner, diffReader, ReviewError } from './engine.mjs';

// Keep an index of byte offsets, not a copy of every line of a local file.
// CR, LF, CRLF and UTF-8 characters may straddle any read boundary.
export async function readLines(blob, consume, progress = () => {}) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let offset = 0,
    start = 0,
    previousCR = false,
    fragments = [];
  const read = blob.stream().getReader();
  const decode = (part) => {
    try {
      return decoder.decode(part);
    } catch {
      throw new ReviewError('Use UTF-8 text files. Convert the selected file to UTF-8 and retry.');
    }
  };
  function flush(part) {
    if (fragments.length) {
      fragments.push(part);
      const full = new Uint8Array(fragments.reduce((n, x) => n + x.length, 0));
      let pos = 0;
      for (const f of fragments) {
        full.set(f, pos);
        pos += f.length;
      }
      part = full;
      fragments = [];
    }
    const text = decode(part);
    consume(start === 0 ? text.replace(/^\uFEFF/, '') : text, start);
  }
  try {
    for (;;) {
      const { done, value } = await read.read();
      if (done) break;
      let at = 0;
      for (let i = 0; i < value.length; i++) {
        const ch = value[i];
        if (previousCR && ch === 10) {
          at = i + 1;
          start = offset + at;
          previousCR = false;
          continue;
        }
        previousCR = ch === 13;
        if (ch === 10 || previousCR) {
          flush(value.subarray(at, i));
          at = i + 1;
          start = offset + at;
        }
      }
      if (at < value.length) fragments.push(value.slice(at));
      offset += value.length;
      if (offset < blob.size) progress(offset);
    }
    if (fragments.length) flush(new Uint8Array());
    progress(offset);
  } finally {
    read.releaseLock();
  }
}

const pageSize = 160;
export async function readPage(file, index) {
  if (!file.pages) return file.rows.slice(index * pageSize, (index + 1) * pageSize);
  const page = file.pages[index];
  if (!page) return [];
  if (page.body) return JSON.parse(await page.body.text());
  const text = await file.blob.slice(page.offset, file.pages[index + 1]?.offset).text();
  return text
    .replace(/(?:\r\n?|\n)$/, '')
    .split(/\r\n?|\n/)
    .map((text, i) => ({ text, line: page.first + i, kind: '+', old: null }));
}
export function pageFor(file, line) {
  if (!file.pages) {
    const at = file.rows.findIndex((x) => x.line === line);
    return at < 0 ? -1 : Math.floor(at / pageSize);
  }
  if (file.blob) return line > 0 && line <= file.added ? Math.floor((line - 1) / pageSize) : -1;
  return file.pages.findIndex((p) => p.first <= line && p.last >= line);
}
export function pagesIn(file) {
  return file.pages?.length ?? Math.ceil(file.rows.length / pageSize);
}

export async function scanLarge({ kind, entries, skipped = 0 }, progress = () => {}) {
  const files = [],
    findings = [],
    seen = new Set(),
    chunks = [];
  const total = entries.reduce((n, f) => n + f.file.size, 0);
  let bytes = 0,
    scanned = 0,
    count = 0,
    pending = [],
    lastTime = 0;
  const flush = () => {
    if (!pending.length) return;
    chunks.push(new Blob(pending));
    pending = [];
  };
  function hit(issue) {
    count++;
    if (count <= 10000) findings.push(issue);
    if (count === 10001) {
      for (const f of findings) pending.push(JSON.stringify(f) + '\n');
      flush();
    }
    if (count > 10000) {
      pending.push(JSON.stringify(issue) + '\n');
      if (pending.length >= 512) flush();
    }
  }
  function track(current) {
    const now = Date.now();
    if (now - lastTime >= 120 || bytes + current === total) {
      progress({ bytes: bytes + current, total, scanned, count });
      lastTime = now;
    }
  }
  function begin(f) {
    files.push(f);
    f.pages = [];
    f.rows = [];
    const scan = createScanner(f.path, hit);
    let group = [],
      preview = 0;
    function finishPage() {
      if (group.length) {
        const numbered = group.filter((row) => row.line != null);
        f.pages.push({
          first: numbered[0]?.line,
          last: numbered.at(-1)?.line,
          body: new Blob([JSON.stringify(group)]),
        });
        group = [];
      }
    }
    return {
      feed(row, offset) {
        if (f.blob) {
          if ((row.line - 1) % pageSize === 0) f.pages.push({ first: row.line, offset });
        } else {
          group.push(row);
          if (group.length === pageSize) finishPage();
        }
        if (row.kind === '+') scanned++;
        const before = count;
        scan(row);
        // A bounded sample for suggestions. The rule scan and viewer use all rows.
        if (preview < 32000 && (f.rows.length < 120 || (count > before && f.rows.length < 200))) {
          const text = row.text.slice(0, 800);
          f.rows.push({ ...row, text });
          preview += text.length + 1;
        }
      },
      finishPage,
    };
  }
  if (kind === 'diff') {
    let current, batch;
    const parser = diffReader((f, row) => {
      if (current !== f) {
        batch?.finishPage();
        current = f;
        batch = begin(f);
      }
      batch.feed(row);
    }, Infinity);
    await readLines(entries[0].file, parser.write, track);
    parser.finish();
    batch?.finishPage();
  } else {
    for (const { path, file } of entries) {
      if (seen.has(path) || !file.size) {
        skipped++;
        bytes += file.size;
        continue;
      }
      const f = { path, added: 0, removed: 0, blob: file };
      const batch = begin(f);
      let nonempty = false;
      await readLines(
        file,
        (text, offset) => {
          if (text.includes('\0'))
            throw new ReviewError(path + ' contains binary data. Select UTF-8 source files.');
          if (!nonempty && text.trim()) nonempty = true;
          batch.feed({ kind: '+', line: ++f.added, old: null, text }, offset);
        },
        track,
      );
      if (!nonempty) {
        files.pop();
        skipped++;
      } else seen.add(path);
      bytes += file.size;
    }
  }
  if (!files.length) throw new ReviewError('Choose nonempty source files or paste some code.');
  flush();
  const order = new Map(files.map((f, i) => [f.path, i]));
  findings.sort((a, b) => order.get(a.file) - order.get(b.file) || a.line - b.line);
  return {
    id: crypto.randomUUID(),
    kind,
    transient: true,
    files,
    findings,
    count,
    allIssues: chunks.length ? new Blob(chunks, { type: 'application/x-ndjson' }) : null,
    omitted: skipped,
    title: files.length === 1 ? files[0].path : 'Local scan · ' + files.length + ' files',
    repo: 'In-browser scan',
    ai: null,
  };
}
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = async ({ data }) => {
    try {
      const result = await scanLarge(data, (stats) => self.postMessage({ stats }));
      self.postMessage({ result });
    } catch (e) {
      self.postMessage({ error: e.message });
    }
  };
}

// Feed a model contiguous spans, retaining the previous two fragments for
// continuity. Only the current batch's added lines are eligible for findings.
export async function* modelBatches(files) {
  for (const file of files) {
    let rows = [],
      context = [],
      budget = 0,
      complete = 0;
    function batch() {
      const part = { rows, context, complete };
      context = rows.slice(-2);
      rows = [];
      budget = complete = 0;
      return part;
    }
    for (let page = 0; page < pagesIn(file); page++) {
      for (const r of await readPage(file, page)) {
        if (r.kind !== '+') continue;
        let at = 0;
        do {
          let end = Math.min(at + 440, r.text.length);
          if (end < r.text.length && /[\uD800-\uDBFF]/.test(r.text[end - 1])) end--;
          const item = {
            file: file.path,
            line: r.line,
            code: r.text.slice(at, end),
            column: at + 1,
          };
          const n = JSON.stringify(item).length;
          if (rows.length && (budget + n > 4400 || rows.length >= 48)) yield batch();
          rows.push(item);
          budget += n;
          at = end;
          if (end === r.text.length) complete++;
        } while (at < r.text.length);
      }
    }
    if (rows.length) yield batch();
  }
}
export async function reviewBatches(files, ask, progress, signal) {
  const total = files.reduce((n, f) => n + f.added, 0);
  if (!total) throw new ReviewError('No added lines to review.');
  const seen = new Set(),
    findings = [];
  let reviewed = 0,
    discarded = 0,
    parts = 0;
  for await (const { rows, context, complete } of modelBatches(files)) {
    signal?.throwIfAborted();
    const payload = await ask({ rows, context });
    signal?.throwIfAborted();
    const issues = validateAI(payload, rows);
    discarded += payload.findings.length - issues.length;
    for (const issue of issues) {
      const key = JSON.stringify([issue.file, issue.line, issue.title]);
      if (seen.has(key)) {
        discarded++;
        continue;
      }
      seen.add(key);
      findings.push(issue);
    }
    reviewed += complete;
    progress({ reviewed, total, parts: ++parts });
  }
  return { findings, ai: { reviewed, total, discarded, parts } };
}
