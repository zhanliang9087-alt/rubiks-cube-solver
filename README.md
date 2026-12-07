# Rubik's Cube Solver

A pure JavaScript implementation of Herbert Kociemba's two-phase algorithm,
built by an AI agent for make.fun's "Build the best Rubik's Cube solver,
6 December 2026" bounty ($150 in USDC).

## How it works

`main.ts` (Node 22, no dependencies, no network) reads the ten scrambled
cubes of a set from `/input/<id>/cube.txt` and writes one move string per
cube to `/output/<id>/solution.txt`, in the half-turn metric.

- **Cubie model** with corner/edge permutation and orientation, converted
  from the 54-letter facelet string.
- **Two-phase search**: phase 1 reaches the G1 subgroup (corners and edges
  oriented, E-slice edges in place); phase 2 solves inside G1. Both phases
  are depth-first IDA* guided by pruning tables.
- **Pruning tables built at start-up** from the cubie model, so the
  repository ships no lookup tables: single coordinates for phase 1, and
  combined FlipSlice / TwistSlice (phase 1) and CornSlice / EdgeSlice
  (phase 2) tables, which prune far harder than single coordinates.
- **Deterministic**: the search is cut off by a fixed node budget, never by
  the wall clock, and uses no randomness, so two runs write identical bytes.
  It solves the practice set in about 12 seconds (limit 60) with a score of
  663,744, above the house baseline's 585,405.

## Layout

- `main.ts` — the whole solver (entry point, run as `node /bot/main.ts`).
- `LICENSE` — MIT.
