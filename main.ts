// Nonogram solver — variant A: exact DP line solving + full probing + single-cell MRV DFS.
//
// Written from scratch for the make.fun nonogram bounty. Plain JavaScript in a .ts
// file (erasable syntax only): no dependencies, no network, no clock, no randomness.
// Determinism: every decision is driven by fixed work budgets (counts of line solves),
// never by wall time, so two runs produce byte-identical output.
//
// Method:
//   1. Line solver: exact forward/backward DP over block placements. A cell is set
//      only when every placement consistent with the line agrees on it.
//   2. Propagation to a fixed point over dirty rows/columns only.
//   3. Probing: every unknown cell is tried both ways (each trial = propagation
//      from that one cell's row/column). A value that contradicts is ruled out; cells
//      both trials agree on are set; a trial that solves finishes the puzzle.
//   4. Marginal-guided DFS: per-cell fill marginals from forward/backward placement
//      COUNTS of each row and column, combined by odds. The most certain unknown
//      cell is branched on (favoured value first). Full probing runs only where the
//      marginals go weak (confidence < 0.99), so the expensive probe is spent where
//      it pays; measured, this cracks hard medium puzzles that plain MRV branching
//      misses even at 5M line solves.
//   5. Budgets are counts of line solves, sized per puzzle so each tier gets about
//      the same amount of time (a line solve costs roughly blocks x line length).
//      When a puzzle's budget runs out the search stops and the best propagated
//      grid so far is written out (unknown cells as '.'), so the output is always
//      format-valid and the run always finishes inside the wall.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Exact line solver (own implementation).
// `line`: Int8Array of length L with UNKNOWN/FILLED/EMPTY.
// `clue`: block lengths; `k` = clue.length.
// `out`: Int8Array of length L; on success holds the forced cells (UNKNOWN where
// the line does not decide). Returns false when no placement fits (contradiction).
// ---------------------------------------------------------------------------

const MAXL = 256;
const MAXK = 128;
// Reused scratch, sized for the largest line the competition can draw (sides <= 70).
const fwd = new Uint8Array((MAXK + 1) * (MAXL + 1));
const bwd = new Uint8Array((MAXK + 1) * (MAXL + 2));
const preF = new Int16Array(MAXL + 1); // filled-cell prefix counts
const preE = new Int16Array(MAXL + 1); // empty-cell prefix counts
const diff = new Int16Array(MAXL + 1); // placement coverage difference array
const canE = new Uint8Array(MAXL);
// Marginal (decimation) scratch: forward/backward placement COUNTS as doubles.
const fc = new Float64Array((MAXK + 1) * (MAXL + 2));
const bc = new Float64Array((MAXK + 1) * (MAXL + 2));
const fillCnt = new Float64Array(MAXL);
const margTmp = new Float64Array(MAXL);

