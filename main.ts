// Rubik's cube solver: Herbert Kociemba's two-phase algorithm, written from scratch
// in plain JavaScript (this .ts file uses erasable syntax only, so Node 22 runs it
// as `node /bot/main.ts`). Pure: no network, no clock, no randomness. The search is
// cut off by a fixed node budget, never by the wall clock, so two runs of the same
// input write the same bytes. Pruning tables are built at start-up from the cubie
// model, so the repository ships no lookup tables.
//
// Interface: reads /input/<id>/cube.txt (or $MAKEFUN_INPUT_DIR), writes
// /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR), one move string per cube,
// moves in the half-turn metric (U, U2, U' each count one move).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Tuning constants (deterministic: they depend on nothing but the cube).
// ---------------------------------------------------------------------------
// Nodes of search allowed per cube (phase 1 + phase 2 together).
const NODE_BUDGET = 12000000;
// How many phase-1 solutions to run phase 2 on, per cube.
const P1_CAP = 50000;
// Deepest phase 1 allowed (God's number for the phase-1 subgroup is 12).
const MAX_D1 = 12;
// Deepest phase 2 allowed (God's number for the G1 subgroup is 18).
const MAX_D2 = 18;
// First solution found only has to beat this total length.
const FIRST_TOTAL_CAP = 24;

