// A faster drop-in for makefun-diff 1.0.0.
//
// This module answers exactly as makefun-diff 1.0.0 does: it patches { old, new }
// into the same "makefun-diff/1" patch string. It is an independent implementation
// of the rule the reference states in its header:
//
//   Lines. A text is cut after every "\n" (the only separator; a "\r" is part of
//   its line), and a last line with no "\n" is a line too. Two lines are equal
//   only when they are the same code units, newline or its absence included.
//
//   The edit script. The common prefix of lines is kept, then the common suffix
//   of the lines left. Between them, Myers's greedy search from the first lines:
//   for d = 0, 1, 2, ... edits and each diagonal k = x - y from -d to d in steps
//   of 2, the furthest point a path of d edits reaches on k is either one old
//   line past the furthest (d-1)-point on diagonal k - 1 (a deletion) or one new
//   line past the furthest (d-1)-point on diagonal k + 1 (an insertion),
//   whichever lies further into the old text, and the deletion when both reach
//   the same point; a move past the end of either text is no candidate; and from
//   that point the path follows every run of lines equal in both as far as it
//   goes. The first path to reach both ends is the script.
//
//   The patch. A line "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I",
//   then each hunk: "@ os ol ns nl", then one line per line it covers: "=" and
//   the line if kept, "-" if deleted, "+" if inserted. Each run of changes lists
//   its deletions before its insertions and shows up to 3 kept lines before and
//   after it, and two runs at most 6 kept lines apart share a hunk. A line that
//   ends its text with no newline is written with one and followed by a line "%".
//   Identical texts are the first line alone.
//
// How this stays fast while matching that rule exactly:
//
//   * Lines are cut with indexOf/slice, so each line is one cheap slice of the
//     input text; no split array and no per-line string building.
//   * Each line also gets a cheap 32-bit hash (its length and three sampled
//     code units). The search compares hashes, an integer compare, and only
//     when two hashes match does it compare the lines themselves, so the
//     answer is exact: different hashes mean different lines, and equal hashes
//     are always verified. The hash is only ever a pre-filter, never the
//     equality test.
//   * The search keeps one Int32Array V of the furthest old-line count reached
//     on each diagonal (the classic Myers table, updated in place), and one
//     small Int32Array per depth holding that depth's V row, so the winning
//     path can be walked back exactly: the move into each depth is re-derived
//     from the same two neighbouring V values the forward pass used, with the
//     same tie-break, so the walk returns the same script the reference's
//     linked path history returns. Nothing is allocated per (d, k) cell, and
//     the end of the search is only reachable on the diagonal n - m, so it is
//     checked once per depth instead of once per cell.
//   * The patch is built from the runs with the same hunk grouping as the
//     reference, straight into one joined string.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** The op of a kept, a deleted and an inserted line, as the patch writes them. */
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/**
 * A line's cheap hash: its length (which separates "foo" from "foo\n") and three
 * sampled code units. Only a pre-filter: two lines with different hashes are
 * different lines, and two with equal hashes are always compared as strings.
 */
function lineHash(s) {
  const len = s.length;
  const c0 = s.charCodeAt(0);
  const cm = s.charCodeAt(len >> 1);
  const cl = s.charCodeAt(len >= 2 ? len - 2 : 0);
  return (Math.imul(len, 2654435761) ^ Math.imul(c0, 40503) ^ Math.imul(cm, 65599) ^ Math.imul(cl, 257)) | 0;
}

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one), and each line's hash. */
function tokenize(text) {
  const lines = [];
  const hashes = [];
  let start = 0;
  for (;;) {
    const idx = text.indexOf('\n', start);
    if (idx === -1) break;
    const line = text.slice(start, idx + 1);
    lines.push(line);
    hashes.push(lineHash(line));
    start = idx + 1;
  }
  if (start < text.length) {
    const line = text.slice(start);
    lines.push(line);
    hashes.push(lineHash(line));
  }
  return { lines, hashes: Int32Array.from(hashes) };
}

/**
 * The runs of the edit script of old[a0..a1) into new[b0..b1): [{ kind, count }],
 * in order, by the header's rule. The lines outside the range are the common
 * prefix and suffix the caller already kept. a/b are the line strings, ha/hb
 * their hashes (equal hashes are always verified against the lines).
 */
