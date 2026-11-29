// main.ts — Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261129.
// Original implementation of Herbert Kociemba's two-phase algorithm (a public
// algorithm), written from scratch: 6-axis search (3 G1 axes x normal/inverse cube),
// pairwise + Twist_Flip phase-1 pruning, phase-2 pruning including a U-corner/U-edge
// coupling table, staged node-budget allocation. Deterministic: every budget is a
// node count; no clock, no randomness, no environment input to the search.
// Node 22, standard library only (node:fs, node:path). Plain JavaScript in a .ts
// file, so there is no TypeScript syntax for the type-stripper to choke on.
//
// Interface: reads MAKEFUN_INPUT_DIR (default /input), one cube.txt per instance
// (54-letter facelet string, Kociemba order U,R,F,D,L,B); writes
// MAKEFUN_OUTPUT_DIR/<id>/solution.txt (moves separated by spaces, half-turn metric).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model (definitions from the kit checker's cube.mjs; ground truth).
// Corners URF=0, UFL=1, ULB=2, UBR=3, DFR=4, DLF=5, DBL=6, DRB=7.
// Edges UR=0, UF=1, UL=2, UB=3, DR=4, DF=5, DL=6, DB=7, FR=8, FL=9, BL=10, BR=11.
// A move number is face*3+power (power 0 quarter CW, 1 half, 2 quarter CCW).
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cube state: plain object {cp, co, ep, eo} (arrays).
export function solvedState() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
export function cloneState(s) {
  return { cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() };
}
export function isSolved(s) {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}
// Apply move number m to state s in place (m = face*3+power).
export function applyMove(s, m) {
  const b = BASIC[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) {
    const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
    for (let i = 0; i < 8; i++) { const f = b.cp[i]; cp[i] = s.cp[f]; co[i] = (s.co[f] + b.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { const f = b.ep[i]; ep[i] = s.ep[f]; eo[i] = (s.eo[f] + b.eo[i]) % 2; }
    s.cp = cp; s.co = co; s.ep = ep; s.eo = eo;
  }
  return s;
}
export function applyMoves(s, moves) {
  for (let i = 0; i < moves.length; i++) applyMove(s, moves[i]);
  return s;
}
export function moveName(m) {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}
export function parseMoves(text) {
  const out = [];
  for (const tok of text.split(/\s+/)) {
    if (tok === '') continue;
    const mm = /^([URFDLB])([2']?)$/.exec(tok);
    if (mm === null) return null;
    out.push(FACES.indexOf(mm[1]) * 3 + (mm[2] === '' ? 0 : mm[2] === '2' ? 1 : 2));
  }
  return out;
}
export function toFacelets(s) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + s.co[i]) % 3]] = CORNER_COLOR[s.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + s.eo[i]) % 2]] = EDGE_COLOR[s.ep[i]][n];
  return out.join('');
}
export function fromFacelets(str) {
  if (typeof str !== 'string' || !/^[URFDLB]{54}$/.test(str)) return null;
  for (let i = 0; i < 6; i++) if (str[9 * i + 4] !== FACES[i]) return null;
  const c = solvedState();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && str[CORNER_FACELET[i][ori]] !== 'U' && str[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = str[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = str[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === str[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = str[EDGE_FACELET[i][0]];
    const b = str[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== str) return null;
  return c;
}

// Inverse of a cube state (verified against the kit checker in dev).
export function invertState(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[s.cp[i]] = i; co[s.cp[i]] = (3 - s.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[s.ep[i]] = i; eo[s.ep[i]] = s.eo[i]; }
  return { cp, co, ep, eo };
}
export function invMove(m) {
  return ((m / 3) | 0) * 3 + (m % 3 === 1 ? 1 : 2 - (m % 3));
}
export function invSeq(seq) {
  const out = new Array(seq.length);
  for (let i = 0; i < seq.length; i++) out[i] = invMove(seq[seq.length - 1 - i]);
  return out;
}

// ---------------------------------------------------------------------------
// Whole-cube rotation R: 120 degrees about the URF-DLB diagonal, (x,y,z)->(y,z,x).
// Implemented through the facelet string (verified in dev: R^3 = identity and
// rotate(turn(m,S)) == turn(rotMove(m), rotate(S)) for all 18 moves).
// Facelet permutation (new index -> old index) and colour relabel.
// ---------------------------------------------------------------------------
export const ROTPERM = [24, 21, 18, 25, 22, 19, 26, 23, 20, 8, 7, 6, 5, 4, 3, 2, 1, 0, 15, 12, 9, 16, 13, 10, 17, 14, 11, 51, 48, 45, 52, 49, 46, 53, 50, 47, 27, 28, 29, 30, 31, 32, 33, 34, 35, 38, 41, 44, 37, 40, 43, 36, 39, 42];
const RELABEL = { U: 'R', R: 'F', F: 'U', D: 'L', L: 'B', B: 'D' };
export function rotateState(s) {
  const fl = toFacelets(s);
  let out = '';
  for (let i = 0; i < 54; i++) out += RELABEL[fl[ROTPERM[i]]];
  const r = fromFacelets(out);
  if (r === null) throw new Error('rotation produced an invalid cube');
  return r;
}
// Face map of R (old face -> new face): U->R, R->F, F->U, D->L, L->B, B->D.
const FACE_MAP = [1, 2, 0, 4, 5, 3];
const FACE_MAP_INV = [2, 0, 1, 5, 3, 4];
export function rotMove(m) {
  return FACE_MAP[(m / 3) | 0] * 3 + (m % 3);
}
// Orientation o (0..5): o<3 is R^o applied to the cube; o>=3 is R^(o-3) of the inverse.
export function orientState(s, o) {
  let x = o < 3 ? s : invertState(s);
  for (let k = 0; k < (o % 3); k++) x = rotateState(x);
  return x;
}
// Map a solution found for orientation o back to the original frame.
export function unmapMoves(moves, o) {
  const k = o % 3;
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    let f = (moves[i] / 3) | 0;
    for (let j = 0; j < k; j++) f = FACE_MAP_INV[f];
    out[i] = f * 3 + (moves[i] % 3);
  }
  if (o >= 3) return invSeq(out);
  return out;
}

// ---------------------------------------------------------------------------
// Coordinates. All ranking functions are standard combinatorial number systems.
// ---------------------------------------------------------------------------
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const POP8 = new Uint8Array(256);
for (let i = 0; i < 256; i++) POP8[i] = (i & 1) + POP8[i >> 1];
function Cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
export function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[6 - i];
  return t;
}
export function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = (f << 1) | eo[i];
  return f;
}
// Slice coordinate: combination index of the 4 slice-edge positions (0..494),
// counted so the solved state (slice edges at positions 8,9,10,11) is 0:
// slice = 494 - (C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4)).
export function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return 494 - (Cnk(pos[0], 1) + Cnk(pos[1], 2) + Cnk(pos[2], 3) + Cnk(pos[3], 4));
}
// Partial-permutation rank of the 6 values in positions 0..5 (0..20159).
// rank = sum_j r_j * P(7-j, 5-j), r_j = #available values smaller than the j-th.
const PP6 = [2520, 360, 60, 12, 3, 1];
export function rank6(arr) {
  let idx = 0;
  let mask = 0xff;
  for (let j = 0; j < 6; j++) {
    const v = arr[j];
    idx += POP8[mask & ((1 << v) - 1)] * PP6[j];
    mask &= ~(1 << v);
  }
  return idx;
}
export function urfOf(cp) { return rank6(cp); }
export function urOf(ep) { return rank6(ep); }
// Slice permutation: factorial rank of the 4 slice edges in positions 8..11 (0..23).
export function slicePermOf(ep) {
  let idx = 0;
  let mask = 0xf;
  const F = [6, 2, 1, 1];
  for (let j = 0; j < 4; j++) {
    const v = ep[8 + j] - 8;
    idx += POP8[mask & ((1 << v) - 1)] * F[j];
    mask &= ~(1 << v);
  }
  return idx;
}
// Parity of the corner permutation (inversion count mod 2). Equals edge parity.
export function parityOf(cp) {
  let p = 0;
  for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (cp[i] > cp[j]) p ^= 1;
  return p;
}
// U4Corner: positions of the 4 U corners (0..3), in that order, among 8 (0..1679).
// U4Edge: positions of the 4 U edges (0..3), in that order, among the 8 non-slice
// positions (0..1679). rank = r0*210 + r1*30 + r2*5 + r3.
const PP4 = [210, 30, 5, 1];
function rank4pos(pos) {
  let idx = 0;
  let mask = 0xff;
  for (let j = 0; j < 4; j++) {
    const p = pos[j];
    idx += POP8[mask & ((1 << p) - 1)] * PP4[j];
    mask &= ~(1 << p);
  }
  return idx;
}
export function u4cOf(cp) {
  const pos = new Array(4);
  for (let i = 0; i < 8; i++) if (cp[i] < 4) pos[cp[i]] = i;
  return rank4pos(pos);
}
export function u4eOf(ep) {
  const pos = new Array(4);
  for (let i = 0; i < 8; i++) if (ep[i] < 4) pos[ep[i]] = i;
  return rank4pos(pos);
}

