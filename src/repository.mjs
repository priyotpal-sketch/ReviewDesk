import { ReviewError, pullRef, MAX_DIFF } from './engine.mjs';
import { repositoryRef, supportedPath, projectFiles } from './insights.mjs';
import { bounded } from './service.mjs';

export async function repoJSON(net, path, limit = 500000) {
  let response;
  try {
    response = await net('https://api.github.com/repos/' + path, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ReviewDesk' },
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    });
  } catch {
    throw new ReviewError('Could not reach GitHub. Try selecting local files.', 502);
  }
  if (!response.ok)
    throw new ReviewError(
      response.status === 404
        ? 'Repository or revision unavailable. Check the link and visibility.'
        : 'GitHub read failed (' + response.status + '). Check access or retry later.',
      response.status === 404 ? 404 : 502,
    );
  return JSON.parse(await bounded(response, limit));
}
export async function repositorySnapshot(url, net) {
  const repo = repositoryRef(url);
  const commit = await repoJSON(net, repo + '/commits/HEAD', 3500000);
  const treeSha = commit?.commit?.tree?.sha;
  if (!/^[a-f0-9]{40}$/i.test(treeSha))
    throw new ReviewError('GitHub did not return a tree for this version.', 502);
  const tree = await repoJSON(net, repo + '/git/trees/' + treeSha + '?recursive=1', 5500000);
  const candidates = tree.tree.filter((t) => t.type === 'blob' && supportedPath(t.path));
  const ranked = candidates
    .filter((t) => t.size > 0 && t.size <= MAX_DIFF && /^[a-f0-9]{40}$/i.test(t.sha))
    .sort(
      (a, b) =>
        Number(/(?:test|spec)/.test(a.path)) - Number(/(?:test|spec)/.test(b.path)) ||
        a.size - b.size,
    );
  const entries = [];
  let bytes = 0;
  for (const item of ranked) {
    if (entries.length >= 32) break;
    if (bytes + item.size > MAX_DIFF) continue;
    bytes += item.size;
    const blob = await repoJSON(net, repo + '/git/blobs/' + item.sha, 4 * 1024 * 1024);
    if (blob.encoding !== 'base64') continue;
    const binary = atob(blob.content.replace(/\s/g, ''));
    entries.push({
      path: item.path,
      code: new TextDecoder().decode(Uint8Array.from(binary, (ch) => ch.charCodeAt(0))),
    });
  }
  const files = projectFiles(entries);
  return {
    files,
    title: repo,
    repo,
    sha: commit.sha,
    url: 'https://github.com/' + repo,
    omitted: candidates.length - files.length,
    truncated: !!tree.truncated,
  };
}
export function commentText(review) {
  const plain = (s) =>
    String(s)
      .replace(/[\x00-\x1f<>]/g, ' ')
      .replace(/@/g, '＠')
      .replace(/([\\*_~`\[\]#])/g, '\\$1')
      .slice(0, 600);
  const entries = review.findings
    .slice(0, 15)
    .map(
      (f) =>
        '- **' +
        plain(f.severity) +
        '** ' +
        plain(f.file) +
        ' line ' +
        f.line +
        ' — ' +
        plain(f.title) +
        ' (' +
        plain(f.source) +
        '). ' +
        plain(f.detail),
    );
  if (!entries.length) entries.push('No matching findings in the reviewed lines.');
  return [
    '## ReviewDesk',
    'Reviewed commit ' +
      review.sha +
      ' · ' +
      review.files.length +
      ' file(s) · ' +
      review.omitted +
      ' skipped.',
    '',
    ...entries,
    review.findings.length > 15 ? 'Only the first 15 findings are shown.' : '',
  ]
    .join('\n')
    .trim();
}
export async function submitComment(doc, body, net, claims) {
  if (doc.kind !== 'github' || !doc.sha) throw new ReviewError('Open a GitHub PR review first.');
  if (body.approved !== true || body.text !== commentText(doc) || body.sha !== doc.sha)
    throw new ReviewError('The report changed. Preview the comment again.', 409);
  const ref = pullRef(doc.url),
    repo = ref.owner + '/' + ref.repo;
  const current = await repoJSON(net, repo + '/pulls/' + ref.number);
  if (
    current.head?.sha !== doc.sha ||
    (doc.baseSha && doc.baseSha !== current.base?.sha) ||
    current.state !== 'open'
  )
    throw new ReviewError('This PR has changed or closed. Refresh your review.', 409);
  const key = ref.url + '@' + doc.sha;
  if (!(await claims.reserve(key)))
    throw new ReviewError(
      'This revision already has a submission. Check the PR before trying again.',
      409,
    );
  let resp;
  try {
    resp = await net(
      'https://api.github.com/repos/' + repo + '/issues/' + ref.number + '/comments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/vnd.github+json',
          'User-Agent': 'ReviewDesk',
        },
        body: JSON.stringify({ body: body.text }),
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      },
    );
  } catch {
    throw new ReviewError('GitHub did not confirm the result. Check the PR before retrying.', 502);
  }
  if (resp.status !== 201) {
    if (resp.status >= 400 && resp.status < 500) await claims.release(key);
    throw new ReviewError(
      'GitHub did not confirm the comment (' + resp.status + '). Check permissions and the PR.',
      502,
    );
  }
  const result = await resp.json();
  return { posted: true, url: result.html_url };
}
