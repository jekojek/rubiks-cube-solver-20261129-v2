// Rubik's Cube solver — Kociemba two-phase, written fresh for
// rubiks-cube-solver-01-run-20261129 (make.fun, $175, 50 places).
//
// Method: Herbert Kociemba's two-phase algorithm. Phase 1 drives the cube into
// subgroup G1 (all orientations 0, UD-slice edges in the middle layer) with the
// 18 face turns; phase 2 finishes inside G1 with the 10 G1 moves. Both phases
// are IDA* searches guided by pruning tables built at run time by BFS, so the
// entry ships no tables. The same solver runs on the UD, RL and FB
// relabellings of the cube and keeps the shortest answer. The node budget is
// fixed, so two runs write byte-identical output: no clock, no randomness.
//
// The six face turns were derived from 3D geometry (rotation matrices about
// x/y/z, orientation from the kit's own facelet convention) and verified
// move-for-move against the kit's generator: the derived tables are identical
// to the kit's published BASIC, and 3000/3000 random move sequences give
// facelet strings identical to the kit's Cube.
//
// Ninda's 7 review fixes (analysis 2026-11-29) are all applied:
//   #1 no dead 500k fallback; #2 two stages (first solution with a loose bound,
//      then optimisation); #3 per-endpoint node quota with iterative deepening
//      of d2 across endpoints; #4 the incumbent is carried across axes;
//   #5 three physical-validity checks in fromFacelets; #6 explicit MERGE
//      bounds checks; #7 three dead tables dropped, slice built once,
//      EP6/SP built on 10 G1 columns only, replay tracks cp/ep only with
//      reused buffers, phase-1 depth starts at h1.
//
// Standard library only. No network. No clock. No external programs.
// Input: /input/<id>/cube.txt (MAKEFUN_INPUT_DIR overrides).
// Output: /output/<id>/solution.txt (MAKEFUN_OUTPUT_DIR overrides).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// The six face turns as cubie permutations and orientation changes
// (derived from 3D geometry, verified against the kit's generator).
// cp/co: corners URF UFL ULB UBR DFR DLF DBL DRB; ep/eo: edges
// UR UF UL UB DR DF DL DB FR FL BL BR. cp[to] is the piece that moves to
// position `to`; co[to] / eo[to] the orientation change there.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// The 18 moves (face * 3 + power: 0 quarter, 1 half, 2 counter-quarter),
// each as a full cubie transform composed from BASIC.
const MOVE18 = [];
for (let f = 0; f < 6; f++) {
  for (let p = 0; p < 3; p++) {
    let cp = [0, 1, 2, 3, 4, 5, 6, 7], co = [0, 0, 0, 0, 0, 0, 0, 0];
    let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k <= p; k++) {
      const m = BASIC[f];
      const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
      for (let to = 0; to < 8; to++) { const from = m.cp[to]; ncp[to] = cp[from]; nco[to] = (co[from] + m.co[to]) % 3; }
      for (let to = 0; to < 12; to++) { const from = m.ep[to]; nep[to] = ep[from]; neo[to] = (eo[from] + m.eo[to]) % 2; }
      cp = ncp; co = nco; ep = nep; eo = neo;
    }
    MOVE18.push({ cp, co, ep, eo });
  }
}
// The 10 moves that preserve G1: U U2 U' D D2 D' R2 L2 F2 B2 (move numbers;
// faces are U=0, R=1, F=2, D=3, L=4, B=5, so D is 9,10,11 and R2 is 4).
const MOVES2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
// Whether each G1 move is a quarter turn (flips corner parity) or a half turn.
const IS_Q2 = [1, 0, 1, 1, 0, 1, 0, 0, 0, 0];

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---- Facelet parsing (the kit's Kociemba layout) -------------------------
const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)], [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parityOf(perm) {
  let inv = 0;
  for (let i = 0; i < perm.length; i++) for (let j = i + 1; j < perm.length; j++) if (perm[i] > perm[j]) inv++;
  return inv & 1;
}

// The cube a facelet string names, or null when it names none a cube can be in.
// Fix #5: besides the kit's format/centre/identity/uniqueness checks this also
// verifies the three physical invariants (twist sum mod 3, flip sum mod 2,
// corner parity equals edge parity).
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  let twistSum = 0, flipSum = 0;
  for (let i = 0; i < 8; i++) twistSum += co[i];
  for (let i = 0; i < 12; i++) flipSum += eo[i];
  if (twistSum % 3 !== 0 || flipSum % 2 !== 0 || parityOf(cp) !== parityOf(ep)) return null;
  return { cp, co, ep, eo };
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Apply move m (0..17) to a cubie state, writing into the reused out arrays.
function applyMoveTo(cp, co, ep, eo, m, ocp, oco, oep, oeo) {
  const t = MOVE18[m];
  for (let to = 0; to < 8; to++) { const from = t.cp[to]; ocp[to] = cp[from]; oco[to] = (co[from] + t.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = t.ep[to]; oep[to] = ep[from]; oeo[to] = (eo[from] + t.eo[to]) % 2; }
}

// ---- Combinatorics --------------------------------------------------------
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}
function permCount(n, k) {
  let r = 1;
  for (let i = 0; i < k; i++) r *= n - i;
  return r;
}
// Index of a sorted slot set (combinadic): sum C(slot[i], i+1).
function combIndex(slots) {
  let idx = 0;
  for (let i = 0; i < slots.length; i++) idx += CNK[slots[i]][i + 1];
  return idx;
}
function combDecode(idx, k, n) {
  const slots = new Array(k);
  let rem = idx;
  for (let i = k - 1; i >= 0; i--) {
    let s = i === k - 1 ? n - 1 : slots[i + 1] - 1;
    while (CNK[s][i + 1] > rem) s--;
    slots[i] = s;
    rem -= CNK[s][i + 1];
  }
  return slots;
}
// Lehmer index of m distinct values in 0..n-1.
function permIndex(vals, n) {
  let idx = 0;
  const used = new Array(n).fill(false);
  for (let i = 0; i < vals.length; i++) {
    let r = 0;
    for (let v = 0; v < vals[i]; v++) if (!used[v]) r++;
    idx = idx * (n - i) + r;
    used[vals[i]] = true;
  }
  return idx;
}
function permDecode(idx, m, n) {
  const avail = [];
  for (let v = 0; v < n; v++) avail.push(v);
  const vals = new Array(m);
  for (let i = 0; i < m; i++) {
    const base = permCount(n - i - 1, m - i - 1);
    const r = (idx / base) | 0;
    idx -= r * base;
    vals[i] = avail.splice(r, 1)[0];
  }
  return vals;
}

// ---- Coordinates (standard Kociemba) --------------------------------------
// twist 2187 (corner orientations, first 7 corners; the 8th follows from the
//   orientation sum), flip 2048 (edge orientations, first 11 edges),
// slice 495 (which 4 of 12 slots hold the UD-slice edges; solved = 494),
// cp6 20160 (positions of corners 0..5 among 8 slots),
// ep6 20160 (positions of edges 0..5 among the 8 UD slots, G1 only),
// sp 24 (order of the 4 slice edges among the middle slots, G1 only),
// urtoul 1320 (slots + order of edges UR UF UL), ubtodf 1320 (UB DR DF).
function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function twistDecode(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function flipDecode(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f & 1; sum += eo[i]; f >>= 1; }
  eo[11] = sum % 2;
  return eo;
}
function sliceOf(ep) {
  const slots = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) slots.push(i);
  return combIndex(slots);
}
function sliceDecode(s) {
  const slots = combDecode(s, 4, 12);
  const ep = new Array(12).fill(-1);
  for (let j = 0; j < 4; j++) ep[slots[j]] = 8 + j;
  let next = 0;
  for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = next++;
  return ep;
}
function cp6Of(cp) {
  const pos = [];
  for (let c = 0; c < 6; c++) pos.push(cp.indexOf(c));
  return permIndex(pos, 8);
}
function cp6Decode(v) {
  const pos = permDecode(v, 6, 8);
  const cp = new Array(8).fill(-1);
  for (let c = 0; c < 6; c++) cp[pos[c]] = c;
  let next = 6;
  for (let i = 0; i < 8; i++) if (cp[i] < 0) cp[i] = next++;
  return cp;
}
// Positions of three given edges: [slots sorted] + order of the edges in them.
function edgeTrioOf(ep, edges) {
  const slots = edges.map((e) => ep.indexOf(e)).sort((a, b) => a - b);
  const order = slots.map((s) => edges.indexOf(ep[s]));
  return combIndex(slots) * 6 + permIndex(order, 3);
}
function edgeTrioDecode(v, edges) {
  const comb = (v / 6) | 0;
  const order = permDecode(v % 6, 3, 3);
  const slots = combDecode(comb, 3, 12);
  const ep = new Array(12).fill(-1);
  for (let j = 0; j < 3; j++) ep[slots[j]] = edges[order[j]];
  let next = 0;
  for (let i = 0; i < 12; i++) if (ep[i] < 0) { while (edges.includes(next)) next++; ep[i] = next++; }
  return ep;
}
const urtoulOf = (ep) => edgeTrioOf(ep, [0, 1, 2]);
const ubtodfOf = (ep) => edgeTrioOf(ep, [3, 4, 5]);
const urtoulDecode = (v) => edgeTrioDecode(v, [0, 1, 2]);
const ubtodfDecode = (v) => edgeTrioDecode(v, [3, 4, 5]);
function ep6Of(ep) {
  // Only valid in G1 (edges 0..5 all in UD slots 0..7).
  const pos = [];
  for (let e = 0; e < 6; e++) pos.push(ep.indexOf(e));
  return permIndex(pos, 8);
}
function ep6Decode(v) {
  const pos = permDecode(v, 6, 8);
  const ep = new Array(12).fill(-1);
  for (let e = 0; e < 6; e++) ep[pos[e]] = e;
  let next = 6;
  for (let i = 0; i < 8; i++) if (ep[i] < 0) ep[i] = next++;
  for (let i = 8; i < 12; i++) ep[i] = i;
  return ep;
}
function spOf(ep) {
  // Only valid in G1 (slice pieces 8..11 all in middle slots 8..11).
  const pos = [];
  for (let p = 8; p < 12; p++) pos.push(ep.indexOf(p) - 8);
  return permIndex(pos, 4);
}
function spDecode(v) {
  const pos = permDecode(v, 4, 4);
  const ep = new Array(12).fill(-1);
  for (let j = 0; j < 4; j++) ep[8 + pos[j]] = 8 + j;
  for (let i = 0; i < 8; i++) ep[i] = i;
  return ep;
}