// ---------------------------------------------------------------------------
// Cubie model. Corners 0..7: URF UFL ULB UBR DFR DLF DBL DRB.
// Edges 0..11: UR UF UL UB DR DF DL DB FR FL BL BR.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
const fi = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fi('U', 9), fi('R', 1), fi('F', 3)],
  [fi('U', 7), fi('F', 1), fi('L', 3)],
  [fi('U', 1), fi('L', 1), fi('B', 3)],
  [fi('U', 3), fi('B', 1), fi('R', 3)],
  [fi('D', 3), fi('F', 9), fi('R', 7)],
  [fi('D', 1), fi('L', 9), fi('F', 7)],
  [fi('D', 7), fi('B', 9), fi('L', 7)],
  [fi('D', 9), fi('R', 9), fi('B', 7)],
];
const EDGE_FACELET = [
  [fi('U', 6), fi('R', 2)],
  [fi('U', 8), fi('F', 2)],
  [fi('U', 4), fi('L', 2)],
  [fi('U', 2), fi('B', 2)],
  [fi('D', 6), fi('R', 8)],
  [fi('D', 2), fi('F', 8)],
  [fi('D', 4), fi('L', 8)],
  [fi('D', 8), fi('B', 8)],
  [fi('F', 6), fi('R', 4)],
  [fi('F', 4), fi('L', 6)],
  [fi('B', 6), fi('L', 4)],
  [fi('B', 4), fi('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six face turns as cubie permutations and orientation changes, U R F D L B.
// cp[i]/ep[i] is the cubie that moves into slot i; co[i]/eo[i] is the twist it gains.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Apply one basic face turn to a cubie state, returning a fresh state.
function applyBasic(cp, co, ep, eo, b) {
  const m = BASIC[b];
  const ncp = new Array(8);
  const nco = new Array(8);
  const nep = new Array(12);
  const neo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const s = m.cp[i];
    ncp[i] = cp[s];
    nco[i] = (co[s] + m.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const s = m.ep[i];
    nep[i] = ep[s];
    neo[i] = (eo[s] + m.eo[i]) % 2;
  }
  return [ncp, nco, nep, neo];
}

// Apply an 18-move (face, times) to a cubie state.
function applyMove(cp, co, ep, eo, face, times) {
  let st = [cp, co, ep, eo];
  for (let t = 0; t < times; t++) st = applyBasic(st[0], st[1], st[2], st[3], face);
  return st;
}

// Facelet string (54 letters, Kociemba order U R F D L B) -> cubie state.
function faceletsToCubie(s) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const f0 = s[CORNER_FACELET[i][0]];
    const f1 = s[CORNER_FACELET[i][1]];
    const f2 = s[CORNER_FACELET[i][2]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      const c = CORNER_COLOR[k];
      if (
        (f0 === c[0] || f0 === c[1] || f0 === c[2]) &&
        (f1 === c[0] || f1 === c[1] || f1 === c[2]) &&
        (f2 === c[0] || f2 === c[1] || f2 === c[2])
      ) {
        j = k;
        break;
      }
    }
    if (j < 0) throw new Error('bad corner facelets');
    cp[i] = j;
    const primary = CORNER_COLOR[j][0];
    co[i] = f0 === primary ? 0 : f1 === primary ? 1 : 2;
  }
  for (let i = 0; i < 12; i++) {
    const f0 = s[EDGE_FACELET[i][0]];
    const f1 = s[EDGE_FACELET[i][1]];
    let j = -1;
    for (let k = 0; k < 12; k++) {
      const c = EDGE_COLOR[k];
      if ((f0 === c[0] || f0 === c[1]) && (f1 === c[0] || f1 === c[1])) {
        j = k;
        break;
      }
    }
    if (j < 0) throw new Error('bad edge facelets');
    ep[i] = j;
    eo[i] = f0 === EDGE_COLOR[j][0] ? 0 : 1;
  }
  return [cp, co, ep, eo];
}

// ---------------------------------------------------------------------------
// Whole-cube rotations, for the multi-axis search: the same cube is solved
// with three different faces up (U, F and R), because a phase-1 search in a
// different orientation finds different phase-1 depths and shorter totals.
// A rotation is a 3x3 matrix over the facelet geometry; the rotated facelet
// string and the back-mapping of move faces follow from it.
// ---------------------------------------------------------------------------
// Face normals: U (0,1,0), R (1,0,0), F (0,0,1), D (0,-1,0), L (-1,0,0),
// B (0,0,-1). Facelet positions, k row-major as seen from outside.
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function faceletPos(face, k) {
  const row = (k / 3) | 0;
  const col = k % 3;
  switch (face) {
    case 0: return [col - 1, 1, row - 1];
    case 1: return [1, 1 - row, 1 - col];
    case 2: return [col - 1, 1 - row, 1];
    case 3: return [col - 1, -1, 1 - row];
    case 4: return [-1, 1 - row, col - 1];
    default: return [1 - col, 1 - row, -1];
  }
}
const keyOf = (p, n) => p.join(',') + '|' + n.join(',');
const FACELET_KEY = (() => {
  const m = new Map();
  for (let f = 0; f < 6; f++) {
    for (let k = 0; k < 9; k++) m.set(keyOf(faceletPos(f, k), FACE_NORMAL[f]), f * 9 + k);
  }
  return m;
})();
const faceFromNormal = (n) => {
  for (let f = 0; f < 6; f++) {
    if (FACE_NORMAL[f][0] === n[0] && FACE_NORMAL[f][1] === n[1] && FACE_NORMAL[f][2] === n[2]) return f;
  }
  return -1;
};
// Given a rotation M and its inverse Minv (each a function on [x,y,z]),
// return the facelet permutation (rotated string's index i takes the original
// string's index perm[i]) and the move back-map: a move of face g on the
// rotated cube is a move of face invMap[g] on the original cube.
function makeAxis(applyM, applyMinv) {
  const perm = new Array(54);
  for (let f = 0; f < 6; f++) {
    for (let k = 0; k < 9; k++) {
      const p = faceletPos(f, k);
      const n = FACE_NORMAL[f];
      perm[f * 9 + k] = FACELET_KEY.get(keyOf(applyMinv(p), applyMinv(n)));
    }
  }
  const invMap = new Array(6);
  for (let g = 0; g < 6; g++) invMap[g] = faceFromNormal(applyMinv(FACE_NORMAL[g]));
  return { perm, invMap };
}
const AXES = [
  makeAxis((v) => v, (v) => v),
  // About the R axis: U -> F, F -> D, D -> B, B -> U.
  makeAxis(([x, y, z]) => [x, -z, y], ([x, y, z]) => [x, z, -y]),
  // About the F axis: R -> U, U -> L, L -> D, D -> R.
  makeAxis(([x, y, z]) => [-y, x, z], ([x, y, z]) => [y, -x, z]),
];
function rotateFacelets(s, axis) {
  let out = '';
  for (let i = 0; i < 54; i++) out += s[axis.perm[i]];
  return out;
}
function mapMoveBack(name, axis) {
  const face = FACES.indexOf(name[0]);
  return FACES[axis.invMap[face]] + name.slice(1);
}

// ---------------------------------------------------------------------------
// Coordinates. Factorials and binomials for the ranking functions.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 12; k++) {
    BINOM[n][k] = k < 0 || k > n ? 0 : k === 0 || k === n ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}
