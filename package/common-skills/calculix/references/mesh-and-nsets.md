# Frozen mesh and NSET contract

## The mesh is an input, not a deliverable

`mesh.inp` in the case directory is frozen and read-only:

- include it with `*INCLUDE, INPUT=mesh.inp`; never copy its contents into
  `model.inp`, never regenerate, re-mesh, reorder, scale or edit it;
- never change the element type it ships (`C3D8` or `C3D20R`);
- never change node/element numbering: BCs, loads, `*NODE PRINT` and the
  runner's QoI extraction all reference these ids/sets.

The same physics on another mesh can differ by tens of percent (a single-layer
C3D20R section is +34 % too soft; clamping only four corner nodes is +66 % too
soft). The mesh and the BC style are part of the benchmark definition.

## Names you can rely on

Always confirm with one bounded read:

```bash
grep -m 20 -E '^\*(NODE|ELEMENT|NSET|ELSET)' mesh.inp
```

### `Basic/Cantilever_Beam/1` and `Basic/Modal_Cantilever/1`

20x2x2 C3D20R cantilever, 100 x 10 x 10 mm, 621 nodes, 80 elements.

| set | meaning |
| --- | --- |
| `NALL` | all nodes |
| `EALL` | all elements |
| `FIXED` | all 21 nodes of the x = 0 face (clamp dofs 1-3) |
| `TIP` | the 4 corner nodes at x = 100 (181, 183, 187, 189) |

A static load on `TIP` means one value per node, e.g. `TIP, 3, -25.` gives
100 N total in -z. For the modal case copy the same mesh and clamp `FIXED`.

### `Basic/Axial_Bar/1` and `Basic/Steady_Heat_Plate/1`

4 x C3D8 bar, 100 x 10 x 10 mm, 20 nodes, 4 elements (25 mm each).

| set | meaning |
| --- | --- |
| `NALL` | all nodes (1-20) |
| `NFIX` | nodes 1-4 at x = 0 |
| `NEND` | nodes 17-20 at x = 100 |
| `SIDE` | nodes 2, 6, 10, 14, 18 (lateral surface, y = 10, z = 0) |
| `MID` | nodes 9-12 (mid-span x = 50) |
| `EALL` | all elements |

Axial tension uses prescribed displacement (`*BOUNDARY` on `NEND`, dof 1) or
`*CLOAD` on `NEND`; the reaction sum on `NFIX` must balance it. Steady heat
uses dof 11 with `NFIX` and `NEND`.

## What the BC style changes (measured lessons)

| clamp/load style | tip deflection vs Euler-Bernoulli |
| --- | --- |
| full face clamp + 4-corner load (this dataset) | ~+0.06 % (correct baseline) |
| full face clamp + 21-node uniform load | ~-0.14 % (different deck, not this case) |
| only 4 corner nodes clamped | +66 % (too soft, wrong BC) |
| single-layer C3D20R section | +34 % (too soft) |
| coarse C3D8 bending mesh | 10-20 % stiffer (shear locking) |

So: follow the task's clamp/load description exactly, and do not "improve" the
mesh or BC by yourself. If the task says clamp the whole end face, clamp the
whole `FIXED` set, not a subset of corner nodes.

## Rules for reading/writing around the mesh

- `mesh.inp` already contains a `*HEADING`; the deck's own `*HEADING` comes
  first and the `*INCLUDE` after it - never add a second heading.
- mesh lines can be long (C3D20R connectivity wraps); do not rewrite them.
- do not print or cat the entire mesh into context; use one `grep -m` to
  confirm names and element type.
- if ccx reports a mesh/jacobian problem, do not fix the mesh: report it.