// ---------------------------------------------------------------------------
// Unranking: build a representative cubie state for a coordinate value.
// ---------------------------------------------------------------------------
export function coFromTwist(t) {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
export function eoFromFlip(f) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = (f >> (10 - i)) & 1; s += eo[i]; }
  eo[11] = s % 2;
  return eo;
}
export function epFromSlice(idx) {
  let rem = 494 - idx;
  const pos = new Array(4);
  let n = 11; while (Cnk(n, 4) > rem) n--;
  pos[3] = n; rem -= Cnk(n, 4);
  n = pos[3] - 1; while (Cnk(n, 3) > rem) n--;
  pos[2] = n; rem -= Cnk(n, 3);
  n = pos[2] - 1; while (Cnk(n, 2) > rem) n--;
  pos[1] = n; rem -= Cnk(n, 2);
  pos[0] = rem;
  const ep = new Array(12);
  const isSlice = new Array(12).fill(false);
  for (let j = 0; j < 4; j++) { ep[pos[j]] = 8 + j; isSlice[pos[j]] = true; }
  let e = 0;
  for (let i = 0; i < 12; i++) if (!isSlice[i]) ep[i] = e++;
  return ep;
}
// Inverse of rank6: first 6 values from idx; remaining two in increasing order.
export function unrank6(idx) {
  const out = new Array(6);
  let mask = 0xff;
  for (let j = 0; j < 6; j++) {
    const r = (idx / PP6[j]) | 0;
    idx -= r * PP6[j];
    let v = -1, cnt = -1;
    for (let k = 0; k < 8; k++) if (mask & (1 << k)) { cnt++; if (cnt === r) { v = k; break; } }
    out[j] = v;
    mask &= ~(1 << v);
  }
  const rest = [];
  for (let k = 0; k < 8; k++) if (mask & (1 << k)) rest.push(k);
  return { first: out, rest };
}
export function cpFromUrfParity(idx, par) {
  const u = unrank6(idx);
  const cp = new Array(8);
  for (let j = 0; j < 6; j++) cp[j] = u.first[j];
  cp[6] = u.rest[0]; cp[7] = u.rest[1];
  if (parityOf(cp) !== par) { const t = cp[6]; cp[6] = cp[7]; cp[7] = t; }
  return cp;
}
export function epFromUrParity(idx, par) {
  const u = unrank6(idx);
  const ep = new Array(12);
  for (let j = 0; j < 6; j++) ep[j] = u.first[j];
  ep[6] = u.rest[0]; ep[7] = u.rest[1];
  for (let j = 8; j < 12; j++) ep[j] = j;
  // parity is defined on the 8 non-slice edges; fix it by swapping positions 6,7.
  let p = 0;
  const a = ep.slice(0, 8);
  for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (a[i] > a[j]) p ^= 1;
  if (p !== par) { const t = ep[6]; ep[6] = ep[7]; ep[7] = t; }
  return ep;
}
export function epFromSlicePerm(idx) {
  const ep = new Array(12);
  for (let i = 0; i < 8; i++) ep[i] = i;
  let mask = 0xf;
  const F = [6, 2, 1, 1];
  for (let j = 0; j < 4; j++) {
    const r = (idx / F[j]) | 0;
    idx -= r * F[j];
    let v = -1, cnt = -1;
    for (let k = 0; k < 4; k++) if (mask & (1 << k)) { cnt++; if (cnt === r) { v = k; break; } }
    ep[8 + j] = 8 + v;
    mask &= ~(1 << v);
  }
  return ep;
}
// Inverse of rank4pos: positions of the 4 tracked items, then the rest in order.
export function unrank4pos(idx) {
  const pos = new Array(4);
  let mask = 0xff;
  for (let j = 0; j < 4; j++) {
    const r = (idx / PP4[j]) | 0;
    idx -= r * PP4[j];
    let p = -1, cnt = -1;
    for (let k = 0; k < 8; k++) if (mask & (1 << k)) { cnt++; if (cnt === r) { p = k; break; } }
    pos[j] = p;
    mask &= ~(1 << p);
  }
  return pos;
}
export function cpFromU4c(idx) {
  const pos = unrank4pos(idx);
  const cp = new Array(8);
  for (let j = 0; j < 4; j++) cp[pos[j]] = j;
  let d = 4;
  for (let k = 0; k < 8; k++) if (cp[k] === undefined) cp[k] = d++;
  return cp;
}
export function epFromU4e(idx) {
  const pos = unrank4pos(idx);
  const ep = new Array(12);
  for (let j = 0; j < 4; j++) ep[pos[j]] = j;
  let e = 4;
  for (let k = 0; k < 8; k++) if (ep[k] === undefined) ep[k] = e++;
  for (let k = 8; k < 12; k++) ep[k] = k;
  return ep;
}