const binom = (n, k) => (n < 0 || k < 0 || k > n ? 0 : BINOM[n][k]);

// Corner orientation: base-3 digits of the first seven corners (0..2186).
function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function coFromTwist(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

// Edge orientation: bits of the first eleven edges (0..2047).
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function eoFromFlip(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    sum += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = sum % 2;
  return eo;
}

// Slice: which four of the twelve edge slots hold the E-slice edges (8..11).
// Ranked so the solved combination (slots 8,9,10,11) is 0; range 0..494.
function sliceOf(ep) {
  let idx = 0;
  let j = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) {
      idx += binom(11 - i, 4 - j);
      j++;
    }
  }
  return idx;
}
const SLICE_POS = (() => {
  const arr = new Array(495);
  for (let a = 0; a < 9; a++)
    for (let b = a + 1; b < 10; b++)
      for (let c = b + 1; c < 11; c++)
        for (let d = c + 1; d < 12; d++) {
          const r = binom(11 - a, 4) + binom(11 - b, 3) + binom(11 - c, 2) + binom(11 - d, 1);
          arr[r] = [a, b, c, d];
        }
  return arr;
})();
function epFromSlice(s) {
  const ep = new Array(12);
  const pos = SLICE_POS[s];
  let u = 0;
  let e = 8;
  for (let i = 0; i < 12; i++) {
    if (pos.includes(i)) ep[i] = e++;
    else ep[i] = u++;
  }
  return ep;
}

// Permutation rank (Lehmer code) and unrank for n distinct values 0..n-1.
function permRank(p) {
  let r = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}
function permUnrank(r, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (r / f) | 0;
    r %= f;
    p[i] = avail.splice(q, 1)[0];
  }
  return p;
}

