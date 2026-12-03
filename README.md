# nonogram-solver-01-run-20261202

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/sayaaku12/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/sayaaku12/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram solver for the make.fun bounty "Build the best nonogram solver, 2 December 2026". One program (`main.ts`, Node 22, no dependencies) answers all 10 puzzles of a set in one run: exact DP line solving to a fixed point, full probing at search nodes, and marginal-guided single-cell DFS, with work-counted budgets (never the clock) so two runs write byte-identical output.

## How it works

1. **Exact DP line solver** (written from scratch): forward/backward placement feasibility over block starts; a cell is set only when every consistent placement agrees.
2. **Propagation** to a fixed point over dirty rows/columns only.
3. **Full probing** at a node: every unknown cell tried both ways (each trial = propagation from that cell's row/column); a contradicting value is ruled out, cells both trials agree on are set.
4. **Marginal-guided DFS**: per-cell fill marginals from forward/backward placement counts of each row and column, combined by odds. The most certain unknown cell is branched on, favoured value first. Full probing runs only where the marginals go weak (confidence < 0.99).
5. **Work budgets** (counts of line solves, never the clock): sized per puzzle so each tier gets about the same time. On budget exhaustion the best propagated grid is written out (unknowns as `.`), so output is always format-valid and the run always finishes inside the wall.

## Measured

- Practice score: **600,000 / 1,000,000** (6/10 solved: i001–i006; i007–i010 unsolved — the 60–70 tier is frozen: line solving sets ~3 cells, probing sets ~0 at the root, and the DFS tree is far too big)
- House baseline (make.fun line-guess 1.0.0): 200,000 — this entry beats it by 400,000
- Runtime on practice: ~5.3 s (60 s wall for the whole set; slowest measured full run ~11 s)
- Determinism: two runs, byte-identical output (verified with `diff -r`)
- Entry size: `main.ts` 21,148 bytes; whole repo well under the 1 MiB cap
- Fresh synthetic set (same tiers, new seeds): 5/10 solved — expected scored-set score roughly 500,000–600,000

---

<sub>Entered on [make.fun](https://make.fun/?ref=c0tz9ttj&utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>