// ---- Move tables (built at run time by decode -> apply -> encode) ---------
// Fix #7: FRTOBR_M, URTOUL_M and UBTODF_M are NOT built (dead in the old
// code). EP6_M is built directly, and sp is computed straight from ep.
let FLIP_M, TWIST_M, SLICE_M, CP6_M, EP6_M, SP_M, MERGE, P1F, P1T, P2E, P2C;

function buildMoveTables() {
  FLIP_M = new Int16Array(2048 * 18);
  TWIST_M = new Int16Array(2187 * 18);
  SLICE_M = new Int16Array(495 * 18);
  CP6_M = new Int16Array(20160 * 10);
  EP6_M = new Int16Array(20160 * 10);
  SP_M = new Uint8Array(24 * 10);
  const ocp = new Array(8), oco = new Array(8), oep = new Array(12), oeo = new Array(12);
  for (let m = 0; m < 18; m++) {
    for (let f = 0; f < 2048; f++) {
      const eo = flipDecode(f);
      applyMoveTo([0, 1, 2, 3, 4, 5, 6, 7], [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo, m, ocp, oco, oep, oeo);
      FLIP_M[f * 18 + m] = flipOf(oeo);
    }
    for (let t = 0; t < 2187; t++) {
      const co = twistDecode(t);
      applyMoveTo([0, 1, 2, 3, 4, 5, 6, 7], co, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], m, ocp, oco, oep, oeo);
      TWIST_M[t * 18 + m] = twistOf(oco);
    }
    // Slice is built in its own loop, once (fix #7: the old code recomputed
    // it 24 times inside the frtobr loop).
    for (let s = 0; s < 495; s++) {
      const ep = sliceDecode(s);
      applyMoveTo([0, 1, 2, 3, 4, 5, 6, 7], [0, 0, 0, 0, 0, 0, 0, 0], ep, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], m, ocp, oco, oep, oeo);
      SLICE_M[s * 18 + m] = sliceOf(oep);
    }
  }
  for (let mi = 0; mi < 10; mi++) {
    const m = MOVES2[mi];
    for (let v = 0; v < 20160; v++) {
      const cp = cp6Decode(v);
      applyMoveTo(cp, [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], m, ocp, oco, oep, oeo);
      CP6_M[v * 10 + mi] = cp6Of(ocp);
      const ep = ep6Decode(v);
      applyMoveTo([0, 1, 2, 3, 4, 5, 6, 7], [0, 0, 0, 0, 0, 0, 0, 0], ep, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], m, ocp, oco, oep, oeo);
      EP6_M[v * 10 + mi] = ep6Of(oep);
    }
    for (let s = 0; s < 24; s++) {
      const ep = spDecode(s);
      applyMoveTo([0, 1, 2, 3, 4, 5, 6, 7], [0, 0, 0, 0, 0, 0, 0, 0], ep, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], m, ocp, oco, oep, oeo);
      SP_M[s * 10 + mi] = spOf(oep);
    }
  }
  // MERGE[urtoul * 336 + ubtodf] = ep6 for the two 3-edge coordinates in G1.
  // Both coordinates are < 336 exactly when their three edges sit in UD slots.
  MERGE = new Int32Array(336 * 336).fill(-1);
  for (let u1 = 0; u1 < 336; u1++) {
    const ep1 = urtoulDecode(u1);
    const pos1 = [0, 1, 2].map((e) => ep1.indexOf(e));
    for (let u2 = 0; u2 < 336; u2++) {
      const ep2 = ubtodfDecode(u2);
      const pos2 = [3, 4, 5].map((e) => ep2.indexOf(e));
      const seen = new Set([...pos1, ...pos2]);
      if (seen.size < 6) continue; // the two triples overlap: no valid G1 state
      MERGE[u1 * 336 + u2] = permIndex([...pos1, ...pos2], 8);
    }
  }
}

