# Mesh generation with cgx (Advanced tier)

In the Advanced (mesh-generation) tier **no mesh is provided**. You must build
the mesh yourself from the dimensions in the requirement, using **cgx**
(CalculiX GraphiX), then write a ccx deck that includes it and solve.

## Headless batch rule (critical)
Run cgx as `cgx -b script.fbd` and **end the script with `exit`**. Without
`exit`, cgx does not quit and the command hangs. Do not put display/plot
commands (`plot`, `frame`, `plus`, `hcpy`, `graph`, `view`, `sys`) in a headless
script — they need a display and stall.

## Workflow
1. Read the requirement: dimensions, material, BCs/loads by **physical location**,
   analysis type, requested outputs.
2. Write a cgx `.fbd` that builds the geometry from the dimensions, meshes it,
   and exports the mesh + node sets.
3. `cgx -b mesh.fbd` → `all.msh` (mesh) + `*.nam` (node sets) / `*.sur` (surfaces).
4. Verify the mesh: bounding box matches the dimensions; element count/type sane;
   enough elements through the thickness to resolve bending.
5. Write `model.inp`: `*INCLUDE` the mesh + sets, material, BCs/loads on the sets
   you created, output requests (`*NODE FILE U, RF` / `*EL FILE S` for static;
   `*NODE FILE NT` / `*EL FILE HFL` for heat; `*NODE FILE U` for modal).
6. `ccx -i model > log.ccx 2>&1`, then verify (` Job finished`, no `*ERROR`,
   `.frd` result blocks, requested `.dat` tables).

## Example: brick from dimensions (verified pattern)
```text
valu L 100
valu B 10
valu H 10
pnt p0 0 0 0
swep all new tra L 0 0 20      ! sweep point -> line along x
swep all new tra 0 B 0 2       ! line -> surface along y
swep all new tra 0 0 H 2       ! surface -> body along z
elty all he20                  ! he8 = C3D8, he20 = C3D20(R)
mesh all
send all abq                   ! -> all.msh
seta nodes n all
enq nodes fix rec 0 _ _ 0.01   ! nodes at x=0 (any y,z), tol 0.01
comp fix do
send fix abq nam               ! -> fix.nam (NSET Nfix)
enq nodes tip rec L _ _ 0.01   ! nodes at x=L
comp tip do
send tip abq nam               ! -> tip.nam (NSET Ntip)
exit
```
- The trailing number on `swep ... tra dx dy dz n` seeds divisions along the sweep
  direction; **verify the resulting element count** (`grep -c` the element lines,
  or read the mesh) and refine if a direction is under-resolved. For bending,
  use ≥2 elements through the thickness and prefer `he20` (C3D20R) — `he8` (C3D8)
  shear-locks and over-stiffens coarse bending meshes.
- `enq nodes <set> rec <x> <y> <z> <tol>` selects nodes by location (`_` = any);
  `comp <set> do` completes it; `send <set> abq nam` writes the NSET.

## Element types
| cgx | ccx | notes |
| --- | --- | --- |
| `he8` | C3D8 | 8-node brick; shear-locks in bending unless fine |
| `he8r` | C3D8R | reduced integration; watch hourglassing |
| `he20` | C3D20 / C3D20R | 20-node brick; accurate bending, preferred |

## Loads on a face
`*CLOAD Ntip, 3, <per-node>` applies the value to **each** node in the set. To
apply a total force F over a face, use per-node = F / (number of nodes in the
set). Count the set nodes from the `.nam` file.

## Verification (bounded)
```bash
grep -c '^\*ELEMENT' all.msh        # element header present
tail -n 5 cgx.log                   # cgx finished cleanly
grep -m 5 '^\*NODE' all.msh         # node block present
```
Do not `cat` the whole mesh or `.frd` into context.