function editRuns(a, ha, b, hb, a0, a1, b0, b1) {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0 && m === 0) return [];
  const max = n + m;
  const off = max + 1;
  // V[j] is the old lines consumed by the furthest path on diagonal j - off
  // (-1: no path there). One array, updated in place: at depth d only diagonals
  // of d's parity are written, so V[j - 1] and V[j + 1] still hold depth d - 1.
  const V = new Int32Array(2 * max + 3);
  V.fill(-1);
  // trace[d] is depth d's V row, so the winning path can be walked back exactly.
  const trace = [];
  let x = 0;
  // The snake: follow every run of lines equal in both as far as it goes
  // (at depth 0 the diagonal is 0, so y is x).
  while (x < n && x < m && ha[a0 + x] === hb[b0 + x] && a[a0 + x] === b[b0 + x]) {
    x++;
  }
  V[off] = x;
  const t0 = new Int32Array(1);
  t0[0] = x;
  trace.push(t0);
  if (x === n && x === m) return [];
  // Only the diagonal n - m can reach both ends (x = n and y = m there).
  const kEnd = n - m;
  const jEnd = off + kEnd;
  let D = -1;
  for (let d = 1; d <= max; d++) {
    const T = new Int32Array(d + 1);
    trace.push(T);
    // k = -d: insertion only, one new line past the (d-1)-point on diagonal k + 1.
    {
      const j = off - d;
      const bPrev = V[j + 1];
      let xx = -1;
      if (bPrev >= 0 && bPrev + d - 1 < m) {
        xx = bPrev;
        let yy = xx + d;
        while (xx < n && yy < m && ha[a0 + xx] === hb[b0 + yy] && a[a0 + xx] === b[b0 + yy]) {
          xx++;
          yy++;
        }
      }
      T[0] = xx;
      V[j] = xx;
    }
    let j = off - d + 2;
    for (let k = -d + 2, ti = 1; k <= d - 2; k += 2, j += 2, ti++) {
      const aPrev = V[j - 1];
      const bPrev = V[j + 1];
      // Both moves are candidates unless one runs past its text's end; the
      // deletion wins when both reach the same point into the old text.
      let xx = aPrev + 1 >= bPrev ? aPrev + 1 : bPrev;
      if (xx > n) xx = bPrev;
      if (xx - k > m) xx = aPrev + 1;
      if (xx <= 0 || xx > n || xx - k < 0 || xx - k > m) {
        T[ti] = -1;
        V[j] = -1;
        continue;
      }
      {
        let yy = xx - k;
        while (xx < n && yy < m && ha[a0 + xx] === hb[b0 + yy] && a[a0 + xx] === b[b0 + yy]) {
          xx++;
          yy++;
        }
      }
      T[ti] = xx;
      V[j] = xx;
    }
    // k = d: deletion only, one old line past the (d-1)-point on diagonal k - 1.
    {
      const j = off + d;
      const aPrev = V[j - 1];
      let xx = -1;
      if (aPrev >= 0 && aPrev < n) {
        xx = aPrev + 1;
        let yy = xx - d;
        while (xx < n && yy < m && ha[a0 + xx] === hb[b0 + yy] && a[a0 + xx] === b[b0 + yy]) {
          xx++;
          yy++;
        }
      }
      T[d] = xx;
      V[j] = xx;
    }
    if (V[jEnd] === n) {
      D = d;
      break;
    }
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the winning path back: at each depth the move is re-derived from the
  // same two neighbouring V values the forward pass used, so the script is the
  // same one the forward search found first.
  const rev = [];
  x = n;
  let y = m;
  let k = kEnd;
  for (let d = D; d >= 1; d--) {
    const prev = trace[d - 1];
    const dm1 = d - 1;
    const aPrev = k - 1 >= -dm1 && k - 1 <= dm1 ? prev[((k - 1) + dm1) >> 1] : -1;
    const bPrev = k + 1 >= -dm1 && k + 1 <= dm1 ? prev[((k + 1) + dm1) >> 1] : -1;
    let del;
    let x0;
    if (k === -d) {
      del = false;
      x0 = bPrev;
    } else if (k === d) {
      del = true;
      x0 = aPrev + 1;
    } else {
      const dOk = aPrev >= 0 && aPrev < n;
      const iOk = bPrev >= 0 && bPrev - k - 1 < m;
      if (dOk && (!iOk || aPrev + 1 >= bPrev)) {
        del = true;
        x0 = aPrev + 1;
      } else if (iOk) {
        del = false;
        x0 = bPrev;
      } else {
        throw new Error('makefun-diff: the walk back found no move');
      }
    }
    const y0 = x0 - k;
    if (x > x0) rev.push([KEEP, x - x0]);
    if (del) {
      rev.push([DELETE, 1]);
      x = x0 - 1;
      y = y0;
      k = k - 1;
    } else {
      rev.push([INSERT, 1]);
      x = x0;
      y = y0 - 1;
      k = k + 1;
    }
  }
  if (x > 0) rev.push([KEEP, x]);
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const seg = rev[i];
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === seg[0]) last.count += seg[1];
    else runs.push({ kind: seg[0], count: seg[1] });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new (the header's rule). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const A = tokenize(input.old);
  const B = tokenize(input.new);
  const a = A.lines;
  const b = B.lines;
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(a, A.hashes, b, B.hashes, prefix, n - suffix, prefix, m - suffix));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, a[at]));
  }
  return out.join('');
}