// ---------------------------------------------------------------------------
// Move tables. Built from representative cubie states (no baseline code used).
// Phase 1 (18 moves): TwistMove 2187x18, FlipMove 2048x18, SliceMove 495x18.
// Phase 2 (10 moves P2): URFMove (20160x2)x10, URMove (20160x2)x10,
//   SlicePermMove 24x10, U4CMove 1680x10, U4EMove 1680x10.
// The URF/UR tables are indexed by (coord*2+parity): the D move sends a corner
// from an untracked position into a tracked one, so the new coordinate depends
// on the parity bit (the two untracked corners' order).
// ---------------------------------------------------------------------------
export const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U,U2,U',D,D2,D',R2,L2,F2,B2
export const P2FLIP = [1, 0, 1, 1, 0, 1, 0, 0, 0, 0]; // parity flips on U/D quarter turns
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face

let TwistMove, FlipMove, SliceMove;
let URFMove, URMove, SlicePermMove, U4CMove, U4EMove;
// SLICE_PARITY[v]: parity of the slice-edge permutation with rank v (0..23).
// The UR move table is indexed by the parity of the 8 NON-slice edges, while the
// search tracks the corner parity; the two differ by the slice parity, since the
// full edge parity (= corner parity in a valid cube) is the product of the two.
let SLICE_PARITY = null;

