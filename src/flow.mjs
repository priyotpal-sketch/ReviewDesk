// Keep lexical and control-flow state across lines. Each file and each gap
// between diff hunks starts with fresh state. Source text is never executed.
export function codeMask(python) {
  let close = '',
    comment = false;
  return (s) => {
    let result = '',
      start = 0;
    for (let i = 0; i < s.length; ) {
      if (close) {
        if (!comment && s[i] === '\\') {
          i += 2;
          continue;
        }
        if (s.startsWith(close, i)) {
          i += close.length;
          close = '';
          comment = false;
          start = i;
        } else i++;
        continue;
      }
      if (python ? s[i] === '#' : s.startsWith('//', i)) return result + s.slice(start, i);
      if (!python && s.startsWith('/*', i)) {
        close = '*/';
        comment = true;
      } else if (s[i] === '"' || s[i] === "'" || (!python && s.charCodeAt(i) === 96)) {
        // C++ digit separators are not character literals.
        if (s[i] === "'" && /\d/.test(s[i - 1]) && /\d/.test(s[i + 1])) {
          i++;
          continue;
        }
        close = python && s.startsWith(s[i].repeat(3), i) ? s[i].repeat(3) : s[i];
      } else {
        i++;
        continue;
      }
      result += s.slice(start, i) + (comment ? ' ' : ' __literal__ ');
      i += comment ? 2 : close.length;
    }
    if (!close) return result + s.slice(start);
    if (close.length === 1 && close.charCodeAt(0) !== 96 && !s.endsWith('\\')) close = '';
    return result;
  };
}

function edgeName(s) {
  const name = s.toLowerCase().replaceAll('_', '');
  if (
    /^(?:first|leftmost|lower|start)(?:occurrence|occurence|occ|index|idx|pos|position|match|bound)?$/.test(
      name,
    )
  )
    return 'first';
  if (
    /^(?:last|rightmost|upper|end)(?:occurrence|occurence|occ|index|idx|pos|position|match|bound)?$/.test(
      name,
    )
  )
    return 'last';
}