// ---- Pruning tables (BFS from the solved state) ---------------------------
function buildPruneTables() {
  P1F = new Int8Array(2048 * 495).fill(-1);
  P1T = new Int8Array(2187 * 495).fill(-1);
  let queue = new Int32Array(2048 * 495);
  let head = 0, tail = 0;
  P1F[494] = 0; // flip 0, slice 494 (solved)
  queue[tail++] = 494;
  while (head < tail) {
    const cur = queue[head++];
    const flip = (cur / 495) | 0, slice = cur % 495, d = P1F[cur];
    for (let m = 0; m < 18; m++) {
      const nxt = FLIP_M[flip * 18 + m] * 495 + SLICE_M[slice * 18 + m];
      if (P1F[nxt] < 0) { P1F[nxt] = d + 1; queue[tail++] = nxt; }
    }
  }
  queue = new Int32Array(2187 * 495);
  head = 0; tail = 0;
  P1T[494] = 0; // twist 0, slice 494
  queue[tail++] = 494;
  while (head < tail) {
    const cur = queue[head++];
    const twist = (cur / 495) | 0, slice = cur % 495, d = P1T[cur];
    for (let m = 0; m < 18; m++) {
      const nxt = TWIST_M[twist * 18 + m] * 495 + SLICE_M[slice * 18 + m];
      if (P1T[nxt] < 0) { P1T[nxt] = d + 1; queue[tail++] = nxt; }
    }
  }
  // Phase 2: state (coord, sp, parity) packed as coord * 48 + sp * 2 + parity.
  P2E = new Int8Array(20160 * 48).fill(-1);
  P2C = new Int8Array(20160 * 48).fill(-1);
  queue = new Int32Array(20160 * 48);
  head = 0; tail = 0;
  P2E[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const ep6 = (cur / 48) | 0, sp = ((cur % 48) / 2) | 0, par = cur % 2, d = P2E[cur];
    for (let mi = 0; mi < 10; mi++) {
      const nxt = EP6_M[ep6 * 10 + mi] * 48 + SP_M[sp * 10 + mi] * 2 + (par ^ IS_Q2[mi]);
      if (P2E[nxt] < 0) { P2E[nxt] = d + 1; queue[tail++] = nxt; }
    }
  }
  queue = new Int32Array(20160 * 48);
  head = 0; tail = 0;
  P2C[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const cp6 = (cur / 48) | 0, sp = ((cur % 48) / 2) | 0, par = cur % 2, d = P2C[cur];
    for (let mi = 0; mi < 10; mi++) {
      const nxt = CP6_M[cp6 * 10 + mi] * 48 + SP_M[sp * 10 + mi] * 2 + (par ^ IS_Q2[mi]);
      if (P2C[nxt] < 0) { P2C[nxt] = d + 1; queue[tail++] = nxt; }
    }
  }
}