function buildMoveTables() {
  TwistMove = new Uint16Array(2187 * 18);
  FlipMove = new Uint16Array(2048 * 18);
  SliceMove = new Uint16Array(495 * 18);
  URFMove = new Uint16Array(20160 * 2 * 10);
  URMove = new Uint16Array(20160 * 2 * 10);
  SlicePermMove = new Uint16Array(24 * 10);
  U4CMove = new Uint16Array(1680 * 10);
  U4EMove = new Uint16Array(1680 * 10);
  const ID8 = [0, 1, 2, 3, 4, 5, 6, 7];
  const ID12 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const Z8 = [0, 0, 0, 0, 0, 0, 0, 0];
  const Z12 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let v = 0; v < 2187; v++) {
    const co = coFromTwist(v);
    for (let m = 0; m < 18; m++) {
      const s = { cp: ID8.slice(), co: co.slice(), ep: ID12.slice(), eo: Z12.slice() };
      applyMove(s, m);
      TwistMove[v * 18 + m] = twistOf(s.co);
    }
  }
  for (let v = 0; v < 2048; v++) {
    const eo = eoFromFlip(v);
    for (let m = 0; m < 18; m++) {
      const s = { cp: ID8.slice(), co: Z8.slice(), ep: ID12.slice(), eo: eo.slice() };
      applyMove(s, m);
      FlipMove[v * 18 + m] = flipOf(s.eo);
    }
  }
  for (let v = 0; v < 495; v++) {
    const ep = epFromSlice(v);
    for (let m = 0; m < 18; m++) {
      const s = { cp: ID8.slice(), co: Z8.slice(), ep: ep.slice(), eo: Z12.slice() };
      applyMove(s, m);
      SliceMove[v * 18 + m] = sliceOf(s.ep);
    }
  }
  for (let v = 0; v < 20160; v++) {
    for (let par = 0; par < 2; par++) {
      const cp = cpFromUrfParity(v, par);
      for (let k = 0; k < 10; k++) {
        const s = { cp: cp.slice(), co: Z8.slice(), ep: ID12.slice(), eo: Z12.slice() };
        applyMove(s, P2[k]);
        URFMove[(v * 2 + par) * 10 + k] = urfOf(s.cp);
      }
      const ep = epFromUrParity(v, par);
      for (let k = 0; k < 10; k++) {
        const s = { cp: ID8.slice(), co: Z8.slice(), ep: ep.slice(), eo: Z12.slice() };
        applyMove(s, P2[k]);
        URMove[(v * 2 + par) * 10 + k] = urOf(s.ep);
      }
    }
  }
  for (let v = 0; v < 24; v++) {
    const ep = epFromSlicePerm(v);
    for (let k = 0; k < 10; k++) {
      const s = { cp: ID8.slice(), co: Z8.slice(), ep: ep.slice(), eo: Z12.slice() };
      applyMove(s, P2[k]);
      SlicePermMove[v * 10 + k] = slicePermOf(s.ep);
    }
  }
  for (let v = 0; v < 1680; v++) {
    const cp = cpFromU4c(v);
    for (let k = 0; k < 10; k++) {
      const s = { cp: cp.slice(), co: Z8.slice(), ep: ID12.slice(), eo: Z12.slice() };
      applyMove(s, P2[k]);
      U4CMove[v * 10 + k] = u4cOf(s.cp);
    }
    const ep = epFromU4e(v);
    for (let k = 0; k < 10; k++) {
      const s = { cp: ID8.slice(), co: Z8.slice(), ep: ep.slice(), eo: Z12.slice() };
      applyMove(s, P2[k]);
      U4EMove[v * 10 + k] = u4eOf(s.ep);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables (backward BFS from solved; Uint8, 255 = unreached).
// Phase 1: Slice_Twist 495x2187, Slice_Flip 495x2048, Twist_Flip 2187x2048.
// Phase 2: Slice_URF_Parity 24x20160x2, Slice_UR_Parity 24x20160x2,
//   U4C_U4E_Parity 1680x1680x2.
// ---------------------------------------------------------------------------
let SliceTwist, SliceFlip, TwistFlip, SliceURF, SliceUR, U4CU4E;
let USE_TWISTFLIP = true;
let USE_COUPLING = true;

function bfsFill(tab, size) {
  tab.fill(255);
  tab[0] = 0;
  const q = new Int32Array(size);
  q[0] = 0;
  let head = 0, tail = 1;
  return { tab, q, head, tail };
}
function buildPruningTables() {
  // Slice parity per slice-permutation rank (for the Slice_UR table, see above).
  SLICE_PARITY = new Uint8Array(24);
  for (let v = 0; v < 24; v++) {
    const ep = epFromSlicePerm(v);
    let p = 0;
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) if (ep[8 + i] > ep[8 + j]) p ^= 1;
    SLICE_PARITY[v] = p;
  }
  // Slice_Twist
  {
    const N = 495 * 2187;
    SliceTwist = new Uint8Array(N);
    const { q } = bfsFill(SliceTwist, N);
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++];
      const d = SliceTwist[s] + 1;
      const sl = (s / 2187) | 0, tw = s % 2187;
      const sb = sl * 18, tb = tw * 18;
      for (let m = 0; m < 18; m++) {
        const s2 = SliceMove[sb + m] * 2187 + TwistMove[tb + m];
        if (SliceTwist[s2] === 255) { SliceTwist[s2] = d; q[tail++] = s2; }
      }
    }
  }
  // Slice_Flip
  {
    const N = 495 * 2048;
    SliceFlip = new Uint8Array(N);
    const { q } = bfsFill(SliceFlip, N);
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++];
      const d = SliceFlip[s] + 1;
      const sl = (s / 2048) | 0, fl = s % 2048;
      const sb = sl * 18, fb = fl * 18;
      for (let m = 0; m < 18; m++) {
        const s2 = SliceMove[sb + m] * 2048 + FlipMove[fb + m];
        if (SliceFlip[s2] === 255) { SliceFlip[s2] = d; q[tail++] = s2; }
      }
    }
  }
  // Twist_Flip
  if (USE_TWISTFLIP) {
    const N = 2187 * 2048;
    TwistFlip = new Uint8Array(N);
    const { q } = bfsFill(TwistFlip, N);
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++];
      const d = TwistFlip[s] + 1;
      const tw = (s / 2048) | 0, fl = s % 2048;
      const tb = tw * 18, fb = fl * 18;
      for (let m = 0; m < 18; m++) {
        const s2 = TwistMove[tb + m] * 2048 + FlipMove[fb + m];
        if (TwistFlip[s2] === 255) { TwistFlip[s2] = d; q[tail++] = s2; }
      }
    }
  } else {
    TwistFlip = new Uint8Array(2187 * 2048);
  }
  // Slice_URF_Parity: index (slicePerm*20160 + urf)*2 + parity
  {
    const N = 24 * 20160 * 2;
    SliceURF = new Uint8Array(N);
    const { q } = bfsFill(SliceURF, N);
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++];
      const d = SliceURF[s] + 1;
      const par = s & 1;
      const t = s >> 1;
      const sl = (t / 20160) | 0, urf = t % 20160;
      const sb = sl * 10, ub = (urf * 2 + par) * 10;
      for (let k = 0; k < 10; k++) {
        const s2 = (SlicePermMove[sb + k] * 20160 + URFMove[ub + k]) * 2 + (par ^ P2FLIP[k]);
        if (SliceURF[s2] === 255) { SliceURF[s2] = d; q[tail++] = s2; }
      }
    }
  }
  // Slice_UR_Parity: index (slicePerm*20160 + ur)*2 + CORNER parity.
  // The UR move table is indexed by the 8-non-slice-edge parity, which equals
  // cornerParity XOR sliceParity, so convert before looking URMove up.
  {
    const N = 24 * 20160 * 2;
    SliceUR = new Uint8Array(N);
    const { q } = bfsFill(SliceUR, N);
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++];
      const d = SliceUR[s] + 1;
      const par = s & 1;
      const t = s >> 1;
      const sl = (t / 20160) | 0, ur = t % 20160;
      const sb = sl * 10, ub = (ur * 2 + (par ^ SLICE_PARITY[sl])) * 10;
      for (let k = 0; k < 10; k++) {
        const s2 = (SlicePermMove[sb + k] * 20160 + URMove[ub + k]) * 2 + (par ^ P2FLIP[k]);
        if (SliceUR[s2] === 255) { SliceUR[s2] = d; q[tail++] = s2; }
      }
    }
  }
  // U4Corner_U4Edge_Parity: index (u4c*1680 + u4e)*2 + parity
  if (USE_COUPLING) {
    const N = 1680 * 1680 * 2;
    U4CU4E = new Uint8Array(N);
    const { q } = bfsFill(U4CU4E, N);
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++];
      const d = U4CU4E[s] + 1;
      const par = s & 1;
      const t = s >> 1;
      const c = (t / 1680) | 0, e = t % 1680;
      const cb = c * 10, eb = e * 10;
      for (let k = 0; k < 10; k++) {
        const s2 = (U4CMove[cb + k] * 1680 + U4EMove[eb + k]) * 2 + (par ^ P2FLIP[k]);
        if (U4CU4E[s2] === 255) { U4CU4E[s2] = d; q[tail++] = s2; }
      }
    }
  } else {
    U4CU4E = new Uint8Array(1680 * 1680 * 2);
  }
}

