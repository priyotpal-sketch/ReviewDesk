// For very large inputs, pipe JSON Lines straight to a file or another tool.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { createScanner } from '../src/engine.mjs';
import { supportedPath } from '../src/insights.mjs';
const args = process.argv.slice(2);
if (!args.length) {
  console.error('Usage: node scripts/scan.mjs file.cpp [another.py ...]');
  process.exitCode = 2;
}
for (const path of args) {
  if (!supportedPath(path.split(/[\\/]/).at(-1))) {
    console.error('Unsupported file:', path);
    process.exitCode = 2;
    continue;
  }
  try {
    let line = 0,
      count = 0,
      wait = false;
    const scan = createScanner(path, (issue) => {
      count++;
      if (!process.stdout.write(JSON.stringify(issue) + '\n')) wait = true;
    });
    for await (const text of createInterface({
      input: createReadStream(path, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    })) {
      scan({ kind: '+', line: ++line, text });
      if (wait) {
        if (process.stdout.writableNeedDrain) await once(process.stdout, 'drain');
        wait = false;
      }
    }
    console.error(path + ' · ' + line + ' lines · ' + count + ' findings');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