// ---- Search ----------------------------------------------------------------
// Node budget per axis (fixed: two runs write byte-identical output).
const NODES_PER_AXIS = 25000000;
const STAGE1_FRACTION = 0.25; // share of the axis budget reserved for stage 1
const LOOSE_TOTAL = 30; // Kociemba guarantees phase 1 <= 12 and phase 2 <= 18
const PHASE1_MAX = 12;
const NO_SOLUTION = 31; // bestLen sentinel: no solution found yet

// Next-move rule: never repeat a face, and of a pair of opposite faces only
// the higher-numbered one may follow the lower (U then D is tried, D then U
// is not: they commute, so one order covers both). Opposite pairs in face
// order U R F D L B are (U,D), (R,L), (F,B): opposite face is (f + 3) % 6.
function allowedAfter(last, m) {
  if (last < 0) return true;
  const lf = (last / 3) | 0, mf = (m / 3) | 0;
  if (mf === lf) return false;
  if (mf === ((lf + 3) % 6) && mf < lf) return false;
  return true;
}

// Reused buffers for the endpoint replay (fix #7: cp/ep only, no co/eo).
const REP_CP = new Array(8), REP_EP = new Array(12);
const REP_OCP = new Array(8), REP_OCO = new Array(8), REP_OEP = new Array(12), REP_OEO = new Array(12);