// ---------------------------------------------------------------------------
// Search. Global node counter; every budget is a node count (deterministic).
// Phase-1 node = one child generated (after face pruning). Phase-2 node = one
// dfs2 call. A phase-1 -> phase-2 leaf transition costs 8 units.
// ---------------------------------------------------------------------------
let nodes = 0;
let nodeLimit = 0;
let best = []; // per cube: {len, moves} in the original frame
let bestTimeline = []; // per cube: [[nodes, len], ...] when the best improves
let origCubes = []; // per cube: the original cubie state (verification)
// Debug counters (read via getStats()).
let statG1 = 0, statP2calls = 0, statP2found = 0, statG1mismatch = 0, statVerifyFail = 0;
let statD1 = new Array(26).fill(0);
let statH2pruned = 0; // G1 nodes where the phase-2 heuristic already exceeds maxDepth2
let statP2nodes = 0; // nodes spent inside dfs2Rec (phase-2 search proper)
let statP2capHit = 0; // dfs2 calls that hit the per-attempt node cap
let statP2exhausted = 0; // dfs2 calls that exhausted the tree with no solution
export function getNodes() { return nodes; }
export function getTimelines() { return bestTimeline.map((t) => t.slice()); }

// Dev/test helper: solve a single cube in a single orientation, to completion
// or to a node budget. Returns {len, moves, nodesUsed, completed}. Does not
// touch the staged allocation; used only by dev profiling scripts.
export function solveOneOrientation(cube, orient, totalNodes) {
  origCubes = [cube];
  best = [{ len: 25, moves: [] }];
  bestTimeline = [[]];
  nodes = 0;
  nodeLimit = totalNodes;
  const st = makeSearchState(orientState(cube, orient));
  while (!st.done && nodes < nodeLimit) {
    const before = nodes;
    runSearch(st, 0, orient, best[0].len - 1, 1000000);
    if (nodes === before) break;
  }
  return { len: best[0].len, moves: best[0].moves, nodesUsed: nodes, completed: st.done, timeline: bestTimeline[0].slice() };
}
export function getStats() {
  return { nodes, g1: statG1, p2calls: statP2calls, p2found: statP2found, g1mismatch: statG1mismatch, verifyFail: statVerifyFail, d1hist: statD1.slice(), h2pruned: statH2pruned, p2nodes: statP2nodes, p2capHit: statP2capHit, p2exhausted: statP2exhausted };
}

const path2 = new Int32Array(32);

// Phase-2 best-solution state (module level; one attempt at a time).
let p2best = Infinity, p2bestPath = null, p2h0 = 0, p2optimal = false, p2capHit = false;

// Phase-2 depth-limited DFS that finds the SHORTEST solution within
// maxDepth2 (the old version returned the first solution found, which DFS
// order made nearly max-depth). Records the best in p2best/p2bestPath and
// stops early when the heuristic lower bound is met (optimal) or the node
// cap is hit (best-so-far is still valid).
function dfs2Rec(urf, ur, slp, par, u4c, u4e, depth, maxDepth2, lastFace, cap) {
  nodes++;
  statP2nodes++;
  if (nodes >= cap) { p2capHit = true; return; }
  if (p2optimal || p2capHit) return;
  if (urf === 0 && ur === 0 && slp === 0 && par === 0) {
    if (depth < p2best) {
      p2best = depth;
      p2bestPath = Array.from(path2.slice(0, depth));
      if (depth === p2h0) p2optimal = true; // cannot improve on the lower bound
    }
    return;
  }
  let h = SliceURF[(slp * 20160 + urf) * 2 + par];
  const h2 = SliceUR[(slp * 20160 + ur) * 2 + par];
  if (h2 > h) h = h2;
  if (USE_COUPLING) {
    const h3 = U4CU4E[(u4c * 1680 + u4e) * 2 + par];
    if (h3 > h) h = h3;
  }
  const lim = Math.min(maxDepth2, p2best - 1);
  if (depth + h > lim) return;
  const ub = (urf * 2 + par) * 10;
  const rb = (ur * 2 + (par ^ SLICE_PARITY[slp])) * 10; // UR table takes 8-edge parity
  const sb = slp * 10;
  const cb = u4c * 10;
  const eb = u4e * 10;
  for (let k = 0; k < 10; k++) {
    const m = P2[k];
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (lastFace >= 0 && f === OPP[lastFace] && f < lastFace) continue;
    path2[depth] = m;
    dfs2Rec(URFMove[ub + k], URMove[rb + k], SlicePermMove[sb + k], par ^ P2FLIP[k], U4CMove[cb + k], U4EMove[eb + k], depth + 1, maxDepth2, f, cap);
    if (p2optimal || p2capHit) return;
  }
}

