# Rubik's Cube Solver — two-phase, three axes

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) [![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/jekojek/rubiks-cube-solver-20261129-v2/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) [![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/jekojek/rubiks-cube-solver-20261129-v2/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver for [rubiks-cube-solver-01-run-20261129](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) on make.fun. Built with [make.fun](https://make.fun) — referral code `xesesfrd`.

It solves each cube with Kociemba's two-phase algorithm (IDA\* on the
twist/flip/slice coordinates, then IDA\* on the corner/edge coordinates
inside G1), tried on all three axes (UD, RL, FB) by whole-cube relabelling,
keeping the shortest answer. Pruning tables are built at runtime from the
move definitions, so there are no precomputed tables to ship. The search
budget is counted in nodes, never in wall-clock time, so two runs write
byte-identical output.

## Practice result (kit practice set, 10 cubes)

| | |
|---|---|
| Score | **661,659 / 1,000,000** (10/10 solved) |
| House baseline (two-phase 1.0.0) | 564,967 — beaten by 96,692 |
| Moves | avg 19.5, max 21 (best 16) |
| Time | ~40 s for the whole set (limit 60 s) |

Per cube: i001 16, i002 21, i003 20, i004 20, i005 19, i006 20, i007 20,
i008 19, i009 20, i010 20 moves.

## Run it

Node 22, no dependencies, no install. The entrypoint is `node main.ts`:

```sh
MAKEFUN_INPUT_DIR=<input-dir> MAKEFUN_OUTPUT_DIR=<output-dir> node main.ts
```

It reads `<input-dir>/<id>/cube.txt` for every instance and writes
`<output-dir>/<id>/solution.txt` (a space-separated move string, e.g.
`R U R' U'`), one line per instance. An empty line is written for a
solved cube or an unparseable input.

## How it works

- **Coordinates.** Phase 1: twist (3^7), flip (2^11), slice (C(12,4)).
  Phase 2: corner permutation in 6 (20,160), edge permutation in 6
  (20,160), slice permutation (24), plus the U/D edge split (1,320 × 2)
  merged into one edge coordinate via a MERGE table.
- **Tables.** All move tables are built at runtime by decoding a
  coordinate, applying the move to the cubie arrays, and re-encoding.
  Pruning tables are BFS from solved: phase 1 to depth 9, phase 2
  (edges) to depth 12 and (corners) to depth 14.
- **Search.** Two stages per axis. Stage 1 finds *one* solution with a
  loose bound (30 moves) and a small per-endpoint quota, widening the
  phase-2 window pass by pass — every cube gets an answer. Stage 2
  spends the remaining budget optimising, with a per-endpoint quota and
  an exhausted-endpoint set so finished endpoints are never retried.
  The incumbent is carried across axes. Budget: 25M nodes per axis.
- **Validity.** `fromFacelets` rejects physically impossible cubes:
  centre colours must be a permutation, every corner/edge must be a real
  cubie, corner twist must sum to 0 mod 3, edge flip to 0 mod 2, and
  corner/edge permutation parity must agree.

## Files

- `main.ts` — the whole solver (entrypoint + search). TypeScript with
  erasable syntax only, so Node 22 runs it directly; standard library
  only, no imports beyond `node:fs` / `node:path`.
- `.makefun/owner.json` — the owner's wallet for this entry.