function solveAxis(cube, budget, initialBest) {
  const S = { spent: 0, limit: budget, aborted: false, p1: 0, p2: 0 };
  let bestLen = initialBest;
  let bestMoves = null;
  const exhausted = new Set(); // endpoints whose phase 2 finished completely
  const initFlip = flipOf(cube.eo), initTwist = twistOf(cube.co), initSlice = sliceOf(cube.ep);
  const seq = new Array(31);

  function phase2(cp6, ep6, sp, par, d1, maxTotal, quota, extra) {
    // Returns { status, moves? }: 'found' | 'none' (complete, no solution
    // within maxTotal) | 'partial' (window-limited) | 'quota'.
    const h2 = Math.max(P2E[ep6 * 48 + sp * 2 + par], P2C[cp6 * 48 + sp * 2 + par]);
    if (h2 < 0 || d1 + h2 > maxTotal) return { status: 'none' };
    const cap = Math.min(maxTotal - d1, h2 + extra);
    let callSpent = 0;
    const seq2 = new Array(31);
    function dfs2(depth, limit, c6, e6, s, p, lastMove) {
      if (S.aborted) return null;
      if (S.spent >= S.limit) { S.aborted = true; return null; }
      S.spent++; S.p2++;
      if (++callSpent > quota) return 'quota';
      const h = Math.max(P2E[e6 * 48 + s * 2 + p], P2C[c6 * 48 + s * 2 + p]);
      if (h < 0 || depth + h > limit) return null;
      if (h === 0) return [];
      if (depth === limit) return null;
      for (let mi = 0; mi < 10; mi++) {
        const m = MOVES2[mi];
        if (!allowedAfter(lastMove, m)) continue;
        const r = dfs2(depth + 1, limit, CP6_M[c6 * 10 + mi], EP6_M[e6 * 10 + mi], SP_M[s * 10 + mi], p ^ IS_Q2[mi], m);
        if (r === 'quota') return 'quota';
        if (S.aborted) return null;
        if (r !== null) { r.unshift(m); return r; }
      }
      return null;
    }
    for (let L = h2; L <= cap; L++) {
      const r = dfs2(0, L, cp6, ep6, sp, par, -1);
      if (r === 'quota') return { status: 'quota' };
      if (S.aborted) return { status: 'quota' };
      if (r !== null) return { status: 'found', moves: r };
    }
    return { status: cap >= maxTotal - d1 ? 'none' : 'partial' };
  }

  // Run phase 2 at a G1 endpoint reached by the first d1 moves of seq.
  // Returns 'done' when the endpoint needs no further attempt, 'retry' else.
  function endpoint(d1, maxTotal, quota, extra) {
    for (let i = 0; i < 8; i++) REP_CP[i] = cube.cp[i];
    for (let i = 0; i < 12; i++) REP_EP[i] = cube.ep[i];
    for (let k = 0; k < d1; k++) {
      const t = MOVE18[seq[k]];
      for (let to = 0; to < 8; to++) REP_OCP[to] = REP_CP[t.cp[to]];
      for (let to = 0; to < 12; to++) REP_OEP[to] = REP_EP[t.ep[to]];
      for (let i = 0; i < 8; i++) REP_CP[i] = REP_OCP[i];
      for (let i = 0; i < 12; i++) REP_EP[i] = REP_OEP[i];
    }
    const cp6 = cp6Of(REP_CP);
    const u1 = urtoulOf(REP_EP), u2 = ubtodfOf(REP_EP);
    // Fix #6: explicit MERGE bounds. In G1 both coordinates are < 336; anything
    // else means the endpoint is not a valid G1 state, so skip it silently.
    if (u1 >= 336 || u2 >= 336) return 'done';
    const ep6 = MERGE[u1 * 336 + u2];
    if (!Number.isInteger(ep6) || ep6 < 0) return 'done';
    const sp = spOf(REP_EP);
    const par = parityOf(REP_CP);
    // Clamp the endpoint bound by the incumbent: only totals below bestLen
    // can improve it, so searching past bestLen - 1 wastes nodes.
    const res = phase2(cp6, ep6, sp, par, d1, Math.min(maxTotal, bestLen - 1), quota, extra);
    if (res.status === 'found') {
      const total = d1 + res.moves.length;
      if (total < bestLen) { bestLen = total; bestMoves = seq.slice(0, d1).concat(res.moves); }
      return 'done';
    }
    return res.status === 'none' ? 'done' : 'retry';
  }

  // One full phase-1 pass: iterative deepening on d1 from h1 to 12.
  // Endpoints already tried in this pass are skipped (the same prefix is
  // revisited at larger limits); endpoints that finished completely are
  // recorded in `exhausted` when useExhausted is set (stage 2). When
  // stopOnFirst is set (stage 1), the pass ends as soon as one solution
  // exists — stage 1's job is to get ANY answer; stage 2 optimises it.
  function phase1Pass(maxTotal, quota, extra, useExhausted, stopOnFirst) {
    const tried = new Set();
    function dfs1(depth, limit, flip, twist, slice, lastMove) {
      if (S.aborted) return;
      if (stopOnFirst && bestMoves !== null) return;
      if (S.spent >= S.limit) { S.aborted = true; return; }
      S.spent++; S.p1++;
      const h1 = Math.max(P1F[flip * 495 + slice], P1T[twist * 495 + slice]);
      if (h1 < 0 || depth + h1 > limit) return;
      // Incumbent prune: any G1 state reached from here has d1' >= depth + h1
      // and total = d1' + d2 >= d1', so if depth + h1 >= bestLen it cannot
      // beat the incumbent. This is what keeps the phase-1 tree from eating
      // the whole budget on cubes whose phase-1 tree is huge.
      if (depth + h1 >= bestLen) return;
      if (h1 === 0) {
        if (depth > maxTotal) return;
        const key = seq.slice(0, depth).join(',');
        if (tried.has(key)) return;
        if (useExhausted && exhausted.has(key)) return;
        tried.add(key);
        const r = endpoint(depth, maxTotal, quota, extra);
        if (r === 'done' && useExhausted) exhausted.add(key);
        return; // G1 states are not extended in phase 1 (phase 2 covers them)
      }
      if (depth === limit) return;
      for (let m = 0; m < 18; m++) {
        if (!allowedAfter(lastMove, m)) continue;
        seq[depth] = m;
        dfs1(depth + 1, limit, FLIP_M[flip * 18 + m], TWIST_M[twist * 18 + m], SLICE_M[slice * 18 + m], m);
        if (S.aborted) return;
      }
    }
    const h1init = Math.max(P1F[initFlip * 495 + initSlice], P1T[initTwist * 495 + initSlice]);
    for (let L = h1init; L <= PHASE1_MAX; L++) {
      dfs1(0, L, initFlip, initTwist, initSlice, -1);
      if (S.aborted) return;
    }
  }

  // Fix #2, stage 1: get ONE solution first, with a loose bound (30) and a
  // small per-endpoint quota, widening the d2 window pass by pass. The point
  // is that every cube gets an answer; optimisation comes second.
  const stage1Cap = Math.floor(budget * STAGE1_FRACTION);
  const stage1Passes = [
    { quota: 100000, extra: 1 },
    { quota: 400000, extra: 2 },
    { quota: 1600000, extra: 99 },
  ];
  for (const p of stage1Passes) {
    if (initialBest !== NO_SOLUTION || bestMoves !== null || S.spent >= stage1Cap || S.aborted) break;
    const saveLimit = S.limit;
    S.limit = Math.min(budget, stage1Cap);
    phase1Pass(LOOSE_TOTAL, p.quota, p.extra, false, true);
    S.limit = saveLimit;
    // The stage-1 cap abort does not carry over: the limit is back to the
    // full budget, so only a true budget exhaustion aborts stage 2.
    S.aborted = S.spent >= S.limit;
  }
  // Fix #2/#3, stage 2: optimise with the remaining budget. Only strictly
  // shorter solutions count. Per-endpoint quotas grow pass by pass; endpoints
  // that finished completely are never retried.
  let passNo = 0;
  while (!S.aborted && S.spent < budget && passNo < 5) {
    const remaining = budget - S.spent;
    const quota = passNo === 0 ? Math.max(100000, (remaining / 2) | 0) : remaining;
    const before = S.spent;
    phase1Pass(bestLen < NO_SOLUTION ? bestLen - 1 : LOOSE_TOTAL, quota, 99, true, false);
    if (S.spent === before) break;
    passNo++;
  }
  if (process.env.RUBIKS_DEBUG) console.error(`axis spent=${S.spent} p1=${S.p1} p2=${S.p2} bestLen=${bestLen} exhausted=${exhausted.size} passes=${passNo}`);
  return bestMoves === null ? null : { moves: bestMoves, len: bestLen };
}

