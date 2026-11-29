# Rubik's Cube Solver — 10 cubes in 60 seconds

[![make.fun bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/airdropfinderind-cloud/rubiks-cube-solver-01-run-20261129-rizmasol/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/airdropfinderind-cloud/rubiks-cube-solver-01-run-20261129-rizmasol/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A from-scratch Rubik's Cube solver in a single `main.ts` (Node 22,
type-stripping, no dependencies, no network). Entry for @rizmasol.

Practice score **719,787 / 1,000,000** (baseline house solver: 564,967):

| cube | par | moves | points |
|------|-----|-------|--------|
| i001 | 14 | 16 | 812.5 |
| i002 | 15 | 19 | 698.6 |
| i003 | 14 | 18 | 684.0 |
| i004 | 14 | 20 | 592.0 |
| i005 | 16 | 17 | 908.7 |
| i006 | 14 | 19 | 634.3 |
| i007 | 14 | 19 | 634.3 |
| i008 | 15 | 19 | 698.6 |
| i009 | 16 | 20 | 712.0 |
| i010 | 15 | 17 | 822.8 |

## How it works

6-axis continuous two-phase Kociemba search (original implementation):

- **Coordinates** — twist (3⁷), flip (2¹¹), slice (C(12,4)), URF-to-DLF and
  UR-to-DF partial permutations (20,160 each), slice permutation (24),
  U4-corner / U4-edge (1,680 each), and corner/edge parity.
- **Pruning tables** (built at startup in ~2 s, all BFS from solved, fully
  filled): Slice×Twist, Slice×Flip, Twist×Flip for phase 1;
  Slice×URF×Parity, Slice×UR×Parity, and the U4Corner×U4Edge×Parity
  coupling table for phase 2.
- **Phase 1** runs as iterative deepening over the depth level, trying phase
  2 only at G1 states of exactly the current depth — a plain DFS dives to
  max depth first and never reaches the shallow G1 states in a finite
  budget. **Phase 2** returns the shortest solution found, not the first.
- **6 orientations** — the cube is also solved from its inverse and from
  120° rotations about the URF–DLB diagonal, and every candidate is mapped
  back to the original frame.
- **Staged node budget** (100M nodes total, 4 stages: safety net → wide
  6-axis sweep → difficulty-weighted sharpening → round-robin endgame).
  Every candidate solution is verified on the original cube with a facelet
  simulator before it is stored.

## Determinism

The search budget is a **node count, never a clock**: no `Date.now`,
`performance.now`, `hrtime`, `Math.random`, or environment reads anywhere
in the search path. Two runs produce byte-identical outputs. Cold runtime
is ~14 s for all 10 cubes (limit 60 s), peak memory well under 512 MB.

## Run

```sh
MAKEFUN_INPUT_DIR=/input MAKEFUN_OUTPUT_DIR=/output node main.ts
```

Reads `$MAKEFUN_INPUT_DIR/<id>/cube.txt` (54-letter facelet string, Kociemba
order U,R,F,D,L,B) and writes `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt`
(moves separated by spaces, e.g. `U R2 F'`).
