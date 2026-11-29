[![diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/c/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/StarsN/makefun-diff-speed-01/rank.svg)](https://make.fun/c/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/StarsN/makefun-diff-speed-01/reward.svg)](https://make.fun/c/diff-speed-01-run-20261126)

# makefun-diff-speed-01

A faster drop-in for makefun-diff 1.0.0, written for the
[diff-speed-01-run-20261126](https://make.fun/c/diff-speed-01-run-20261126)
competition on [make.fun](https://make.fun).

`solve.js` is an ES module whose `run(input)` returns, for every case's input
`{ old, new }`, exactly the answer makefun-diff 1.0.0 returns: make.fun's own
patch of the two texts, as one JSON string. `main.ts` is the program the
harness runs: it reads every case from `/input/cases.json`, answers each one
with `run`, and writes `/output/answers.json`.

## How it works

The implementation follows the rule makefun-diff states, independently
implemented for speed:

- Lines are cut with `indexOf`/`slice`, one cheap slice per line, and each
  line gets a cheap 32-bit hash (length plus three sampled code units). The
  search compares hashes, an integer compare, and only when two hashes match
  does it compare the lines themselves, so the answer stays exact: different
  hashes mean different lines, and equal hashes are always verified.
- The common prefix of lines is kept, then the common suffix of the lines
  left. Between them runs Myers's greedy search: one `Int32Array` V of the
  furthest old-line count reached on each diagonal (updated in place), with
  the deletion winning ties, no move past either text's end, and every run of
  equal lines followed as far as it goes. One small `Int32Array` per depth
  holds that depth's V row, so the winning path can be walked back exactly
  and returns the same script the reference returns.
- The patch is built from the runs with the same hunk grouping as the
  reference (3 lines of context, runs at most 6 kept lines apart share a
  hunk), straight into one joined string.

No dependencies, nothing installed, Node 22.

## Local check

Against the kit's practice set the entry's answers are identical to
makefun-diff 1.0.0 on all 4 cases, and it runs the set in about 0.68 s where
the house baseline takes about 1.65 s on the same machine.

## License

MIT — see [LICENSE](LICENSE).