// ---- Three axes ------------------------------------------------------------
// A relabelling rotates the whole cube (positions and letters alike), so the
// standard solver targets a different G1 axis. Two rotations besides the
// identity: RL (old R becomes the new U) and FB (old F becomes the new U).
// Facelet 3D position of (face, row, col) and its inverse, from the kit's net
// (U rows run B->F, side faces have U up, D rows run F->B).
function faceletPos(f, r, c) {
  if (f === 0) return [c - 2, 1, r - 2];       // U
  if (f === 1) return [1, 2 - r, 2 - c];       // R
  if (f === 2) return [c - 2, 2 - r, 1];       // F
  if (f === 3) return [c - 2, -1, 2 - r];      // D (rows run F->B)
  if (f === 4) return [-1, 2 - r, c - 2];      // L
  return [2 - c, 2 - r, -1];                   // B
}
function faceletRC(f, x, y, z) {
  if (f === 0) return [z + 2, x + 2];
  if (f === 1) return [2 - y, 2 - z];
  if (f === 2) return [2 - y, x + 2];
  if (f === 3) return [2 - z, x + 2];
  if (f === 4) return [2 - y, z + 2];
  return [2 - y, 2 - x];
}
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function faceOfNormal(n) {
  for (let f = 0; f < 6; f++) if (FACE_NORMAL[f][0] === n[0] && FACE_NORMAL[f][1] === n[1] && FACE_NORMAL[f][2] === n[2]) return f;
  return -1;
}
// rot: [x,y,z] -> rotated; letterMap: old face letter -> new letter (by face index).
function makeRelabel(rot, letterMap) {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const f = (i / 9) | 0, n = i % 9, r = (n / 3 | 0) + 1, c = (n % 3) + 1;
    const p = rot(faceletPos(f, r, c));
    const nf = faceOfNormal(rot(FACE_NORMAL[f]));
    const rc = faceletRC(nf, p[0], p[1], p[2]);
    perm[i] = { to: nf * 9 + (rc[0] - 1) * 3 + (rc[1] - 1), letter: letterMap[f] };
  }
  return (s) => {
    const out = new Array(54);
    // The sticker at old index i carries the colour of face s[i]; the rotation
    // renames that colour to letterMap of its face, and moves the sticker to
    // perm[i].to.
    for (let i = 0; i < 54; i++) out[perm[i].to] = FACES[letterMap[FACES.indexOf(s[i])]];
    return out.join('');
  };
}
const AXES = [
  { name: 'UD', relabel: (s) => s, back: (m) => m },
  {
    name: 'RL', // (x,y,z) -> (z,x,y): old R -> new U
    relabel: makeRelabel(([x, y, z]) => [z, x, y], [2, 0, 1, 5, 3, 4]), // U->F R->U F->R D->B L->D B->L
    back: (m) => { const f = (m / 3) | 0, p = m % 3; return [1, 2, 0, 4, 5, 3][f] * 3 + p; }, // inverse rotation
  },
  {
    name: 'FB', // (x,y,z) -> (x,z,-y): old F -> new U
    relabel: makeRelabel(([x, y, z]) => [x, z, -y], [5, 1, 0, 2, 4, 3]), // U->B R->R F->U D->F L->L B->D
    back: (m) => { const f = (m / 3) | 0, p = m % 3; return [2, 1, 3, 5, 4, 0][f] * 3 + p; }, // inverse rotation
  },
];