// Wrapper: returns the shortest phase-2 length found, or -1 (none within
// maxDepth2 / the cap). p2bestPath holds the winning moves (see tryPhase2).
export function dfs2(urf, ur, slp, par, u4c, u4e, depth, maxDepth2, lastFace, cap) {
  p2best = Infinity; p2bestPath = null; p2optimal = false; p2capHit = false;
  let h = SliceURF[(slp * 20160 + urf) * 2 + par];
  const h2 = SliceUR[(slp * 20160 + ur) * 2 + par];
  if (h2 > h) h = h2;
  if (USE_COUPLING) {
    const h3 = U4CU4E[(u4c * 1680 + u4e) * 2 + par];
    if (h3 > h) h = h3;
  }
  p2h0 = h;
  dfs2Rec(urf, ur, slp, par, u4c, u4e, depth, maxDepth2, lastFace, cap);
  if (p2capHit) statP2capHit++;
  else if (p2best === Infinity) statP2exhausted++;
  return p2best === Infinity ? -1 : p2best;
}

// One resumable phase-1 search for a single (cube, orientation).
export function makeSearchState(oriented) {
  return {
    cube: oriented,
    rootTw: twistOf(oriented.co),
    rootFl: flipOf(oriented.eo),
    rootSl: sliceOf(oriented.ep),
    tw: new Int32Array(26), fl: new Int32Array(26), sl: new Int32Array(26),
    next: new Int32Array(26), face: new Int32Array(26),
    p2done: new Uint8Array(26), path: new Int32Array(26),
    depth: 0, started: false, done: false, used: 0,
    maxDepth1: 0, // current iterative-deepening level for phase 1
  };
}

// Try phase 2 from a G1 node at phase-1 depth d1. Records a better solution.
function tryPhase2(st, d1, maxLen, cubeIdx, orient) {
  nodes += 8; // leaf transition cost
  statG1++;
  statP2calls++;
  statD1[d1]++;
  const s = cloneState(st.cube);
  for (let i = 0; i < d1; i++) applyMove(s, st.path[i]);
  // Cross-check: the path must land in G1 (guards against coordinate bugs).
  if (twistOf(s.co) !== 0 || flipOf(s.eo) !== 0 || sliceOf(s.ep) !== 0) { statG1mismatch++; return; }
  const urf = urfOf(s.cp), ur = urOf(s.ep), slp = slicePermOf(s.ep);
  const par = parityOf(s.cp), u4c = u4cOf(s.cp), u4e = u4eOf(s.ep);
  const maxDepth2 = maxLen - d1;
  if (maxDepth2 < 0) return;
  let h2v = SliceURF[(slp * 20160 + urf) * 2 + par];
  const h2b = SliceUR[(slp * 20160 + ur) * 2 + par];
  if (h2b > h2v) h2v = h2b;
  if (USE_COUPLING) {
    const h2c = U4CU4E[(u4c * 1680 + u4e) * 2 + par];
    if (h2c > h2v) h2v = h2c;
  }
  if (h2v > maxDepth2) { statH2pruned++; return; } // hopeless: skip the attempt
  const cap = Math.min(nodeLimit, nodes + 200000); // per-attempt cap
  const d2 = dfs2(urf, ur, slp, par, u4c, u4e, 0, maxDepth2, -1, cap);
  if (d2 < 0) return;
  statP2found++;
  const total = d1 + d2;
  if (total >= best[cubeIdx].len) return;
  const cand = new Array(total);
  for (let i = 0; i < d1; i++) cand[i] = st.path[i];
  for (let i = 0; i < d2; i++) cand[d1 + i] = p2bestPath[i];
  // Map back to the original frame and verify on the original cube.
  const orig = unmapMoves(cand, orient);
  const check = cloneState(origCubes[cubeIdx]);
  applyMoves(check, orig);
  if (!isSolved(check)) { statVerifyFail++; return; } // safety net; must never trigger
  best[cubeIdx] = { len: total, moves: orig };
  bestTimeline[cubeIdx].push([nodes, total]);
}