// A small abstract interpreter for braced C/C++ searches. Facts describe a
// container length, a midpoint, or a confirmed inclusive match. Unknown
// assignments, scope exits and unrelated loops invalidate the relevant facts.
function flowTracker(report) {
  const frame = () => ({
    sizes: new Map(),
    hits: new Map(),
    vectors: new Map(),
    integers: new Map(),
  });
  const stack = [frame()];
  let parts = '',
    begin = null,
    added = null,
    parentheses = 0,
    pending = null;
  const lookup = (table, key) => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i][table].has(key)) return stack[i][table].get(key);
    }
  };
  const remember = (table, key, value) => {
    const map = stack.at(-1)[table];
    if (map.size >= 512 && !map.has(key)) map.delete(map.keys().next().value);
    map.set(key, value);
  };
  function statement(s, row, brace) {
    const parent = stack.at(-1);
    let loop = parent.loop,
      match = parent.match;
    const test = /^(?:else\s+)?(while|if|for)\s*\(([\s\S]*)\)$/.exec(s);
    if (test) {
      match = null;
      const [, kind, cond] = test;
      if (kind === 'while' || kind === 'for') {
        loop = null;
        const range = /^\s*(\w+)\s*<=\s*(\w+)\s*$/.exec(cond);
        if (range) {
          const [, lo, hi] = range;
          loop = { lo, hi, limit: lookup('sizes', hi), test: row };
        }
      } else if (loop?.mid && /==/.test(cond)) {
        // Only a comparison against the element at this midpoint indicates a match.
        for (const a of cond.matchAll(/\b(\w+)\s*(?:\[\s*(\w+)\s*\]|\.at\s*\(\s*(\w+)\s*\))/g)) {
          if ((a[2] || a[3]) === loop.mid) match = { container: a[1] };
        }
      }
      pending = { loop, match };
    }
    if (loop?.mid && loop.limit) {
      for (const a of s.matchAll(/\b(\w+)\s*(?:\[\s*(\w+)\s*\]|\.at\s*\(\s*(\w+)\s*\))/g)) {
        if (a[1] !== loop.limit.container || (a[2] || a[3]) !== loop.mid) continue;
        const init = loop.limit.row;
        const anchor = [init, loop.test, loop.midRow, row].find((r) => r.kind === '+');
        if (anchor)
          report(
            anchor,
            'Inclusive search starts one position too far',
            'Line ' +
              init.line +
              ' sets ' +
              loop.hi +
              ' to the length of ' +
              a[1] +
              '. The loop on line ' +
              loop.test.line +
              ' includes that endpoint and line ' +
              row.line +
              ' reads it through ' +
              loop.mid +
              '. Try an empty array or a target above the maximum. Use a signed last index of size − 1 or a consistent half-open range.',
          );
        loop.limit = null;
      }
    }
    if (!test && !brace && s) {
      // Track empty vectors until an operation could change their size.
      const declaration = /^(?:std::)?vector\s*<[^;]+>\s*(\w+)$/.exec(s);
      if (declaration) remember('vectors', declaration[1], { empty: true });
      for (const op of s.matchAll(/\b(\w+)\s*(?:\.\s*(\w+)\s*\(|(\[)|=(?!=))/g)) {
        const state = lookup('vectors', op[1]);
        if (!state?.empty) continue;
        if (op[2] === 'reserve') state.reservedAt = row.line;
        else if (op[3] || op[2] === 'at') {
          if (state.reservedAt)
            report(
              row,
              'Reserve does not create elements',
              'Line ' +
                state.reservedAt +
                ' only reserves capacity. ' +
                op[1] +
                ' is still empty. Resize it before indexed writes or use push_back to append each value.',
            );
        } else if (!['size', 'capacity', 'empty', 'begin', 'end'].includes(op[2]))
          state.empty = false;
      }
      if (/^(?:const\s+)?(?:int|short|int32_t)\s+/.test(s)) {
        for (const d of s.replace(/^(?:const\s+)?\w+\s+/, '').split(',')) {
          const name = /^\s*(\w+)(?:\s*=|$)/.exec(d)?.[1];
          if (name) remember('integers', name, true);
        }
      }
      const product = /^(?:const\s+)?(?:long long|int64_t)\s+\w+\s*=\s*(\w+)\s*\*\s*(\w+)$/.exec(s);
      if (product && lookup('integers', product[1]) && lookup('integers', product[2]))
        report(
          row,
          'Widen before multiplication',
          'Both factors have narrow integer types. The product may overflow before assignment. Promote the first operand, for example 1LL * ' +
            product[1] +
            ' * ' +
            product[2] +
            '.',
        );
      const mutate = /^(?:(?:--|\+\+)\s*(\w+)|(\w+)\s*(?:--|\+\+|[-+*/]=))/.exec(s);
      if (mutate) remember('sizes', mutate[1] || mutate[2], null);
    }
    if (!test && !brace) {
      for (const m of s.matchAll(/\b(\w+)\s*=(?!=)\s*([^,;]+)/g)) {
        const name = m[1],
          rhs = m[2].trim(),
          expr = rhs.replace(/\s/g, '');
        const length =
          /^(?:(?:static_cast<[^>]+>|int|long|size_t)\()?(?:\(int\))?(\w+)\.(?:size|length)\(\)\)?$/.exec(
            expr,
          );
        const alias = length ? length[1] : lookup('sizes', expr)?.container;
        remember('sizes', name, alias ? { container: alias, row } : null);
        const diff = /^(\w+)-(\w+)$/.exec(expr);
        if (
          diff &&
          /^(?:cnt|count|len|length|freq|frequency|occurrences|total|size|numMatches)$/i.test(name)
        ) {
          const end = lookup('hits', diff[1]),
            start = lookup('hits', diff[2]);
          if (end?.side === 'last' && start?.side === 'first' && end.container === start.container)
            report(
              row,
              'Count both inclusive endpoints',
              'The matches on lines ' +
                start.line +
                ' and ' +
                end.line +
                ' are inclusive indices. A single match gives 0 with this subtraction. After checking for a missing match, use ' +
                diff[1] +
                ' - ' +
                diff[2] +
                ' + 1.',
            );
        }
        if (!loop) continue;
        const { lo, hi } = loop;
        if (
          [
            '(' + lo + '+' + hi + ')/2',
            '(' + hi + '+' + lo + ')/2',
            lo + '+(' + hi + '-' + lo + ')/2',
            'std::midpoint(' + lo + ',' + hi + ')',
            '(' + lo + '+' + hi + ')>>1',
          ].includes(expr)
        ) {
          loop.mid = name;
          loop.midRow = row;
          continue;
        }
        if (!loop.mid) continue;
        if (name === lo || name === hi) {
          if (expr === loop.mid)
            report(
              row,
              'Make progress in the inclusive search',
              'When ' +
                lo +
                ' equals ' +
                hi +
                ', assigning ' +
                name +
                ' = ' +
                loop.mid +
                ' can repeat the same interval. After ruling out the midpoint, move past it or exit the loop.',
            );
          if (
            match?.side &&
            (match.side === 'first'
              ? name === lo && expr === loop.mid + '+1'
              : name === hi && expr === loop.mid + '-1')
          ) {
            const first = match.side === 'first';
            report(
              row,
              'Search ' + (first ? 'left for the first' : 'right for the last') + ' match',
              'Line ' +
                match.line +
                ' records ' +
                match.name +
                '. This update discards possible ' +
                (first ? 'earlier' : 'later') +
                ' matches. For [2, 2, 2] the expected index is ' +
                (first ? '0' : '2') +
                '. Continue with ' +
                (first ? hi + ' = ' + loop.mid + ' - 1' : lo + ' = ' + loop.mid + ' + 1') +
                '.',
            );
          }
          if (!loop.midRow || name === hi) loop.limit = null;
        } else if (match && expr === loop.mid && edgeName(name)) {
          Object.assign(match, { side: edgeName(name), name, line: row.line });
          // Match results outlive the loop, but not the enclosing function.
          let owner = stack.length - 1;
          while (owner > 0 && stack[owner].loop === loop) owner--;
          stack[owner].hits.set(name, {
            side: match.side,
            container: match.container,
            line: row.line,
          });
        }
      }
    }
    if (brace) {
      if (stack.length < 1024) stack.push({ ...frame(), ...(pending || { loop, match }) });
      pending = null;
    } else if (!test) pending = null;
  }
  return (text, row) => {
    if (/^\s*#/.test(text)) return;
    for (const part of text.split(/([(){};])/)) {
      const x = part.trim();
      if (!x) continue;
      if (x === '}') {
        if (stack.length > 1) stack.pop();
        parts = '';
        pending = null;
        begin = added = null;
        parentheses = 0;
        continue;
      }
      if (x === '(') parentheses++;
      if (x === ')') parentheses = Math.max(0, parentheses - 1);
      const brace = x === '{',
        boundary = brace || (x === ';' && !parentheses);
      if (!boundary) {
        begin ??= row;
        if (row.kind === '+') added ??= row;
        parts = (parts + ' ' + x).slice(-8192);
      }
      if (
        boundary ||
        (x === ')' && !parentheses && /^\s*(?:else\s+)?(?:while|if|for)\s*\(/.test(parts))
      ) {
        statement(parts.trim(), added || begin || row, brace);
        parts = '';
        begin = added = null;
      }
    }
  };
}

export function scanner(path, rules, emit) {
  const python = /\.py$/i.test(path),
    cpp = /\.(?:c|cpp|cxx|cc|hpp|h)$/i.test(path);
  const active = rules.filter((rule) => rule.ext.test(path));
  let mask,
    track,
    previous,
    tail = '',
    lastTitles;
  function report(row, title, detail, severity = 'warning') {
    if (row.kind !== '+') return;
    if (!lastTitles.has(row.line)) lastTitles.set(row.line, new Set());
    const seen = lastTitles.get(row.line);
    if (seen.has(title)) return;
    seen.add(title);
    emit({ file: path, line: row.line, severity, title, detail, source: 'Rule' });
  }
  return (row) => {
    if (row.kind === '-') return;
    if (!mask || row.line !== previous + 1) {
      mask = codeMask(python);
      track = cpp ? flowTracker(report) : null;
      tail = '';
    }
    previous = row.line;
    lastTitles = new Map();
    const code = mask(row.text);
    if (!code.trim()) return;
    // Use overlapping windows for regular expressions on minified lines.
    const joined = tail ? tail + ' ' + code : code;
    if (row.kind === '+') {
      for (let at = 0; at < joined.length; at += 4096) {
        const piece = joined.slice(at, at + 5120);
        for (const rule of active) {
          const found = rule.re.exec(piece);
          if (tail && at === 0 && rule.re.test(code.slice(0, 5120)))
            report(row, rule.title, rule.detail, rule.severity);
          if (found && at + found.index + found[0].length > tail.length)
            report(row, rule.title, rule.detail, rule.severity);
        }
      }
    }
    if (track) track(code, row);
    const last = joined.slice(-1024).split(/[{}]/).at(-1).trim();
    tail =
      last &&
      !last.endsWith(';') &&
      (last.lastIndexOf('(') > last.lastIndexOf(')') || /[=,+*/-]$/.test(last))
        ? last
        : '';
  };
}