// Solve one facelet string on all three axes, keeping the shortest answer.
function solveCubeString(s) {
  const cube = fromFacelets(s);
  if (cube === null) return [];
  if (isSolved(cube)) return [];
  let best = null;
  for (const ax of AXES) {
    const relabelled = ax.relabel(s);
    const rcube = fromFacelets(relabelled);
    if (rcube === null) continue; // a relabelling of a valid cube always parses
    const res = solveAxis(rcube, NODES_PER_AXIS, best === null ? NO_SOLUTION : best.len);
    if (res !== null && (best === null || res.len < best.len)) {
      best = { moves: res.moves.map(ax.back), len: res.len };
    }
  }
  return best === null ? [] : best.moves;
}

// ---- Entry point ------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

let ids;
try {
  ids = readdirSync(I).sort();
} catch {
  console.error('rubiks solver: cannot read the input snapshot at ' + I);
  process.exit(2);
}
if (ids.length === 0) {
  console.error('rubiks solver: the input snapshot at ' + I + ' holds no instances');
  process.exit(2);
}

buildMoveTables();
buildPruneTables();

for (const id of ids) {
  let s = '';
  try {
    s = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  } catch {
    s = '';
  }
  const moves = solveCubeString(s);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.length > 0 ? moves.map(moveName).join(' ') + '\n' : '\n');
}