// Run (or resume) one phase-1 search with a node chunk. maxLen is the target
// (bestLen - 1) at call time; it tightens live when a better solution is found.
// Phase 1 runs as iterative deepening: depth level L explores all paths of
// length <= L and tries phase 2 only at G1 nodes of depth exactly L. Without
// this, a plain DFS dives to max depth first and a finite node budget never
// reaches the shallow G1 states (depth ~10-12) where solutions live.
const MAX_DEPTH1 = 12; // phase-1 diameter (Kociemba): every cube reaches G1 in <= 12 moves
export function runSearch(st, cubeIdx, orient, maxLen, chunkNodes) {
  if (st.done) return;
  const startNodes = nodes;
  const cap = Math.min(nodes + chunkNodes, nodeLimit);
  if (!st.started) {
    st.started = true;
    st.tw[0] = st.rootTw; st.fl[0] = st.rootFl; st.sl[0] = st.rootSl;
    st.next[0] = 0; st.face[0] = -1; st.p2done[0] = 1;
    st.depth = 0;
    let h1 = SliceTwist[st.rootSl * 2187 + st.rootTw];
    const h1b = SliceFlip[st.rootSl * 2048 + st.rootFl];
    if (h1b > h1) h1 = h1b;
    if (USE_TWISTFLIP) {
      const h1c = TwistFlip[st.rootTw * 2048 + st.rootFl];
      if (h1c > h1) h1 = h1c;
    }
    st.maxDepth1 = h1;
    if (st.rootTw === 0 && st.rootFl === 0 && st.rootSl === 0) {
      tryPhase2(st, 0, maxLen, cubeIdx, orient);
      maxLen = best[cubeIdx].len - 1;
    }
  }
  let lastD = -1, twb = 0, flb = 0, slb = 0; // hoisted move-table bases for depth d
  while (!st.done) {
    while (st.depth >= 0) {
      if (nodes >= cap) break;
      const d = st.depth;
      // At the current level's max depth there are no children to explore
      // (every child would be depth maxDepth1+1 and discarded); backtrack at
      // once instead of generating 18 doomed children per node.
      if (d >= st.maxDepth1) { st.depth--; continue; }
      if (d !== lastD) {
        twb = st.tw[d] * 18; flb = st.fl[d] * 18; slb = st.sl[d] * 18;
        lastD = d;
      }
      if (st.next[d] < 18) {
        const m = st.next[d]++;
        const f = (m / 3) | 0;
        const lf = st.face[d];
        if (f === lf) continue;
        if (lf >= 0 && f === OPP[lf] && f < lf) continue;
        const tw2 = TwistMove[twb + m];
        const fl2 = FlipMove[flb + m];
        const sl2 = SliceMove[slb + m];
        nodes++;
        const d2 = d + 1;
        if (d2 > st.maxDepth1) continue;
        let h = SliceTwist[sl2 * 2187 + tw2];
        const h2 = SliceFlip[sl2 * 2048 + fl2];
        if (h2 > h) h = h2;
        if (USE_TWISTFLIP) {
          const h3 = TwistFlip[tw2 * 2048 + fl2];
          if (h3 > h) h = h3;
        }
        // IDA* prune: h is a lower bound on the moves still needed to reach
        // G1, so d2 + h > maxDepth1 means no G1 node within this level.
        if (d2 + h > st.maxDepth1) continue;
        if (d2 + h > maxLen) continue; // cannot beat the current best either
        st.path[d] = m;
        st.tw[d2] = tw2; st.fl[d2] = fl2; st.sl[d2] = sl2;
        st.next[d2] = 0; st.face[d2] = f; st.p2done[d2] = 0;
        st.depth = d2;
        if (tw2 === 0 && fl2 === 0 && sl2 === 0 && d2 === st.maxDepth1) {
          st.p2done[d2] = 1;
          tryPhase2(st, d2, maxLen, cubeIdx, orient);
          maxLen = best[cubeIdx].len - 1;
        }
      } else {
        st.depth--;
      }
    }
    if (nodes >= cap) break;
    if (st.depth < 0) {
      // Depth level complete: advance to the next level if a deeper phase-1
      // path could still beat the current best (and stay within the diameter).
      if (st.maxDepth1 + 1 <= Math.min(best[cubeIdx].len - 1, MAX_DEPTH1)) {
        st.maxDepth1++;
        st.tw[0] = st.rootTw; st.fl[0] = st.rootFl; st.sl[0] = st.rootSl;
        st.next[0] = 0; st.face[0] = -1; st.p2done[0] = 1;
        st.depth = 0;
      } else {
        st.done = true;
      }
    }
  }
  st.used += nodes - startNodes;
}

// ---------------------------------------------------------------------------
// Staged node allocation (R1 section 3B). Total budget is a node count.
// Stage 0: safety net, orientation 0 per cube until a first solution <= 22.
// Stage 1: wide 6-axis sweep, 500k nodes per orientation per cube.
// Stage 2: difficulty-weighted sharpening, 500k chunks to the worst cube,
//   at most 22M per cube in this stage. (Round 2: raised from 15M; at 22M
//   the worst cubes get enough depth to reach their next improvement while
//   the cap still stops one stuck cube from eating the whole stage.)
// Stage 3: round-robin endgame, 250k chunks to cubes still above 15 (then 15).
// A cube is left alone once its best length is 14 or less (par floor: the
// smallest possible par is 14, so 14 is already the maximum per-cube score).
// ---------------------------------------------------------------------------
// Total node budget. R1 specified 160M, but measurements on the practice set
// show the score saturates at ~60M nodes (60M/80M/160M all give 715,552 with
// identical moves); 100M keeps a buffer for harder scored-set cubes while
// holding total runtime to ~9s on this VM (limit is 60s).
// Round 2: 145M was tried and gave no further gain (i002 still 19), so the
// budget stays at 100M: the extra nodes went to cubes that cannot improve,
// and the foundAt cost of an improvement is not a fixed number (it shifts
// with the orientation interleaving and the live maxLen pruning bound).
export let TOTAL_NODES = 100000000;