// Corner permutation (0..40319), U/D-edge permutation (0..40319), E-slice
// permutation (0..23). In phase 2 the U/D edges sit in slots 0..7 and the
// E edges in slots 8..11, so these read straight off the edge array.
const cornerPermOf = (cp) => permRank(cp);
function udEdgePermOf(ep) {
  return permRank([ep[0], ep[1], ep[2], ep[3], ep[4], ep[5], ep[6], ep[7]]);
}
function slicePermOf(ep) {
  return permRank([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);
}

// ---------------------------------------------------------------------------
// Move tables. A table is a flat Int32Array of n * m, entry [v][mi].
// moves is a list of [face, times]; names and faces run alongside it.
// ---------------------------------------------------------------------------
const MOVES18 = [];
const NAMES18 = [];
for (let f = 0; f < 6; f++) {
  for (let t = 1; t <= 3; t++) {
    MOVES18.push([f, t]);
    NAMES18.push(FACES[f] + (t === 1 ? '' : t === 2 ? '2' : "'"));
  }
}
// Phase-2 moves: the ten turns that keep the cube inside G1.
const MOVES10 = [
  [0, 1], [0, 2], [0, 3],
  [3, 1], [3, 2], [3, 3],
  [1, 2], [4, 2], [2, 2], [5, 2],
];
const NAMES10 = ['U', 'U2', "U'", 'D', 'D2', "D'", 'R2', 'L2', 'F2', 'B2'];
const FACE_OF18 = MOVES18.map(([f]) => f);
const FACE_OF10 = MOVES10.map(([f]) => f);

// Build a move table by applying each move straight to the cubie state.
// NOTE: the moves must be applied to the state, not composed through the
// coordinate tables. A quarter turn of R, L, F or B moves E-slice edges into
// U/D slots, so the phase-2 coordinates (U/D-edge permutation, E-slice
// permutation) are undefined on the intermediate state and a table built by
// composing quarter-turn entries is garbage. Applying each listed move (a
// G1 move is a whole move: U, U2, U', D, D2, D', R2, L2, F2 or B2) to the
// state keeps every coordinate defined.
function buildMoveTable(n, buildState, readCoord, moves) {
  const m = moves.length;
  const table = new Int32Array(n * m);
  for (let v = 0; v < n; v++) {
    for (let mi = 0; mi < m; mi++) {
      const [face, times] = moves[mi];
      const st = buildState(v);
      let ns = st;
      for (let t = 0; t < times; t++) ns = applyBasic(ns[0], ns[1], ns[2], ns[3], face);
      table[v * m + mi] = readCoord(ns[0], ns[1], ns[2], ns[3]);
    }
  }
  return table;
}

// Breadth-first pruning table: distance from 0 under the given moves.
function bfsPrune(table, n, m) {
  const dist = new Int8Array(n).fill(-1);
  dist[0] = 0;
  let frontier = [0];
  let depth = 0;
  while (frontier.length > 0) {
    const next = [];
    for (const v of frontier) {
      const base = v * m;
      for (let mi = 0; mi < m; mi++) {
        const w = table[base + mi];
        if (dist[w] === -1) {
          dist[w] = depth + 1;
          next.push(w);
        }
      }
    }
    frontier = next;
    depth++;
  }
  return dist;
}

// Combined phase-1 pruning tables, the same idea as phase 2. A single
// coordinate is a weak guide for phase 1 too: FlipSlice pairs the edge
// orientation with the E-slice position (2048 x 495 states) and TwistSlice
// pairs the corner orientation with the E-slice position (2187 x 495). The
// heuristic is the larger of the two combined distances, which prunes the
// phase-1 search far harder than the three single coordinates and lets it
// reach deeper phase-1 solutions inside the same node budget.
let flipSliceP;
let twistSliceP;
// alone, say) is a weak guide: the exact distance of the corner permutation
// says little about the whole cube. The combined coordinates are far
// stronger: CornSlice pairs the corner permutation with the E-slice
// permutation (40320 x 24 states), EdgeSlice pairs the U/D-edge permutation
// with the E-slice permutation (40320 x 24). The heuristic is the larger of
// the two combined distances, which is usually close to the true phase-2
// distance and makes the search orders of magnitude cheaper. The tables are
// built by breadth-first search over the combined coordinate, stepping the
// two halves through the single-coordinate move tables.
let cornSliceP;
let edgeSliceP;

function bfsCombinedPrune(tableA, tableB, nA, nB, m) {
  const size = nA * nB;
  const dist = new Int8Array(size).fill(-1);
  dist[0] = 0;
  let frontier = [0];
  let depth = 0;
  while (frontier.length > 0) {
    const next = [];
    for (const v of frontier) {
      const a = (v / nB) | 0;
      const b = v % nB;
      const baseA = a * m;
      const baseB = b * m;
      for (let mi = 0; mi < m; mi++) {
        const w = tableA[baseA + mi] * nB + tableB[baseB + mi];
        if (dist[w] === -1) {
          dist[w] = depth + 1;
          next.push(w);
        }
      }
    }
    frontier = next;
    depth++;
  }
  return dist;
}

// Tables, built once at start-up.
let twistT;
let flipT;
let sliceT;
let cpT;
let epT;
let spT;
let twistP;
let flipP;
let sliceP;
let cpP;
let epP;
let spP;

function initTables() {
  const idCp = [0, 1, 2, 3, 4, 5, 6, 7];
  const idEp = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const zCo = [0, 0, 0, 0, 0, 0, 0, 0];
  const zEo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  twistT = buildMoveTable(2187, (t) => [idCp, coFromTwist(t), idEp, zEo], (_cp, co) => twistOf(co), MOVES18);
  flipT = buildMoveTable(2048, (f) => [idCp, zCo, idEp, eoFromFlip(f)], (_cp, _co, _ep, eo) => flipOf(eo), MOVES18);
  sliceT = buildMoveTable(495, (s) => [idCp, zCo, epFromSlice(s), zEo], (_cp, _co, ep) => sliceOf(ep), MOVES18);
  cpT = buildMoveTable(40320, (p) => [permUnrank(p, 8), zCo, idEp, zEo], (cp) => cornerPermOf(cp), MOVES10);
  epT = buildMoveTable(
    40320,
    (p) => [idCp, zCo, [...permUnrank(p, 8), 8, 9, 10, 11], zEo],
    (_cp, _co, ep) => udEdgePermOf(ep),
    MOVES10,
  );
  spT = buildMoveTable(
    24,
    (p) => [idCp, zCo, [0, 1, 2, 3, 4, 5, 6, 7, ...permUnrank(p, 4).map((x) => x + 8)], zEo],
    (_cp, _co, ep) => slicePermOf(ep),
    MOVES10,
  );
  twistP = bfsPrune(twistT, 2187, 18);
  flipP = bfsPrune(flipT, 2048, 18);
  sliceP = bfsPrune(sliceT, 495, 18);
  cpP = bfsPrune(cpT, 40320, 10);
  epP = bfsPrune(epT, 40320, 10);
  spP = bfsPrune(spT, 24, 10);
  cornSliceP = bfsCombinedPrune(cpT, spT, 40320, 24, 10);
  edgeSliceP = bfsCombinedPrune(epT, spT, 40320, 24, 10);
  flipSliceP = bfsCombinedPrune(flipT, sliceT, 2048, 495, 18);
  twistSliceP = bfsCombinedPrune(twistT, sliceT, 2187, 495, 18);
}

// ---------------------------------------------------------------------------
// Search. One cube at a time; the node counter is the only budget.
// ---------------------------------------------------------------------------
let nodes = 0;
let nodeLimit = NODE_BUDGET; // the fallback pass may raise this, once
let capLen = Infinity; // best total found so far, across all axes: phase 2 only looks for better
let bestLen = Infinity;
let bestPath = null; // array of move-name strings
let p1Found = 0;
let origCp;
let origCo;
let origEp;
let origEo;
let curP1 = []; // move-name strings of the phase-1 solution being completed
let curD1 = 0;

function h1(tw, fl, sl) {
  const a = flipSliceP[fl * 495 + sl];
  const b = twistSliceP[tw * 495 + sl];
  return a > b ? a : b;
}
function h2(cpI, epI, spI) {
  const a = cornSliceP[cpI * 24 + spI];
  const b = edgeSliceP[epI * 24 + spI];
  return a > b ? a : b;
}

// Phase 2: depth-first IDA* inside G1. Returns true when a solution was found
// (and bestPath/bestLen updated); the search stops at the first, hence
// shortest, completion for this phase-1 state.
function dfs2(cpI, epI, spI, depth, maxDepth, lastFace, path) {
  if (nodes >= nodeLimit) return false;
  nodes++;
  const h = h2(cpI, epI, spI);
  if (depth + h > maxDepth) return false;
  if (h === 0) {
    const total = curD1 + depth;
    if (total < bestLen) {
      bestLen = total;
      bestPath = [...curP1, ...path.map((m) => NAMES10[m])];
      if (total < capLen) capLen = total;
    }
    return true;
  }
  for (let m = 0; m < 10; m++) {
    if (FACE_OF10[m] === lastFace) continue;
    const ncp = cpT[cpI * 10 + m];
    const nep = epT[epI * 10 + m];
    const nsp = spT[spI * 10 + m];
    if (depth + 1 + h2(ncp, nep, nsp) > maxDepth) continue;
    path.push(m);
    if (dfs2(ncp, nep, nsp, depth + 1, maxDepth, FACE_OF10[m], path)) return true;
    path.pop();
    if (nodes >= nodeLimit) return false;
  }
  return false;
}

// Try to complete one phase-1 solution (path of 18-move indices, length d1).
function runPhase2(p1path, d1) {
  let st = [origCp.slice(), origCo.slice(), origEp.slice(), origEo.slice()];
  for (const m of p1path) {
    const [face, times] = MOVES18[m];
    st = applyMove(st[0], st[1], st[2], st[3], face, times);
  }
  const cp0 = cornerPermOf(st[0]);
  const ep0 = udEdgePermOf(st[2]);
  const sp0 = slicePermOf(st[2]);
  const h0 = h2(cp0, ep0, sp0);
  const maxD2 = Math.min(MAX_D2, capLen === Infinity ? FIRST_TOTAL_CAP - d1 : capLen - d1 - 1);
  if (maxD2 < h0) return;
  curP1 = p1path.map((m) => NAMES18[m]);
  curD1 = d1;
  for (let lim = h0; lim <= maxD2; lim++) {
    if (dfs2(cp0, ep0, sp0, 0, lim, -1, [])) return;
    if (nodes >= nodeLimit) return;
  }
}

// Phase 1: depth-first IDA* to the G1 subgroup. A solution is processed only
// when its length is exactly maxDepth: shorter ones were already handled by
// an earlier, smaller maxDepth, so nothing is found twice.
function dfs1(tw, fl, sl, depth, maxDepth, lastFace, path) {
  if (nodes >= nodeLimit || p1Found >= P1_CAP) return;
  nodes++;
  const h = h1(tw, fl, sl);
  if (depth + h > maxDepth) return;
  if (h === 0) {
    if (depth === maxDepth) {
      p1Found++;
      runPhase2(path, depth);
    }
    return;
  }
  for (let m = 0; m < 18; m++) {
    if (FACE_OF18[m] === lastFace) continue;
    const ntw = twistT[tw * 18 + m];
    const nfl = flipT[fl * 18 + m];
    const nsl = sliceT[sl * 18 + m];
    if (depth + 1 + h1(ntw, nfl, nsl) > maxDepth) continue;
    path.push(m);
    dfs1(ntw, nfl, nsl, depth + 1, maxDepth, FACE_OF18[m], path);
    path.pop();
    if (nodes >= nodeLimit || p1Found >= P1_CAP) return;
  }
}

// Solve one orientation of the cube (the facelets as given). Uses the shared
// node counter and the shared capLen, so axes after the first only look for
// totals better than the best already found. Returns the move names in this
// orientation, or null.
function solveAxis(facelets) {
  const [cp, co, ep, eo] = faceletsToCubie(facelets);
  origCp = cp;
  origCo = co;
  origEp = ep;
  origEo = eo;
  const tw0 = twistOf(co);
  const fl0 = flipOf(eo);
  const sl0 = sliceOf(ep);
  const lb1 = h1(tw0, fl0, sl0);
  bestLen = Infinity;
  bestPath = null;
  p1Found = 0;
  for (let d1 = lb1; d1 <= MAX_D1; d1++) {
    if (nodes >= nodeLimit || p1Found >= P1_CAP) break;
    dfs1(tw0, fl0, sl0, 0, d1, -1, []);
  }
  return bestPath;
}

function solveCube(facelets) {
  nodes = 0;
  nodeLimit = NODE_BUDGET;
  capLen = Infinity;
  // Single axis (the unrotated cube) for v1: the three-axis search finds no
  // shorter solution on the practice set, only three times the work, so the
  // extra axes are left out. The rotation machinery above is kept for later.
  const path = solveAxis(facelets);
  if (path !== null) return path;
  // Fallback: one more pass with a fresh, larger budget.
  nodes = 0;
  nodeLimit = NODE_BUDGET * 5;
  capLen = Infinity;
  p1Found = 0;
  return solveAxis(facelets);
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------
function main() {
  initTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const moves = solveCube(facelets);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).join(' ') + '\n');
  }
}

main();