function solveLine(line, L, clue, k, out) {
  const W1 = L + 1;
  const W2 = L + 2;

  preF[0] = 0;
  preE[0] = 0;
  for (let i = 0; i < L; i++) {
    preF[i + 1] = preF[i] + (line[i] === FILLED ? 1 : 0);
    preE[i + 1] = preE[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noFill = (a, b) => preF[b] - preF[a] === 0;
  const noEmpty = (a, b) => preE[b] - preE[a] === 0;

  // Boundaries the loops below never write (scratch is reused across calls):
  // no block fits in an empty prefix, and no block fits in an empty suffix.
  for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
  for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;

  // fwd[j * W1 + i]: blocks 0..j-1 fit inside [0, i).
  for (let i = 0; i <= L; i++) fwd[i] = noFill(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (fwd[base + i - 1] === 1 && line[i - 1] !== FILLED) {
        ok = 1; // cell i-1 stays empty
      } else {
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          if (j === 1) {
            if (fwd[s] === 1) ok = 1;
          } else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1) {
            ok = 1; // block j-1 ends at i, separator at s-1
          }
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  // bwd[j * W2 + i]: blocks j..k-1 fit inside [i, L).
  const bk = k * W2;
  for (let i = 0; i <= L; i++) bwd[bk + i] = noFill(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && bwd[base + i + 1] === 1) {
        ok = 1; // cell i stays empty
      } else {
        const e = i + len;
        if (e <= L && noEmpty(i, e)) {
          if (j === k - 1) {
            if (bwd[bk + e] === 1) ok = 1;
          } else if (e < L && line[e] !== FILLED && bwd[next + e + 1] === 1) {
            ok = 1; // block j starts at i, separator at e
          }
        }
      }
      bwd[base + i] = ok;
    }
  }

  // canEmpty[c]: some j with blocks 0..j-1 before c and j..k-1 after c.
  for (let c = 0; c < L; c++) canE[c] = 0;
  for (let j = 0; j <= k; j++) {
    const fb = j * W1;
    const bb = j * W2;
    for (let c = 0; c < L; c++) {
      if (line[c] !== FILLED && fwd[fb + c] === 1 && bwd[bb + c + 1] === 1) canE[c] = 1;
    }
  }

  // Feasible placements of each block -> coverage difference array.
  for (let i = 0; i <= L; i++) diff[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    const fb = j * W1;
    const nb = (j + 1) * W2;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      let left;
      if (j === 0) left = fwd[s] === 1;
      else left = s >= 1 && line[s - 1] !== FILLED && fwd[fb + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      let right;
      if (j === k - 1) right = bwd[bk + e] === 1;
      else right = e < L && line[e] !== FILLED && bwd[nb + e + 1] === 1;
      if (!right) continue;
      diff[s]++;
      diff[e]--;
    }
  }

  let run = 0;
  for (let c = 0; c < L; c++) {
    run += diff[c];
    const f = run > 0;
    const e = canE[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Line-local fill marginals (decimation signal).
// For one line, P(cell filled) over all block placements consistent with it,
// from forward/backward placement COUNTS (doubles; exact enough for ranking).
// `out` (Float64Array length L) receives the marginals. Returns false when the
// line has no consistent placement (a contradiction).
// ---------------------------------------------------------------------------

function lineMarginals(line, L, clue, k, out) {
  const W1 = L + 1;
  const W2 = L + 2;
  preF[0] = 0;
  preE[0] = 0;
  for (let i = 0; i < L; i++) {
    preF[i + 1] = preF[i] + (line[i] === FILLED ? 1 : 0);
    preE[i + 1] = preE[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noFill = (a, b) => preF[b] - preF[a] === 0;
  const noEmpty = (a, b) => preE[b] - preE[a] === 0;
  // Boundaries the loops never write (scratch is reused): no block fits in an
  // empty prefix or an empty suffix.
  for (let j = 1; j <= k; j++) fc[j * W1] = 0;
  for (let j = 0; j < k; j++) bc[j * W2 + L] = 0;
  for (let i = 0; i <= L; i++) fc[i] = noFill(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let v = 0;
      if (line[i - 1] !== FILLED) v += fc[base + i - 1];
      const s = i - len;
      if (s >= 0 && noEmpty(s, i)) {
        if (j === 1) v += fc[s];
        else if (s >= 1 && line[s - 1] !== FILLED) v += fc[prev + s - 1];
      }
      fc[base + i] = v;
    }
  }
  const total = fc[k * W1 + L];
  if (!(total > 0)) return false;
  const bk = k * W2;
  for (let i = 0; i <= L; i++) bc[bk + i] = noFill(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let v = 0;
      if (line[i] !== FILLED) v += bc[base + i + 1];
      const e = i + len;
      if (e <= L && noEmpty(i, e)) {
        if (j === k - 1) v += bc[bk + e];
        else if (e < L && line[e] !== FILLED) v += bc[next + e + 1];
      }
      bc[base + i] = v;
    }
  }
  for (let c = 0; c < L; c++) fillCnt[c] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    const fb = j * W1;
    const nb = (j + 1) * W2;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      let before;
      if (j === 0) before = fc[s];
      else {
        if (s < 1 || line[s - 1] === FILLED) continue;
        before = fc[fb + s - 1];
      }
      if (before === 0) continue;
      const e = s + len;
      let after;
      if (j === k - 1) after = bc[bk + e];
      else {
        if (e >= L || line[e] === FILLED) continue;
        after = bc[nb + e + 1];
      }
      if (after === 0) continue;
      const w = before * after;
      for (let c = s; c < e; c++) fillCnt[c] += w;
    }
  }
  for (let c = 0; c < L; c++) out[c] = fillCnt[c] / total;
  return true;
}

// ---------------------------------------------------------------------------
// Puzzle solver state.
// ---------------------------------------------------------------------------

function makeSolver(W, H, rows, cols) {
  return {
    W,
    H,
    N: W * H,
    rows,
    cols,
    work: 0, // line solves spent
    budget: 0,
    out: false, // budget exhausted
    rowBuf: new Int8Array(W),
    rowOut: new Int8Array(W),
    colBuf: new Int8Array(H),
    colOut: new Int8Array(H),
    rowDirty: new Uint8Array(H),
    colDirty: new Uint8Array(W),
    chg: new Int32Array(W * H), // cells changed by the last propagate() call
    chgN: 0,
    stamp: new Uint32Array(W * H), // generation marks for change-list intersection
    stampCur: 0,
    marg: new Float64Array(W * H), // combined row/column fill marginals
  };
}

function lineClueOf(cells, n) {
  const out = [];
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (cells[i] === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function cluesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Full-grid check (only called on a grid with no unknown cells).
function verify(S, grid) {
  const { W, H, rows, cols } = S;
  const line = new Int8Array(Math.max(W, H));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) line[x] = grid[y * W + x];
    if (!cluesEqual(lineClueOf(line, W), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) line[y] = grid[y * W + x];
    if (!cluesEqual(lineClueOf(line, H), cols[x])) return false;
  }
  return true;
}

// Propagate line solving to a fixed point. When onlyRow/onlyCol are given, only
// that row/column starts dirty (used by trials); otherwise every line starts dirty.
// Returns 'solved' | 'stuck' | 'contradiction'. Sets S.out when the budget runs out
// (then the grid is still sound: every cell set so far was forced).
function propagate(S, grid, onlyRow, onlyCol) {
  const { W, H, rows, cols } = S;
  S.rowDirty.fill(0);
  S.colDirty.fill(0);
  S.chgN = 0;
  if (onlyRow === undefined) {
    S.rowDirty.fill(1);
    S.colDirty.fill(1);
  } else {
    S.rowDirty[onlyRow] = 1;
    S.colDirty[onlyCol] = 1;
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (let y = 0; y < H; y++) {
      if (S.rowDirty[y] === 0) continue;
      S.rowDirty[y] = 0;
      const base = y * W;
      let unk = 0;
      for (let x = 0; x < W; x++) {
        const v = grid[base + x];
        S.rowBuf[x] = v;
        if (v === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (++S.work > S.budget) {
        S.out = true;
        return 'stuck';
      }
      if (!solveLine(S.rowBuf, W, rows[y], rows[y].length, S.rowOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (S.rowOut[x] !== S.rowBuf[x]) {
          grid[base + x] = S.rowOut[x];
          S.chg[S.chgN++] = base + x;
          S.colDirty[x] = 1;
          changed = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (S.colDirty[x] === 0) continue;
      S.colDirty[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) {
        const v = grid[y * W + x];
        S.colBuf[y] = v;
        if (v === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (++S.work > S.budget) {
        S.out = true;
        return 'stuck';
      }
      if (!solveLine(S.colBuf, H, cols[x], cols[x].length, S.colOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (S.colOut[y] !== S.colBuf[y]) {
          grid[y * W + x] = S.colOut[y];
          S.chg[S.chgN++] = y * W + x;
          S.rowDirty[y] = 1;
          changed = true;
        }
      }
    }
  }
  for (let i = 0; i < S.N; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(S, grid) ? 'solved' : 'contradiction';
}

// One trial: grid copy with `cell` set to `value`, propagated from that cell's
// row and column only. {grid, status}.
function trial(S, grid, cell, value) {
  const g = grid.slice();
  g[cell] = value;
  const y = (cell / S.W) | 0;
  const x = cell % S.W;
  const status = propagate(S, g, y, x);
  return { grid: g, status, chg: S.chg.slice(0, S.chgN), chgN: S.chgN };
}

// Full probing on a grid already propagated to a fixed point. Mutates `grid`.
// Returns 'solved' | 'stuck' | 'contradiction'.
function probe(S, grid) {
  for (;;) {
    let moved = false;
    for (let cell = 0; cell < S.N; cell++) {
      if (S.out) return 'stuck';
      if (grid[cell] !== UNKNOWN) continue;
      const a = trial(S, grid, cell, FILLED);
      if (a.status === 'solved') {
        grid.set(a.grid);
        return 'solved';
      }
      const b = trial(S, grid, cell, EMPTY);
      if (S.out) return 'stuck';
      if (b.status === 'solved' && a.status === 'contradiction') {
        grid.set(b.grid);
        return 'solved';
      }
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      if (a.status === 'contradiction') {
        grid.set(b.grid); // only EMPTY survives, with all its propagations
        moved = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        moved = true;
      } else {
        // Agreed cells: changed by BOTH trials to the same value. Only cells
        // a trial changed can agree, so intersect the two change lists instead
        // of scanning the whole grid.
        let changed = false;
        const cur = ++S.stampCur;
        for (let t = 0; t < b.chgN; t++) S.stamp[b.chg[t]] = cur;
        for (let t = 0; t < a.chgN; t++) {
          const i = a.chg[t];
          if (S.stamp[i] === cur && a.grid[i] === b.grid[i] && grid[i] === UNKNOWN) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
        if (changed) {
          moved = true;
          const st = propagate(S, grid);
          if (st !== 'stuck') return st;
        }
      }
    }
    if (!moved) return 'stuck';
  }
}

// Combined row/column fill marginals for every cell (see lineMarginals). Decided
// cells get their true value (0/1); unknown cells get the odds-combined estimate.
function computeMarginals(S, grid) {
  const { W, H, rows, cols } = S;
  for (let y = 0; y < H; y++) {
    const base = y * W;
    for (let x = 0; x < W; x++) S.rowBuf[x] = grid[base + x];
    if (!lineMarginals(S.rowBuf, W, rows[y], rows[y].length, margTmp)) margTmp.fill(0.5);
    for (let x = 0; x < W; x++) S.marg[base + x] = margTmp[x];
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) S.colBuf[y] = grid[y * W + x];
    if (!lineMarginals(S.colBuf, H, cols[x], cols[x].length, margTmp)) margTmp.fill(0.5);
    for (let y = 0; y < H; y++) {
      const i = y * W + x;
      const a = Math.min(Math.max(S.marg[i], 1e-9), 1 - 1e-9);
      const b = Math.min(Math.max(margTmp[y], 1e-9), 1 - 1e-9);
      S.marg[i] = (a * b) / (a * b + (1 - a) * (1 - b));
    }
  }
}

// The unknown cell whose combined marginal is most certain (closest to 0 or 1).
function bestMarginalCell(S, grid) {
  let best = -1;
  let bestConf = -1;
  let bestP = 0.5;
  for (let i = 0; i < S.N; i++) {
    if (grid[i] !== UNKNOWN) continue;
    const p = S.marg[i];
    const conf = p >= 0.5 ? p : 1 - p;
    if (conf > bestConf) {
      bestConf = conf;
      best = i;
      bestP = p;
    }
  }
  return best < 0 ? null : { cell: best, p: bestP, conf: bestConf };
}

// Confidence below which the marginals are too weak to branch on alone: spend
// a full probing round for pruning power instead. Measured: 0.99 cracks hard
// medium puzzles that 0.95 (probing never runs) and plain MRV (5M+ work) miss.
const MARG_THRESH = 0.99;

// Depth-first search with marginal-guided branching. At each node the most
// certain cell is branched on (favoured value first). Full probing runs only
// where the marginals go weak, so the expensive probe is spent where it pays.
function dfs(S, grid) {
  if (S.out) return null;
  let st = propagate(S, grid);
  if (st === 'solved') return grid;
  if (st === 'contradiction' || S.out) return null;
  computeMarginals(S, grid);
  let bm = bestMarginalCell(S, grid);
  if (!bm) return null;
  if (bm.conf < MARG_THRESH) {
    st = probe(S, grid);
    if (st === 'solved') return grid;
    if (st === 'contradiction' || S.out) return null;
    computeMarginals(S, grid);
    bm = bestMarginalCell(S, grid);
    if (!bm) return null;
  }
  const order = bm.p >= 0.5 ? [FILLED, EMPTY] : [EMPTY, FILLED];
  for (const v of order) {
    const g = grid.slice();
    g[bm.cell] = v;
    const r = dfs(S, g);
    if (r) return r;
    if (S.out) return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Input / driver.
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.split('\n');
  const [W, H] = lines[0].trim().split(/\s+/).map(Number);
  const parseClue = (s) => {
    const t = s.trim();
    if (t === '0' || t === '') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < H; y++) rows.push(parseClue(lines[1 + y] ?? '0'));
  for (let x = 0; x < W; x++) cols.push(parseClue(lines[1 + H + x] ?? '0'));
  return { W, H, rows, cols };
}

function solveOne(p) {
  const S = makeSolver(p.W, p.H, p.rows, p.cols);
  // Work budget in line solves, sized so each puzzle gets about the same
  // amount of *time*. One line solve costs roughly (blocks x line length)
  // elementary steps, so the seconds-per-line-solve grows with puzzle size;
  // the budget below divides a fixed per-puzzle time allowance by that cost.
  // The constant is a fixed number in the code (never the clock), so the
  // budget — and therefore the output — is identical on every run.
  let sumK = 0;
  let sumL = 0;
  let n = 0;
  for (const c of p.rows) {
    sumK += c.length;
    sumL += p.W;
    n++;
  }
  for (const c of p.cols) {
    sumK += c.length;
    sumL += p.H;
    n++;
  }
  const avgK = sumK / n;
  const avgL = sumL / n;
  const secPerWork = 35e-9 * avgK * avgL;
  // Time allowance per puzzle, by tier (sides: small <= 30, medium <= 50,
  // big > 50). Medium puzzles are where extra work converts into solves (a
  // hard 40-50 puzzle took ~900k line solves); big ones are a lottery ticket
  // only, so they get a token share. Small ones solve in milliseconds either
  // way. Totalled over a set this stays near ~17 s on this machine.
  const side = Math.max(p.W, p.H);
  const targetSec = side <= 30 ? 2 : side <= 50 ? 7 : 0.75;
  S.budget = Math.max(20000, Math.floor(targetSec / secPerWork));
  const grid = new Int8Array(S.N);
  const sol = dfs(S, grid);
  return { grid: sol || grid, solved: sol !== null, work: S.work };
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(I).sort()) {
  let p;
  try {
    p = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  } catch {
    continue;
  }
  const { grid } = solveOne(p);
  const out = [];
  for (let y = 0; y < p.H; y++) {
    let s = '';
    for (let x = 0; x < p.W; x++) s += grid[y * p.W + x] === FILLED ? '#' : '.';
    out.push(s);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), out.join('\n') + '\n');
}