export function solveAll(cubes, totalNodes) {
  origCubes = cubes;
  const n = cubes.length;
  best = [];
  bestTimeline = [];
  for (let i = 0; i < n; i++) { best.push({ len: 25, moves: [] }); bestTimeline.push([]); }
  nodes = 0;
  nodeLimit = totalNodes;
  const oriented = [];
  for (let i = 0; i < n; i++) {
    oriented.push([]);
    for (let o = 0; o < 6; o++) oriented[i].push(orientState(cubes[i], o));
  }
  const states = [];
  const usedByCube = new Array(n).fill(0);
  const usedByOrient = [];
  const usedStage2 = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    states.push([null, null, null, null, null, null]);
    usedByOrient.push([0, 0, 0, 0, 0, 0]);
  }
  function getState(i, o) {
    if (states[i][o] === null) states[i][o] = makeSearchState(oriented[i][o]);
    return states[i][o];
  }
  function runChunk(i, o, chunk) {
    const before = nodes;
    runSearch(getState(i, o), i, o, best[i].len - 1, chunk);
    const spent = nodes - before;
    usedByCube[i] += spent;
    usedByOrient[i][o] += spent;
    return spent;
  }
  // Least-used, not-yet-exhausted orientation of cube i, or -1.
  function pickOrient(i) {
    let o = -1;
    for (let k = 0; k < 6; k++) {
      const st = states[i][k];
      if (st !== null && st.done) continue;
      if (o < 0 || usedByOrient[i][k] < usedByOrient[i][o]) o = k;
    }
    return o;
  }
  // Stage 0: safety net.
  for (let i = 0; i < n; i++) {
    if (best[i].len > 14) runChunk(i, 0, 500000);
  }
  // Safety: any cube still unsolved gets more orientation-0..5 budget at maxLen 24.
  for (let i = 0; i < n; i++) {
    for (let o = 0; o < 6 && best[i].len >= 25; o++) {
      runChunk(i, o, 2000000);
    }
  }
  // Stage 1: wide 6-axis sweep.
  for (let i = 0; i < n; i++) {
    for (let o = 0; o < 6; o++) {
      if (best[i].len > 14) runChunk(i, o, 800000);
    }
  }
  // Stage 2: difficulty-weighted sharpening.
  // stage2End is the full node budget: stage 2 runs until the budget is
  // exhausted (or every cube is capped/done), and stage 3 below only runs
  // on whatever is left. Capping stage 2 at a fixed 133M starved the
  // second-worst cubes once the budget grew past it.
  const stage2End = nodeLimit;
  while (nodes < stage2End) {
    let pick = -1;
    for (let i = 0; i < n; i++) {
      if (best[i].len <= 14 || usedStage2[i] >= 22000000) continue;
      if (pickOrient(i) < 0) continue;
      if (pick < 0 || best[i].len > best[pick].len ||
        (best[i].len === best[pick].len && i < pick)) pick = i;
      // Note: among equally-worst cubes we keep picking the lowest index
      // (no least-used rotation), so stage 2 concentrates a full dose on one
      // cube instead of spreading sub-threshold doses over all of them: an
      // improvement needs ~20M+ contiguous nodes, and 3 x 15M helps nobody.
    }
    if (pick < 0) break;
    const o = pickOrient(pick);
    const spent = runChunk(pick, o, 500000);
    usedStage2[pick] += spent;
    if (spent === 0) break; // out of budget, or nothing left to explore here
  }
  // Stage 3: round-robin endgame.
  let cursor = 0;
  while (nodes < nodeLimit) {
    let pick = -1;
    for (let r = 0; r < n; r++) {
      const i = (cursor + r) % n;
      if (best[i].len > 15 && pickOrient(i) >= 0) { pick = i; cursor = (i + 1) % n; break; }
    }
    if (pick < 0) {
      for (let r = 0; r < n; r++) {
        const i = (cursor + r) % n;
        if (best[i].len === 15 && pickOrient(i) >= 0) { pick = i; cursor = (i + 1) % n; break; }
      }
    }
    if (pick < 0) break;
    if (runChunk(pick, pickOrient(pick), 250000) === 0) break; // out of budget
  }
  return best;
}

// ---------------------------------------------------------------------------
// I/O and entry point.
// ---------------------------------------------------------------------------
export function buildAllTables() {
  buildMoveTables();
  buildPruningTables();
}

// Dev/test helper: access to the built tables.
export function getTables() {
  return { SliceTwist, SliceFlip, TwistFlip, SliceURF, SliceUR, U4CU4E };
}

// Dev/test helper: fill + max of every pruning table (255 = unreached).
export function tableStats() {
  function stat(tab) {
    let unreached = 0, mx = 0;
    for (let i = 0; i < tab.length; i++) {
      if (tab[i] === 255) unreached++;
      else if (tab[i] > mx) mx = tab[i];
    }
    return { size: tab.length, unreached, max: mx };
  }
  return {
    SliceTwist: stat(SliceTwist),
    SliceFlip: stat(SliceFlip),
    TwistFlip: stat(TwistFlip),
    SliceURF: stat(SliceURF),
    SliceUR: stat(SliceUR),
    U4CU4E: stat(U4CU4E),
  };
}

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  const cubes = [];
  for (const id of ids) {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const c = fromFacelets(text);
    if (c === null) throw new Error('invalid cube.txt for ' + id);
    cubes.push(c);
  }
  buildAllTables();
  const result = solveAll(cubes, TOTAL_NODES);
  for (let i = 0; i < ids.length; i++) {
    mkdirSync(join(O, ids[i]), { recursive: true });
    const moves = result[i].moves;
    const text = moves.length ? moves.map(moveName).join(' ') + '\n' : '\n';
    writeFileSync(join(O, ids[i], 'solution.txt'), text);
  }
}

// Run main() only when executed directly (importing this file for tests must
// not start a solve).
if (process.argv[1] !== undefined && process.argv[1].endsWith('main.ts')) {
  main();
}
